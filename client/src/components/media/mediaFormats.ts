/**
 * Форматы медиа, которые текущая платформа может не уметь показывать.
 *
 * HEIC/HEIF декодирует iOS (и часть Android через Glide), но не web и не любой
 * Android; TIFF — тоже не везде. Просмотрщик всё равно сначала пробует отдать
 * байты штатному декодеру expo-image (битый/неизвестный mime часто оказывается
 * обычным JPEG), а если не вышло — просит Hub перекодировать объект в JPEG.
 *
 * Конвертация серверная и добровольная: ключ файла уходит только в этот момент,
 * в заголовке x-sg-file-key (не в query и не в логах), а Hub видит объект лишь
 * при наличии доступа к нему. Без id/ключа (локальный просмотр готового URI)
 * конвертировать нечего.
 */
import { Platform } from 'react-native';
import { apiBase, getSession } from '../../data/api';
import type { ViewMessage } from '../../data/messaging';
import { bytesToDataUri } from '../chat/mediaCache';

type PlatformName = 'web' | 'ios' | 'android';

const currentPlatform: PlatformName =
  Platform.OS === 'web' ? 'web' : Platform.OS === 'android' ? 'android' : 'ios';

/** MIME → платформы, где штатный декодер его обычно не понимает. */
const UNSUPPORTED_ON: Record<string, readonly PlatformName[]> = {
  'image/heic': ['web', 'android'],
  'image/heif': ['web', 'android'],
  'image/heic-sequence': ['web', 'android'],
  'image/heif-sequence': ['web', 'android'],
  'image/tiff': ['web', 'android'],
};

/** База MIME без параметров и регистра: `image/heic; charset=x` → `image/heic`. */
export function mimeBase(mime?: string | null): string {
  return (mime ?? '').split(';')[0]!.trim().toLowerCase();
}

/** Короткое имя формата для честного сообщения об ошибке: HEIC, TIFF, … */
export function formatLabel(mime?: string | null): string {
  const base = mimeBase(mime);
  const sub = base.includes('/') ? base.slice(base.indexOf('/') + 1) : base;
  if (!sub) return 'этот формат';
  const known: Record<string, string> = {
    heic: 'HEIC',
    heif: 'HEIF',
    'heic-sequence': 'HEIC',
    'heif-sequence': 'HEIF',
    tiff: 'TIFF',
    avif: 'AVIF',
  };
  return known[sub] ?? sub.toUpperCase();
}

/** Может ли платформа показать MIME без перекодирования (неизвестное считаем да: пробуем декодер). */
export function isMimePlatformSupported(mime?: string | null): boolean {
  const base = mimeBase(mime);
  if (!base.startsWith('image/')) return true;
  const unsupported = UNSUPPORTED_ON[base];
  return !unsupported || !unsupported.includes(currentPlatform);
}

/** Есть ли смысл пробовать серверную конвертацию: формат платформе чужд. */
export function needsFormatConversion(mime?: string | null): boolean {
  return !isMimePlatformSupported(mime);
}

/**
 * Запросить у Hub JPEG-версию объекта. null — конвертация недоступна
 * (нет id/ключа, нет сессии, сервер не смог декодировать формат).
 * Ключ файла не кэшируется и не логируется на клиенте.
 */
export async function loadConvertedImage(
  item: ViewMessage,
  targetMime = 'image/jpeg',
): Promise<string | null> {
  const file = item.file;
  if (!file?.id || file.id === 'inline' || file.id === 'pending' || !file.key) return null;
  const token = getSession()?.accessToken;
  if (!token) return null;
  try {
    const url = `${apiBase}/v1/objects/${encodeURIComponent(file.id)}/converted?mime=${encodeURIComponent(targetMime)}`;
    const res = await fetch(url, {
      headers: {
        authorization: `Bearer ${token}`,
        'x-sg-file-key': file.key,
      },
    });
    if (!res.ok) return null;
    const mime = mimeBase(res.headers.get('content-type')) || targetMime;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!bytes.length) return null;
    return bytesToDataUri(bytes, mime);
  } catch {
    return null;
  }
}
