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
 *
 * Кроме памяти чистится и диск: временные файлы медиа в cacheDirectory старше
 * срока хранения (7/30/90 дней или «всегда», по умолчанию 30) удаляются
 * отложенно при запуске и из экрана «Хранилище». In-memory LRU это не трогает:
 * у него свой байтовый лимит, а файлы на диске пересоздаются при показе.
 */
import { Platform } from 'react-native';
import { openMessageFile, type ViewMessage } from '../../data/messaging';
import { syncKv } from '../../storage/kv';
import { isAnimatedWebp } from '../stickers/stickerImage';
import { isDataSaverActive } from '../../data/dataSaver';
import { dedupe, LruCache } from '../../utils/lru';
import { preloadUris } from '../../utils/imagePreload';
import { enforceMediaBudget, registerMediaStore } from './mediaBudget';
import { refreshMediaDiskStores } from '../../data/mediaDisk';

/**
 * Лимит ВСЕГО кэша медиа задаётся в настройках («Хранилище»): пресеты
 * 2/5/15/25 ГБ или «без лимита» (0). Ключ syncKv `sg:media-cache-limit-mb`
 * (значение в МБ), по умолчанию 15 ГБ на native и 2 ГБ на web.
 *
 * На web реальный потолок задаёт квота Cache Storage: эффективный лимит =
 * min(настройка, ~80% квоты браузера), поэтому большой пресет там не опасен.
 * Старый ключ `sg:media-cache-mb` (32/128/512 МБ) больше не читается: лимит
 * вырос, значение заменяется пресетом платформы.
 *
 * Применяется сразу: при уменьшении лимита старые записи всех видов
 * вытесняются (enforceMediaBudget), уже открытые картинки не страдают.
 */
export const MEDIA_CACHE_LIMIT_OPTIONS_MB = [2048, 5120, 15360, 25600, 0] as const;
export type MediaCacheLimitMb = (typeof MEDIA_CACHE_LIMIT_OPTIONS_MB)[number];
export const MEDIA_CACHE_LIMIT_KEY = 'sg:media-cache-limit-mb';
/** Старый ключ: только для миграции/очистки, новое значение его не читает. */
export const LEGACY_MEDIA_CACHE_MB_KEY = 'sg:media-cache-mb';
const DEFAULT_MEDIA_CACHE_MB_NATIVE = 15360;
const DEFAULT_MEDIA_CACHE_MB_WEB = 2048;

function defaultMediaCacheMb(): MediaCacheLimitMb {
  return (Platform.OS === 'web' ? DEFAULT_MEDIA_CACHE_MB_WEB : DEFAULT_MEDIA_CACHE_MB_NATIVE) as MediaCacheLimitMb;
}

/**
 * Сколько дней хранить временные файлы медиа в cacheDirectory: 7/30/90 или
 * «всегда» (0). Ключ syncKv `sg:media-cache-keep-days`, по умолчанию 30.
 * Настройка не трогает in-memory LRU (он живёт по байтовому лимиту), а чистит
 * только пересоздаваемые файлы на диске.
 */
export const MEDIA_KEEP_DAYS_OPTIONS = [7, 30, 90, 0] as const;
export type MediaKeepDays = (typeof MEDIA_KEEP_DAYS_OPTIONS)[number];
export const MEDIA_KEEP_DAYS_KEY = 'sg:media-cache-keep-days';
const DEFAULT_MEDIA_KEEP_DAYS: MediaKeepDays = 30;

function loadMediaKeepDays(): MediaKeepDays {
  try {
    const raw = syncKv.getNumber(MEDIA_KEEP_DAYS_KEY, DEFAULT_MEDIA_KEEP_DAYS);
    return (MEDIA_KEEP_DAYS_OPTIONS as readonly number[]).includes(raw) ? (raw as MediaKeepDays) : DEFAULT_MEDIA_KEEP_DAYS;
  } catch {
    return DEFAULT_MEDIA_KEEP_DAYS;
  }
}

function loadMediaCacheMb(): MediaCacheLimitMb {
  try {
    // Старый ключ (32/128/512 МБ) больше не действует: удаляем, чтобы не копить мёртвую настройку.
    syncKv.delete(LEGACY_MEDIA_CACHE_MB_KEY);
    const raw = syncKv.getNumber(MEDIA_CACHE_LIMIT_KEY, defaultMediaCacheMb());
    return (MEDIA_CACHE_LIMIT_OPTIONS_MB as readonly number[]).includes(raw)
      ? (raw as MediaCacheLimitMb)
      : defaultMediaCacheMb();
  } catch {
    return defaultMediaCacheMb();
  }
}

let mediaCacheMb: MediaCacheLimitMb = loadMediaCacheMb();
/** Байтовый лимит всего медиа-кэша; 0 — без лимита (только пределы записей). */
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
export function bytesToDataUri(bytes: Uint8Array, mime: string): string {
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
  maxMb: MediaCacheLimitMb;
}

export function getMediaCacheStats(): MediaCacheStats {
  return { bytes: cache.bytes, count: cache.size, maxBytes: cache.byteLimit, maxMb: mediaCacheMb };
}

export function getMediaCacheMaxMb(): MediaCacheLimitMb {
  return mediaCacheMb;
}

/** Настроенный лимит в байтах (0 — без лимита). */
export function getMediaCacheMaxBytes(): number {
  return cacheMaxBytes;
}

