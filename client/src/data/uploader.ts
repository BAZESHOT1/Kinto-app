/**
 * Клиентский upload-менеджер: сжатие медиа до шифрования и раскладка байтов
 * по репликам узлов с реальным прогрессом.
 *
 * Важно: сжатие выполняется ДО вызова encryptFileBytes в messaging.ts,
 * поэтому E2EE-контракт не меняется — узлы по-прежнему видят только шифротекст.
 *
 * Универсальные форматы: фото (JPEG/PNG/WebP/GIF/HEIC/HEIF/AVIF/BMP/TIFF) и
 * видео (MP4/MOV/M4V/WebM/MKV/AVI/3GP). Фото сжимаются на клиенте через
 * expo-image-manipulator (native) или canvas (web); если платформа не умеет
 * декодировать формат (HEIC на Android/web, AVIF на старом native, TIFF на web),
 * возвращается ОРИГИНАЛ с флагом needsServerProcess — его дожмёт Hub
 * (services/hub/src/mediaProcess.ts). Видео клиент не перекодирует: оно всегда
 * помечается needsServerProcess, сервер сожмёт в H.264 MP4 или оставит как есть.
 */
import { Image as RNImage, Platform } from 'react-native';
import { ApiError } from './api';
import * as api from './api';
import { beginRequest, endRequest } from './loading';
import { fromB64, sha256Of, toB64 } from '../crypto/core';

export type UploadStage = 'compress' | 'encrypt' | 'upload' | 'register';

function replicaIsHttps(url: string | undefined): boolean {
  return typeof url === 'string' && url.toLowerCase().startsWith('https://');
}

export interface CompressResult {
  bytes: Uint8Array;
  mime: string;
  width?: number;
  height?: number;
  savedBytes: number;
  savedPct: number;
  /** Клиент не смог перекодировать: Hub должен обработать объект после загрузки. */
  needsServerProcess?: boolean;
  /** MIME до конвертации (HEIC, AVIF, TIFF, видео…). */
  originalMime?: string;
  /** image | video | gif | other: от этого зависит, что делать дальше. */
  kind?: MediaKind;
}

export interface CompressOptions {
  maxDim?: number;
  quality?: number;
  avatar?: boolean;
  /** Отмена между шагами манипулятора. */
  signal?: AbortSignal;
  /** Имя файла: уточняет MIME, когда пикер отдал application/octet-stream. */
  name?: string;
}

/** Категория вложения: определяет сжатие, иконку и серверную обработку. */
export type MediaKind = 'image' | 'video' | 'gif' | 'file';

/* ------------------------------------------------- универсальные форматы -- */

const IMAGE_EXT: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', jpe: 'image/jpeg', jfif: 'image/jpeg',
  png: 'image/png', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif',
  heic: 'image/heic', heif: 'image/heif', bmp: 'image/bmp', tif: 'image/tiff',
  tiff: 'image/tiff', jxl: 'image/jxl', dng: 'image/x-adobe-dng', svg: 'image/svg+xml',
  apng: 'image/apng',
};

const VIDEO_EXT: Record<string, string> = {
  mp4: 'video/mp4', m4v: 'video/x-m4v', mov: 'video/quicktime',
  webm: 'video/webm', mkv: 'video/x-matroska', avi: 'video/x-msvideo',
  '3gp': 'video/3gpp', '3g2': 'video/3gpp2', mpg: 'video/mpeg',
  mpeg: 'video/mpeg', ts: 'video/mp2t', flv: 'video/x-flv', wmv: 'video/x-ms-wmv',
};

/** MIME по расширению имени (пикеры часто отдают application/octet-stream). */
export function mediaMimeFromName(name: string): string {
  const ext = (name.split('?')[0]?.split('.').pop() ?? '').toLowerCase();
  return IMAGE_EXT[ext] ?? VIDEO_EXT[ext] ?? '';
}

