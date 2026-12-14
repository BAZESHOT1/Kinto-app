/**
 * Подготовка растровых картинок под стикер: квадрат 512×512 в WebP.
 *
 * Почему именно WebP: Hub принимает для стикеров только форматы webp/lottie/dotlottie
 * (services/hub/src/routes/stickers.ts, FORMATS) и файлы не больше 600 КБ — PNG не пройдёт
 * валидацию пака, хотя сам файл на узлы ляжет. WebP при этом сохраняет прозрачность.
 *
 * expo-image-manipulator (13.0.6) умеет только resize/crop/rotate/flip/extent — действий
 * brightness/contrast у него нет, поэтому их здесь нет и в UI редактора.
 *
 * Нюанс web: manipulateAsync на вебе всегда возвращает PNG blob: URL (renderAsync вызывает
 * canvas.toBlob без типа, SaveFormat игнорируется), поэтому финальное кодирование в WebP
 * на вебе делается отдельным canvas-проходом в encodeStickerWebp — туда же после
 * манипулятора наносится текст.
 */
import { Image as RNImage, Platform } from 'react-native';
import { fromB64, toB64 } from '../../crypto/core';
import type { Action } from 'expo-image-manipulator';

export const STICKER_SIZE = 512;
/** Лимит Hub для одного стикера (MAX_STICKER_BYTES) и прежний лимит экрана создания пака. */
export const STICKER_MAX_BYTES = 600 * 1024;
/** Фото с телефона больше 600 КБ — не страшно: редактор и конвертер уменьшат его до 512×512 WebP. */
export const STICKER_SOURCE_MAX_BYTES = 12 * 1024 * 1024;

export type StickerTextOutline = 'dark' | 'light';

export interface StickerImageResult {
  bytes: Uint8Array;
  width: number;
  height: number;
}

export interface ManipulatedUri {
  uri: string;
  width: number;
  height: number;
}

/** MIME растрового источника по MIME/расширению; null — не картинка, которую умеет редактор. */
export function rasterMimeOf(name: string, mime: string): string | null {
  const m = (mime ?? '').toLowerCase();
  if (m === 'image/jpg') return 'image/jpeg';
  if (m === 'image/webp' || m === 'image/jpeg' || m === 'image/png') return m;
  const n = (name ?? '').toLowerCase();
  if (n.endsWith('.webp')) return 'image/webp';
  if (n.endsWith('.png')) return 'image/png';
  if (n.endsWith('.jpg') || n.endsWith('.jpeg')) return 'image/jpeg';
  return null;
}

/** Анимированный WebP (чанг ANIM) нельзя честно редактировать: манипулятор оставит один кадр. */
export function isAnimatedWebp(bytes: Uint8Array): boolean {
  if (bytes.length < 21) return false;
  const fourcc = (off: number) => String.fromCharCode(bytes[off]!, bytes[off + 1]!, bytes[off + 2]!, bytes[off + 3]!);
  if (fourcc(0) !== 'RIFF' || fourcc(8) !== 'WEBP') return false;
  let off = 12;
  while (off + 8 <= bytes.length) {
    const size = bytes[off + 4]! | (bytes[off + 5]! << 8) | (bytes[off + 6]! << 16) | (bytes[off + 7]! << 24);
    if (fourcc(off) === 'ANIM') return true;
    off += 8 + size + (size % 2);
  }
  return false;
}

function extForMime(mime: string): string {
  if (mime.includes('png')) return 'png';
  if (mime.includes('webp')) return 'webp';
  return 'jpg';
}

