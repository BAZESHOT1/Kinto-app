/**
 * Голос звонка через kMesh (Opus 12/6 по ESP-NOW, Codec2 3200/1300 с LoRa на пути; режим меняется по нагрузке).
 * Ключ звонка выдаёт Hub (POST /v1/calls/:id/mesh/join); голос шифруется AES-128-GCM и едет как
 * универсальный DATA_PAYLOAD kMesh v2 — прошивка модулей и шлюза о звонках ничего не знает.
 * На сервере kMesh audio gateway перекодирует Codec2 <-> Opus, поэтому участники из интернета и из mesh слышат друг друга.
 */
import { fromB64 } from '../crypto/core';
import { onKmeshDataPayload } from '../kmesh/v1/events';
import { sendKmeshDataPayload } from '../kmesh/v1/runtime';
import { createMeshAudioIO } from './meshAudioIO';
import { createPlayout, createVoiceLeveler } from './voiceDsp';
import { createCallMode, type CallRate } from './meshCodec';
import { createMeshCodec, MESH_RATE, type MeshCodec } from './meshCodecs';
import { openCallAudio, packAudio, sealCallAudio, unpackAudio } from './meshWire';

export type MeshParams = {
  callId: string;
  key: string; // base64, 16 байт
  keyId: number;
  bitrate: number;
  frameMs: number;
  batch: number;
  /** Какой путь до Hub был при входе: от него зависят размер пакетов и ограничения. */
  channel?: 'e-kmesh' | 'l-kmesh';
};

export type MeshVoiceHandle = { setMuted: (muted: boolean) => void; stop: () => void };

/* Порог тишины подстраивается под микрофон: у части телефонов уровень речи в разы ниже, и фиксированный порог 180
 * отсекал голос целиком. Речь — то, что заметно громче текущего шумового фона. */
const SILENCE_MIN = 45;
const SILENCE_MAX = 180;
const HANGOVER_MS = 300;