/** Нормализовать MIME: пустой/octet-stream заменяется по расширению. */
export function normalizeMediaMime(mime: string | undefined | null, name = ''): string {
  const m = (mime ?? '').split(';')[0]!.trim().toLowerCase();
  if (m && m !== 'application/octet-stream' && m !== 'binary/octet-stream') return m;
  return mediaMimeFromName(name) || m || 'application/octet-stream';
}

/** Категория вложения по MIME с запасным определением по имени. */
export function mediaKindOf(mime: string | undefined | null, name = ''): MediaKind {
  const m = normalizeMediaMime(mime, name);
  if (m === 'image/gif' || m === 'image/apng') return 'gif';
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('video/')) return 'video';
  const byExt = mediaMimeFromName(name);
  if (byExt === 'image/gif' || byExt === 'image/apng') return 'gif';
  if (byExt.startsWith('image/')) return 'image';
  if (byExt.startsWith('video/')) return 'video';
  return 'file';
}

/** Анимированное фото: пережатие убило бы анимацию — отправляем как есть. */
export function isAnimatedImage(bytes: Uint8Array, mime: string): boolean {
  const m = normalizeMediaMime(mime);
  if (m === 'image/gif' || m === 'image/apng') return true;
  // WebP: RIFF....WEBP + чанк ANIM (анимированный).
  if (m === 'image/webp' && bytes.length > 16) {
    const ascii = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
    if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') {
      // ANIM-чанк обычно в первых килобайтах.
      const head = ascii(12, Math.min(bytes.length, 512));
      return head.includes('ANIM');
    }
  }
  return false;
}

/* ------------------------------------------------------------------ сжатие */

/** GIF/APNG/SVG не пережимаем: анимация/вектор потерялись бы. */
function shouldPassthrough(mime: string): boolean {
  const m = (mime || '').toLowerCase();
  if (!m.startsWith('image/')) return true;
  return m === 'image/gif' || m === 'image/svg+xml' || m === 'image/apng';
}

function passthrough(bytes: Uint8Array, mime: string, extra: Partial<CompressResult> = {}): CompressResult {
  return { bytes, mime, savedBytes: 0, savedPct: 0, ...extra };
}

function resultOf(
  original: Uint8Array,
  next: Uint8Array,
  mime: string,
  width?: number,
  height?: number,
  originalMime = mime,
): CompressResult {
  // Если сжатие не дало выигрыша — честно возвращаем оригинал С ЕГО MIME
  // (нельзя подписать HEIC-байты как WebP только потому, что цель была WebP).
  if (next.length >= original.length) return passthrough(original, originalMime, { width, height });
  const savedBytes = original.length - next.length;
  return {
    bytes: next,
    mime,
    width,
    height,
    savedBytes,
    savedPct: original.length > 0 ? Math.round((savedBytes / original.length) * 100) : 0,
  };
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    if (typeof canvas.toBlob !== 'function') {
      resolve(null);
      return;
    }
    canvas.toBlob((blob) => resolve(blob), type, quality);
  });
}

function loadImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img as unknown as HTMLImageElement);
    img.onerror = () => reject(new Error('image_decode_failed'));
    img.src = url;
  });
}

