/**
 * Голосовые сообщения для kMesh, до 60 секунд, кодек по текущему пути до шлюза:
 *  - чистый ESP-NOW (без прыжков LoRa) — Opus 6 (16 кГц, кадр 40 мс, 30 байт = 750 Б/с): лучшее качество
 *    там, где эфир широкий; минута ≈ 45 КБ;
 *  - путь с LoRa (или пока путь неизвестен) — Codec2 1300 (8 кГц, кадр 40 мс, 7 байт = 175 Б/с):
 *    минута ≈ 10,5 КБ вместо ≈ 90 КБ у Opus 12. Opus 12 остаётся звонкам.
 * Звук лежит прямо в сообщении (file.data), без загрузки на узлы хранения.
 */
import { createMeshCodec, MESH_RATE, type MeshCodec } from '../call/meshCodecs';
import { createVoiceLeveler } from '../call/voiceDsp';
import { getMeshLinkState } from '../call/meshLinkState';
import { createMeshAudioIO } from '../call/meshAudioIO';
import type { PickedFile } from '../components/file';
import { fromB64u, toB64u } from '../crypto/core';
import { syncKv } from '../storage/kv';

export const MESH_VOICE_SECONDS = 60;
/** По LoRa-пути запись короче: минута речи там занимает минуты эфира. */
export const MESH_VOICE_LORA_SECONDS = 30;
export const MESH_VOICE_MIME = 'audio/codec2';

/**
 * Бюджет сегментов KS для прямой (peer) доставки: поле total — u8 (потолок 255, см. meshHttp),
 * для peer-пути держим запас — не больше 240 сегментов (240 × 192 = 46 080 байт deflate-конверта).
 *
 * Математика Codec2 1300 (кадр 40 мс, 7 байт):
 *   175 Б/с; 60 с = 10 500 Б → base64url 14 000 симв. →
 *   deflate строки ≈ raw-байты (алфавит 64 символа ≈ 6 бит/символ) ≈ 10,5 КБ → ~58 сегментов ≤ 240.
 * Opus 6 (кадр 40 мс, 30 байт): 750 Б/с; 60 с = 45 000 Б → base64url 60 000 симв. → deflate ≈ 45 КБ
 *   → ~237 сегментов: оценка проходит впритык, но peer-кадр дублирует data в file и files,
 *   поэтому точная проверка по факту упаковки честно откажет — длинное Opus-голосовое идёт шлюзом.
 * Шлюз (mesh-part) тянет оба: 160 частей × 3600 Б = 576 КБ deflate (Codec2 60 с ≈ 4 части, Opus 6 60 с ≈ 17).
 * Старые записи Opus 6/12 и Codec2 3200 по-прежнему декодируются по имени файла: кодек новой записи
 * выбирается по пути, а не фиксирован.
 *
 * Итоговый страж на прямой доставке — meshPeer (оценка до отправки + проверка по факту упаковки):
 * >240 сегментов без доступного шлюза означает честную ошибку пузыря, а не молчаливую порчу кадра.
 */
export const MESH_VOICE_PEER_MAX_SEGMENTS = 240;
export const MESH_VOICE_SEGMENT_BYTES = 192;
/** Кадровый размер кодека, Б/с (кадр 40 мс): Codec2 1300/1400 — 7 Б, 3200 — 16 Б, 700C — 4 Б; Opus12/6 — 60/30 Б. */
export const MESH_VOICE_BYTES_PER_SECOND: Record<number, number> = { 1300: 175, 1400: 175, 3200: 400, 700: 100, 12000: 1500, 6000: 750 };

export type MeshVoicePath = 'espnow' | 'lora' | 'unknown';

/**
 * Транспорт текущего маршрута до шлюза — тот же разбор gi/lp из служебного INFO модуля,
 * что у выбора канала звонка (meshLinkState): 0 без LoRa или 254 (модуль сам шлюз) — ESP-NOW;
 * первый хоп LoRa (1) или LoRa где-то на пути (lp) — LoRa. Нет свежих данных — unknown.
 */
export function meshVoicePath(): MeshVoicePath {
  const s = getMeshLinkState();
  if (!s) return 'unknown';
  if ((s.gwIface === 0 && !s.loraPath) || s.gwIface === 254) return 'espnow';
  if (s.gwIface === 1 || s.loraPath) return 'lora';
  return 'unknown';
}

