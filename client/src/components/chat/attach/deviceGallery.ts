/**
 * Мост «медиа устройства → окно вложений».
 *
 * Здесь живёт всё, что знает про expo-media-library и expo-file-system:
 * потоковое чтение байтов без base64-раздувания (критично для видео),
 * преобразование ассета в PickedFile и старый системный выбор как честный
 * запасной путь.
 *
 * Модули импортируются динамически: вкладка «Галерея» общая для web и
 * native, а на web этих API нет.
 */
import { Platform } from 'react-native';
import type { Asset } from 'expo-media-library';
import type { PickedFile } from '../../file';
import { formatFileSize } from './helpers';

/** Страница сетки: 60 плиток ≈ 1–2 экрана, дальше догружаем при прокрутке. */
export const GALLERY_PAGE_SIZE = 60;

/**
 * Жёсткий потолок чтения файла в JS-память. Больше не читаем: видео такого
 * размера всё равно не пройдёт загрузку, а телефон может упасть по OOM.
 */
export const MAX_READ_BYTES = 100 * 1024 * 1024;

/** Бюджет одного добавления (мультивыбор): очередь и так держит всё в памяти. */
export const MAX_BATCH_BYTES = 250 * 1024 * 1024;

/**
 * Мягкий ориентир: дефолтный HUB_MAX_UPLOAD_MB (25). Администрация может
 * поднять потолок на сервере, поэтому не блокируем, а только предупреждаем.
 */
export const VIDEO_HINT_BYTES = 25 * 1024 * 1024;

const IMAGE_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  heic: 'image/heic',
  heif: 'image/heif',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  dng: 'image/x-adobe-dng',
};

const VIDEO_MIME: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/x-m4v',
  mov: 'video/quicktime',
  webm: 'video/webm',
  '3gp': 'video/3gp',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
};

/** MIME по расширению имени/URI; mediaType — запасной ориентир. */
export function guessMime(name: string | undefined, mediaType: string | undefined): string {
  const ext = (name ?? '').split('?')[0]?.split('.').pop()?.toLowerCase() ?? '';
  const image = IMAGE_MIME[ext];
  if (image) return image;
  const video = VIDEO_MIME[ext];
  if (video) return video;
  return mediaType === 'video' ? 'video/mp4' : 'image/jpeg';
}

/**
 * Видео ли это. Не доверяем одному полю: у части Android-ассетов type пустой,
 * а mimeType/имя при этом явно видео — иначе ролик уехал бы в image/jpeg.
 */
export function assetIsVideo(asset: {
  type?: string | null;
  mimeType?: string | null;
  fileName?: string | null;
  uri: string;
}): boolean {
  if (asset.type === 'video') return true;
  if ((asset.mimeType ?? '').toLowerCase().startsWith('video/')) return true;
  return /\.(mp4|m4v|mov|webm|3gp|mkv|avi)$/i.test(asset.fileName ?? asset.uri);
}

/** Размер файла по URI (file:// и, на Android, обычно content://). */
export async function fileSize(uri: string): Promise<number | null> {
  try {
    const FS = await import('expo-file-system');
    const info = await FS.getInfoAsync(uri);
    return info.exists ? info.size ?? null : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------- base64 → байты --- */

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64_ALPHABET.length; i += 1) table[B64_ALPHABET.charCodeAt(i)] = i;
  return table;
})();

function b64Char(code: number): number {
  return code >= 0 && code < 128 ? B64_LOOKUP[code]! : -1;
}

/**
 * Декодирует base64 в уже выделенный буфер, возвращая новую позицию записи.
 * Собирает квартеты по одному символу, поэтому переносы строк и '=' в любом
 * месте просто пропускаются (iOS-реализация может вставлять \n каждые 64
 * символа), а не сдвигают весь остаток куска.
 */
