/**
 * Офлайн-снимок первой страницы ленты.
 *
 * Тот же приём, что у витрины Mini: последний успешный ответ лежит в syncKv
 * (web — hydrated Map поверх localStorage, native — MMKV), поэтому первый кадр
 * /feed рендерится из снимка синхронно, а сеть в фоне заменяет его свежим.
 * При чтении данные ещё раз прогоняются через нормализацию: хранилище может
 * быть повреждено или устареть после смены формата.
 *
 * Кап: 30 постов и ~300 КБ на снимок, хвост режется с конца.
 */
import { syncKv } from '../../storage/kv';
import { normalizeFeedPost, type FeedPage, type FeedPost } from './feedTypes';

export const FEED_CACHE_KEY = 'sg:feed-v1';
const MAX_POSTS = 30;
const MAX_CHARS = 300_000;

interface FeedSnapshot {
  at?: number;
  nextCursor?: string;
  posts?: unknown[];
}

/** Снимок первой страницы и время, когда он был сохранён. */
export interface CachedFeedSnapshot {
  page: FeedPage;
  /**
   * Мс эпохи сохранения (0 у старых/битых снимков). Идёт в
   * initialDataUpdatedAt: свежий снимок react-query не считает протухшим,
   * поэтому открытие «Ленты» не запускает сеть на первом кадре.
   */
  at: number;
}

/** Первая страница из syncKv вместе со временем снимка; null — нет или битый. */
export function getCachedFeedSnapshot(): CachedFeedSnapshot | null {
  try {
    const raw = syncKv.getJSON<FeedSnapshot>(FEED_CACHE_KEY);
    if (!raw || !Array.isArray(raw.posts)) return null;
    const posts: FeedPost[] = [];
    for (const p of raw.posts) {
      const post = normalizeFeedPost(p);
      if (post) posts.push(post);
    }
    if (!posts.length) return null;
    const nextCursor = typeof raw.nextCursor === 'string' && raw.nextCursor ? raw.nextCursor : undefined;
    // Снимок «из будущего» (сбитые часы) не должен считаться свежим вечно.
    const at = typeof raw.at === 'number' && Number.isFinite(raw.at) && raw.at > 0
      ? Math.min(raw.at, Date.now())
      : 0;
    return { page: { posts, ...(nextCursor ? { nextCursor } : {}) }, at };
  } catch {
    return null;
  }
}

/** Первая страница из syncKv; null — снимка нет или он пуст/битый. */
export function getCachedFeedPage(): FeedPage | null {
  return getCachedFeedSnapshot()?.page ?? null;
}

/* ----------------------- позиция чтения (якорь прокрутки) ------------------ */

/** Ключ якоря прокрутки ленты в syncKv. */
export const FEED_ANCHOR_KEY = 'sg:feed-anchor-v1';
/** Сколько id после якоря храним: нужен запас, чтобы после фильтра просмотренного
 *  найти первый непросмотренный пост после места чтения. */
const MAX_ANCHOR_AFTER = 50;

/**
 * Якорь прокрутки: первый видимый пост и его индекс в показанном списке на
 * момент ухода с ленты, плюс следующие id (до 50) для восстановления после
 * того, как якорный пост будет отфильтрован, и точное смещение прокрутки.
 *
 * offsetY нужен для возврата внутри одной сессии: если список не менялся
 * сверху, scrollToOffset(offsetY) ставит пользователя ровно туда, где он был
 * (scrollToIndex с viewPosition 0 привёл бы только к верхушке якорного поста).
 * После перезапуска приложения список может сдвинуться (новые посты сверху),
 * поэтому тогда честнее восстановление по id/индексу.
 */
export interface FeedScrollAnchor {
  id: string;
  index: number;
  afterIds: string[];
  at: number;
  /** Смещение прокрутки списка в момент сохранения, px (нет у старых якорей). */
  offsetY?: number;
}

/** Сохранённый якорь из syncKv; null — нет или битый. */
export function getFeedAnchor(): FeedScrollAnchor | null {
  try {
    const raw = syncKv.getJSON<Partial<FeedScrollAnchor> & { afterIds?: unknown }>(FEED_ANCHOR_KEY);
    if (!raw || typeof raw.id !== 'string' || !raw.id) return null;
    const afterIds = Array.isArray(raw.afterIds)
      ? raw.afterIds.filter((v): v is string => typeof v === 'string' && Boolean(v)).slice(0, MAX_ANCHOR_AFTER)
      : [];
    const index = typeof raw.index === 'number' && Number.isFinite(raw.index) && raw.index >= 0 ? Math.floor(raw.index) : 0;
    const at = typeof raw.at === 'number' && Number.isFinite(raw.at) ? raw.at : 0;
    const offsetY =
      typeof raw.offsetY === 'number' && Number.isFinite(raw.offsetY) && raw.offsetY >= 0
        ? raw.offsetY
        : undefined;
    return { id: raw.id, index, afterIds, at, ...(offsetY !== undefined ? { offsetY } : {}) };
  } catch {
    return null;
  }
}

/** Запомнить позицию чтения (вызывает экран при уходе с ленты/в фон/с выгрузки). */
export function saveFeedAnchor(anchor: FeedScrollAnchor | null | undefined): void {
  try {
    if (!anchor || typeof anchor.id !== 'string' || !anchor.id) return;
    const offsetY =
      typeof anchor.offsetY === 'number' && Number.isFinite(anchor.offsetY) && anchor.offsetY >= 0
        ? Math.round(anchor.offsetY)
        : undefined;
    const clean: FeedScrollAnchor = {
      id: anchor.id,
      index: Math.max(0, Math.floor(anchor.index) || 0),
      afterIds: (anchor.afterIds ?? []).filter((v) => typeof v === 'string' && Boolean(v)).slice(0, MAX_ANCHOR_AFTER),
      at: anchor.at && Number.isFinite(anchor.at) ? anchor.at : Date.now(),
      ...(offsetY !== undefined ? { offsetY } : {}),
    };
    syncKv.setJSON(FEED_ANCHOR_KEY, clean);
  } catch {
    /* хранилище недоступно — позиция просто не восстановится */
  }
}

/** Сохранить первую страницу ленты (вызывает экран после успешного ответа). */
export function saveFeedPage(page: FeedPage | null | undefined): void {
  try {
    if (!page || !Array.isArray(page.posts) || !page.posts.length) return;
    const posts = page.posts.slice(0, MAX_POSTS);
    const nextCursor = page.nextCursor;
    let payload = JSON.stringify({ at: Date.now(), nextCursor, posts } satisfies FeedSnapshot);
    while (payload.length > MAX_CHARS && posts.length > 1) {
      posts.pop();
      payload = JSON.stringify({ at: Date.now(), nextCursor, posts } satisfies FeedSnapshot);
    }
    if (payload.length > MAX_CHARS) return;
    syncKv.setString(FEED_CACHE_KEY, payload);
  } catch {
    /* хранилище недоступно — снимок просто не обновится */
  }
}

/**
 * Забыть снимок первой страницы и позицию чтения: выход из аккаунта не
 * должен оставлять посты прошлого пользователя следующему входу на этом
 * устройстве. Кэш react-query чистит вызывающий (data/auth.ts).
 */
export function clearFeedSnapshot(): void {
  try {
    syncKv.delete(FEED_CACHE_KEY);
    syncKv.delete(FEED_ANCHOR_KEY);
  } catch {
    /* хранилище недоступно — нечего чистить */
  }
}
