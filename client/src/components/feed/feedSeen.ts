/**
 * Локальный кэш просмотренных постов ленты.
 *
 * Зачем: Hub уже ведёт feed_seen и исключает показанное из «случайного» пула,
 * но рекомендательные пулы (S/P/U) курсорные и могут повторить пост, а после
 * переработки старых серверных отметок случайный пул снова отдаёт старьё.
 * Поэтому клиент держит свой список id в syncKv (web — localStorage, native —
 * MMKV) и убирает уже виденное из ОТРИСОВАННОГО списка, оставляя посты в кэше
 * react-query: страницы и позиции прокрутки не меняются.
 *
 * Снимок на монтирование экрана статичен: отметки, сделанные во время текущей
 * сессии, сохраняются, но не прячут карточки из-под пальца. Фильтр применяется
 * только к тому, что было просмотрено в прошлых сессиях.
 *
 * Формат хранения: JSON-массив id, свежие в конце. Кап 5000: id поста ~36
 * символов, это ~200 КБ на устройстве; запись идёт пачками (видимость
 * дёргается на каждый кадр прокрутки), с дебаунсом и компакцией.
 */
import { syncKv } from '../../storage/kv';

export const FEED_SEEN_KEY = 'sg:feed-seen-v1';
/** Сколько id помним: с запасом больше серверного окна переработки (2000). */
export const MAX_FEED_SEEN = 5000;
/** Пачка отметок: прокрутка не должна писать на диск на каждый кадр. */
const FLUSH_DELAY_MS = 1000;

let loaded = false;
/** Старые → новые; между сбросами на диск может содержать дубли. */
let order: string[] = [];
let known = new Set<string>();
let dirty = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function load(): void {
  if (loaded) return;
  loaded = true;
  try {
    const raw = syncKv.getJSON<unknown>(FEED_SEEN_KEY);
    if (!Array.isArray(raw)) return;
    const seen = new Set<string>();
    const list: string[] = [];
    for (const value of raw) {
      if (typeof value !== 'string' || !value || seen.has(value)) continue;
      seen.add(value);
      list.push(value);
    }
    // Хвост важнее: свежие отметки в конце, старые отрезаются капом.
    order = list.slice(-MAX_FEED_SEEN);
    known = new Set(order);
  } catch {
    /* хранилище недоступно — кэш живёт в памяти до перезапуска */
  }
}

/** Уникальные id от свежих к старым, не больше капа. */
function compact(): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = order.length - 1; i >= 0; i -= 1) {
    const id = order[i]!;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= MAX_FEED_SEEN) break;
  }
  return out.reverse();
}

function flush(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (!dirty) return;
  dirty = false;
  try {
    order = compact();
    known = new Set(order);
    syncKv.setJSON(FEED_SEEN_KEY, order);
  } catch {
    /* запись не удалась: в памяти отметки остаются */
  }
}

/**
 * Снимок просмотренного для фильтра текущей сессии. Возвращается копия:
 * последующие отметки не должны менять уже отрисованный список.
 */
export function getFeedSeenSnapshot(): Set<string> {
  load();
  return new Set(known);
}

let launchSnapshot: Set<string> | null = null;

/**
 * Снимок просмотренного на запуск приложения: берётся один раз за процесс и
 * больше не меняется. Экран ленты использует его как baseline весь запуск,
 * поэтому возврат на ленту (в том числе после перемонтирования экрана) не
 * прячет посты, просмотренные в этом же запуске, и позиция чтения не теряется.
 * Новые посты при каждом запуске приходят сверху и в снимок не входят.
 */
export function getFeedSeenAtLaunch(): Set<string> {
  if (!launchSnapshot) launchSnapshot = getFeedSeenSnapshot();
  return launchSnapshot;
}

/** Отметить посты просмотренными. Дешёвая операция: диск пишется пачкой. */
export function markFeedPostSeen(ids: readonly string[]): void {
  load();
  let added = false;
  for (const id of ids) {
    if (!id || known.has(id)) continue;
    known.add(id);
    order.push(id);
    dirty = true;
    added = true;
  }
  if (!added) return;
  // Между сбросами массив не должен расти бесконечно: компакция на месте.
  if (order.length > MAX_FEED_SEEN * 2) order = compact();
  if (flushTimer === null) flushTimer = setTimeout(flush, FLUSH_DELAY_MS);
}

/** Досбросить накопленные отметки (уход с экрана/выгрузка страницы). */
export function flushFeedSeen(): void {
  flush();
}