/** Квота Cache Storage на web, ~80% от доступного браузеру (0 — неизвестна). */
async function webQuotaBytes(): Promise<number> {
  if (Platform.OS !== 'web') return 0;
  try {
    const nav = navigator as Navigator & { storage?: { estimate?: () => Promise<{ quota?: number }> } };
    const est = await nav.storage?.estimate?.();
    const quota = Number(est?.quota ?? 0);
    if (Number.isFinite(quota) && quota > 0) return Math.floor(quota * 0.8);
  } catch {
    /* приватный режим/старый браузер */
  }
  return 0;
}

/**
 * Эффективный лимит: настройка, на web дополнительно урезанная квотой браузера.
 * 0 — без лимита (ни один вытесняющий проход не запускается).
 */
export async function effectiveMediaBudgetBytes(): Promise<number> {
  if (!cacheMaxBytes) return 0;
  if (Platform.OS !== 'web') return cacheMaxBytes;
  const quota = await webQuotaBytes();
  return quota > 0 ? Math.min(cacheMaxBytes, quota) : cacheMaxBytes;
}

/** Применить бюджет ко всем видам кэша: глобальное LRU-вытеснение до лимита. */
export async function applyMediaCacheBudget(): Promise<{ total: number; evicted: number }> {
  const limit = await effectiveMediaBudgetBytes();
  const res = enforceMediaBudget(limit);
  if (res.evicted > 0) persistVideoIndex();
  return res;
}

/**
 * Установить лимит всего медиа-кэша (2/5/15/25 ГБ или 0 = без лимита):
 * значение не из списка откатывается к пресету платформы.
 * Сохраняется в syncKv и применяется сразу: при уменьшении старейшие записи
 * всех видов вытесняются. Уже открытые копии (data-URI в компонентах/lightbox)
 * не страдают — строки иммутабельны.
 */
