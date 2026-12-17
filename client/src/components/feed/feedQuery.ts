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
import type { FeedChannel, FeedPage } from './feedTypes';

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