/** Байты → URI, который умеет манипулятор и превью: web — blob: URL, native — временный файл в cache. */
export async function bytesToSourceUri(bytes: Uint8Array, mime: string): Promise<string> {
  if (Platform.OS === 'web') {
    return URL.createObjectURL(new Blob([bytes as unknown as BlobPart], { type: mime || 'image/png' }));
  }
  const FS = await import('expo-file-system');
  if (!FS.cacheDirectory) throw new Error('image_prepare_failed');
  const path = `${FS.cacheDirectory}sg-sticker-src-${Date.now()}-${Math.floor(Math.random() * 1e6)}.${extForMime(mime)}`;
  await FS.writeAsStringAsync(path, toB64(bytes), { encoding: FS.EncodingType.Base64 });
  return path;
}

/** URI манипулятора → байты (web: fetch по blob:/data:, native: файл кэша или data URI). */
export async function uriToBytes(uri: string): Promise<Uint8Array> {
  if (Platform.OS === 'web') {
    const blob = await (await fetch(uri)).blob();
    return new Uint8Array(await blob.arrayBuffer());
  }
  if (uri.startsWith('data:')) {
    const comma = uri.indexOf(',');
    return fromB64(comma >= 0 ? uri.slice(comma + 1) : '');
  }
  const FS = await import('expo-file-system');
  return fromB64(await FS.readAsStringAsync(uri, { encoding: FS.EncodingType.Base64 }));
}

/** Убрать временный URI: web — отозвать blob:, native — удалить файл кэша. Data URI не трогаем. */
export async function releaseUri(uri: string | null | undefined): Promise<void> {
  if (!uri || uri.startsWith('data:')) return;
  try {
    if (Platform.OS === 'web') {
      if (uri.startsWith('blob:')) URL.revokeObjectURL(uri);
      return;
    }
    const FS = await import('expo-file-system');
    await FS.deleteAsync(uri, { idempotent: true });
  } catch {
    /* временный файл не критичен */
  }
}

/** Размеры без манипулятора (Image.getSize); запасной путь — пробный проход манипулятора, как в miniImage. */
export async function probeImageSize(uri: string): Promise<{ width: number; height: number }> {
  try {
    return await new Promise<{ width: number; height: number }>((resolve, reject) => {
      RNImage.getSize(uri, (width, height) => resolve({ width, height }), reject);
    });
  } catch {
    const res = await manipulateUri(uri, []);
    await releaseUri(res.uri);
    return { width: res.width, height: res.height };
  }
}

/** Один проход манипулятора c сохранением в WebP (на вебе результат всё равно PNG blob: — см. encodeStickerWebp). */
export async function manipulateUri(uri: string, actions: Action[], compress = 0.92): Promise<ManipulatedUri> {
  const IM = await import('expo-image-manipulator');
  const res = await IM.manipulateAsync(uri, actions, { format: IM.SaveFormat.WEBP, compress });
  return { uri: res.uri, width: res.width, height: res.height };
}

/** Центральная обрезка в квадрат и ресайз до 512×512. */
export async function square512Uri(uri: string, width: number, height: number): Promise<ManipulatedUri> {
  const side = Math.max(1, Math.min(width, height));
  const originX = Math.floor((width - side) / 2);
  const originY = Math.floor((height - side) / 2);
  return manipulateUri(uri, [
    { crop: { originX, originY, width: side, height: side } },
    { resize: { width: STICKER_SIZE, height: STICKER_SIZE } },
  ]);
}

/** Поворот на 90° по часовой стрелке (вызовы накапливаются в вызывающем коде). */
export async function rotate90Uri(uri: string): Promise<ManipulatedUri> {
  return manipulateUri(uri, [{ rotate: 90 }]);
}

/** Отражение по горизонтали или вертикали. */
export async function flipUri(uri: string, axis: 'horizontal' | 'vertical'): Promise<ManipulatedUri> {
  const IM = await import('expo-image-manipulator');
  return manipulateUri(uri, [{ flip: axis === 'horizontal' ? IM.FlipType.Horizontal : IM.FlipType.Vertical }]);
}