export function setMediaCacheMaxMb(mb: number): MediaCacheLimitMb {
  const next = (MEDIA_CACHE_LIMIT_OPTIONS_MB as readonly number[]).includes(mb) ? (mb as MediaCacheLimitMb) : defaultMediaCacheMb();
  mediaCacheMb = next;
  cacheMaxBytes = next * 1024 * 1024;
  try {
    syncKv.setNumber(MEDIA_CACHE_LIMIT_KEY, next);
  } catch {
    /* хранилище недоступно — лимит живёт до перезапуска */
  }
  cache.configure({ maxBytes: cacheMaxBytes });
  videoIndex.configure({ maxBytes: cacheMaxBytes, maxEntries: VIDEO_CACHE_MAX_ENTRIES });
  void applyMediaCacheBudget().catch(() => undefined);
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

/* -------------------------------- возрастная очистка файлового кэша (диск) */

/** Сколько дней хранить временные файлы медиа. */
let mediaKeepDays: MediaKeepDays = loadMediaKeepDays();

export function getMediaCacheKeepDays(): MediaKeepDays {
  return mediaKeepDays;
}

/** Установить срок хранения (7/30/90/0 = всегда); значение вне списка → 30. */
export function setMediaCacheKeepDays(days: number): MediaKeepDays {
  const next = (MEDIA_KEEP_DAYS_OPTIONS as readonly number[]).includes(days)
    ? (days as MediaKeepDays)
    : DEFAULT_MEDIA_KEEP_DAYS;
  mediaKeepDays = next;
  try {
    syncKv.setNumber(MEDIA_KEEP_DAYS_KEY, next);
  } catch {
    /* хранилище недоступно — срок живёт до перезапуска */
  }
  return next;
}

export interface MediaAgeCleanupResult {
  /** Сколько подходящих файлов проверили. */
  scanned: number;
  /** Сколько удалили. */
  removed: number;
  /** Сколько байт освободили (size из getInfoAsync). */
  bytes: number;
  /** Файлов в каталоге больше лимита сканирования — прошли только первые. */
  truncated: boolean;
}

/**
 * Временные файлы в cacheDirectory, которые безопасно удалять по возрасту:
 * все они пересоздаются при следующем показе/скачивании. Произвольные имена
 * (сохранённые пользователем файлы, загрузки мини-приложений) под шаблон не
 * попадают и не трогаются.
 */
const AGE_CLEANABLE_PREFIXES = [
  'stk-',
  'sg-sticker-src-',
  'voice-',
  'voice-transcribe-',
  'sg-compress-',
  'blur-',
  'mini-src-',
  'mini-dl-',
  'sg-vthumb-src-',
  'viewer-',
  'video-',
] as const;

/** Никогда не удаляем: неотправленный черновик записи голосового. */
const AGE_PROTECTED_PREFIXES = ['voice-draft-'] as const;

/** Потолок сканирования: cache-каталог плоский, но тысячи файлов не перебираем. */
const AGE_SCAN_CAP = 1000;

const MEDIA_CACHE_PINS_KEY = 'sg:media-cache-pins';

function loadPins(): string[] {
  try {
    const raw = syncKv.getJSON<unknown>(MEDIA_CACHE_PINS_KEY);
    if (!Array.isArray(raw)) return [];
    return raw.filter((v): v is string => typeof v === 'string' && v.length > 0).slice(0, 200);
  } catch {
    return [];
  }
}

/** Закреплённые файлы кэша: возрастная очистка их пропускает. */
export function getPinnedMediaCacheFiles(): string[] {
  return loadPins();
}

export function pinMediaCacheFile(name: string): void {
  const key = name?.trim();
  if (!key) return;
  const pins = loadPins();
  if (pins.includes(key)) return;
  try {
    syncKv.setJSON(MEDIA_CACHE_PINS_KEY, [...pins, key].slice(-200));
  } catch {
    /* ignore */
  }
}

export function unpinMediaCacheFile(name: string): void {
  const key = name?.trim();
  if (!key) return;
  try {
    syncKv.setJSON(MEDIA_CACHE_PINS_KEY, loadPins().filter((p) => p !== key));
  } catch {
    /* ignore */
  }
}

function isAgeCleanableName(name: string): boolean {
  if (AGE_PROTECTED_PREFIXES.some((prefix) => name.startsWith(prefix))) return false;
  return AGE_CLEANABLE_PREFIXES.some((prefix) => name.startsWith(prefix));
}

/**
 * Удалить из cacheDirectory временные файлы медиа старше N дней (по mtime).
 * Web: файлового кэша нет — пустой результат. Закреплённые и черновики
 * пропускаются. Возвращает, сколько проверили/удалили/освободили.
 */
export async function cleanupMediaCacheByAge(
  opts: { maxAgeDays?: MediaKeepDays; now?: number } = {},
): Promise<MediaAgeCleanupResult> {
  const empty: MediaAgeCleanupResult = { scanned: 0, removed: 0, bytes: 0, truncated: false };
  const maxAgeDays = opts.maxAgeDays ?? mediaKeepDays;
  if (!maxAgeDays || maxAgeDays <= 0) return empty;
  // Web: файлового кэша нет, но видео лежат в Cache Storage с lastUsed в индексе.
  // Тот же срок хранения применяем к ним, чтобы настройка работала и в браузере.
  if (Platform.OS === 'web') {
    const cutoff = (opts.now ?? Date.now()) - maxAgeDays * 24 * 60 * 60 * 1000;
    let removed = 0;
    let bytes = 0;
    for (const [key, entry] of [...videoIndex.entries()]) {
      if (!entry.lastUsed || entry.lastUsed >= cutoff) continue;
      videoIndex.delete(key);
      removed += 1;
      bytes += entry.bytes;
      void removeStoredVideo(entry);
    }
    if (removed) persistVideoIndex();
    return { scanned: removed, removed, bytes, truncated: false };
  }
  let FS: any;
  try {
    FS = await import('expo-file-system');
  } catch {
    return empty;
  }
  const dir: string | undefined = FS.cacheDirectory;
  if (!dir || typeof FS.readDirectoryAsync !== 'function') return empty;
  let names: string[];
  try {
    names = await FS.readDirectoryAsync(dir);
  } catch {
    return empty;
  }
  const cutoff = (opts.now ?? Date.now()) - maxAgeDays * 24 * 60 * 60 * 1000;
  const pins = new Set(loadPins());
  const removedNames = new Set<string>();
  let scanned = 0;
  let removed = 0;
  let bytes = 0;
  for (const name of names.slice(0, AGE_SCAN_CAP)) {
    if (!isAgeCleanableName(name) || pins.has(name)) continue;
    try {
      const info = await FS.getInfoAsync(dir + name);
      if (!info?.exists || info.isDirectory) continue;
      scanned += 1;
      // modificationTime у legacy API — секунды Unix. Без времени не удаляем.
      const mtime = Number(info.modificationTime ?? 0) * 1000;
      if (!mtime || mtime >= cutoff) continue;
      await FS.deleteAsync(dir + name, { idempotent: true });
      removed += 1;
      bytes += Number(info.size ?? 0);
      removedNames.add(name);
    } catch {
      /* файл занят или уже удалён — пропускаем */
    }
  }
  // Индекс видео не должен держать записи удалённых файлов: иначе они занимают
  // место в лимите и вытесняют реальные ролики.
  if (removedNames.size) {
    for (const [key, entry] of [...videoIndex.entries()]) {
      if (removedNames.has(entry.name)) videoIndex.delete(key);
    }
    persistVideoIndex();
  }
  // Миниатюры expo-video-thumbnails лежат в подкаталоге VideoThumbnails:
  // после перезапуска постерный LRU пуст, и без этой ветки файлы копились бы вечно.
  try {
    const sub = `${dir}VideoThumbnails`;
    const subNames = await FS.readDirectoryAsync(sub);
    for (const name of subNames.slice(0, AGE_SCAN_CAP)) {
      const path = `${sub}/${name}`;
      const info = await FS.getInfoAsync(path);
      if (!info?.exists || info.isDirectory) continue;
      const mtime = Number(info.modificationTime ?? 0) * 1000;
      if (!mtime || mtime >= cutoff) continue;
      await FS.deleteAsync(path, { idempotent: true });
      removed += 1;
      bytes += Number(info.size ?? 0);
    }
  } catch {
    /* каталога миниатюр нет */
  }
  return { scanned, removed, bytes, truncated: names.length > AGE_SCAN_CAP };
}

let ageCleanupScheduled = false;

/**
 * Один отложенный прогон возрастной очистки за запуск: старт приложения не
 * ждёт файлового сканирования, а кэш чистится через несколько секунд.
 * Повторные вызовы (экраны, повторный импорт) ничего не делают.
 */
export function scheduleMediaCacheAgeCleanup(delayMs = 8000): void {
  if (ageCleanupScheduled) return;
  ageCleanupScheduled = true;
  try {
    setTimeout(() => {
      // Один отложенный проход: пересобрать дисковые индексы, подрезать общий
      // бюджет медиа (если лимит уменьшили) и удалить файлы старше срока хранения.
      void (async () => {
        await refreshMediaDiskStores().catch(() => undefined);
        await applyMediaCacheBudget().catch(() => undefined);
        await cleanupMediaCacheByAge().catch(() => undefined);
      })();
    }, Math.max(0, delayMs));
  } catch {
    /* таймеры недоступны (тесты/сервер) */
  }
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
      return bytesToDataUri(opened.bytes, opened.mime);
    })();
  }
  const hit = cache.get(key);
  if (hit) {
    // Кэш-хит = использование: обновляем метку для глобального LRU (mediaBudget).
    hit.lastUsed = Date.now();
    return Promise.resolve(hit.uri);
  }
  return dedupe(inflight, key, async (): Promise<string | null> => {
    const opened = await openMessageFile(item, opts);
    if (!opened) return null;
    const mime = opened.mime.toLowerCase();
    if (!mime.startsWith('image/')) return null;
    const uri = bytesToDataUri(opened.bytes, mime);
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

/**
 * Память просмотрщика: оставить в общем LRU только `keep` (текущая страница ±1),
 * а записи остальных переданных сообщений вытеснить. Строки data-URI неизменяемы:
 * смонтированные компоненты продолжают показывать свою копию, а кэш не держит
 * лишние мегабайты после ухода на дальнюю страницу или закрытия просмотра.
 * Возвращает число вытесненных записей.
 */
export function releaseMediaCacheOutside(
  items: readonly ViewMessage[],
  keep: readonly ViewMessage[],
): number {
  const keepKeys = new Set<string>();
  for (const item of keep) {
    const key = mediaCacheKey(item);
    if (key) keepKeys.add(key);
  }
  let removed = 0;
  for (const item of items) {
    const key = mediaCacheKey(item);
    if (!key || keepKeys.has(key)) continue;
    if (cache.delete(key)) removed += 1;
  }
  return removed;
}

/* ------------------------------------------------ файл целиком: скачивание/сохранение */

/**
 * Расшифрованный файл сообщения (фото, видео, документ) целиком.
 * В отличие от LRU картинок это разовая полезная нагрузка: держит её вызывающий
 * (компонент/хук) столько, сколько нужно для показа или сохранения.
 */
export interface OpenedMediaFile {
  bytes: Uint8Array;
  mime: string;
  name: string;
}

/** Ошибка отмены: тот же name, что у AbortError в uploader/messaging. */
export function mediaAbortError(): Error {
  const err = new Error('media_aborted');
  (err as Error & { name: string }).name = 'AbortError';
  return err;
}

export function isMediaAbortError(error: unknown): boolean {
  return (error as { name?: string } | null)?.name === 'AbortError';
}

/** data-URI (base64) → байты: обратная операция к buildDataUri (для сохранения из кэша). */
export function dataUriToBytes(uri: string): { bytes: Uint8Array; mime: string } | null {
  const match = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(uri);
  if (!match || !match[2]) return null;
  try {
    const bin = atob(match[3] ?? '');
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return { bytes, mime: match[1] || 'application/octet-stream' };
  } catch {
    return null;
  }
}

/**
 * Положить уже скачанный файл в общий LRU картинок (если это картинка).
 * Нужно, когда загрузку ведёт не loadMediaUri (например, хук с прогрессом/отменой),
 * а остальные пузыри и просмотрщик должны получить мгновенный URI из кэша.
 * Возвращает data-URI для картинок, null для остальных mime.
 */
export function cacheOpenedMedia(item: ViewMessage, opened: OpenedMediaFile): string | null {
  const key = mediaCacheKey(item);
  if (!key) return null;
  const mime = opened.mime.toLowerCase();
  if (!mime.startsWith('image/')) return null;
  const uri = bytesToDataUri(opened.bytes, mime);
  const animated = mime === 'image/gif' || (mime.startsWith('image/webp') && isAnimatedWebp(opened.bytes));
  cache.set(key, { uri, bytesLen: opened.bytes.length, lastUsed: Date.now(), mime, animated });
  return uri;
}

/**
 * Скачать файл сообщения целиком с прогрессом и возможностью отмены.
 * opt.signal реально прерывает сетевой запрос (openMessageFile → XHR), но
 * частичные байты не сохраняются: диапазонного докачивания у транспорта нет,
 * поэтому повтор после отмены начинается с нуля.
 * Видео при этом идёт через дисковый кэш: хит отдаётся без сети, а скачанный
 * ролик сохраняется для пузыря, альбома и просмотрщика.
 */
export async function loadMediaFile(
  item: ViewMessage,
  opts: { onProgress?: (progress: number) => void; signal?: AbortSignal } = {},
): Promise<OpenedMediaFile | null> {
  // Видео сначала ищем в дисковом кэше: повторный показ не тянет файл из сети.
  if ((item.file?.mime ?? '').toLowerCase().startsWith('video/')) {
    const cached = await readCachedVideoFile(item);
    if (cached) {
      opts.onProgress?.(1);
      return cached;
    }
  }
  const opened = await openMessageFile(item, opts);
  if (!opened) return null;
  if (opened.mime.toLowerCase().startsWith('video/')) {
    // Кэшируем расшифрованный ролик: пузырь, альбом и просмотрщик переиспользуют файл.
    await storeVideoFile(item, opened).catch(() => false);
  } else {
    // Картинку кладём в LRU: пузырь, альбом и просмотрщик переиспользуют один URI.
    cacheOpenedMedia(item, opened);
  }
  return opened;
}

/* ------------------------------------------ видео: файловый кэш (LRU + диск) */

/**
 * Видео в байтовый LRU картинок не кладём: ролик в памяти дороже пользы.
 * Кэш двухслойный, но без второго механизма учёта:
 *  - native — расшифрованный файл в cacheDirectory (`video-*`);
 *  - web — Cache Storage (`sg-media-video-v1`), байты переживают перезагрузку.
 * Индекс записей — тот же LruCache из utils/lru: честный лимит по байтам
 * (общий бюджет медиа) и записям, при переполнении старейший файл удаляется.
 */
export const VIDEO_CACHE_MAX_ENTRIES = 400;
const VIDEO_CACHE_INDEX_KEY = 'sg:video-cache-index';
const VIDEO_CACHE_PREFIX = 'video-';
const WEB_VIDEO_CACHE = 'sg-media-video-v1';

interface VideoCacheEntry {
  /** Имя файла (native) или ключ Cache Storage (web). */
  name: string;
  bytes: number;
  lastUsed: number;
}

const videoIndex = new LruCache<string, VideoCacheEntry>({
  maxEntries: VIDEO_CACHE_MAX_ENTRIES,
  maxBytes: cacheMaxBytes,
  sizeOf: (entry) => entry.bytes,
});

(() => {
  try {
    const raw = syncKv.getJSON<unknown>(VIDEO_CACHE_INDEX_KEY);
    if (!Array.isArray(raw)) return;
    for (const row of raw as unknown[]) {
      if (!Array.isArray(row) || row.length !== 2) continue;
      const [key, value] = row as [unknown, unknown];
      if (typeof key !== 'string' || !value || typeof value !== 'object') continue;
      const entry = value as Partial<VideoCacheEntry>;
      if (typeof entry.name !== 'string' || !Number.isFinite(entry.bytes)) continue;
      videoIndex.set(key, {
        name: entry.name,
        bytes: Math.max(0, Number(entry.bytes)),
        lastUsed: Number(entry.lastUsed) || 0,
      });
    }
  } catch {
    /* индекс не прочитался — кэш начнётся заново */
  }
})();

function persistVideoIndex(): void {
  try {
    syncKv.setJSON(VIDEO_CACHE_INDEX_KEY, [...videoIndex.entries()]);
  } catch {
    /* хранилище недоступно — индекс живёт до перезапуска */
  }
}

/**
 * Ключ видео: файл + ключ файла + размер. Один и тот же ролик в пузыре,
 * альбоме и просмотрщике даёт один ключ; размер страхует от коллизии
 * перекодированного файла с тем же objectId.
 */
export function videoCacheKey(item: ViewMessage): string | null {
  const base = mediaCacheKey(item);
  const size = item.file?.size ?? 0;
  if (base) return `${base}:s:${size}`;
  return item.id ? `m:${item.id}:s:${size}` : null;
}

function videoExt(item: ViewMessage, mime: string): string {
  // Сначала MIME: имя файла может быть без расширения или с чужим (clip.bin).
  const m = mime.toLowerCase();
  if (m.includes('webm')) return 'webm';
  if (m.includes('quicktime')) return 'mov';
  if (m.includes('matroska')) return 'mkv';
  if (m.includes('3gpp')) return '3gp';
  if (m.includes('ogg')) return 'ogv';
  if (m.startsWith('video/')) return 'mp4';
  const name = item.file?.name ?? '';
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
  return ext && /^[a-z0-9]{1,5}$/.test(ext) ? ext : 'mp4';
}

function videoFileName(key: string, ext: string): string {
  // Читаемая голова + FNV-хеш всего ключа: длинный ключ (id+base64 ключ+размер)
  // не обрезается до коллизии двух разных роликов.
  let h = 2166136261;
  for (let i = 0; i < key.length; i += 1) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  const hash = (h >>> 0).toString(16);
  const head = key.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40);
  return `${VIDEO_CACHE_PREFIX}${head}-${hash}.${ext}`;
}

/** atob → байты: та же бинарная строка, что у dataUriToBytes, без обёртки data:. */
function b64ToBytes(b64: string): Uint8Array {
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return new Uint8Array(0);
  }
}