function decodeB64Into(b64: string, out: Uint8Array, offset: number): number {
  let o = offset;
  let q0 = 0;
  let q1 = 0;
  let q2 = 0;
  let q = 0;
  for (let i = 0; i < b64.length; i += 1) {
    const v = b64Char(b64.charCodeAt(i));
    if (v < 0) continue;
    if (q === 0) {
      q0 = v;
      q = 1;
    } else if (q === 1) {
      q1 = v;
      q = 2;
    } else if (q === 2) {
      q2 = v;
      q = 3;
    } else {
      out[o++] = (q0 << 2) | (q1 >> 4);
      out[o++] = ((q1 & 15) << 4) | (q2 >> 2);
      out[o++] = ((q2 & 3) << 6) | v;
      q = 0;
    }
  }
  // Хвост последнего куска (длина файла не кратна 3).
  if (q === 2) {
    out[o++] = (q0 << 2) | (q1 >> 4);
  } else if (q === 3) {
    out[o++] = (q0 << 2) | (q1 >> 4);
    out[o++] = ((q1 & 15) << 4) | (q2 >> 2);
  }
  return o;
}

/**
 * Байты файла по URI.
 *
 * Читаем кусками по 1.5 МБ (кратно 3, чтобы каждый base64-кусок декодировался
 * без хвоста) прямо в заранее выделенный Uint8Array. Обычный путь «прочитать
 * весь файл base64-строкой → fromB64» собирает промежуточный number[] на
 * каждый байт: для 50-МБ видео это сотни мегабайт и падение по памяти. Здесь
 * пик — сам файл плюс один кусок.
 */
export async function readUriBytes(uri: string): Promise<Uint8Array> {
  const FS = await import('expo-file-system');
  const info = await FS.getInfoAsync(uri).catch(() => null);
  const size = info?.exists ? info.size ?? 0 : 0;
  if (size > MAX_READ_BYTES) {
    throw new Error(`Файл больше ${formatFileSize(MAX_READ_BYTES)} — такое вложение не отправить`);
  }
  const CHUNK = 3 * 512 * 1024;
  if (size > 0) {
    const out = new Uint8Array(size);
    let written = 0;
    let chunked = true;
    for (let pos = 0; pos < size; pos += CHUNK) {
      const len = Math.min(CHUNK, size - pos);
      const b64 = await FS.readAsStringAsync(uri, {
        encoding: FS.EncodingType.Base64,
        position: pos,
        length: len,
      });
      // Провайдер URI мог проигнорировать position/length: пустой кусок при
      // непустом остатке значит, что чанкование здесь не поддерживается.
      if (!b64 && len > 0) {
        chunked = false;
        break;
      }
      written = decodeB64Into(b64, out, written);
    }
    if (chunked && written > 0) return written === size ? out : out.subarray(0, written);
  }
  // Размер неизвестен (некоторые content://): одна строка, но без number[]-дампа.
  const b64 = await FS.readAsStringAsync(uri, { encoding: FS.EncodingType.Base64 });
  const out = new Uint8Array(Math.floor((b64.length * 3) / 4));
  const written = decodeB64Into(b64, out, 0);
  return written === out.length ? out : out.subarray(0, written);
}

/**
 * Ассет галереи устройства → вложение в очереди.
 * budget ограничивает суммарный объём одного мультивыбора.
 */
export async function assetToPickedFile(asset: Asset, budget = MAX_READ_BYTES): Promise<PickedFile> {
  const ML = await import('expo-media-library');
  // iOS: ph:// нельзя прочитать напрямую — getAssetInfoAsync отдаёт localUri
  // (при необходимости скачивая оригинал из iCloud).
  const info = await ML.getAssetInfoAsync(asset, { shouldDownloadFromNetwork: true });
  const uri = info.localUri ?? asset.uri;
  const size = await fileSize(uri);
  const cap = Math.max(1, Math.min(MAX_READ_BYTES, budget));
  if (size != null && size > cap) {
    throw new Error(
      cap < MAX_READ_BYTES
        ? `«${asset.filename}» не помещается в лимит одного добавления (свободно ${formatFileSize(cap)})`
        : `«${asset.filename}» больше ${formatFileSize(cap)} — такое вложение не отправить`,
    );
  }
  const bytes = await readUriBytes(uri);
  const mime = guessMime(asset.filename || uri, asset.mediaType);
  const video = asset.mediaType === 'video';
  return {
    name: asset.filename || `media-${asset.id.slice(0, 8)}${video ? '.mp4' : '.jpg'}`,
    mime,
    bytes,
    ...(video && asset.duration > 0 ? { duration: Math.round(asset.duration) } : {}),
  };
}