/** Web: canvas → WebP (fallback JPEG). */
async function compressWeb(
  bytes: Uint8Array,
  mime: string,
  maxDim: number,
  quality: number,
): Promise<CompressResult | null> {
  try {
    if (typeof document === 'undefined' || typeof Blob === 'undefined') return null;
    const blob = new Blob([bytes as unknown as BlobPart], { type: mime });
    let width = 0;
    let height = 0;
    let source: CanvasImageSource | null = null;
    let objectUrl: string | null = null;

    if (typeof createImageBitmap === 'function') {
      const bitmap = await createImageBitmap(blob);
      width = bitmap.width;
      height = bitmap.height;
      source = bitmap;
    } else {
      objectUrl = URL.createObjectURL(blob);
      const img = await loadImageElement(objectUrl);
      width = img.naturalWidth || img.width;
      height = img.naturalHeight || img.height;
      source = img as unknown as CanvasImageSource;
    }
    if (!width || !height || !source) return null;

    const scale = Math.min(1, maxDim / Math.max(width, height));
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(source, 0, 0, targetW, targetH);

    // Освобождаем bitmap/URL сразу после отрисовки.
    const closable = source as unknown as { close?: () => void };
    if (typeof closable.close === 'function') closable.close();
    if (objectUrl) URL.revokeObjectURL(objectUrl);

    let out = await canvasToBlob(canvas, 'image/webp', quality);
    let outMime = 'image/webp';
    // Не все браузеры умеют WebP: type вернётся png/jpeg — тогда пробуем JPEG явно.
    if (!out || (out.type && out.type !== 'image/webp')) {
      out = await canvasToBlob(canvas, 'image/jpeg', quality);
      outMime = 'image/jpeg';
    }
    if (!out) return null;
    const next = new Uint8Array(await out.arrayBuffer());
    return resultOf(bytes, next, out.type || outMime, targetW, targetH, mime);
  } catch {
    return null;
  }
}

/** Расширение временного файла: манипулятор определяет формат по содержимому, имя лишь помогает. */
function extForMime(mime: string): string {
  const m = normalizeMediaMime(mime);
  const known: Record<string, string> = {
    'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
    'image/heic': 'heic', 'image/heif': 'heif', 'image/avif': 'avif', 'image/bmp': 'bmp',
    'image/tiff': 'tiff', 'image/svg+xml': 'svg',
  };
  return known[m] ?? 'img';
}

/**
 * Native: expo-image-manipulator. Сначала WebP (меньше размер), при отказе
 * платформы - JPEG. Любая ошибка (неподдерживаемый декодер, HEIC на Android)
 * возвращает null: вызывающий оставит оригинал и пометит needsServerProcess.
 */
async function compressNative(
  bytes: Uint8Array,
  mime: string,
  maxDim: number,
  quality: number,
  signal?: AbortSignal,
): Promise<CompressResult | null> {
  let tempPath: string | null = null;
  try {
    const manipulator = (await import('expo-image-manipulator')) as unknown as {
      manipulateAsync: (
        uri: string,
        actions: { resize: { width: number } }[],
        opts: { compress: number; format: unknown },
      ) => Promise<{ uri: string; width: number; height: number }>;
      SaveFormat?: { WEBP?: unknown; JPEG?: unknown };
    };
    const fs = (await import('expo-file-system')) as unknown as {
      cacheDirectory?: string;
      EncodingType?: { Base64?: string };
      writeAsStringAsync: (uri: string, data: string, opts?: { encoding?: string }) => Promise<void>;
      readAsStringAsync: (uri: string, opts?: { encoding?: string }) => Promise<string>;
      deleteAsync: (uri: string, opts?: { idempotent?: boolean }) => Promise<void>;
    };
    if (!fs.cacheDirectory) return null;
    if (signal?.aborted) return null;

    const encoding = fs.EncodingType?.Base64 ?? 'base64';
    tempPath = `${fs.cacheDirectory}sg-compress-${Date.now()}-${Math.floor(Math.random() * 1e6)}.${extForMime(mime)}`;
    await fs.writeAsStringAsync(tempPath, toB64(bytes), { encoding });

    // Не апскейлим маленькие изображения: ресайз только если реально больше maxDim.
    const size = await new Promise<{ width: number; height: number }>((resolve, reject) => {
      RNImage.getSize(tempPath as string, (width, height) => resolve({ width, height }), reject);
    });
    if (signal?.aborted) return null;
    const actions: { resize: { width: number } }[] = [];
    if (Math.max(size.width, size.height) > maxDim) {
      actions.push({ resize: { width: Math.round((size.width * maxDim) / Math.max(size.width, size.height)) } });
    }

    // WebP может быть недоступен конкретной платформе - тогда JPEG.
    const formats = [manipulator.SaveFormat?.WEBP, manipulator.SaveFormat?.JPEG].filter(
      (f): f is NonNullable<typeof f> => f !== undefined,
    );
    if (!formats.length) formats.push('jpeg');
    let res: { uri: string; width: number; height: number } | null = null;
    let outMime = 'image/jpeg';
    for (const format of formats) {
      try {
        res = await manipulator.manipulateAsync(tempPath, actions, { compress: quality, format });
        outMime = format === manipulator.SaveFormat?.WEBP ? 'image/webp' : 'image/jpeg';
        break;
      } catch {
        /* следующий формат */
      }
    }
    if (!res) return null;
    const outB64 = await fs.readAsStringAsync(res.uri, { encoding });
    const next = fromB64(outB64);
    await fs.deleteAsync(res.uri, { idempotent: true }).catch(() => undefined);
    return resultOf(bytes, next, outMime, res.width, res.height, mime);
  } catch {
    return null;
  } finally {
    if (tempPath) {
      try {
        const fs = (await import('expo-file-system')) as unknown as {
          deleteAsync: (uri: string, opts?: { idempotent?: boolean }) => Promise<void>;
        };
        await fs.deleteAsync(tempPath, { idempotent: true }).catch(() => undefined);
      } catch {
        /* временный файл не критичен */
      }
    }
  }
}