export async function startMeshVoice(params: MeshParams, onRemoteAudio?: () => void): Promise<MeshVoiceHandle> {
  const key = fromB64(params.key);
  // Все режимы готовы заранее: кодек меняется прямо во время разговора, а в пакете указано, чем он сжат.
  const RATES: CallRate[] = [12000, 6000, 3200, 1300];
  const start: CallRate = RATES.includes(params.bitrate as CallRate) ? (params.bitrate as CallRate) : 1300;
  const make = () => Promise.all(RATES.map(async (r) => [r, await createMeshCodec(r)] as const));
  const [encList, decList] = [await make(), await make()];
  const encoders = Object.fromEntries(encList) as Record<CallRate, MeshCodec>;
  const decoders = Object.fromEntries(decList) as Record<CallRate, MeshCodec>;
  const chooseMode = createCallMode(start);
  let bitrate = start;
  let enc = encoders[bitrate];
  // Opus 12 — 80 мс в пакете (120 байт), Opus 6 — 160 мс; Codec2 3200 — 320 мс, 1300 — до 600 мс.
  const batchOf = (br: CallRate) => (br === 12000 ? 2 : br === 6000 ? 4 : br === 3200 ? 16 : params.channel === 'l-kmesh' ? 15 : 12);
  const io = createMeshAudioIO();

  // --- голос из микрофона -> Codec2 -> конверт -> модуль ---
  let acc = new Int16Array(0);
  let frameIdx = 0;
  let hang = 0;
  let pending: Uint8Array[] = [];
  let pendingIdx = 0;
  let floor = SILENCE_MAX / 3;
  const level = createVoiceLeveler();
  // Диагностика раз в 5 с (только счётчики и уровни, без звука).
  const stat = { chunks: 0, voiced: 0, peak: 0, tx: 0, rx: 0, encMs: 0, decMs: 0 };
  const statTimer = setInterval(() => {
    console.log('[meshVoice]', JSON.stringify({ ...stat, floor: Math.round(floor) }));
    stat.chunks = 0; stat.voiced = 0; stat.peak = 0; stat.tx = 0; stat.rx = 0; stat.encMs = 0; stat.decMs = 0;
  }, 5000);
  const flush = () => {
    if (!pending.length) return;
    stat.tx += 1;
    const payload = packAudio(bitrate, pendingIdx, pending);
    pending = [];
    // Радио выбирает сеть: быстрый канал, пока он есть, иначе LoRa.
    sendKmeshDataPayload(sealCallAudio(key, params.keyId, payload), true);
  };
  let modeSentAt = 0;
  const sendMode = () => {
    modeSentAt = Date.now();
    sendKmeshDataPayload(sealCallAudio(key, params.keyId, packAudio(bitrate, frameIdx++, [])), true);
  };
  const modeTimer = setInterval(() => {
    const next = chooseMode();
    if (next === bitrate) return;
    flush();
    bitrate = next;
    enc = encoders[bitrate];
    console.log('[meshVoice] mode', bitrate);
    sendMode();
  }, 3000);
  await io.start((chunk) => {
    const merged = new Int16Array(acc.length + chunk.length);
    merged.set(acc, 0);
    merged.set(chunk, acc.length);
    let off = 0;
    while (merged.length - off >= enc.samplesPerFrame) {
      const pcm = merged.slice(off, off + enc.samplesPerFrame);
      off += pcm.length;
      let sum = 0;
      for (let i = 0; i < pcm.length; i += 1) sum += pcm[i] * pcm[i];
      const idx = frameIdx++;
      const rms = Math.sqrt(sum / pcm.length);
      // Фон: быстро опускается к тихим участкам, медленно поднимается.
      floor = rms < floor ? floor * 0.8 + rms * 0.2 : Math.min(SILENCE_MAX, floor * 1.003 + 0.02);
      const threshold = Math.max(SILENCE_MIN, Math.min(SILENCE_MAX, floor * 2.5));
      stat.chunks += 1;
      stat.peak = Math.max(stat.peak, Math.round(rms));
      if (rms >= threshold) {
        hang = HANGOVER_MS;
        stat.voiced += 1;
      } else hang -= pcm.length / 16;
      level(pcm);
      if (hang <= 0) { flush(); continue; } // тишина: в эфир кадры не отправляем
      if (!pending.length) pendingIdx = idx;
      const t0 = Date.now();
      pending.push(enc.encode(pcm));
      stat.encMs += Date.now() - t0;
      if (pending.length >= batchOf(bitrate)) flush();
    }
    acc = merged.slice(off);
  });

  // --- голос комнаты: модуль -> конверт -> Codec2 -> динамик ---
  const frameSec = (br: CallRate) => decoders[br].samplesPerFrame / MESH_RATE;
  const playout = createPlayout(frameSec(start));
  let remoteRate = start;
  let remoteIdx = -1;
  const un = onKmeshDataPayload((env) => {
    const plain = openCallAudio(key, env);
    if (!plain) return;
    const pkt = unpackAudio(plain, (br) => decoders[br as CallRate]?.bytesPerFrame ?? 0);
    if (!pkt || !pkt.frames.length) return;
    const br = pkt.bitrate as CallRate;
    const newest = pkt.frameIdx > remoteIdx || pkt.frameIdx + 1500 < remoteIdx;
    if (br !== remoteRate) {
      if (!newest) return; // опоздавший пакет прежнего режима
      remoteRate = br;
      playout.setFrameSec(frameSec(br));
    }
    if (newest) remoteIdx = pkt.frameIdx;
    // Мост отвечает не тем режимом — наше сообщение о смене потерялось.
    if (br !== bitrate && Date.now() - modeSentAt > 4000) sendMode();
    stat.rx += 1;
    onRemoteAudio?.();
    const at = playout.place(pkt.frameIdx, pkt.frames.length, io.now());
    if (at === null) return;
    const t0 = Date.now();
    const decoded = pkt.frames.map((bits) => decoders[br].decode(bits));
    stat.decMs += Date.now() - t0;
    // Один буфер воспроизведения на пакет, а не на каждый кадр 40 мс.
    const pcm = new Int16Array(decoded.reduce((n, d) => n + d.length, 0));
    decoded.reduce((off, d) => { pcm.set(d, off); return off + d.length; }, 0);
    io.play(pcm, at);
  });

  return {
    setMuted: (m) => io.setMuted(m),
    stop: () => {
      clearInterval(statTimer);
      clearInterval(modeTimer);
      un();
      flush();
      io.stop();
      [...encList, ...decList].forEach(([, c]) => c.destroy());
    },
  };
}
