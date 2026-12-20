/**
 * Офлайн-снимок ленты: несколько страниц для чтения без сети.
 *
 * Тот же приём, что у витрины Mini: последние успешные страницы лежат в syncKv
 * (web — hydrated Map поверх localStorage, native — MMKV), поэтому первый кадр
 * /feed рендерится из снимка синхронно, а сеть в фоне заменяет его свежим.
 * Хранится не одна первая страница, а до MAX_SNAPSHOT_PAGES страниц вместе с
 * pageParams (курсорами), чтобы после возврата в сеть пагинация продолжалась
 * с того же места, а не с начала. При чтении данные ещё раз прогоняются через
 * нормализацию: хранилище может быть повреждено или устареть после смены формата.
 *
 * Кап: 60 постов и ~600 КБ на весь снимок, хвост (старые страницы и посты)
 * режется с конца; первая страница важнее последней. Старый формат v1
 * (одна страница, {posts,nextCursor}) читается как одна страница.
 */
import { syncKv } from '../../storage/kv';
import { normalizeFeedPost, type FeedPage, type FeedPost } from './feedTypes';

export const FEED_CACHE_KEY = 'sg:feed-v1';
/** Сколько страниц держим офлайн: первая + две следующие — реальный запас чтения. */
export const MAX_SNAPSHOT_PAGES = 3;
/** Потолок постов в снимке: страницы обрезаются с хвоста. */
const MAX_POSTS = 60;
const MAX_CHARS = 600_000;

/** Страница в снимке: тот же FeedPage, но посты ещё не нормализованы. */
interface FeedSnapshotPage {
  posts?: unknown[];
  nextCursor?: string;
}

interface FeedSnapshot {
  at?: number;
  /** v2: страницы в порядке ленты. */
  pages?: FeedSnapshotPage[];
  /** v2: параметры страниц (курсоры) для продолжения пагинации. */
  pageParams?: unknown[];
  /** v1: одна первая страница. */
  posts?: unknown[];
  nextCursor?: string;
}

/** Снимок ленты (страницы + параметры) и время, когда он был сохранён. */
export interface CachedFeedSnapshot {
  pages: FeedPage[];
  pageParams: string[];
  /**
   * Мс эпохи сохранения (0 у старых/битых снимков). Идёт в
   * initialDataUpdatedAt: свежий снимок react-query не считает протухшим,
   * поэтому открытие «Ленты» не запускает сеть на первом кадре.
   */
  at: number;
}

function normalizeSnapshotPage(raw: FeedSnapshotPage | undefined): FeedPage | null {
  if (!raw || !Array.isArray(raw.posts)) return null;
  const posts: FeedPost[] = [];
  for (const p of raw.posts) {
    const post = normalizeFeedPost(p);
    if (post) posts.push(post);
  }
  if (!posts.length) return null;
  const nextCursor = typeof raw.nextCursor === 'string' && raw.nextCursor ? raw.nextCursor : undefined;
  return { posts, ...(nextCursor ? { nextCursor } : {}) };
}

/** Снимок ленты из syncKv вместе со временем; null — нет или битый. */
export function getCachedFeedSnapshot(): CachedFeedSnapshot | null {
  try {
    const raw = syncKv.getJSON<FeedSnapshot>(FEED_CACHE_KEY);
    if (!raw) return null;
    // v1: одна страница {posts,nextCursor}; v2: {pages,pageParams}.
    const rawPages: FeedSnapshotPage[] = Array.isArray(raw.pages)
      ? raw.pages
      : Array.isArray(raw.posts)
        ? [{ posts: raw.posts, nextCursor: raw.nextCursor }]
        : [];
    const pages: FeedPage[] = [];
    for (const item of rawPages.slice(0, MAX_SNAPSHOT_PAGES)) {
      const page = normalizeSnapshotPage(item);
      if (!page) break; // дыра в цепочке: дальше не продолжаем
      pages.push(page);
    }
    if (!pages.length) return null;
    // pageParams выравниваем по страницам: первый параметр всегда '', дальше
    // курсор предыдущей страницы (или сохранённый параметр, если он строка).
    const storedParams = Array.isArray(raw.pageParams) ? raw.pageParams : [];
    const pageParams: string[] = [''];
    for (let i = 1; i < pages.length; i += 1) {
      const stored = storedParams[i];
      const param = typeof stored === 'string' && stored ? stored : pages[i - 1]?.nextCursor;
      if (!param) {
        pages.length = i; // продолжение невозможно: оставляем согласованный префикс
        break;
      }
      pageParams.push(param);
    }
    // Снимок «из будущего» (сбитые часы) не должен считаться свежим вечно.
    const at = typeof raw.at === 'number' && Number.isFinite(raw.at) && raw.at > 0
      ? Math.min(raw.at, Date.now())
      : 0;
    return { pages, pageParams, at };
  } catch {
    return null;
  }
}

/** Первая страница из syncKv; null — снимка нет или он пуст/битый. */
export function getCachedFeedPage(): FeedPage | null {
  return getCachedFeedSnapshot()?.pages[0] ?? null;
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

/**
 * Сохранить снимок ленты для офлайна (вызывает экран после успешных ответов и
 * при уходе в фон, а также слияние/перестройка первой страницы).
 *
 * Хвост режется в два прохода: сначала целые страницы (старые), потом посты
 * последней оставшейся — первая страница всегда важнее. pageParams обрезаются
 * вместе со страницами, чтобы продолжение пагинации осталось согласованным.
 */
export function saveFeedSnapshot(
  data: { pages: readonly FeedPage[]; pageParams: readonly string[] } | null | undefined,
): void {
  try {
    if (!data || !Array.isArray(data.pages) || !data.pages.length) return;
    const pages: FeedSnapshotPage[] = [];
    let count = 0;
    for (const page of data.pages.slice(0, MAX_SNAPSHOT_PAGES)) {
      const posts = (page.posts ?? []).slice(0, Math.max(0, MAX_POSTS - count));
      if (!posts.length) break;
      count += posts.length;
      pages.push({ posts, ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) });
      if (count >= MAX_POSTS) break;
    }
    if (!pages.length) return;
    const pageParams = data.pageParams.slice(0, pages.length).map((p, i) => (i === 0 ? '' : p));
    while (pageParams.length < pages.length) {
      pageParams.push(pages[pageParams.length - 1]?.nextCursor ?? '');
    }
    const build = (): string => JSON.stringify({ at: Date.now(), pages, pageParams } satisfies FeedSnapshot);
    let payload = build();
    while (payload.length > MAX_CHARS && pages.length > 1) {
      pages.pop();
      pageParams.pop();
      payload = build();
    }
    while (payload.length > MAX_CHARS && (pages[0]?.posts?.length ?? 0) > 1) {
      pages[0]!.posts!.pop();
      payload = build();
    }
    if (payload.length > MAX_CHARS) return;
    syncKv.setString(FEED_CACHE_KEY, payload);
  } catch {
    /* хранилище недоступно — снимок просто не обновится */
  }
}

/**
 * Забыть снимок ленты и позицию чтения: выход из аккаунта не должен
 * оставлять посты прошлого пользователя следующему входу на этом устройстве.
 * Кэш react-query чистит вызывающий (data/auth.ts).
 */
export function clearFeedSnapshot(): void {
  try {
    syncKv.delete(FEED_CACHE_KEY);
    syncKv.delete(FEED_ANCHOR_KEY);
  } catch {
    /* хранилище недоступно — нечего чистить */
  }
}