function webVideoRequest(name: string): Request {
  // Ключ Cache Storage: свой же origin, чтобы put/match не упирались в
  // cross-origin ответ. Сам URL никогда не запрашивается в сеть.
  const origin = typeof location !== 'undefined' && location.origin ? location.origin : 'https://sg-video-cache.local';
  return new Request(`${origin}/__sg-video-cache__/${encodeURIComponent(name)}`);
}

async function webVideoStore(): Promise<Cache | null> {
  try {
    if (typeof caches === 'undefined') return null;
    return await caches.open(WEB_VIDEO_CACHE);
  } catch {
    return null; // приватный режим/нет Cache Storage: играем без кэша
  }
}

async function removeStoredVideo(entry: VideoCacheEntry): Promise<void> {
  try {
    if (Platform.OS === 'web') {
      const store = await webVideoStore();
      await store?.delete(webVideoRequest(entry.name));
      return;
    }
    const FS: any = await import('expo-file-system');
    const dir: string = FS.cacheDirectory ?? '';
    if (dir) await FS.deleteAsync(dir + entry.name, { idempotent: true });
  } catch {
    /* файл уже удалён */
  }
}

/** Освободить место под новую запись, вытесняя старейшие файлы вместе с диском. */
function reserveVideoSpace(bytes: number): void {
  while (
    videoIndex.size > 0 &&
    ((cacheMaxBytes > 0 && videoIndex.bytes + bytes > cacheMaxBytes) || videoIndex.size >= VIDEO_CACHE_MAX_ENTRIES)
  ) {
    const oldest = videoIndex.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    const entry = videoIndex.peek(oldest);
    videoIndex.delete(oldest);
    if (entry) void removeStoredVideo(entry);
  }
}