/**
 * Подготовить вложение до шифрования: сжать фото, отметить видео для сервера.
 *
 * Никогда не бросает. Для неподдерживаемого формата возвращает ОРИГИНАЛ с
 * needsServerProcess=true - Hub дожмёт его после загрузки (если может), а
 * сообщение всё равно уйдёт.
 */
export async function compressImage(
  bytes: Uint8Array,
  mime: string,
  opts: CompressOptions = {},
): Promise<CompressResult> {
  const normalized = normalizeMediaMime(mime, opts.name);
  const kind = mediaKindOf(normalized, opts.name);
  if (!bytes.length) return passthrough(bytes, normalized, { kind });

  // Видео не перекодируем на клиенте (нет кроссплатформенного энкодера без
  // новых зависимостей): его обработает Hub после загрузки.
  if (kind === 'video') {
    return passthrough(bytes, normalized, { kind, needsServerProcess: true, originalMime: normalized });
  }
  if (kind === 'file') return passthrough(bytes, normalized, { kind });
  if (kind === 'gif' || isAnimatedImage(bytes, normalized)) {
    return passthrough(bytes, normalized, { kind: 'gif' });
  }
  if (shouldPassthrough(normalized)) return passthrough(bytes, normalized, { kind: 'image' });
  if (opts.signal?.aborted) return passthrough(bytes, normalized, { kind: 'image' });

  const avatar = Boolean(opts.avatar);
  // Как у Telegram: большая сторона фотографии не больше 2048 px.
  const maxDim = opts.maxDim ?? (avatar ? 512 : 2048);
  const quality = opts.quality ?? (avatar ? 0.85 : 0.8);

  const res = Platform.OS === 'web'
    ? await compressWeb(bytes, normalized, maxDim, quality)
    : await compressNative(bytes, normalized, maxDim, quality, opts.signal);
  if (res) return { ...res, kind: 'image' };
  // Декодер платформы не справился: не блокируем отправку, а просим Hub.
  return passthrough(bytes, normalized, { kind: 'image', needsServerProcess: true, originalMime: normalized });
}

/* -------------------------------------------------------------- загрузка */

export interface UploadProgressOptions {
  onStage?: (stage: UploadStage) => void;
  /** Общий прогресс 0..1 с весами этапов. */
  onProgress?: (progress: number) => void;
  signal?: AbortSignal;
}

export interface UploadedBytes {
  objectId: string;
  size: number;
  replicas: number;
}

function abortError(): Error {
  const err = new Error('upload_aborted');
  (err as Error & { name: string }).name = 'AbortError';
  return err;
}

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

