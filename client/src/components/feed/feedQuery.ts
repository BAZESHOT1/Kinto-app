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
import * as api from '../../data/api';
import { getMeshLinkState } from '../../call/meshLinkState';
import { saveFeedPage } from './feedCache';
import { normalizeFeedPage, type FeedChannel, type FeedPage, type FeedReaction } from './feedTypes';

export const FEED_QUERY_KEY = ['feed'] as const;

/**
 * Окно свежести ленты (щедрое: 10 минут).
 *
 * Политика загрузки сознательно «липкая»: открытие ленты и возврат на неё НЕ
 * ходят в сеть и НЕ меняют список. Свежие посты в ленту приносят только
 * стартовая загрузка при запуске приложения (prefetchFeedFirstPage) и явное
 * обновление пользователем (pull-to-refresh / кнопка в шапке, см.
 * mergeFeedFirstPage). Окно больше не гейтит стартовую загрузку (она всегда
 * одна на запуск) — оно оставляет экран спокойным между явными обновлениями.
 */
export const FEED_STALE_MS = 10 * 60_000;

/** Размер первой страницы стартовой загрузки и первого fetch экрана: 5–7
 *  постов хватает для первого кадра, остальные страницы идут серверным
 *  размером. */
export const FEED_FIRST_PAGE_LIMIT = 7;

/**
 * Идёт ли путь до шлюза через LoRa (та же проверка, что в meshHttp и на
 * экране ленты): первый хоп LoRa (1) или LoRa где-то на пути — да; 0 без
 * LoRa или 254 (модуль сам шлюз) — нет. Нет свежих данных — считаем, что
 * LoRa нет. Лёгкая версия без импорта meshHttp: тот модуль тяжёлый и на
 * старте подключается отложенно.
 */
function feedPathUsesLora(): boolean {
  const state = getMeshLinkState();
  if (!state) return false;
  if ((state.gwIface === 0 && !state.loraPath) || state.gwIface === 254) return false;
  return state.gwIface === 1 || Boolean(state.loraPath);
}

/** Одна страница ленты: первая — маленькая (FEED_FIRST_PAGE_LIMIT),
 *  последующие opaque-курсором с серверным размером. */
export async function fetchFeedPage(pageParam?: string): Promise<FeedPage> {
  const cursor = pageParam || undefined;
  return normalizeFeedPage(await api.api.feed(cursor, cursor ? undefined : FEED_FIRST_PAGE_LIMIT));
}

/** Следующий курсор: останавливаемся и на пустом, и на повторе предыдущего. */
export function feedNextPageParam(
  lastPage: FeedPage,
  _allPages: FeedPage[],
  lastPageParam: string,
): string | undefined {
  const next = lastPage.nextCursor;
  return next && next !== lastPageParam ? next : undefined;
}

let feedLaunchFetch: Promise<void> | null = null;
let feedLaunchFetchSettled = false;

/**
 * Стартовая загрузка ленты ещё идёт. Экран ленты ждёт её перед восстановлением
 * места чтения: ответ может вставить новые посты сверху и сдвинуть список.
 */
export function isFeedLaunchFetchPending(): boolean {
  return feedLaunchFetch !== null && !feedLaunchFetchSettled;
}

/**
 * Стартовая загрузка первых постов ленты: один раз за запуск приложения.
 *
 * Вызывается из RootLayout сразу после восстановления сессии, ещё пока виден
 * экран загрузки: /feed затем открывается мгновенно, без скелетона и сетевого
 * ожидания. Особенности:
 *  - дедупликация и «готово» — один модульный промис: повторные вызовы
 *    (отложенные задачи, монтирование чатов) не ходят в сеть второй раз;
 *  - всегда ровно один fetch за запуск, даже если снимок в syncKv свежий:
 *    пользователь должен увидеть новые посты при каждом запуске. Поэтому
 *    при уже загруженном кэше страница не заменяет его, а сливается через
 *    mergeFeedFirstPage (новые посты встают в начало, страницы и курсор
 *    сохраняются); на пустом кэше это обычный первый fetch бесконечного
 *    запроса, к которому присоединится открытый экран;
 *  - LoRa-путь пропускается (страница по LoRa не ходит — см. meshHttp);
 *    офлайн без модуля тоже просто пропускаем тихо: снимок покажет экран.
 * Ошибки глотаются молча: экран сам покажет снимок или баннер с повтором.
 */
