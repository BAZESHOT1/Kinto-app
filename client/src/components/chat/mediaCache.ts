/**
 * Общий кэш расшифрованных изображений сообщений (LRU: ~40 записей и лимит
 * 32/128/512 МБ из «Хранилища», по умолчанию 128 МБ — как байтовый кэш voicePlayback).
 *
 * Ключ: id объекта файла (+ id ключа файла, если есть в ссылке на файл) — одна и та же
 * картинка в ленте, альбоме и галерее вложений скачивается/расшифровывается один раз.
 * Значение: data-URI (как раньше строил MediaImage: web и native одинаково). Строка
 * неизменяема: полноэкранный просмотр (lightbox) держит СВОЮ ссылку на ту же строку,
 * поэтому вытеснение из кэша просмотр не ломает — строка живёт, пока на неё ссылаются.
 * Object URL здесь сознательно не используем: его пришлось бы отзыва́ть по таймингу,
 * а data-URI безопасен при любом вытеснении.
 *
 * Учёт — по исходным байтам (bytesLen), как в voicePlayback; сама строка data-URI на ~1/3
 * длиннее сырого массива, это надо помнить, оценивая реальную память на слабых устройствах.
 * Счётчик записей страхует от десятков мелких картинок: даже если байтовый лимит не выбран,
 * держим только последние 40 (порядок Map = порядок использования).
 * Повторные одновременные загрузки одного файла дедуплицируются (inflight), как loadAvatar.
 */
import { openMessageFile, type ViewMessage } from '../../data/messaging';
import { syncKv } from '../../storage/kv';
import { isAnimatedWebp } from '../stickers/stickerImage';
import { isDataSaverActive } from '../../data/dataSaver';
import { dedupe, LruCache } from '../../utils/lru';
import { preloadUris } from '../../utils/imagePreload';

/**
 * Лимит кэша задаётся в настройках («Хранилище»): 32/128/512 МБ, ключ syncKv
 * `sg:media-cache-mb`, по умолчанию 128. Применяется к следующим вытеснениям;
 * при уменьшении лимита кэш сразу подрезается (setMediaCacheMaxMb → LruCache.configure).
 */
export const MEDIA_CACHE_MB_OPTIONS = [32, 128, 512] as const;
export type MediaCacheMb = (typeof MEDIA_CACHE_MB_OPTIONS)[number];
export const MEDIA_CACHE_MB_KEY = 'sg:media-cache-mb';
const DEFAULT_MEDIA_CACHE_MB: MediaCacheMb = 128;

function loadMediaCacheMb(): MediaCacheMb {
  try {
    const raw = syncKv.getNumber(MEDIA_CACHE_MB_KEY, DEFAULT_MEDIA_CACHE_MB);
    return (MEDIA_CACHE_MB_OPTIONS as readonly number[]).includes(raw) ? (raw as MediaCacheMb) : DEFAULT_MEDIA_CACHE_MB;
  } catch {
    return DEFAULT_MEDIA_CACHE_MB;
  }
}

let mediaCacheMb: MediaCacheMb = loadMediaCacheMb();
let cacheMaxBytes = mediaCacheMb * 1024 * 1024;

/** Жёсткий лимит записей: байтовый лимит сам по себе не мешает копить мелкие фото. */
export const MEDIA_CACHE_MAX_ENTRIES = 40;

export interface MediaCacheEntry {
  uri: string;
  bytesLen: number;
  lastUsed: number;
  mime: string;
  /** Анимация по байтам: gif по MIME, webp — по чанку ANIM (стикерный детектор). */
  animated: boolean;
}

const cache = new LruCache<string, MediaCacheEntry>({
  maxEntries: MEDIA_CACHE_MAX_ENTRIES,
  maxBytes: cacheMaxBytes,
  sizeOf: (entry) => entry.bytesLen,
});
const inflight = new Map<string, Promise<string | null>>();

/** Uint8Array → data-URI с нарезкой по 32 КБ (без переполнения стека аргументов). */
function buildDataUri(bytes: Uint8Array, mime: string): string {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...Array.from(bytes.subarray(i, i + chunk)));
  }
  return `data:${mime};base64,${btoa(bin)}`;
}

/**
 * Ключ кэша по ссылке на файл сообщения: `f:<objectId>` + `:k:<key>`, если ключ задан.
 * Без настоящего id объекта (inline/pending/нет файла) — null: такие картинки не кэшируем.
 */
export function mediaCacheKey(item: ViewMessage): string | null {
  const file = item.file;
  const id = file?.id;
  if (!id || id === 'inline' || id === 'pending') return null;
  return file?.key ? `f:${id}:k:${file.key}` : `f:${id}`;
}

/* ------------------------------------------ статистика/лимит (экран «Хранилище») */

export interface MediaCacheStats {
  /** Суммарный размер исходных байтов (как bytesLen записей; data-URI в памяти ~на треть длиннее). */
  bytes: number;
  count: number;
  maxBytes: number;
  maxMb: MediaCacheMb;
}

export function getMediaCacheStats(): MediaCacheStats {
  return { bytes: cache.bytes, count: cache.size, maxBytes: cache.byteLimit, maxMb: mediaCacheMb };
}

export function getMediaCacheMaxMb(): MediaCacheMb {
  return mediaCacheMb;
}

/**
 * Установить лимит кэша (32/128/512 МБ): значение не из списка откатывается к 128.
 * Сохраняется в syncKv и применяется сразу: при уменьшении старейшие записи вытесняются.
 * Уже открытые копии (data-URI в компонентах/lightbox) не страдают — строки иммутабельны.
 */
