/** Подготовка картинок Mini: центрированная обрезка под нужную пропорцию и сжатие (web — canvas, мобильные — manipulator). */
import { Platform } from 'react-native';
import { toB64 } from '../crypto/core';

/** Иконка 512x512, обложка 1920x400 — на выходе base64 (JPEG для обложки, PNG для иконки). */
export async function prepareMiniImage(bytes: Uint8Array, mime: string, kind: 'icon' | 'cover'): Promise<string> {
  const W = kind === 'icon' ? 512 : 1920;
  const H = kind === 'icon' ? 512 : 400;
  if (Platform.OS === 'web') {
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime || 'image/png' }));
    try {
      const img = await new Promise<HTMLImageElement>((res, rej) => {
        const i = new Image();
        i.onload = () => res(i);
        i.onerror = () => rej(new Error('Не удалось прочитать изображение'));
        i.src = url;
      });
      const canvas = document.createElement('canvas');
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext('2d')!;
      const scale = Math.max(W / img.width, H / img.height);
      const dw = img.width * scale;
      const dh = img.height * scale;
      ctx.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
      const out = canvas.toDataURL(kind === 'icon' ? 'image/png' : 'image/jpeg', 0.86);
      return out.slice(out.indexOf(',') + 1);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  const FS = await import('expo-file-system');
  const IM = await import('expo-image-manipulator');
  const path = `${FS.cacheDirectory}mini-src-${Date.now()}`;
  await FS.writeAsStringAsync(path, toB64(bytes), { encoding: FS.EncodingType.Base64 });
  const probe = await IM.manipulateAsync(path, [], {});
  const scale = Math.max(W / probe.width, H / probe.height);
  const rw = Math.ceil(probe.width * scale);
  const rh = Math.ceil(probe.height * scale);
  const res = await IM.manipulateAsync(
    path,
    [{ resize: { width: rw, height: rh } }, { crop: { originX: Math.floor((rw - W) / 2), originY: Math.floor((rh - H) / 2), width: W, height: H } }],
    { format: kind === 'icon' ? IM.SaveFormat.PNG : IM.SaveFormat.JPEG, compress: 0.86, base64: true },
  );
  void FS.deleteAsync(path, { idempotent: true });
  return res.base64 ?? '';
}