/** Предел записи mesh-голосового: по LoRa-пути 30 с, по ESP-NOW 60 с. */
export function meshVoiceMaxSeconds(max = MESH_VOICE_SECONDS): number {
  return meshVoicePath() === 'lora' ? Math.min(max, MESH_VOICE_LORA_SECONDS) : max;
}

/**
 * Кодек записи по текущему пути: Opus 6 на чистом ESP-NOW, Codec2 1300 при LoRa-прыжке.
 * Пока путь неизвестен (нет свежего INFO модуля), берём Codec2 1300: он безопасен для любого
 * пути, включая LoRa, а Opus 6 в узком эфире занял бы в 4 раза больше времени.
 */
export function meshVoiceRate(): 6000 | 1300 {
  return meshVoicePath() === 'espnow' ? 6000 : 1300;
}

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
/** Метка в очереди kMesh («\u0001c2v1:» — 700C, «\u0001c2v2:» — 1300, «\u0001c2v3:» — 3200, «\u0001c2v4:» — Opus 12, «\u0001c2v5:» — Opus 6): Hub делает из строки голосовое. */
export const MESH_VOICE_MARK = '\u0001c2v';

/** Режим кодека записан в имени вложения; без пометки — старые записи 700C. */
const voiceRate = (name?: string): 700 | 1300 | 3200 | 6000 | 12000 =>
  /-12000\.c2$/.test(name ?? '') ? 12000 : /-6000\.c2$/.test(name ?? '') ? 6000 : /-3200\.c2$/.test(name ?? '') ? 3200 : /-1300\.c2$/.test(name ?? '') ? 1300 : 700;
const MARK_OF = { 700: 1, 1300: 2, 3200: 3, 12000: 4, 6000: 5 } as const;
const NAME_OF: Record<string, string> = { '1': 'voice-kmesh.c2', '2': 'voice-kmesh-1300.c2', '3': 'voice-kmesh-3200.c2', '4': 'voice-kmesh-12000.c2', '5': 'voice-kmesh-6000.c2' };

export const meshVoiceText = (data: string, seconds: number, name?: string): string =>
  `${MESH_VOICE_MARK}${MARK_OF[voiceRate(name)]}:${Math.max(1, Math.min(MESH_VOICE_SECONDS, Math.round(seconds) || 1))}:${data}`;

