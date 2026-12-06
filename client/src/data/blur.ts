/**
 * BlurHash: ~28 символов вместо картинки. Считается на устройстве при отправке фото и для аватарок; пока само фото не
 * скачано (в первую очередь без интернета, по kMesh), на его месте виден размытый набросок.
 */
import { decode as decodeJpeg } from 'jpeg-js';
import { encode } from 'blurhash';
import { Platform } from 'react-native';
import { fromB64, toB64 } from '../crypto/core';

export interface ImageBlur {
  blur: string;
  width: number;
  height: number;
}

const SIDE = 32;

const hashOf = (rgba: Uint8ClampedArray, w: number, h: number): string => encode(rgba, w, h, 4, 3);

async function fromWeb(bytes: Uint8Array, mime: string): Promise<ImageBlur | undefined> {
  if (typeof document === 'undefined' || typeof createImageBitmap !== 'function') return undefined;
  const bitmap = await createImageBitmap(new Blob([bytes as unknown as BlobPart], { type: mime }));
  const { width, height } = bitmap;
  const canvas = document.createElement('canvas');
  canvas.width = SIDE;
  canvas.height = SIDE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return undefined;
  ctx.drawImage(bitmap, 0, 0, SIDE, SIDE);
  bitmap.close?.();
  return { blur: hashOf(ctx.getImageData(0, 0, SIDE, SIDE).data, SIDE, SIDE), width, height };
}

async function fromNative(bytes: Uint8Array, mime: string): Promise<ImageBlur | undefined> {
  const FS = await import('expo-file-system');
  const manipulator = await import('expo-image-manipulator');
  const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg';
  const path = `${FS.cacheDirectory}blur-${Date.now()}-${Math.floor(Math.random() * 1e6)}.${ext}`;
  await FS.writeAsStringAsync(path, toB64(bytes), { encoding: FS.EncodingType.Base64 });
  try {
    // Без действий — чтобы узнать размеры исходного снимка, затем уменьшенная JPEG-копия для расчёта.
    const original = await manipulator.manipulateAsync(path, []);
    const small = await manipulator.manipulateAsync(original.uri, [{ resize: { width: SIDE } }], {
      base64: true,
      compress: 0.8,
      format: manipulator.SaveFormat.JPEG,
    });
    void FS.deleteAsync(original.uri, { idempotent: true }).catch(() => undefined);
    void FS.deleteAsync(small.uri, { idempotent: true }).catch(() => undefined);
    if (!small.base64) return undefined;
    const pixels = decodeJpeg(fromB64(small.base64), { useTArray: true, formatAsRGBA: true });
    return { blur: hashOf(new Uint8ClampedArray(pixels.data), pixels.width, pixels.height), width: original.width, height: original.height };
  } finally {
    void FS.deleteAsync(path, { idempotent: true }).catch(() => undefined);
  }
}

/** Никогда не бросает: без наброска фото отправляется и показывается как раньше. */
export async function blurOfImage(bytes: Uint8Array, mime: string): Promise<ImageBlur | undefined> {
  if (!mime.toLowerCase().startsWith('image/') || mime.includes('svg')) return undefined;
  try {
    return Platform.OS === 'web' ? await fromWeb(bytes, mime) : await fromNative(bytes, mime);
  } catch (e) {
    console.warn('[blur] failed', String(e));
    return undefined;
  }
}

const reported = new Set<string>();

/** Набросок аватарки, у которой его ещё нет, отправляется на Hub — один раз и только с интернетом. */
export async function reportAvatarBlur(objectId: string, dataUri: string): Promise<void> {
  if (reported.has(objectId)) return;
  const match = /^data:([^;,]+);base64,(.+)$/.exec(dataUri);
  if (!match) return;
  const mesh = await import('../modules/meshHttp').catch(() => null);
  if (mesh?.meshHttpAvailable()) return;
  reported.add(objectId);
  const made = await blurOfImage(fromB64(match[2]!), match[1]!);
  if (!made) return;
  const { api } = await import('./api');
  await api.putMediaBlur({ objectId, blur: made.blur }).catch(() => reported.delete(objectId));
}
