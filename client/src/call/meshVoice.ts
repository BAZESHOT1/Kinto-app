/**
 * Голос звонка через kMesh (Opus 6 по ESP-NOW, Codec2 3200 с LoRa на пути, Codec2 1400 при перегрузе; режим меняется на ходу).
 * Ключ звонка выдаёт Hub (POST /v1/calls/:id/mesh/join); голос шифруется AES-128-GCM и едет как
 * универсальный DATA_PAYLOAD kMesh v2 — прошивка модулей и шлюза о звонках ничего не знает.
 * На сервере kMesh audio gateway перекодирует Codec2 <-> Opus, поэтому участники из интернета и из mesh слышат друг друга.
 */
import { fromB64 } from '../crypto/core';
import { onKmeshDataPayload } from '../kmesh/v1/events';
import { sendKmeshDataPayload } from '../kmesh/v1/runtime';
import { getAudioPrefs } from './audioPrefs';
import { beginMeshCall, createMeshQualityMeter, endMeshCall, reportMeshQuality } from './callQuality';
import { createVoiceChain, useNoiseControl } from './noiseControl';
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
  const RATES: CallRate[] = [6000, 3200, 1400];
  const start: CallRate = RATES.includes(params.bitrate as CallRate) ? (params.bitrate as CallRate) : 3200;
  const make = () => Promise.all(RATES.map(async (r) => [r, await createMeshCodec(r)] as const));
  const [encList, decList] = [await make(), await make()];
  const encoders = Object.fromEntries(encList) as Record<CallRate, MeshCodec>;
  const decoders = Object.fromEntries(decList) as Record<CallRate, MeshCodec>;
  const chooseMode = createCallMode(start);
  let bitrate = start;
  let enc = encoders[bitrate];
  // Opus 6 — 160 мс в пакете (120 байт); Codec2 3200 — 320 мс; 1400 — 600 мс (105 байт).
  const batchOf = (br: CallRate) => (br === 6000 ? 4 : br === 3200 ? 16 : 15);
  const io = createMeshAudioIO();

  // --- голос из микрофона -> Codec2 -> конверт -> модуль ---
  let acc = new Int16Array(0);
  let frameIdx = 0;
  let hang = 0;
  let pending: Uint8Array[] = [];
  let pendingIdx = 0;
  let floor = SILENCE_MAX / 3;
  const level = createVoiceLeveler();
  // Обработка до кодека: на kMesh нет WebRTC-цепочки, гоняем кадры через полную цепочку
  // (ФВЧ → шумодав → гейт → компрессор → де-эссер → лимитер → AGC, см. noiseControl.ts).
  const gate = createVoiceChain(() => getAudioPrefs().noiseMode, MESH_RATE, {
    compression: getAudioPrefs().autoCompression,
    // Один AGC на звонок: если системный автоусилитель включён, наш не дублирует его.
    agc: !getAudioPrefs().autoGainControl,
  });
  const meter = createMeshQualityMeter();
  let noiseAt = 0;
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
    const next = chooseMode(playout.cushion);
    playout.relax();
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
      // Цепочка до кодека: «Шум» давит фон, «Голос» срезает гул и выравнивает уровень, «Выкл» пропускает как есть.
      // Переключатель автокомпрессии читаем на ходу: настройки звонка применяются без перезапуска.
      gate.setOptions({ compression: getAudioPrefs().autoCompression, agc: !getAudioPrefs().autoGainControl });
      gate.process(pcm);
      const nowMs = Date.now();
      if (nowMs - noiseAt >= 1000) {
        noiseAt = nowMs;
        useNoiseControl.getState().setAmbient(Math.round(gate.ambient), gate.active, 'mesh');
      }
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
  // Индикатор звонка сразу честно помечает mesh-канал и его потолок качества.
  beginMeshCall({ channel: params.channel, bitrate: start });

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
    const nowAt = io.now();
    stat.rx += 1;
    onRemoteAudio?.();
    // Потери по разрывам номеров кадров и джиттер по времени прихода (ACK на голос не летит).
    const sample = meter.push({ frameIdx: pkt.frameIdx, frames: pkt.frames.length, at: nowAt, frameSec: frameSec(br), cushion: playout.cushion, bitrate: br });
    if (sample) reportMeshQuality(sample, params.channel);
    const at = playout.place(pkt.frameIdx, pkt.frames.length, nowAt);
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
      endMeshCall();
      useNoiseControl.getState().reset();
      [...encList, ...decList].forEach(([, c]) => c.destroy());
    },
  };
}