/** Текст одной строкой по центру: кегль сам уменьшается под ширину, обводка — в lineWidth/6. Только web (Canvas 2D). */
export function drawStickerText(ctx: CanvasRenderingContext2D, width: number, height: number, text: string, outline: StickerTextOutline): void {
  const maxTextWidth = width * 0.92;
  let px = Math.max(14, Math.round(height * 0.12));
  const font = () => `800 ${px}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
  ctx.font = font();
  while (ctx.measureText(text).width > maxTextWidth && px > 10) {
    px = Math.max(10, Math.floor(px * 0.92));
    ctx.font = font();
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(3, px / 5);
  ctx.strokeStyle = outline === 'dark' ? '#000000' : '#ffffff';
  ctx.fillStyle = outline === 'dark' ? '#ffffff' : '#000000';
  ctx.strokeText(text, width / 2, height / 2);
  ctx.fillText(text, width / 2, height / 2);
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

/**
 * Финальное кодирование готового URI в байты WebP не больше 600 КБ (Hub).
 * Web: свой canvas-проход — рисует результат манипулятора, при необходимости текст, жмёт WebP с понижением качества.
 * Native: результат манипулятора уже WebP; при превышении лимита — повторное кодирование с меньшим compress.
 */
export async function encodeStickerWebp(
  uri: string,
  width: number,
  height: number,
  opts: { text?: string; outline?: StickerTextOutline } = {},
): Promise<Uint8Array> {
  if (Platform.OS === 'web') {
    if (typeof document === 'undefined') throw new Error('image_prepare_failed');
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('Не удалось прочитать изображение'));
      i.src = uri;
    });
    const canvas = document.createElement('canvas');
    canvas.width = width || img.naturalWidth || img.width;
    canvas.height = height || img.naturalHeight || img.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('image_prepare_failed');
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const text = opts.text?.trim();
    if (text) drawStickerText(ctx, canvas.width, canvas.height, text, opts.outline ?? 'dark');
    let last: Uint8Array | null = null;
    for (const quality of [0.92, 0.8, 0.65, 0.5]) {
      const blob = await canvasToBlob(canvas, 'image/webp', quality);
      if (!blob) continue;
      // Браузер без кодирования WebP молча возвращает PNG — такой файл Hub не примет как стикер.
      if (blob.type && blob.type !== 'image/webp') {
        throw new Error('Браузер не умеет создавать WebP — откройте редактор в Chrome, Edge или Firefox');
      }
      last = new Uint8Array(await blob.arrayBuffer());
      if (last.length <= STICKER_MAX_BYTES) return last;
    }
    if (last) throw new Error('Стикер больше 600 КБ даже после сжатия — обрежьте картинку в квадрат 512×512');
    throw new Error('image_prepare_failed');
  }
  let bytes = await uriToBytes(uri);
  if (bytes.length <= STICKER_MAX_BYTES) return bytes;
  for (const compress of [0.7, 0.5, 0.3]) {
    const re = await manipulateUri(uri, [], compress);
    try {
      bytes = await uriToBytes(re.uri);
    } finally {
      await releaseUri(re.uri);
    }
    if (bytes.length <= STICKER_MAX_BYTES) return bytes;
  }
  throw new Error('Стикер больше 600 КБ даже после сжатия — обрежьте картинку в квадрат 512×512');
}

/**
 * Конвертер без UI: любое растровое фото → квадрат 512×512 WebP.
 * Используется при создании пака для фото, которые пользователь открыл, но не редактировал.
 */
export async function convertBytesToStickerWebp(bytes: Uint8Array, mime: string, opts: { text?: string; outline?: StickerTextOutline } = {}): Promise<StickerImageResult> {
  const source = await bytesToSourceUri(bytes, mime);
  const created: string[] = [source];
  try {
    const size = await probeImageSize(source);
    const square = await square512Uri(source, size.width, size.height);
    created.push(square.uri);
    const out = await encodeStickerWebp(square.uri, square.width, square.height, opts);
    return { bytes: out, width: square.width, height: square.height };
  } finally {
    await Promise.all(created.map((u) => releaseUri(u)));
  }
}