export function setMediaCacheMaxMb(mb: number): MediaCacheMb {
  const next = (MEDIA_CACHE_MB_OPTIONS as readonly number[]).includes(mb) ? (mb as MediaCacheMb) : DEFAULT_MEDIA_CACHE_MB;
  mediaCacheMb = next;
  cacheMaxBytes = next * 1024 * 1024;
  try {
    syncKv.setNumber(MEDIA_CACHE_MB_KEY, next);
  } catch {
    /* хранилище недоступно — лимит живёт до перезапуска */
  }
  cache.configure({ maxBytes: cacheMaxBytes });
  return next;
}

/**
 * Полностью очистить кэш картинок. Идущие загрузки (inflight) по завершении снова
 * положат результат в кэш — это нормально; уже показанным картинкам не вредит.
 */
export function clearMediaCache(): void {
  cache.clear();
}

/**
 * Под давлением памяти: оставить не больше `ratio` кэша (по записям и байтам),
 * вытесняя самые старые картинки. Лимит из настроек не меняется. Уже открытые
 * data-URI в компонентах/lightbox продолжают жить своими ссылками.
 * Возвращает число вытесненных записей.
 */
export function trimMediaCache(ratio = 0.5): number {
  return cache.trimTo(ratio);
}

/** Синхронный хит кэша (мгновенный URI без спиннера); заодно двигает запись в хвост LRU. */
export function getCachedMediaEntry(item: ViewMessage): MediaCacheEntry | null {
  const key = mediaCacheKey(item);
  if (!key) return null;
  const entry = cache.get(key);
  if (!entry) return null;
  entry.lastUsed = Date.now();
  return entry;
}

export function getCachedMediaUri(item: ViewMessage): string | null {
  return getCachedMediaEntry(item)?.uri ?? null;
}

/** MIME говорит «анимация» без байтов: настоящий gif (панель GIF помечает флагом gif). */
export function mimeLooksAnimated(item: ViewMessage): boolean {
  const file = item.file;
  if (!file) return false;
  const mime = (file.mime ?? '').toLowerCase();
  return mime === 'image/gif' || (file.gif === true && mime.startsWith('image/'));
}

/**
 * Загрузка картинки через openMessageFile с кэшем: хит = мгновенный URI,
 * промах = одна загрузка на ключ (повторы ждут inflight), результат кладётся в LRU.
 * null — файл не открылся или оказался не картинкой; ошибка сети/расшифровки пробрасывается.
 * opts.onProgress получает прогресс скачивания (когда загрузчик его умеет).
 */
export function loadMediaUri(
  item: ViewMessage,
  opts: { onProgress?: (progress: number) => void } = {},
): Promise<string | null> {
  const key = mediaCacheKey(item);
  if (!key) {
    // Некэшируемый файл без id объекта: грузим напрямую, в кэш не кладём.
    return (async () => {
      const opened = await openMessageFile(item, opts);
      if (!opened || !opened.mime.toLowerCase().startsWith('image/')) return null;
      return buildDataUri(opened.bytes, opened.mime);
    })();
  }
  const hit = cache.get(key);
  if (hit) return Promise.resolve(hit.uri);
  return dedupe(inflight, key, async (): Promise<string | null> => {
    const opened = await openMessageFile(item, opts);
    if (!opened) return null;
    const mime = opened.mime.toLowerCase();
    if (!mime.startsWith('image/')) return null;
    const uri = buildDataUri(opened.bytes, mime);
    const animated = mime === 'image/gif' || (mime.startsWith('image/webp') && isAnimatedWebp(opened.bytes));
    cache.set(key, { uri, bytesLen: opened.bytes.length, lastUsed: Date.now(), mime, animated });
    return uri;
  });
}

/**
 * Фоновый прогрев кэша картинки без рендера (открытие чата): тот же
 * loadMediaUri — хит только трогает LRU, промах качает/расшифровывает один
 * раз на ключ, дубли ждут inflight. Некэшируемые (inline/pending) и не-картинки
 * — false без сети. Политику трафика (dataSaver) здесь не проверяем: это
 * решение вызывающего (префетч), как и у прямых вызовов loadMediaUri в рендере.
 */
export async function warmMediaCache(item: ViewMessage): Promise<boolean> {
  const mime = (item.file?.mime ?? '').toLowerCase();
  if (!mime.startsWith('image/')) return false;
  if (!mediaCacheKey(item)) return false;
  if (getCachedMediaUri(item)) return true;
  try {
    return Boolean(await loadMediaUri(item));
  } catch {
    return false;
  }
}

/**
 * Прогрев уже доступных локально картинок без сети: LRU-хит или localPreview.
 * Для открытия чата/галереи: последние N сообщений страницы заранее декодируются
 * в memory-кэш expo-image, поэтому прокрутка назад не мигает. Уважает экономию
 * трафика (в saver не греем вовсе). Возвращает число прогретых URI.
 */
export function preloadMediaItems(items: readonly ViewMessage[], limit = 6): number {
  if (limit <= 0 || isDataSaverActive()) return 0;
  const uris: string[] = [];
  for (let i = items.length - 1; i >= 0 && uris.length < limit; i -= 1) {
    const m = items[i];
    if (!m || m.pending || m.failed) continue;
    const uri = m.localPreview ?? getCachedMediaUri(m);
    if (uri) uris.push(uri);
  }
  preloadUris(uris);
  return uris.length;
}

/** Сбросить запись по сообщению (например, после инвалидации файла на сервере). */
export function invalidateMedia(item: ViewMessage): void {
  const key = mediaCacheKey(item);
  if (key) cache.delete(key);
}