export function prefetchFeedFirstPage(
  qc: QueryClient,
  opts?: { transportOnline?: boolean },
): Promise<void> {
  if (opts?.transportOnline === false && feedPathUsesLora()) return Promise.resolve();
  if (feedLaunchFetch) return feedLaunchFetch;
  const run = (async (): Promise<void> => {
    try {
      if (!qc.getQueryData(FEED_QUERY_KEY)) {
        // Первый запуск без снимка: обычный fetch бесконечного запроса. Экран,
        // открытый в этот момент, присоединится к тому же запросу, а не
        // запустит второй.
        await qc.fetchInfiniteQuery({
          queryKey: FEED_QUERY_KEY,
          queryFn: ({ pageParam }) => fetchFeedPage(pageParam),
          initialPageParam: '',
          getNextPageParam: feedNextPageParam,
          staleTime: FEED_STALE_MS,
          // Как и у экрана: страница живёт весь запуск и не выбрасывается.
          gcTime: Infinity,
        });
        const data = qc.getQueryData<InfiniteData<FeedPage, string>>(FEED_QUERY_KEY);
        if (data?.pages[0]) saveFeedPage(data.pages[0]);
      } else {
        // Данные уже есть (снимок прошлого запуска или кэш): всегда тянем
        // свежую первую страницу и сливаем её - новые посты встают в начало,
        // страницы и курсор сохраняются.
        const fresh = await fetchFeedPage('');
        mergeFeedFirstPage(qc, fresh);
      }
    } catch {
      /* стартовая загрузка не критична: экран покажет снимок или ошибку с retry */
    } finally {
      feedLaunchFetchSettled = true;
    }
  })();
  feedLaunchFetch = run;
  return run;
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
 * Слияние свежей первой страницы в существующий кэш (путь ручного обновления).
 *
 * В отличие от replaceFeedFirstPage ничего не выбрасывает: страницы, цепочка
 * курсоров и порядок уже загруженного остаются, новые посты (которых ещё нет
 * в кэше) встают в начало первой страницы, а уже знакомые посты первой
 * страницы получают свежие объекты (счётчики/реакции) на своих местах.
 * Форма InfiniteData сохраняется: её читает экран ленты и FeedComments.
 * Снимок первой страницы в syncKv обновляется сразу — холодное открытие
 * покажет уже смерженное состояние.
 *
 * Свежая страница должна быть уже нормализована (normalizeFeedPage).
 */
export function mergeFeedFirstPage(qc: QueryClient, page: FeedPage): void {
  let mergedFirst: FeedPage | undefined;
  qc.setQueryData<FeedPages>(FEED_QUERY_KEY, (old) => {
    if (!old || !old.pages.length) {
      mergedFirst = page;
      return { pages: [page], pageParams: [''] };
    }
    const existingIds = new Set<string>();
    for (const p of old.pages) {
      for (const post of p.posts) existingIds.add(post.id);
    }
    const freshById = new Map(page.posts.map((post) => [post.id, post] as const));
    const freshNew = page.posts.filter((post) => !existingIds.has(post.id));
    const [first, ...rest] = old.pages;
    const merged: FeedPage = {
      ...first,
      posts: [...freshNew, ...first.posts.map((post) => freshById.get(post.id) ?? post)],
    };
    mergedFirst = merged;
    return { ...old, pages: [merged, ...rest] };
  });
  if (mergedFirst) saveFeedPage(mergedFirst);
}

/**
 * @deprecated Замена первой страницы целиком больше не используется экраном:
 * ручное обновление теперь сливается через mergeFeedFirstPage, чтобы не
 * выбрасывать уже загруженные страницы и позицию чтения. Функция оставлена
 * для совместимости точечных патчей; reset-семантика прежняя.
 *
 *  - reset=true — подборка заменяется целиком, курсор сбрасывается к началу;
 *  - reset=false — обновляем только первую страницу, остальные сохраняются.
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