/**
 * Готовый источник видео без сети: web — blob URL (вызывающий освобождает),
 * native — путь файла. null — в кэше нет/файл пропал.
 */
export async function getCachedVideoSource(item: ViewMessage): Promise<string | null> {
  const key = videoCacheKey(item);
  if (!key) return null;
  const entry = videoIndex.get(key);
  if (!entry) return null;
  try {
    if (Platform.OS === 'web') {
      const store = await webVideoStore();
      const res = store ? await store.match(webVideoRequest(entry.name)) : undefined;
      if (!res) {
        videoIndex.delete(key);
        persistVideoIndex();
        return null;
      }
      const blob = await res.blob();
      if (!blob.size) return null;
      entry.lastUsed = Date.now();
      persistVideoIndex();
      return URL.createObjectURL(blob);
    }
    const FS: any = await import('expo-file-system');
    const dir: string = FS.cacheDirectory ?? '';
    if (!dir) return null;
    const path = dir + entry.name;
    const info = await FS.getInfoAsync(path);
    if (!info?.exists || info.isDirectory) {
      videoIndex.delete(key);
      persistVideoIndex();
      return null;
    }
    if (entry.bytes > 0 && info.size != null && info.size !== entry.bytes) return null;
    entry.lastUsed = Date.now();
    persistVideoIndex();
    return path;
  } catch {
    return null;
  }
}