/** Прогресс PUT на web через XHR (fetch не отдаёт upload progress). */
function putViaXhr(
  url: string,
  ticket: string,
  bytes: Uint8Array,
  onPct: (frac: number) => void,
  signal?: AbortSignal,
): Promise<{ size: number; sha256: string } | null> {
  return new Promise((resolve) => {
    if (typeof XMLHttpRequest === 'undefined') {
      resolve(null);
      return;
    }
    const xhr = new XMLHttpRequest();
    let settled = false;
    // XHR onprogress приходит очень часто: наружу — не чаще ~150 мс и только при смене процента.
    let lastPct = -1;
    let lastAt = 0;
    let pendingFrac: number | null = null;
    let trailing: ReturnType<typeof setTimeout> | null = null;
    const flushPending = () => {
      trailing = null;
      if (pendingFrac === null) return;
      const frac = pendingFrac;
      pendingFrac = null;
      lastPct = Math.round(frac * 100);
      lastAt = Date.now();
      onPct(frac);
    };
    beginRequest();
    const finish = (value: { size: number; sha256: string } | null) => {
      if (settled) return;
      settled = true;
      if (trailing) {
        clearTimeout(trailing);
        trailing = null;
      }
      pendingFrac = null;
      endRequest();
      signal?.removeEventListener('abort', onAbort);
      resolve(value);
    };
    const onAbort = () => {
      try {
        xhr.abort();
      } catch {
        /* already aborted */
      }
      finish(null);
    };
    try {
      xhr.open('PUT', api.nodeUrl(url));
      xhr.setRequestHeader('content-type', 'application/octet-stream');
      xhr.setRequestHeader('x-sg-ticket', ticket);
      if (xhr.upload) {
        xhr.upload.onprogress = (event) => {
          if (!event.lengthComputable || event.total <= 0) return;
          const frac = event.loaded / event.total;
          const pct = Math.round(frac * 100);
          const now = Date.now();
          if (frac >= 1) {
            if (trailing) {
              clearTimeout(trailing);
              trailing = null;
            }
            pendingFrac = null;
            lastPct = 100;
            lastAt = now;
            onPct(1);
            return;
          }
          if (pct === lastPct && now - lastAt < 150) return;
          if (now - lastAt >= 150) {
            lastPct = pct;
            lastAt = now;
            onPct(frac);
            return;
          }
          pendingFrac = frac;
          if (!trailing) trailing = setTimeout(flushPending, Math.max(0, 150 - (now - lastAt)));
        };
      }
      xhr.onload = () => {
        if (xhr.status < 200 || xhr.status >= 300) {
          finish(null);
          return;
        }
        try {
          const data = JSON.parse(xhr.responseText || '{}') as { size?: number; sha256?: string };
          finish({ size: data.size ?? bytes.length, sha256: data.sha256 ?? '' });
        } catch {
          finish({ size: bytes.length, sha256: '' });
        }
      };
      xhr.onerror = () => finish(null);
      xhr.ontimeout = () => finish(null);
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort);
      }
      xhr.send(new Blob([bytes as unknown as BlobPart], { type: 'application/octet-stream' }));
    } catch {
      finish(null);
    }
  });
}

async function putFragmentWithProgress(
  replica: { url: string; ticket: string },
  bytes: Uint8Array,
  onPct: (frac: number) => void,
  signal?: AbortSignal,
): Promise<{ size: number; sha256: string } | null> {
  const web = Platform.OS === 'web';
  if (web) {
    const res = await putViaXhr(replica.url, replica.ticket, bytes, onPct, signal);
    if (res) return res;
    // Фолбэк (например, нет XHR): обычный fetch без прогресса.
    assertNotAborted(signal);
    onPct(1);
    return api.api.putFragment(replica.url, replica.ticket, bytes);
  }
  assertNotAborted(signal);
  const res = await api.api.putFragment(replica.url, replica.ticket, bytes);
  onPct(1);
  return res;
}

