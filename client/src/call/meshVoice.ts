/**
 * Голос звонка через E-kMesh (Codec2 3200 бит/с поверх ESP-NOW).
 * Ключ звонка выдаёт Hub (POST /v1/calls/:id/mesh/join); голос шифруется AES-128-GCM и едет как
 * универсальный DATA_PAYLOAD kMesh v2 — прошивка модулей и шлюза о звонках ничего не знает.
 * На сервере kMesh audio gateway перекодирует Codec2 <-> Opus, поэтому участники из интернета и из mesh слышат друг друга.
 */
import { fromB64 } from '../crypto/core';
import { onKmeshDataPayload } from '../kmesh/v1/events';
import { sendKmeshDataPayload } from '../kmesh/v1/runtime';
import { createCodec2, type Codec2Instance } from './codec2';
import { createMeshAudioIO } from './meshAudioIO';
import { openCallAudio, packAudio, sealCallAudio, unpackAudio } from './meshWire';

export type MeshParams = {
  callId: string;
  key: string; // base64, 16 байт
  keyId: number;
  bitrate: 3200 | 1200 | 700;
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
/** Целевая громкость речи перед кодированием (Codec2 плохо разбирает тихий сигнал) и предел усиления. */
const TARGET_RMS = 1600;
const MAX_GAIN = 8;
const HANGOVER_MS = 300;

export async function startMeshVoice(params: MeshParams, onRemoteAudio?: () => void): Promise<MeshVoiceHandle> {
  const key = fromB64(params.key);
  const [enc, dec] = await Promise.all([createCodec2(params.bitrate), createCodec2(params.bitrate)]);
  const io = createMeshAudioIO();
  const spf = enc.samplesPerFrame;

  // --- голос из микрофона -> Codec2 -> конверт -> модуль ---
  let acc = new Int16Array(0);
  let frameIdx = 0;
  let hang = 0;
  let pending: Uint8Array[] = [];
  let pendingIdx = 0;
  let floor = SILENCE_MAX / 3;
  let gain = 1;
  // Диагностика раз в 5 с (только счётчики и уровни, без звука).
  const stat = { chunks: 0, voiced: 0, peak: 0, tx: 0, rx: 0, encMs: 0, decMs: 0 };
  const statTimer = setInterval(() => {
    console.log('[meshVoice]', JSON.stringify({ ...stat, floor: Math.round(floor), gain: Math.round(gain * 10) / 10 }));
    stat.chunks = 0; stat.voiced = 0; stat.peak = 0; stat.tx = 0; stat.rx = 0; stat.encMs = 0; stat.decMs = 0;
  }, 5000);
  const flush = () => {
    if (!pending.length) return;
    stat.tx += 1;
    const payload = packAudio(params.bitrate, pendingIdx, pending);
    pending = [];
    // Радио выбирает сеть: быстрый канал, пока он есть, иначе LoRa.
    sendKmeshDataPayload(sealCallAudio(key, params.keyId, payload), true);
  };
  await io.start((chunk) => {
    const merged = new Int16Array(acc.length + chunk.length);
    merged.set(acc, 0);
    merged.set(chunk, acc.length);
    let off = 0;
    while (merged.length - off >= spf) {
      const pcm = merged.slice(off, off + spf);
      off += spf;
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
        const want = Math.max(1, Math.min(MAX_GAIN, TARGET_RMS / rms));
        gain = gain * 0.85 + want * 0.15;
      } else hang -= params.frameMs;
      if (gain > 1.05) {
        for (let i = 0; i < pcm.length; i += 1) pcm[i] = Math.max(-32768, Math.min(32767, Math.round(pcm[i] * gain)));
      }
      if (hang <= 0) { flush(); continue; } // тишина: в эфир кадры не отправляем
      if (!pending.length) pendingIdx = idx;
      const t0 = Date.now();
      pending.push(enc.encode(pcm));
      stat.encMs += Date.now() - t0;
      if (pending.length >= params.batch) flush();
    }
    acc = merged.slice(off);
  });

  // --- голос комнаты: модуль -> конверт -> Codec2 -> динамик ---
  let lastEnd = -1;
  const un = onKmeshDataPayload((env) => {
    const plain = openCallAudio(key, env);
    if (!plain) return;
    const pkt = unpackAudio(plain, (br) => (br === params.bitrate ? dec.bytesPerFrame : 0));
    if (!pkt) return;
    stat.rx += 1;
    onRemoteAudio?.();
    const gapFrames = lastEnd >= 0 ? Math.max(0, pkt.frameIdx - lastEnd) : 0;
    const t0 = Date.now();
    const decoded = pkt.frames.map((bits) => dec.decode(bits));
    stat.decMs += Date.now() - t0;
    // Один буфер воспроизведения на пакет, а не на каждый кадр 40 мс.
    const pcm = new Int16Array(decoded.reduce((n, d) => n + d.length, 0));
    decoded.reduce((off, d) => { pcm.set(d, off); return off + d.length; }, 0);
    io.play(pcm, gapFrames * params.frameMs);
    lastEnd = pkt.frameIdx + pkt.frames.length;
  });

  return {
    setMuted: (m) => io.setMuted(m),
    stop: () => {
      clearInterval(statTimer);
      un();
      flush();
      io.stop();
      enc.destroy();
      dec.destroy();
    },
  };
}

export type { Codec2Instance };
