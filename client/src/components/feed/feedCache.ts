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