/** Байты видео из кэша для inline-плеера/сохранения; null — промах. */
export async function readCachedVideoFile(item: ViewMessage): Promise<OpenedMediaFile | null> {
  const key = videoCacheKey(item);
  if (!key) return null;
  const entry = videoIndex.get(key);
  if (!entry) return null;
  const mime = item.file?.mime || 'video/mp4';
  try {
    if (Platform.OS === 'web') {
      const store = await webVideoStore();
      const res = store ? await store.match(webVideoRequest(entry.name)) : undefined;
      if (!res) {
        videoIndex.delete(key);
        persistVideoIndex();
        return null;
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (!bytes.length) return null;
      entry.lastUsed = Date.now();
      persistVideoIndex();
      return { bytes, mime: res.headers.get('content-type') ?? mime, name: mediaFileName(item) };
    }
    const FS: any = await import('expo-file-system');
    const dir: string = FS.cacheDirectory ?? '';
    if (!dir) return null;
    const path = dir + entry.name;
    const info = await FS.getInfoAsync(path);
    if (!info?.exists) {
      videoIndex.delete(key);
      persistVideoIndex();
      return null;
    }
    if (entry.bytes > 0 && info.size != null && info.size !== entry.bytes) return null;
    const b64 = await FS.readAsStringAsync(path, { encoding: FS.EncodingType?.Base64 ?? 'base64' });
    const bytes = b64ToBytes(String(b64 ?? ''));
    if (!bytes.length) return null;
    entry.lastUsed = Date.now();
    persistVideoIndex();
    return { bytes, mime, name: mediaFileName(item) };
  } catch {
    return null;
  }
}

/**
 * Положить расшифрованное видео в кэш. false — не влезло в лимит или
 * хранилище недоступно (плеер тогда просто играет байты из памяти).
 */
export async function storeVideoFile(item: ViewMessage, opened: OpenedMediaFile): Promise<boolean> {
  const key = videoCacheKey(item);
  const bytes = opened.bytes.length;
  if (!key || !bytes || (cacheMaxBytes > 0 && bytes > cacheMaxBytes)) return false;
  const mime = opened.mime || item.file?.mime || 'video/mp4';
  const name = videoFileName(key, videoExt(item, mime));
  try {
    if (Platform.OS === 'web') {
      const store = await webVideoStore();
      if (!store) return false;
      const blob = new Blob([opened.bytes as unknown as BlobPart], { type: mime });
      const put = () => store.put(webVideoRequest(name), new Response(blob, { headers: { 'content-type': mime } }));
      try {
        await put();
      } catch {
        // Квота Cache Storage кончилась: вытесняем старейшие ролики и пробуем ещё раз.
        // Если и это не помогло — плеер сыграет байты из памяти без кэша.
        reserveVideoSpace(bytes);
        await put();
      }
    } else {
      const FS: any = await import('expo-file-system');
      const dir: string = FS.cacheDirectory ?? '';
      if (!dir) return false;
      const path = dir + name;
      const info = await FS.getInfoAsync(path).catch(() => null);
      if (!info?.exists || info.size !== bytes) {
        const { toB64 } = await import('../../crypto/core');
        await FS.writeAsStringAsync(path, toB64(opened.bytes), { encoding: FS.EncodingType?.Base64 ?? 'base64' });
      }
    }
  } catch {
    return false;
  }
  const prev = videoIndex.peek(key);
  if (prev) videoIndex.delete(key);
  reserveVideoSpace(bytes);
  videoIndex.set(key, { name, bytes, lastUsed: Date.now() });
  if (prev && prev.name !== name) void removeStoredVideo(prev);
  persistVideoIndex();
  return true;
}

/** Временный файл на случай недоступного кэша: просмотр работает, файл уберёт возрастная очистка. */
async function transientVideoPath(item: ViewMessage, opened: OpenedMediaFile): Promise<string | null> {
  try {
    const FS: any = await import('expo-file-system');
    const dir: string = FS.cacheDirectory ?? '';
    if (!dir) return null;
    const path = `${dir}viewer-${Date.now()}-${Math.floor(Math.random() * 1e6)}.${videoExt(item, opened.mime)}`;
    const { toB64 } = await import('../../crypto/core');
    await FS.writeAsStringAsync(path, toB64(opened.bytes), { encoding: FS.EncodingType?.Base64 ?? 'base64' });
    return path;
  } catch {
    return null;
  }
}

/**
 * Источник видео для плеера: хит дискового кэша отдаётся без сети, промах
 * качается один раз и сохраняется. Web — blob URL (revoke у вызывающего),
 * native — путь файла. null — файл не открылся.
 */
export async function loadVideoSource(
  item: ViewMessage,
  opts: { onProgress?: (progress: number) => void; signal?: AbortSignal } = {},
): Promise<string | null> {
  const hit = await getCachedVideoSource(item);
  if (hit) {
    opts.onProgress?.(1);
    return hit;
  }
  const opened = await openMessageFile(item, opts);
  if (!opened) return null;
  const stored = await storeVideoFile(item, opened).catch(() => false);
  if (!stored) {
    // Кэш недоступен (приватный режим/нет места): играем скачанные байты без сохранения.
    if (Platform.OS === 'web') {
      return URL.createObjectURL(new Blob([opened.bytes as unknown as BlobPart], { type: opened.mime || 'video/mp4' }));
    }
    return transientVideoPath(item, opened);
  }
  return getCachedVideoSource(item);
}

/**
 * Статистика кэша видео для экрана «Хранилище»: сколько занимают ролики
 * и какой у кэша предел.
 */
export function getVideoCacheStats(): { bytes: number; count: number; maxBytes: number } {
  return { bytes: videoIndex.bytes, count: videoIndex.size, maxBytes: cacheMaxBytes };
}

/**
 * Полностью очистить кэш видео: файлы/Cache Storage и LRU-индекс.
 * Вызывать при выходе из аккаунта или из «Хранилища» (пока не подключено к UI).
 */
export async function clearVideoCache(): Promise<void> {
  const entries = [...videoIndex.entries()];
  videoIndex.clear();
  persistVideoIndex();
  if (Platform.OS === 'web') {
    try {
      if (typeof caches !== 'undefined') await caches.delete(WEB_VIDEO_CACHE);
      return;
    } catch {
      /* приватный режим */
    }
  }
  await Promise.all(entries.map(([, entry]) => removeStoredVideo(entry)));
}

/** Имя файла медиа-сообщения: серверное имя или нейтральное по mime. */
export function mediaFileName(item: ViewMessage): string {
  const name = item.file?.name;
  if (name) return name;
  const mime = (item.file?.mime ?? '').toLowerCase();
  if (mime.startsWith('image/')) return `photo.${mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg'}`;
  if (mime.startsWith('video/')) return 'video.mp4';
  return 'file';
}

/**
 * Скачать произвольный URL файла (лента/вложения без ключей) с прогрессом и отменой.
 * XHR выбран ради честного прогресса и abort на web и native одинаково;
 * без XMLHttpRequest (тесты/сервер) деградирует к fetch.
 */
export function fetchUrlFile(
  url: string,
  opts: { onProgress?: (progress: number) => void; signal?: AbortSignal; name?: string } = {},
): Promise<OpenedMediaFile | null> {
  const fallbackName = (() => {
    try {
      const path = url.split('?')[0] ?? '';
      const last = path.slice(path.lastIndexOf('/') + 1);
      return last || 'file';
    } catch {
      return 'file';
    }
  })();
  if (typeof XMLHttpRequest === 'undefined') {
    return (async () => {
      const res = await fetch(url, opts.signal ? { signal: opts.signal } : undefined);
      if (!res.ok) return null;
      const mime = res.headers.get('content-type')?.split(';')[0] ?? 'application/octet-stream';
      const bytes = new Uint8Array(await res.arrayBuffer());
      opts.onProgress?.(1);
      return { bytes, mime, name: opts.name ?? fallbackName };
    })();
  }
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      opts.signal?.removeEventListener('abort', onAbort);
      fn();
    };
    const onAbort = () => {
      try {
        xhr.abort();
      } catch {
        /* уже отменён */
      }
      finish(() => reject(mediaAbortError()));
    };
    try {
      xhr.open('GET', url);
      xhr.responseType = 'arraybuffer';
      xhr.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) opts.onProgress?.(Math.min(1, event.loaded / event.total));
      };
      xhr.onload = () => {
        if (xhr.status < 200 || xhr.status >= 300 || !xhr.response) {
          finish(() => resolve(null));
          return;
        }
        const mime = (xhr.getResponseHeader('content-type') ?? '').split(';')[0] || 'application/octet-stream';
        opts.onProgress?.(1);
        finish(() => resolve({ bytes: new Uint8Array(xhr.response as ArrayBuffer), mime, name: opts.name ?? fallbackName }));
      };
      xhr.onerror = () => finish(() => resolve(null));
      xhr.onabort = () => finish(() => reject(mediaAbortError()));
      if (opts.signal) {
        if (opts.signal.aborted) {
          onAbort();
          return;
        }
        opts.signal.addEventListener('abort', onAbort);
      }
      xhr.send();
    } catch {
      finish(() => resolve(null));
    }
  });
}

