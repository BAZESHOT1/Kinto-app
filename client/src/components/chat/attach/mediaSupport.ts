/**
 * Универсальные форматы фото и видео для окна вложений.
 *
 * Пикеры (особенно Android и веб) часто отдают `application/octet-stream`
 * или пустой MIME: тогда формат определяется по расширению. Один словарь на
 * галерею, вкладку «Файл» и drag&drop, чтобы HEIC/AVIF/MOV/MKV нигде не
 * превращались в «документ» и не теряли путь сжатия.
 */

/** Фото: все популярные форматы, которые умеют отдавать камера/галерея. */
export const IMAGE_EXT_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jpe: 'image/jpeg',
  jfif: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  apng: 'image/apng',
  avif: 'image/avif',
  heic: 'image/heic',
  heif: 'image/heif',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  jxl: 'image/jxl',
  dng: 'image/x-adobe-dng',
  svg: 'image/svg+xml',
};

/** Видео: контейнеры, которые встречаются на телефонах, камерах и в вебе. */
export const VIDEO_EXT_MIME: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/x-m4v',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  '3gp': 'video/3gpp',
  '3g2': 'video/3gpp2',
  mpg: 'video/mpeg',
  mpeg: 'video/mpeg',
  ts: 'video/mp2t',
  flv: 'video/x-flv',
  wmv: 'video/x-ms-wmv',
};

export type AttachMimeGroup = 'image' | 'video' | 'audio' | 'document';

/** MIME по расширению файла: '' для неизвестного. */
export function mimeFromFileName(name: string | undefined | null): string {
  const ext = (name ?? '').split('?')[0]?.split('.').pop()?.toLowerCase() ?? '';
  return IMAGE_EXT_MIME[ext] ?? VIDEO_EXT_MIME[ext] ?? '';
}

/**
 * Нормализовать MIME из пикера: пустой и octet-stream заменяются по имени.
 * hint (mediaType ассета) используется, когда расширения нет.
 */
export function normalizePickedMime(
  name: string | undefined | null,
  mime: string | undefined | null,
  hint?: 'image' | 'video' | 'audio' | 'file',
): string {
  const m = (mime ?? '').split(';')[0]!.trim().toLowerCase();
  if (m && m !== 'application/octet-stream' && m !== 'binary/octet-stream') return m;
  const byName = mimeFromFileName(name);
  if (byName) return byName;
  if (hint === 'video') return 'video/mp4';
  if (hint === 'image') return 'image/jpeg';
  if (hint === 'audio') return 'audio/mpeg';
  return m || 'application/octet-stream';
}

/** Группа вложения для иконки/подписи/пути сжатия. */
export function attachMimeGroup(mime: string | undefined | null, name?: string): AttachMimeGroup {
  const m = normalizePickedMime(name, mime);
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';
  return 'document';
}

/** Формат из панели GIF/анимированный файл: не пережимаем. */
export function isAnimatedMime(mime: string | undefined | null): boolean {
  const m = (mime ?? '').toLowerCase();
  return m === 'image/gif' || m === 'image/apng' || m === 'image/svg+xml';
}