/**
 * Загрузить готовые байты (уже зашифрованные!) на реплики узлов.
 * Этапы/прогресс: upload 0.25–0.9, register 0.9–1.
 * Сжатие и шифрование выполняет вызывающая сторона (messaging.ts).
 */
/** Узлы доступны телефону напрямую (https) — тогда грузим на них, а не через Hub. */
let nativeDirectNodes = false;

export async function uploadBytesWithProgress(
  bytes: Uint8Array,
  opts: UploadProgressOptions = {},
): Promise<UploadedBytes> {
  const { onStage, onProgress, signal } = opts;
  const report = (p: number) => onProgress?.(Math.max(0, Math.min(1, p)));

  assertNotAborted(signal);
  onStage?.('upload');
  report(0.25);

  // iOS/Android не могут писать на узлы по http (ATS/cleartext): сразу загружаем через Hub,
  // без init — он оставлял «висящие» заготовки и стоил лишний запрос на каждую отправку.
  if (Platform.OS !== 'web' && !nativeDirectNodes) {
    try {
      // Relay-API не отдаёт потоковых счётчиков байт: прогресс между стартом этапа
      // (report(0.25) выше) и завершением неопределённый. Не имитируем 60% — UI
      // показывает этап загрузки без честного процента до факта готовности.
      const relayed = await api.api.uploadObjectRelay(bytes);
      assertNotAborted(signal);
      onStage?.('register');
      report(1);
      return { objectId: relayed.id, size: relayed.sizeBytes, replicas: relayed.replicas };
    } catch (e) {
      if ((e as { name?: string })?.name === 'AbortError') throw e;
      /* запасной путь: init + узлы (если у узлов появится https) */
    }
  }

  const sha256 = sha256Of(bytes);
  const init = await api.api.objectInit(bytes.length, sha256);
  if (Platform.OS !== 'web' && (init.replicas ?? []).some((r) => replicaIsHttps(r?.url))) nativeDirectNodes = true;
  assertNotAborted(signal);

  const replicas = init.replicas ?? [];
  const acks: { index: number; nodeId: string; size: number; sha256: string }[] = [];
  const count = Math.max(1, replicas.length);

  for (let i = 0; i < replicas.length; i += 1) {
    // iOS ATS / Android cleartext блокируют http://IP:909x — сразу идём через Hub,
    // не теряя десятки секунд на таймауты.
    if (Platform.OS !== 'web' && !replicaIsHttps(replicas[i]?.url)) {
      report(0.25 + 0.65 * ((i + 1) / count));
      continue;
    }
    assertNotAborted(signal);
    const replica = replicas[i];
    const res = await putFragmentWithProgress(
      replica,
      bytes,
      (frac) => report(0.25 + 0.65 * ((i + Math.max(0, Math.min(1, frac))) / count)),
      signal,
    );
    assertNotAborted(signal);
    if (res && (!res.sha256 || res.sha256 === sha256)) {
      acks.push({ index: replica.index, nodeId: replica.nodeId, size: res.size, sha256 });
    }
    report(0.25 + 0.65 * ((i + 1) / count));
  }

  if (!acks.length) {
    // Native (iOS ATS / Android cleartext) не может PUT-ить на http://IP:9090.
    // Hub умеет принять объект и разложить его на узлы сам.
    assertNotAborted(signal);
    // Как и выше: у relay нет потокового прогресса — не показываем выдуманные 70%.
    const relayed = await api.api.uploadObjectRelay(bytes);
    assertNotAborted(signal);
    onStage?.('register');
    report(1);
    return {
      objectId: relayed.id,
      size: relayed.sizeBytes,
      replicas: relayed.replicas,
    };
  }

  assertNotAborted(signal);
  onStage?.('register');
  report(0.9);
  const committed = await api.api.objectCommit(init.id, acks);
  assertNotAborted(signal);
  report(1);
  return {
    objectId: committed.id,
    size: committed.sizeBytes,
    replicas: committed.replicas,
  };
}
