/**
 * Голосовые сообщения для kMesh, до 60 секунд, кодек по пути связи: Opus 12 (минута ≈ 90 КБ), Codec2 3200 (≈ 24 КБ) или 1300 (≈ 10 КБ).
 * Звук лежит прямо в сообщении (file.data), без загрузки на узлы хранения.
 */
import { createMeshCodec, MESH_RATE, type MeshCodec } from '../call/meshCodecs';
import { createVoiceLeveler } from '../call/voiceDsp';
import { voiceBitrate } from '../call/meshCodec';
import { createMeshAudioIO } from '../call/meshAudioIO';
import type { PickedFile } from '../components/file';
import { fromB64u } from '../crypto/core';

export const MESH_VOICE_SECONDS = 60;
export const MESH_VOICE_MIME = 'audio/codec2';

/**
 * Бюджет сегментов KS для прямой (peer) доставки: поле total — u8 (потолок 255, см. meshHttp),
 * для peer-пути держим запас — не больше 240 сегментов (240 × 192 = 46 080 байт deflate-конверта).
 *
 * Математика по константам кодеков (кадр 40 мс, CBR):
 *   Opus 12000: 60 Б/кадр → 1500 Б/с; 60 с = 90 000 Б → base64url 120 000 симв. →
 *     deflate строки ≈ raw-байты (алфавит 64 символа ≈ 6 бит/символ) ≈ 90 КБ → ~471 сегмент > 255: ПЕРЕПОЛНЕНИЕ.
 *   Opus 6000: 30 Б/кадр → 750 Б/с; 60 с = 45 000 Б → base64url 60 000 симв. →
 *     deflate ≈ 45 КБ → ~236 сегментов ≤ 240: влезает с запасом ~4 сегмента.
 *   Opus 12000 peer-безопасен только до ~30 с (те же ~45 КБ).
 * Шлюз (mesh-part) оба режима тянет: 160 частей × 900 Б = 144 КБ deflate (Opus12/60с ≈ 100 частей).
 *
 * Рекордер выбирает кодек в начале записи (meshCodec.voiceBitrate): шлюз виден только по ESP-NOW
 * (gwIface 0 без LoRa или 254 — модуль сам шлюз) → Opus12; шлюза нет/неизвестно (255/null) или есть
 * LoRa → Opus6 — он и укладывается в peer-бюджет на полной минуте. Итоговый страж на прямой
 * доставке — meshPeer (оценка до отправки + проверка по факту упаковки): >240 сегментов без
 * доступного шлюза означает честную ошибку пузыря, а не молчаливую порчу кадра.
 */
export const MESH_VOICE_PEER_MAX_SEGMENTS = 240;
export const MESH_VOICE_SEGMENT_BYTES = 192;
/** Кадровый размер кодека, Б/с: Opus12 — 60 Б/40мс, Opus6 — 30 Б/40мс. */
export const MESH_VOICE_BYTES_PER_SECOND: Record<number, number> = { 12000: 1500, 6000: 750 };

/**
 * Оценка числа сегментов peer-кадра голосового по длине base64url-данных:
 * raw ≈ 3/4 длины строки, deflate ≈ raw, плюс запас 512 Б на JSON-метку/заголовки/GCM-тэг.
 * Точная проверка — по факту упаковки в meshPeer; оценка нужна, чтобы не собирать кадр зря.
 */
export function meshVoicePeerSegments(dataChars: number): number {
  return Math.ceil((Math.ceil((dataChars * 3) / 4) + 512) / MESH_VOICE_SEGMENT_BYTES);
}
export const meshVoicePeerFits = (dataChars: number): boolean =>
  meshVoicePeerSegments(dataChars) <= MESH_VOICE_PEER_MAX_SEGMENTS;
/** Метка в очереди kMesh («\u0001c2v1:» — 700C, «\u0001c2v2:» — 1300, «\u0001c2v3:» — 3200, «\u0001c2v4:» — Opus 12): Hub делает из строки голосовое. */
export const MESH_VOICE_MARK = '\u0001c2v';

/** Режим кодека записан в имени вложения; без пометки — старые записи 700C. */
const voiceRate = (name?: string): 700 | 1300 | 3200 | 6000 | 12000 =>
  /-12000\.c2$/.test(name ?? '') ? 12000 : /-6000\.c2$/.test(name ?? '') ? 6000 : /-3200\.c2$/.test(name ?? '') ? 3200 : /-1300\.c2$/.test(name ?? '') ? 1300 : 700;
const MARK_OF = { 700: 1, 1300: 2, 3200: 3, 12000: 4, 6000: 5 } as const;
const NAME_OF: Record<string, string> = { '1': 'voice-kmesh.c2', '2': 'voice-kmesh-1300.c2', '3': 'voice-kmesh-3200.c2', '4': 'voice-kmesh-12000.c2', '5': 'voice-kmesh-6000.c2' };

export const meshVoiceText = (data: string, seconds: number, name?: string): string =>
  `${MESH_VOICE_MARK}${MARK_OF[voiceRate(name)]}:${seconds}:${data}`;