/** Строка очереди kMesh → части голосового сообщения. null — это обычный текст. */
export function parseMeshVoiceText(text: string): { name: string; seconds: number; data: string } | null {
  const m = /^\u0001c2v([12345]):(\d{1,2}):([A-Za-z0-9_-]+)$/.exec((text ?? '').trim());
  if (!m) return null;
  const seconds = Math.max(1, Math.min(MESH_VOICE_SECONDS, Number(m[2]) || 1));
  return { name: NAME_OF[m[1]!]!, seconds, data: m[3]! };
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
export function meshVoiceEngine(
  onInterrupted?: () => void,
  maxSeconds = MESH_VOICE_SECONDS,
  /** Живой PCM 16 кГц (после левеллера) для расшифровки во время записи; ничего не хранит. */
  onPcm?: (pcm: Int16Array) => void,
): { start(): Promise<void>; stop(cancel: boolean): Promise<PickedFile | null> } {
  const io = createMeshAudioIO();
  const frames: Uint8Array[] = [];
  const peaksRaw: number[] = [];
  let bucketSq = 0;
  let bucketN = 0;
  let codec: MeshCodec | null = null;
  let tail = new Int16Array(0);
  let samples = 0;
  const level = createVoiceLeveler();
  // Кодек фиксируется в начале записи: путь до шлюза за минуту может смениться, но кадры уже записаны им.
  const rate = meshVoiceRate();
  return {
    async start() {
      codec = await createMeshCodec(rate);
      await io.start((chunk) => {
        const c = codec;
        if (!c || samples >= maxSeconds * MESH_RATE) return;
        const merged = new Int16Array(tail.length + chunk.length);
        merged.set(tail, 0);
        merged.set(chunk, tail.length);
        let off = 0;
        while (merged.length - off >= c.samplesPerFrame && samples < maxSeconds * MESH_RATE) {
          const frame = merged.slice(off, off + c.samplesPerFrame);
          level(frame);
          onPcm?.(frame);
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

/** PCM 16 бит моно → WAV (44-байтовый заголовок + отсчёты): ест и системный распознаватель, и браузер. */
export function pcm16ToWav(pcm: Int16Array, sampleRate = MESH_RATE): Uint8Array {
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
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, 'data');
  view.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i += 1) view.setInt16(44 + i * 2, pcm[i]!, true);
  return wav;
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
    return pcm16ToWav(pcm);
  } finally {
    codec.destroy();
  }
}

/* ------------------------------------------- локальный кэш своих голосовых --- */
/**
 * Почему это здесь: после отправки голосового его байты ещё нужны самому
 * отправителю (проиграть, расшифровать), но объект на Hub уже есть. Если такой
 * объект открывать обычным путём, офлайн-устройство честно пытается дотянуть
 * его по kMesh у самого себя. Поэтому закодированные байты отправленной записи
 * остаются в kv под id объекта (или clientId, пока объекта нет), и открытие
 * своего голосового сначала смотрит сюда и никогда не идёт за ним в сеть.
 *
 * Лимит маленький (12 записей / 2 МБ): это страховка от повторной докачки,
 * а не архив. Codec2-минута ≈ 10 КБ, m4a-минута ≈ 180 КБ.
 */
export interface CachedSelfVoice {
  bytes: Uint8Array;
  mime: string;
  name: string;
  duration?: number;
}

/** Ссылка на файл/сообщение: из неё строятся ключи локального кэша. */
export type SelfVoiceRef = { id?: string; clientId?: string; file?: { id?: string } | null };

const SELF_VOICE_INDEX_KEY = 'sg:self-voice-v1:i';
const SELF_VOICE_ENTRY_PREFIX = 'sg:self-voice-v1:e:';
const SELF_VOICE_MAX_ENTRIES = 12;
const SELF_VOICE_MAX_BYTES = 2 * 1024 * 1024;
/** Одна запись тоже ограничена: часовое голосовое (десятки МБ) в kv не кладём. */
const SELF_VOICE_MAX_ENTRY_BYTES = 1024 * 1024;

interface SelfVoiceIndex {
  order: string[];
  sizes: Record<string, number>;
}

/**
 * Ключи локального кэша для сообщения, в порядке приоритета: id объекта файла,
 * затем clientId (он переживает смену id на сервере), затем id сообщения.
 */
export function selfVoiceKeys(vm: SelfVoiceRef): string[] {
  const out: string[] = [];
  const fileId = vm.file?.id;
  if (fileId && fileId !== 'inline' && fileId !== 'pending') out.push(`f:${fileId}`);
  if (vm.clientId) out.push(`m:${vm.clientId}`);
  if (vm.id) out.push(`m:${vm.id}`);
  return [...new Set(out)];
}

function readSelfVoiceIndex(): SelfVoiceIndex {
  try {
    const raw = syncKv.getJSON<SelfVoiceIndex>(SELF_VOICE_INDEX_KEY);
    if (raw && Array.isArray(raw.order) && raw.sizes && typeof raw.sizes === 'object') return raw;
  } catch {
    /* хранилище недоступно */
  }
  return { order: [], sizes: {} };
}

function writeSelfVoiceIndex(index: SelfVoiceIndex): void {
  try {
    syncKv.setJSON(SELF_VOICE_INDEX_KEY, index);
  } catch {
    /* квота/недоступно: кэш живёт до перезапуска в памяти хранилища */
  }
}

function evictSelfVoice(index: SelfVoiceIndex, key: string): void {
  try {
    syncKv.delete(SELF_VOICE_ENTRY_PREFIX + key);
  } catch {
    /* уже удалено */
  }
  delete index.sizes[key];
  index.order = index.order.filter((k) => k !== key);
}

/** Запомнить отправленную запись под ключом (f:<objectId> или m:<clientId>). */
export function rememberSelfVoice(key: string, voice: CachedSelfVoice): void {
  if (!key || !voice.bytes.length) return;
  if (voice.bytes.length > SELF_VOICE_MAX_ENTRY_BYTES) return;
  try {
    syncKv.setJSON(SELF_VOICE_ENTRY_PREFIX + key, {
      d: toB64u(voice.bytes),
      m: voice.mime,
      n: voice.name,
      ...(typeof voice.duration === 'number' ? { s: voice.duration } : {}),
    });
  } catch {
    return;
  }
  const index = readSelfVoiceIndex();
  index.order = [...index.order.filter((k) => k !== key), key];
  index.sizes[key] = voice.bytes.length;
  let total = index.order.reduce((n, k) => n + (index.sizes[k] ?? 0), 0);
  while ((index.order.length > SELF_VOICE_MAX_ENTRIES || total > SELF_VOICE_MAX_BYTES) && index.order.length > 1) {
    const oldest = index.order.find((k) => k !== key);
    if (!oldest) break;
    total -= index.sizes[oldest] ?? 0;
    evictSelfVoice(index, oldest);
  }
  writeSelfVoiceIndex(index);
}

/** Локальная копия по одному ключу; null — нет/не читается. */
export function getSelfVoice(key: string): CachedSelfVoice | null {
  if (!key) return null;
  try {
    const raw = syncKv.getJSON<{ d?: string; m?: string; n?: string; s?: number }>(SELF_VOICE_ENTRY_PREFIX + key);
    if (!raw?.d) return null;
    const bytes = fromB64u(raw.d);
    if (!bytes.length) return null;
    return {
      bytes,
      mime: raw.m || 'audio/wav',
      name: raw.n || 'voice',
      ...(typeof raw.s === 'number' ? { duration: raw.s } : {}),
    };
  } catch {
    return null;
  }
}

/** Первая локальная копия из набора ключей (см. selfVoiceKeys). */
export function getSelfVoiceFor(keys: readonly string[]): CachedSelfVoice | null {
  for (const key of keys) {
    const hit = getSelfVoice(key);
    if (hit) return hit;
  }
  return null;
}

/** Голосовое вложение (не музыка): mesh-mime, voice-имя, .c2 или аудио с длительностью. */
export function isVoiceAttachment(f: { mime?: string; name?: string; duration?: number }): boolean {
  const mime = (f.mime ?? '').toLowerCase();
  if (mime === MESH_VOICE_MIME) return true;
  if (!mime.startsWith('audio/')) return false;
  return /^voice-/i.test(f.name ?? '') || /\.c2$/i.test(f.name ?? '') || typeof f.duration === 'number';
}

/* ------------------------------- отложенное сохранение универсальной версии --- */
/**
 * Универсальная (не mesh) версия голосового сохраняется локально ТОЛЬКО при
 * интернете: офлайн её нельзя тянуть по kMesh (это та же повторная докачка).
 * Очередь в kv: objectId+key+mime; воркер в messaging.ts при transportOnline
 * скачивает объект один раз, заменяет локальную копию и удаляет запись.
 */
export interface VoiceRecacheEntry {
  objectId: string;
  key: string;
  mime: string;
  name?: string;
  at: number;
}

const VOICE_RECACHE_KEY = 'sg:voice-recache-v1';
const VOICE_RECACHE_MAX = 30;

export function listVoiceRecache(): VoiceRecacheEntry[] {
  try {
    const raw = syncKv.getJSON<VoiceRecacheEntry[]>(VOICE_RECACHE_KEY);
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (e): e is VoiceRecacheEntry =>
        Boolean(e && typeof e.objectId === 'string' && e.objectId && typeof e.key === 'string' && e.key && typeof e.mime === 'string'),
    );
  } catch {
    return [];
  }
}

function writeVoiceRecache(list: VoiceRecacheEntry[]): void {
  try {
    syncKv.setJSON(VOICE_RECACHE_KEY, list.slice(-VOICE_RECACHE_MAX));
  } catch {
    /* квота/недоступно */
  }
}

/** Поставить универсальную версию в очередь на сохранение при интернете (дедуп по objectId). */
export function queueVoiceRecache(entry: Omit<VoiceRecacheEntry, 'at'>): void {
  if (!entry.objectId || !entry.key) return;
  const list = listVoiceRecache().filter((e) => e.objectId !== entry.objectId);
  list.push({ ...entry, at: Date.now() });
  writeVoiceRecache(list);
}

export function dropVoiceRecache(objectId: string): void {
  writeVoiceRecache(listVoiceRecache().filter((e) => e.objectId !== objectId));
}