/** Имя для ассета без fileName: расширение по mime. */
function fallbackName(video: boolean, mime: string): string {
  const ext = mime.split('/')[1]?.replace('quicktime', 'mov').replace('jpeg', 'jpg') ?? (video ? 'mp4' : 'jpg');
  return `${video ? 'video' : 'photo'}-${Date.now()}.${ext}`;
}

/**
 * Старый системный выбор фото/видео (expo-image-picker). Используется только
 * как запасной путь, когда встроенная галерея недоступна или доступ закрыт.
 *
 * Здесь же починка «видео не прикрепляется»:
 *  - mediaTypes всегда включает videos (а не только images);
 *  - видео определяется по type/mime/расширению, а не по одному полю;
 *  - на iOS видео пережимается в H.264 (MediumQuality) до возврата в JS,
 *    иначе типичный 4K-ролик не проходит потолок загрузки;
 *  - байты читаются бинарно (readUriBytes), а не целой base64-строкой.
 */
export async function pickFromSystemGallery(limit: number): Promise<PickedFile[]> {
  const ImagePicker = await import('expo-image-picker');
  // Разрешение не запрашиваем: системный пикер (PHPicker на iOS, photo picker
  // на Android) отдаёт выбранные файлы без доступа ко всей библиотеке. Именно
  // поэтому он остаётся запасным путём, когда встроенной галерее доступ закрыт.
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images', 'videos'],
    allowsMultipleSelection: true,
    selectionLimit: Math.max(1, Math.min(limit, 10)),
    quality: 1,
    exif: false,
    // iOS-only пресет: Android возвращает оригинал и игнорирует его.
    ...(Platform.OS === 'ios'
      ? { videoExportPreset: ImagePicker.VideoExportPreset.MediumQuality }
      : {}),
  });
  if (result.canceled || !result.assets?.length) return [];

  const out: PickedFile[] = [];
  const skipped: string[] = [];
  let budget = MAX_BATCH_BYTES;
  for (const asset of result.assets.slice(0, limit)) {
    const video = assetIsVideo(asset);
    const size = asset.fileSize ?? (await fileSize(asset.uri));
    const cap = Math.max(1, Math.min(MAX_READ_BYTES, budget));
    if (budget <= 0 || (size != null && size > cap)) {
      skipped.push(asset.fileName ?? (video ? 'видео' : 'фото'));
      continue;
    }
    try {
      const bytes = await readUriBytes(asset.uri);
      budget -= bytes.length;
      // На iOS мультивыбор всегда отдаёт mp4 (транскод выше), даже если исходник
      // был .MOV: нормализуем mime и имя, чтобы плеер не угадывал формат.
      const iosVideo = video && Platform.OS === 'ios';
      const mime = iosVideo ? 'video/mp4' : guessMime(asset.fileName ?? asset.uri, video ? 'video' : 'image');
      const rawName = asset.fileName ?? fallbackName(video, mime);
      const name = iosVideo ? rawName.replace(/\.[a-z0-9]+$/i, '.mp4') : rawName;
      out.push({
        name,
        mime,
        bytes,
        // expo-image-picker отдаёт длительность в миллисекундах, PickedFile — в секундах.
        ...(video && asset.duration ? { duration: Math.max(1, Math.round(asset.duration / 1000)) } : {}),
      });
    } catch {
      skipped.push(asset.fileName ?? 'файл');
    }
  }
  if (!out.length && skipped.length) {
    throw new Error(`Не удалось прочитать: ${skipped.slice(0, 2).join(', ')}`);
  }
  return out;
}
