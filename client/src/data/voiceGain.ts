/**
 * Усиление громкости голосовых: чистая математика над 16-битным PCM WAV.
 *
 * Зачем отдельный модуль: WAV-байты есть только у kMesh-голосовых (Codec2 → WAV
 * в meshVoiceToWav), сжатые голосовые с интернета (AAC/m4a, Opus/ogg, mp3)
 * декодировать без нового декодера нельзя. Усиливаем то, что действительно
 * можем: PCM. Никакого setVolume(1.0) под видом «громче в 2 раза».
 *
 * Клиппинг мягкий: до колена 0.8 полной шкалы — чистый линейный gain, выше —
 * tanh-насыщение (непрерывно по значению и производной), пик не выходит за int16.
 */
export const VOICE_GAIN = 2;
export const VOICE_GAIN_MESH = 2.5;

/** Доля полной шкалы, до которой усиление линейно (без окраски). */
const SOFT_KNEE = 0.8;

interface WavPcm {
  dataAt: number;
  dataLen: number;
  format: number;
  bits: number;
}

/** Разбор RIFF: смещение/длина data-чанка и формат (PCM=1, биты). null — не WAV. */
function wavPcm(wav: Uint8Array): WavPcm | null {
  if (wav.length < 44) return null;
  const tag = (at: number) => String.fromCharCode(wav[at]!, wav[at + 1]!, wav[at + 2]!, wav[at + 3]!);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  let format = 0;
  let bits = 0;
  let dataAt = -1;
  let dataLen = 0;
  let at = 12;
  while (at + 8 <= wav.length) {
    const id = tag(at);
    const size = view.getUint32(at + 4, true);
    const body = at + 8;
    if (id === 'fmt ' && body + 16 <= wav.length) {
      format = view.getUint16(body, true);
      bits = view.getUint16(body + 14, true);
    } else if (id === 'data') {
      dataAt = body;
      dataLen = Math.min(size, wav.length - body);
      break;
    }
    at = body + size + (size & 1);
  }
  if (dataAt < 0) return null;
  return { dataAt, dataLen, format, bits };
}

/** Пик |отсчёта| в 16-битном PCM WAV (0…32768); не WAV/PCM — 0. Для проверок и отладки. */
export function wavPeak16(wav: Uint8Array): number {
  const pcm = wavPcm(wav);
  if (!pcm || pcm.format !== 1 || pcm.bits !== 16) return 0;
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  let peak = 0;
  for (let i = pcm.dataAt; i + 1 < pcm.dataAt + pcm.dataLen; i += 2) {
    const v = Math.abs(view.getInt16(i, true));
    if (v > peak) peak = v;
  }
  return peak;
}

/**
 * Усилить 16-битный PCM WAV в gain раз с мягким клиппингом.
 * Возвращает исходный массив, если это не WAV/PCM16 или gain ≤ 1:
 * вызывающий код отличает «нечего усиливать» по ссылке (out === wav).
 */
export function amplifyPcm16(wav: Uint8Array, gain: number): Uint8Array {
  if (!(gain > 1)) return wav;
  const pcm = wavPcm(wav);
  if (!pcm || pcm.format !== 1 || pcm.bits !== 16 || pcm.dataLen < 2) return wav;
  const out = wav.slice();
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  const end = pcm.dataAt + pcm.dataLen;
  for (let i = pcm.dataAt; i + 1 < end; i += 2) {
    // Нормируем к ±1 полной шкалы, усиливаем, мягко ограничиваем, возвращаем в int16.
    const x = (view.getInt16(i, true) * gain) / 32768;
    const a = Math.abs(x);
    const y = a <= SOFT_KNEE ? x : Math.sign(x) * (SOFT_KNEE + (1 - SOFT_KNEE) * Math.tanh((a - SOFT_KNEE) / (1 - SOFT_KNEE)));
    const s = Math.round(y * 32767);
    view.setInt16(i, s > 32767 ? 32767 : s < -32768 ? -32768 : s, true);
  }
  return out;
}
