/**
 * Общий кэш расшифрованных изображений сообщений (LRU, лимит 32/128/512 МБ настраивается
 * в «Хранилище», по умолчанию 128 МБ — как байтовый кэш voicePlayback).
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
 * Повторные одновременные загрузки одного файла дедуплицируются (inflight), как loadAvatar.
 */
import { openMessageFile, type ViewMessage } from '../../data/messaging';
import { syncKv } from '../../storage/kv';
import { isAnimatedWebp } from '../stickers/stickerImage';

/**
 * Лимит кэша задаётся в настройках («Хранилище»): 32/128/512 МБ, ключ syncKv
 * `sg:media-cache-mb`, по умолчанию 128. Применяется к следующим вытеснениям;
 * при уменьшении лимита кэш сразу подрезается (setMediaCacheMaxMb → trimCache).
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

export interface MediaCacheEntry {
  uri: string;
  bytesLen: number;
  lastUsed: number;
  mime: string;
  /** Анимация по байтам: gif по MIME, webp — по чанку ANIM (стикерный детектор). */
  animated: boolean;
}

const cache = new Map<string, MediaCacheEntry>();
let cacheBytes = 0;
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

function touch(key: string, entry: MediaCacheEntry): MediaCacheEntry {
  cache.delete(key);
  entry.lastUsed = Date.now();
  cache.set(key, entry);
  return entry;
}

function cacheDelete(key: string): void {
  const entry = cache.get(key);
  if (!entry) return;
  cache.delete(key);
  cacheBytes -= entry.bytesLen;
}

/** Вытеснить старейшие записи, пока суммарный размер не влезет в текущий лимит. */
function trimCache(): void {
  while (cacheBytes > cacheMaxBytes && cache.size > 0) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cacheDelete(oldest);
  }
}

function cachePut(key: string, entry: MediaCacheEntry): void {
  if (entry.bytesLen > cacheMaxBytes) return; // один файл больше всего кэша — не держим
  const prev = cache.get(key);
  if (prev) cacheBytes -= prev.bytesLen;
  cache.delete(key);
  cache.set(key, entry);
  cacheBytes += entry.bytesLen;
  while (cacheBytes > cacheMaxBytes && cache.size > 1) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined || oldest === key) break;
    cacheDelete(oldest);
  }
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
  return { bytes: cacheBytes, count: cache.size, maxBytes: cacheMaxBytes, maxMb: mediaCacheMb };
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
  trimCache();
  return next;
}

/**
 * Полностью очистить кэш картинок. Идущие загрузки (inflight) по завершении снова
 * положат результат в кэш — это нормально; уже показанным картинкам не вредит.
 */
export function clearMediaCache(): void {
  cache.clear();
  cacheBytes = 0;
}

/** Синхронный хит кэша (мгновенный URI без спиннера); заодно двигает запись в хвост LRU. */
export function getCachedMediaEntry(item: ViewMessage): MediaCacheEntry | null {
  const key = mediaCacheKey(item);
  if (!key) return null;
  const entry = cache.get(key);
  return entry ? touch(key, entry) : null;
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
 */
export function loadMediaUri(item: ViewMessage): Promise<string | null> {
  const key = mediaCacheKey(item);
  if (!key) {
    // Некэшируемый файл без id объекта: грузим напрямую, в кэш не кладём.
    return (async () => {
      const opened = await openMessageFile(item);
      if (!opened || !opened.mime.toLowerCase().startsWith('image/')) return null;
      return buildDataUri(opened.bytes, opened.mime);
    })();
  }
  const hit = cache.get(key);
  if (hit) return Promise.resolve(touch(key, hit).uri);
  const pending = inflight.get(key);
  if (pending) return pending;
  const task = (async (): Promise<string | null> => {
    try {
      const opened = await openMessageFile(item);
      if (!opened) return null;
      const mime = opened.mime.toLowerCase();
      if (!mime.startsWith('image/')) return null;
      const uri = buildDataUri(opened.bytes, mime);
      const animated = mime === 'image/gif' || (mime.startsWith('image/webp') && isAnimatedWebp(opened.bytes));
      cachePut(key, { uri, bytesLen: opened.bytes.length, lastUsed: Date.now(), mime, animated });
      return uri;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, task);
  return task;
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

/** Сбросить запись по сообщению (например, после инвалидации файла на сервере). */
export function invalidateMedia(item: ViewMessage): void {
  const key = mediaCacheKey(item);
  if (key) cacheDelete(key);
}
