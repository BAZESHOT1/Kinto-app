/**
 * Кэш последнего успешного запуска мини-приложений — для офлайн-входа без Hub.
 *
 * Записывается в момент успешного launch POST (тикет выдан, origin приложения был
 * достижим): url/origin кадра и снапшот прав (declared/granted/denied) на этот момент.
 * Сам тикет намеренно НЕ хранится: он одноразовый и живёт 120 секунд, офлайн-init
 * уходит приложению как { ticket: null, offline: true } — страница при этом может
 * подняться из HTTP-кэша WebView/iframe, а её вызовы моста хост fast-fail'ит с 'offline'.
 *
 * Хранилище: syncKv, ключ sg:mini-launch-v2 — карта appId -> запись, максимум 20,
 * вытеснение LRU по lastLaunchedAt. Гранты — собственные выборы пользователя на этом
 * устройстве, хранение локальное допустимо; при следующем онлайн-запуске запись
 * перезаписывается актуальными данными Hub (в т.ч. если приложение сменило origin).
 */
import { syncKv } from '../storage/kv';

export const MINI_LAUNCH_CACHE_KEY = 'sg:mini-launch-v2';
export const MINI_LAUNCH_CACHE_MAX = 20;

export interface MiniLaunchCacheEntry {
  /** Полный URL кадра из успешного launch-ответа Hub. */
  url: string;
  origin: string;
  name: string;
  iconUrl?: string | null;
  declared: string[];
  granted: string[];
  denied: string[];
  lastLaunchedAt: number;
}

type CacheMap = Record<string, MiniLaunchCacheEntry>;

function strList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

function sanitize(v: unknown): MiniLaunchCacheEntry | null {
  if (!v || typeof v !== 'object') return null;
  const e = v as Record<string, unknown>;
  if (typeof e.url !== 'string' || !e.url || typeof e.origin !== 'string' || !e.origin) return null;
  return {
    url: e.url,
    origin: e.origin,
    name: typeof e.name === 'string' ? e.name : '',
    iconUrl: typeof e.iconUrl === 'string' ? e.iconUrl : null,
    declared: strList(e.declared),
    granted: strList(e.granted),
    denied: strList(e.denied),
    lastLaunchedAt: typeof e.lastLaunchedAt === 'number' && Number.isFinite(e.lastLaunchedAt) ? e.lastLaunchedAt : 0,
  };
}

function readCache(): CacheMap {
  try {
    const raw = syncKv.getJSON<unknown>(MINI_LAUNCH_CACHE_KEY);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: CacheMap = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const e = sanitize(v);
      if (e) out[k] = e;
    }
    return out;
  } catch {
    return {};
  }
}

/** Порядок в хранилище: свежие первыми; размер обрезается до MINI_LAUNCH_CACHE_MAX. */
function writeCache(map: CacheMap): void {
  const ids = Object.keys(map)
    .sort((x, y) => map[y].lastLaunchedAt - map[x].lastLaunchedAt)
    .slice(0, MINI_LAUNCH_CACHE_MAX);
  const out: CacheMap = {};
  for (const id of ids) out[id] = map[id];
  try {
    syncKv.setJSON(MINI_LAUNCH_CACHE_KEY, out);
  } catch {
    /* хранилище недоступно — кэш просто не обновится */
  }
}

/** Запись последнего успешного запуска приложения или null, если запуска не было. */
export function getMiniLaunchCacheEntry(appId: string): MiniLaunchCacheEntry | null {
  if (!appId) return null;
  return readCache()[appId] ?? null;
}

/** Записать успешный запуск (вызывается по факту выданного тикета, не по факту загрузки кадра). */
export function recordMiniLaunchCache(
  appId: string,
  entry: Omit<MiniLaunchCacheEntry, 'lastLaunchedAt'>,
): void {
  if (!appId) return;
  const clean = sanitize({ ...entry, lastLaunchedAt: Date.now() });
  if (!clean) return;
  const map = readCache();
  map[appId] = clean;
  writeCache(map);
}
