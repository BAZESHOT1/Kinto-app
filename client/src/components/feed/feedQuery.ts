/**
 * Точечные патчи кэша ленты.
 *
 * Ключ один (['feed']), данные — InfiniteData страниц. Патч заменяет ТОЛЬКО
 * затронутые объекты постов: остальные сохраняют identity, поэтому
 * memo-строки FlashList с неизменным post не перерисовываются. Так подписка
 * на канал (или будущий patch реакций) обновляет одну карточку, а не весь
 * список.
 */
import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import type { FeedChannel, FeedPage, FeedReaction } from './feedTypes';

export const FEED_QUERY_KEY = ['feed'] as const;

type FeedPages = InfiniteData<FeedPage, string>;

function mapPages(old: FeedPages | undefined, fn: (post: FeedPage['posts'][number]) => FeedPage['posts'][number]): FeedPages | undefined {
  if (!old) return old;
  return {
    ...old,
    pages: old.pages.map((page) => ({ ...page, posts: page.posts.map(fn) })),
  };
}

/** Пометить канал подписанным во всех уже загруженных постах. */
export function patchFeedChannel(qc: QueryClient, channelId: string, patch: Partial<FeedChannel>): void {
  if (!channelId) return;
  qc.setQueryData<FeedPages>(FEED_QUERY_KEY, (old) =>
    mapPages(old, (post) =>
      post.channel.id === channelId ? { ...post, channel: { ...post.channel, ...patch } } : post,
    ),
  );
}

/** Счётчик комментариев на карточке ленты: после отправки/удаления в обсуждении. */
export function patchFeedCommentsCount(qc: QueryClient, postId: string, count: number): void {
  if (!postId) return;
  const next = Math.max(0, Math.round(count));
  qc.setQueryData<FeedPages>(FEED_QUERY_KEY, (old) =>
    mapPages(old, (post) => (post.id === postId ? { ...post, commentsCount: next } : post)),
  );
}

/**
 * Точечная замена агрегатов реакций у одного поста (оптимистично и после
 * ответа Hub). Остальные посты сохраняют identity.
 */
export function patchFeedReactions(
  qc: QueryClient,
  postId: string,
  reactions: FeedReaction[],
  total?: number,
): void {
  if (!postId) return;
  qc.setQueryData<FeedPages>(FEED_QUERY_KEY, (old) =>
    mapPages(old, (post) =>
      post.id === postId
        ? { ...post, reactions, ...(total !== undefined ? { reactionsTotal: total } : {}) }
        : post,
    ),
  );
}

/** Просмотры поста: после отметки /view при открытии обсуждения. */
export function patchFeedViews(qc: QueryClient, postId: string, views: number): void {
  if (!postId || !Number.isFinite(views)) return;
  const next = Math.max(0, Math.round(views));
  qc.setQueryData<FeedPages>(FEED_QUERY_KEY, (old) =>
    mapPages(old, (post) => (post.id === postId ? { ...post, views: next } : post)),
  );
}

/** Есть ли пост в уже загруженном кэше ленты (для дешёвых проверок). */
export function hasFeedPost(qc: QueryClient, postId: string): boolean {
  const data = qc.getQueryData<FeedPages>(FEED_QUERY_KEY);
  if (!data) return false;
  return data.pages.some((page) => page.posts.some((post) => post.id === postId));
}

/**
 * Realtime-событие реакции на сообщение:
 *  - если Hub прислал готовые агрегаты (event.reactions) — патчим один пост;
 *  - иначе перечитываем ленту, но только когда этот пост в ней есть: реакция в
 *    чужом чате не должна дёргать ленту.
 */
export function noteFeedReaction(
  qc: QueryClient,
  postId: string,
  reactions?: FeedReaction[],
): void {
  if (!postId || !hasFeedPost(qc, postId)) return;
  if (reactions?.length) {
    const total = reactions.reduce((sum, r) => sum + r.count, 0);
    patchFeedReactions(qc, postId, reactions, total);
    return;
  }
  void qc.invalidateQueries({ queryKey: FEED_QUERY_KEY });
}

/**
 * Оптимистичное переключение реакции поста: возвращает новое состояние
 * (для отката вызывающий сохраняет предыдущее) и не трогает сеть.
 */
export function optimisticToggleReaction(
  reactions: FeedReaction[],
  emoji: string,
  mine: boolean,
): { reactions: FeedReaction[]; total: number } {
  const existing = reactions.find((r) => r.emoji === emoji);
  const next = mine
    ? existing && existing.count > 1
      ? reactions.map((r) => (r.emoji === emoji ? { ...r, count: r.count - 1, mine: false } : r))
      : reactions.filter((r) => r.emoji !== emoji)
    : existing
      ? reactions.map((r) => (r.emoji === emoji ? { ...r, count: r.count + 1, mine: true } : r))
      : [...reactions, { emoji, count: 1, mine: true }];
  return { reactions: next, total: next.reduce((sum, r) => sum + r.count, 0) };
}