/** Строка очереди kMesh → части голосового сообщения. null — это обычный текст. */
export function parseMeshVoiceText(text: string): { name: string; seconds: number; data: string } | null {
  const m = /^\u0001c2v([12345]):(\d{1,2}):([A-Za-z0-9_-]+)$/.exec(text);
  return m ? { name: NAME_OF[m[1]!]!, seconds: Number(m[2]) || 1, data: m[3]! } : null;
}

/** RMS-пики каждые ~100 мс (1600 отсчётов @16 кГц), после левеллера; в конце записи ужимаются до ≤80 значений. */
const PEAK_BUCKET = 1600;
const PEAKS_MAX = 80;

function finalizePeaks(raw: number[]): number[] | undefined {
  if (!raw.length) return undefined;
  const max = Math.max(...raw);
  const scaled = max >= 0.01 ? raw.map((v) => Math.min(1, v / max) * 0.95) : raw;
  if (scaled.length <= PEAKS_MAX) return scaled.map((v) => Math.round(v * 100) / 100);
  const out: number[] = [];
  for (let i = 0; i < PEAKS_MAX; i += 1) {
    const from = Math.floor((i * scaled.length) / PEAKS_MAX);
    const to = Math.max(from + 1, Math.floor(((i + 1) * scaled.length) / PEAKS_MAX));
    let sum = 0;
    for (let j = from; j < to; j += 1) sum += scaled[j]!;
    out.push(Math.round((sum / (to - from)) * 100) / 100);
  }
  return out;
}

/** Движок записи с тем же интерфейсом, что у обычного: звук с микрофона сразу кодируется. */
export function meshVoiceEngine(onInterrupted?: () => void): { start(): Promise<void>; stop(cancel: boolean): Promise<PickedFile | null> } {
  const io = createMeshAudioIO();
  const frames: Uint8Array[] = [];
  const peaksRaw: number[] = [];
  let bucketSq = 0;
  let bucketN = 0;
  let codec: MeshCodec | null = null;
  let tail = new Int16Array(0);
  let samples = 0;
  const level = createVoiceLeveler();
  const rate = voiceBitrate();
  return {
    async start() {
      codec = await createMeshCodec(rate);
      await io.start((chunk) => {
        const c = codec;
        if (!c || samples >= MESH_VOICE_SECONDS * MESH_RATE) return;
        const merged = new Int16Array(tail.length + chunk.length);
        merged.set(tail, 0);
        merged.set(chunk, tail.length);
        let off = 0;
        while (merged.length - off >= c.samplesPerFrame && samples < MESH_VOICE_SECONDS * MESH_RATE) {
          const frame = merged.slice(off, off + c.samplesPerFrame);
          level(frame);
          for (let i = 0; i < frame.length; i += 1) bucketSq += frame[i]! * frame[i]!;
          bucketN += frame.length;
          if (bucketN >= PEAK_BUCKET) {
            peaksRaw.push(Math.sqrt(bucketSq / bucketN) / 32768);
            bucketSq = 0;
            bucketN = 0;
          }
          frames.push(c.encode(frame));
          off += c.samplesPerFrame;
          samples += c.samplesPerFrame;
        }
        tail = merged.slice(off);
      }, onInterrupted);
    },
    async stop(cancel) {
      io.stop();
      codec?.destroy();
      codec = null;
      if (cancel || !frames.length) return null;
      const bytes = new Uint8Array(frames.reduce((n, f) => n + f.length, 0));
      frames.reduce((off, f) => {
        bytes.set(f, off);
        return off + f.length;
      }, 0);
      if (bucketN > 0) peaksRaw.push(Math.sqrt(bucketSq / bucketN) / 32768);
      const peaks = finalizePeaks(peaksRaw);
      return {
        name: `voice-${Date.now()}-${rate}.c2`,
        mime: MESH_VOICE_MIME,
        bytes,
        duration: Math.max(1, Math.round(samples / MESH_RATE)),
        ...(peaks?.length ? { peaks } : {}),
      };
    },
  };
}

/** Голос kMesh → WAV 16 кГц: такой файл играет любой плеер. */
export async function meshVoiceToWav(data: string, name?: string): Promise<Uint8Array> {
  const bits = fromB64u(data);
  const codec = await createMeshCodec(voiceRate(name));
  try {
    const count = Math.floor(bits.length / codec.bytesPerFrame);
    const pcm = new Int16Array(count * codec.samplesPerFrame);
    for (let i = 0; i < count; i += 1) {
      pcm.set(
        codec.decode(bits.slice(i * codec.bytesPerFrame, (i + 1) * codec.bytesPerFrame)),
        i * codec.samplesPerFrame,
      );
    }
    const wav = new Uint8Array(44 + pcm.length * 2);
    const view = new DataView(wav.buffer);
    const tag = (at: number, text: string) => {
      for (let i = 0; i < text.length; i += 1) wav[at + i] = text.charCodeAt(i);
    };
    tag(0, 'RIFF');
    view.setUint32(4, 36 + pcm.length * 2, true);
    tag(8, 'WAVEfmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, MESH_RATE, true);
    view.setUint32(28, MESH_RATE * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    tag(36, 'data');
    view.setUint32(40, pcm.length * 2, true);
    for (let i = 0; i < pcm.length; i += 1) view.setInt16(44 + i * 2, pcm[i], true);
    return wav;
  } finally {
    codec.destroy();
  }
}
