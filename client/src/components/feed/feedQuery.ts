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

/**
 * Окно свежести ленты. Одно значение на два места:
 *  - staleTime запроса: в этом окне react-query не ходит в сеть при монтировании;
 *  - дебаунс принудительного обновления при открытии: «открыл → вышел → снова
 *    открыл» не должно каждый раз стоить секунду сетевого запроса.
 * Политика «свежая подборка при открытии» сохраняется: по истечении окна
 * первая страница обновляется в фоне, поверх уже показанных постов.
 */
export const FEED_STALE_MS = 60_000;

/**
 * Пора ли обновлять первую страницу: ни один fetch не в полёте (иначе он и
 * принесёт свежее) и данные старше окна свежести. Живое состояние запроса, а
 * не снимок из рендера: fetch мог стартовать в этом же кадре до нашего эффекта.
 */
export function feedRefreshDue(qc: QueryClient, now = Date.now()): boolean {
  const state = qc.getQueryState(FEED_QUERY_KEY);
  if (state?.fetchStatus === 'fetching') return false;
  return now - (state?.dataUpdatedAt ?? 0) >= FEED_STALE_MS;
}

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

/**
 * Свежая первая страница «Подборки» без ожидания сети: старые данные остаются
 * на экране, пока новый ответ не придёт (аналог placeholderData).
 *
 *  - reset=true — пользователь у верха списка: подборка заменяется целиком,
 *    курсор сбрасывается к началу;
 *  - reset=false — пользователь читает глубже: обновляем только первую
 *    страницу, остальные страницы и позиция прокрутки сохраняются.
 *
 * Свежая страница должна быть уже нормализована (normalizeFeedPage).
 */
export function replaceFeedFirstPage(qc: QueryClient, page: FeedPage, reset: boolean): void {
  qc.setQueryData<FeedPages>(FEED_QUERY_KEY, (old) => {
    if (!old || reset || old.pages.length <= 1) return { pages: [page], pageParams: [''] };
    return {
      ...old,
      pages: [page, ...old.pages.slice(1)],
      pageParams: ['', ...old.pageParams.slice(1)],
    };
  });
}

/** Есть ли пост в уже загруженном кэше ленты (для дешёвых проверок). */
export function hasFeedPost(qc: QueryClient, postId: string): boolean {
  const data = qc.getQueryData<FeedPages>(FEED_QUERY_KEY);
  if (!data) return false;
  return data.pages.some((page) => page.posts.some((post) => post.id === postId));
}

/** Свежий пост из кэша: колбэки карточки не должны решать toggle по устаревшему props. */
export function readFeedPost(qc: QueryClient, postId: string): FeedPage['posts'][number] | undefined {
  const data = qc.getQueryData<FeedPages>(FEED_QUERY_KEY);
  if (!data) return undefined;
  for (const page of data.pages) {
    const post = page.posts.find((p) => p.id === postId);
    if (post) return post;
  }
  return undefined;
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
 *
 * Правило: у пользователя ОДНА реакция на пост. Постановка другой реакции
 * снимает мою прежнюю (её счётчик уменьшается, группа с нулём исчезает),
 * поэтому подсветка всегда ровно на одном чипсе и совпадает с ответом Hub.
 */
export function optimisticToggleReaction(
  reactions: FeedReaction[],
  emoji: string,
  mine: boolean,
): { reactions: FeedReaction[]; total: number } {
  let next: FeedReaction[];
  if (mine) {
    // Снятие моей реакции: группа уменьшается или исчезает.
    next = reactions.flatMap((r) => {
      if (r.emoji !== emoji) return [r];
      return r.count > 1 ? [{ ...r, count: r.count - 1, mine: false }] : [];
    });
  } else {
    // Постановка: заменяет любую мою прежнюю реакцию.
    next = reactions.flatMap((r) => {
      if (r.emoji === emoji) return [{ ...r, count: r.count + 1, mine: true }];
      if (!r.mine) return [r];
      return r.count > 1 ? [{ ...r, count: r.count - 1, mine: false }] : [];
    });
    if (!reactions.some((r) => r.emoji === emoji)) next = [...next, { emoji, count: 1, mine: true }];
  }
  return { reactions: next, total: next.reduce((sum, r) => sum + r.count, 0) };
}