/**
 * Первый кадр видео → сжатый JPEG.
 *  - web: <video> + canvas, результат data-URI;
 *  - native: expo-video-thumbnails, результат — путь файла в cacheDirectory.
 * null — кадр не получился (вызывающий показывает иконку/заглушку).
 */
export function captureVideoPoster(uri: string, atSec = 0.2): Promise<string | null> {
  if (typeof document === 'undefined') {
    // Native: time в миллисекундах, 0 — самый первый кадр.
    return (async () => {
      try {
        const VT = await import('expo-video-thumbnails');
        const res = await VT.getThumbnailAsync(uri, { time: Math.max(0, Math.round(atSec * 1000)), quality: 0.6 });
        return res?.uri ?? null;
      } catch {
        return null;
      }
    })();
  }
  return new Promise((resolve) => {
    let settled = false;
    const done = (value: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        probe.removeAttribute('src');
        probe.load();
      } catch {
        /* элемент уже отвязан */
      }
      resolve(value);
    };
    const probe = document.createElement('video');
    probe.preload = 'metadata';
    probe.muted = true;
    probe.playsInline = true;
    const timer = setTimeout(() => done(null), 5000);
    probe.onerror = () => done(null);
    probe.onloadeddata = () => {
      try {
        probe.currentTime = Math.min(atSec, Math.max(0, (probe.duration || 1) / 20));
      } catch {
        done(null);
      }
    };
    probe.onseeked = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = probe.videoWidth || 320;
        canvas.height = probe.videoHeight || 180;
        const ctx = canvas.getContext('2d');
        if (!ctx || !canvas.width || !canvas.height) {
          done(null);
          return;
        }
        ctx.drawImage(probe, 0, 0, canvas.width, canvas.height);
        done(canvas.toDataURL('image/jpeg', 0.7));
      } catch {
        done(null);
      }
    };
    probe.src = uri;
  });
}

/** Готовые постеры видео (первый кадр): data-URI дешевле держать, чем пересчитывать. */
const posterCache = new Map<string, string>();
const POSTER_CACHE_MAX = 12;

export function getVideoPoster(key: string): string | null {
  const hit = posterCache.get(key);
  if (!hit) return null;
  // Касание: Map хранит порядок вставки, свежий постер переезжает в хвост.
  posterCache.delete(key);
  posterCache.set(key, hit);
  return hit;
}

/** Выкинуть постер из кэша; native-файл миниатюры чистим, data-URI web не трогаем. */
function dropPoster(key: string): void {
  const value = posterCache.get(key);
  posterCache.delete(key);
  if (!value || value.startsWith('data:')) return;
  void import('expo-file-system')
    .then((FS) => FS.deleteAsync(value, { idempotent: true }))
    .catch(() => undefined);
}

/** Снять первый кадр и запомнить его; повторный вызов для того же ключа кадр не пересчитывает. */
export async function loadVideoPoster(key: string, uri: string): Promise<string | null> {
  const hit = getVideoPoster(key);
  if (hit) return hit;
  const made = await captureVideoPoster(uri);
  if (!made) return null;
  while (posterCache.size >= POSTER_CACHE_MAX) {
    const oldest = posterCache.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    dropPoster(oldest);
  }
  posterCache.set(key, made);
  return made;
}

/* -------------------------------------- регистрация видов в общем бюджете медиа */

/**
 * Единый бюджет: фото (память) и видео (диск/Cache Storage) отдают свои
 * индексы координатору mediaBudget. Голосовые, стикеры и мини-приложения
 * регистрируются из своих модулей.
 */
registerMediaStore({
  id: 'image-memory',
  kind: 'image',
  bytes: () => cache.bytes,
  count: () => cache.size,
  oldest: () => {
    const key = cache.keys().next().value as string | undefined;
    if (key === undefined) return null;
    return { key, lastUsed: cache.peek(key)?.lastUsed ?? 0 };
  },
  evictOldest: () => {
    const key = cache.keys().next().value as string | undefined;
    if (key === undefined) return 0;
    const entry = cache.peek(key);
    cache.delete(key);
    return entry?.bytesLen ?? 0;
  },
  clear: () => cache.clear(),
});

registerMediaStore({
  id: 'video-disk',
  kind: 'video',
  bytes: () => videoIndex.bytes,
  count: () => videoIndex.size,
  oldest: () => {
    const key = videoIndex.keys().next().value as string | undefined;
    if (key === undefined) return null;
    return { key, lastUsed: videoIndex.peek(key)?.lastUsed ?? 0 };
  },
  evictOldest: () => {
    const key = videoIndex.keys().next().value as string | undefined;
    if (key === undefined) return 0;
    const entry = videoIndex.peek(key);
    videoIndex.delete(key);
    if (entry) void removeStoredVideo(entry);
    persistVideoIndex();
    return entry?.bytes ?? 0;
  },
  clear: () => {
    void clearVideoCache();
  },
});
