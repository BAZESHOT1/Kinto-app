/**
 * Экран «Лента»: общая лента постов каналов.
 *
 *  - данные: GET /v1/feed (opaque cursor) через useInfiniteQuery; форма ответа
 *    проверяется защитно в компонентах/feed/feedTypes.ts;
 *  - первая страница кладётся в syncKv и рендерится из снимка на холодном
 *    старте (офлайн показывает последнее состояние);
 *  - бесконечная прокрутка FlashList: onEndReached + запасная кнопка
 *    «Показать ещё», спиннер в футере;
 *  - pull-to-refresh и кнопка обновления в шапке;
 *  - скелетоны на первую загрузку, пустое состояние, баннер ошибки с retry;
 *  - строки memo: точечный патч кэша меняет объект только затронутого поста.
 *
 * Фильтры «меньше такого/скрыть канал» живут на клиенте (state/feedPrefs.ts):
 * страницы и opaque-курсор не меняются, из показа просто убираются посты
 * скрытых каналов. Серверных вкладок «Для вас/Подписки/Темы» по-прежнему нет.
 *
 * Комментарии: кнопка ведёт на /feed/comments?post=<postId>&chat=<chatId> —
 * страницу обсуждения внутри «Ленты» (свой layout: пост сверху, плоский список
 * комментариев, композер). Данные те же, что у страницы в чате (useChannelComments).
 */
import React from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { FlashList, MasonryFlashList, type MasonryListRenderItemInfo } from '@shopify/flash-list';
import * as api from '../../src/data/api';
import { getCachedMe } from '../../src/data/cache';
import { humanError } from '../../src/data/queries';
import { getMeshLinkState } from '../../src/call/meshLinkState';
import { useTheme } from '../../src/theme/useTheme';
import { useIsWide } from '../../src/theme/useIsWide';
import { CONTENT_BOTTOM_PAD } from '../../src/theme/layout';
import { EmptyState } from '../../src/components/EmptyState';
import { TabSlide } from '../../src/components/transitions/TabSlide';
import { FeedHeader } from '../../src/components/feed/FeedHeader';
import { FeedPostCard } from '../../src/components/feed/FeedPostCard';
import { FeedSearchResults } from '../../src/components/feed/FeedSearchResults';
import { FeedSkeleton } from '../../src/components/feed/FeedSkeleton';
import { getCachedFeedPage, saveFeedPage } from '../../src/components/feed/feedCache';
import {
  FEED_QUERY_KEY,
  optimisticToggleReaction,
  patchFeedChannel,
  patchFeedReactions,
  patchFeedViews,
  readFeedPost,
} from '../../src/components/feed/feedQuery';
import {
  normalizeFeedPage,
  normalizeFeedSearch,
  type FeedChannel,
  type FeedPost,
  type FeedSearchPost,
} from '../../src/components/feed/feedTypes';
import { useStore } from '../../src/state/useStore';
import {
  applyFeedPrefs,
  feedPrefsActiveCount,
  getFeedPrefs,
  hideFeedChannel,
  replaceFeedPrefs,
  resetFeedPrefs,
  restoreFeedChannel,
  showLessFeedChannel,
  useFeedPrefs,
} from '../../src/state/feedPrefs';

/**
 * Лента занимает всю ширину панели (кроме меню навигации). Читаемость держит
 * адаптивная раскладка: от 900px панели посты идут в две колонки, иначе одна.
 * Верхняя граница не нужна: две колонки на 2000px дают карточки по ~980px,
 * а медиа внутри карточки всё равно ограничено (FeedMedia).
 */
const TWO_COLUMN_MIN_PANE = 900;
/** Зазор между колонками: половина уходит в паддинг соседних карточек. */
const COLUMN_GAP = 12;
/** Оценка высоты шапки до первого onLayout: список не прыгает при монтировании. */
const HEADER_ESTIMATE = 106;
const LIST_ESTIMATED_ROW = 280;

const keyPost = (post: FeedPost) => post.id;

/**
 * Идёт ли текущий путь до шлюза через LoRa-хоп (gi/lp из служебного INFO
 * модуля). Правило то же, что у voiceMesh.meshVoicePath: 0 без LoRa или 254
 * (модуль сам шлюз) — ESP-NOW; первый хоп LoRa (1) или LoRa где-то на пути —
 * LoRa. Нет свежих данных — считаем, что LoRa нет (обычный путь).
 *
 * Та же проверка стоит в modules/meshHttp.ts: тяжёлые GET-страницы ленты по
 * LoRa не отправляются, экран показывает сохранённую первую страницу.
 */
function meshPathUsesLora(): boolean {
  const state = getMeshLinkState();
  if (!state) return false;
  if ((state.gwIface === 0 && !state.loraPath) || state.gwIface === 254) return false;
  return state.gwIface === 1 || Boolean(state.loraPath);
}

function FeedScreen() {
  const theme = useTheme();
  const wide = useIsWide();
  const qc = useQueryClient();
  // Локальные фильтры ленты: скрытые/приглушённые каналы и веса тем.
  const prefs = useFeedPrefs();
  const prefsCount = feedPrefsActiveCount(prefs);
  const [manageOpen, setManageOpen] = React.useState(false);
  /** Высота шапки-оверлея: список начинается под ней, но прокручивается и сквозь неё. */
  const [headerHeight, setHeaderHeight] = React.useState(HEADER_ESTIMATE);
  /** Реальная ширина панели (без меню навигации): от неё зависит число колонок. */
  const [paneWidth, setPaneWidth] = React.useState(0);
  const columns = wide && paneWidth >= TWO_COLUMN_MIN_PANE ? 2 : 1;
  const myUsername = useStore((s) => s.session?.username ?? '');
  const transportOnline = useStore((s) => s.transportOnline);
  const me = React.useMemo(() => getCachedMe(), []);
  /** Путь через LoRa: лента по kMesh не отправляется (см. modules/meshHttp.ts). */
  const loraPath = !transportOnline && meshPathUsesLora();

  // Поиск по постам/каналам: запрос уходит через 300 мс после ввода.
  const [search, setSearch] = React.useState('');
  const [debouncedSearch, setDebouncedSearch] = React.useState('');
  React.useEffect(() => {
    const q = search.trim();
    if (q.length < 2) {
      setDebouncedSearch('');
      return undefined;
    }
    const timer = setTimeout(() => setDebouncedSearch(q), 300);
    return () => clearTimeout(timer);
  }, [search]);
  const searchActive = debouncedSearch.length >= 2;
  const feedSearch = useQuery({
    queryKey: ['feed-search', debouncedSearch],
    queryFn: async () => normalizeFeedSearch(await api.api.feedSearch(debouncedSearch)),
    enabled: searchActive,
    staleTime: 20_000,
  });
  const clearSearch = React.useCallback(() => setSearch(''), []);

  // Снимок первой страницы читается один раз на монтирование: синхронно из
  // syncKv (web — Map поверх localStorage, native — MMKV), без ожидания сети.
  const cached = React.useMemo(() => getCachedFeedPage(), []);

  const feed = useInfiniteQuery({
    queryKey: FEED_QUERY_KEY,
    queryFn: async ({ pageParam }) => normalizeFeedPage(await api.api.feed(pageParam || undefined)),
    initialPageParam: '',
    // Останавливаемся и на пустом курсоре, и на повторе предыдущего: защита от
    // сервера, который вернул тот же opaque-курсор или не отдал его вовсе.
    getNextPageParam: (last, _pages, lastPageParam) => {
      const next = last.nextCursor;
      return next && next !== lastPageParam ? next : undefined;
    },
    initialData: cached ? { pages: [cached], pageParams: [''] } : undefined,
    initialDataUpdatedAt: 0,
    staleTime: 30_000,
  });

  // Все страницы одним списком без дублей (одна и та же публикация может
  // приехать на стыке страниц при живом курсоре).
  const posts = React.useMemo(() => {
    const seen = new Set<string>();
    const out: FeedPost[] = [];
    for (const page of feed.data?.pages ?? []) {
      for (const post of page.posts) {
        if (seen.has(post.id)) continue;
        seen.add(post.id);
        out.push(post);
      }
    }
    return out;
  }, [feed.data]);

  // Фильтр «меньше такого/скрыть канал» применяется только к показу: страницы
  // и opaque-курсор остаются нетронутыми, следующая страница грузится как обычно.
  const visiblePosts = React.useMemo(() => applyFeedPrefs(posts, prefs), [posts, prefs]);
  const filteredCount = posts.length - visiblePosts.length;

  // Офлайн-снимок: только первая страница, и только после реального ответа
  // сети (initialDataUpdatedAt 0 отличим по dataUpdatedAt > 0).
  React.useEffect(() => {
    const first = feed.data?.pages[0];
    if (!first || feed.dataUpdatedAt <= 0) return;
    saveFeedPage(first);
  }, [feed.data, feed.dataUpdatedAt]);

  // Стабильные колбэки для memo-строк и FlashList: всегда зовут свежую версию
  // запроса через ref, но сами не меняются между рендерами.
  const feedRef = React.useRef(feed);
  feedRef.current = feed;

  const [refreshing, setRefreshing] = React.useState(false);
  const refreshingRef = React.useRef(false);
  const onRefresh = React.useCallback(async () => {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    try {
      await feedRef.current.refetch();
    } finally {
      refreshingRef.current = false;
      setRefreshing(false);
    }
  }, []);

  const loadMore = React.useCallback(() => {
    const f = feedRef.current;
    if (f.hasNextPage && !f.isFetchingNextPage) void f.fetchNextPage();
  }, []);

  // Hub может отдать страницу без видимых постов (все отброшены как пустые),
  // но с курсором: не показываем «пусто», пока есть куда листать.
  React.useEffect(() => {
    if (posts.length || feed.isLoading || feed.isFetchingNextPage || !feed.hasNextPage) return;
    void feed.fetchNextPage();
  }, [posts.length, feed.isLoading, feed.isFetchingNextPage, feed.hasNextPage, feed.fetchNextPage]);

  /** Подписка на канал: сеть → точечный патч кэша (одна карточка, не список). */
  const subscribe = React.useCallback(
    async (channelId: string) => {
      try {
        const res = await api.api.subscribe(channelId);
        const requested =
          typeof res === 'object' && res !== null && 'status' in res && (res as { status?: string }).status === 'requested';
        patchFeedChannel(qc, channelId, { subscribed: true });
        useStore.getState().pushToast({
          kind: requested ? 'info' : 'success',
          message: requested ? 'Заявка на подписку отправлена' : 'Вы подписались на канал',
        });
        void qc.invalidateQueries({ queryKey: ['chats'] });
        void qc.invalidateQueries({ queryKey: ['channels'] });
      } catch (e) {
        useStore.getState().pushToast({ kind: 'error', message: humanError(e) });
      }
    },
    [qc],
  );

  const openChannel = React.useCallback((chatId: string) => {
    if (chatId) router.push(`/chat/${chatId}` as never);
  }, []);

  const openProfile = React.useCallback(() => {
    if (myUsername) router.push(`/user/${encodeURIComponent(myUsername)}` as never);
    else router.push('/settings' as never);
  }, [myUsername]);

  const openComments = React.useCallback(
    (post: FeedPost) => {
      if (!post.chatId) return;
      // Просмотр отмечается при открытии обсуждения (idempotent на Hub), а не
      // при показе карточки в ленте: иначе счётчик накручивался бы скроллом.
      if (post.channel.subscribed === true) {
        void api.api
          .markMessageView(post.chatId, post.id)
          .then((res) => patchFeedViews(qc, post.id, res.views))
          .catch(() => undefined);
      }
      // Своя страница обсуждения в «Ленте» (feed/comments.tsx): пост = messageId,
      // chat = канал, в котором лежат и пост, и post_comments.
      router.push(`/feed/comments?post=${encodeURIComponent(post.id)}&chat=${encodeURIComponent(post.chatId)}` as never);
    },
    [qc],
  );

  const openSearchPost = React.useCallback((hit: FeedSearchPost) => {
    if (!hit.chatId) return;
    router.push(`/feed/comments?post=${encodeURIComponent(hit.id)}&chat=${encodeURIComponent(hit.chatId)}` as never);
  }, []);

  /**
   * Реакция на пост: оптимистичный патч одной карточки, затем сверка с Hub.
   * PUT /reactions — toggle: повторный вызов снимает мою отметку.
   */
  const toggleReaction = React.useCallback(
    (post: FeedPost, emoji: string) => {
      // Свежая карточка из кэша: два быстрых тапа не должны решать toggle
      // по устаревшему props (иначе второй тап повторит первый).
      const current = readFeedPost(qc, post.id) ?? post;
      const mine = current.reactions.some((r) => r.emoji === emoji && r.mine);
      const optimistic = optimisticToggleReaction(current.reactions, emoji, mine);
      patchFeedReactions(qc, post.id, optimistic.reactions, optimistic.total);
      void api.api
        .setReaction(post.chatId, post.id, emoji)
        .then((reactions) => {
          const total = reactions.reduce((sum, r) => sum + r.count, 0);
          patchFeedReactions(qc, post.id, reactions, total);
        })
        .catch((e) => {
          // Откат: перечитываем ленту, тост объясняет причину (нет членства и т.п.).
          void qc.invalidateQueries({ queryKey: FEED_QUERY_KEY });
          useStore.getState().pushToast({ kind: 'error', message: humanError(e) });
        });
    },
    [qc],
  );

  /**
   * Действие с каналом + snackbar с отменой: снимок настроек до изменения
   * возвращается по «Отменить» из тоста. Если после этого было ещё действие,
   * старый undo не применяется (иначе он откатил бы и новое).
   */
  const undoSeq = React.useRef(0);
  const withUndo = React.useCallback((message: string, mutate: () => void) => {
    const before = getFeedPrefs();
    mutate();
    const seq = ++undoSeq.current;
    useStore.getState().pushToast({
      kind: 'info',
      message,
      actionLabel: 'Отменить',
      action: () => {
        if (seq !== undoSeq.current) return;
        replaceFeedPrefs(before);
      },
      durationMs: 4000,
    });
  }, []);

  const showLess = React.useCallback(
    (channel: FeedChannel) => {
      withUndo(`Меньше постов «${channel.name}»`, () => showLessFeedChannel(channel));
    },
    [withUndo],
  );

  const hideChannel = React.useCallback(
    (channel: FeedChannel) => {
      withUndo('Канал скрыт', () => hideFeedChannel(channel));
    },
    [withUndo],
  );

  const renderCard = React.useCallback(
    (item: FeedPost, columnIndex?: number) => (
      // В двух колонках зазор делаем паддингом ячейки: FlashList не умеет gap
      // между колонками, а карточка должна занимать свою колонку целиком.
      <View
        style={
          columns > 1
            ? {
                // Без flex: высоту ячейки задаёт сама карточка, а не оценка списка.
                paddingLeft: columnIndex === 1 ? COLUMN_GAP / 2 : 0,
                paddingRight: columnIndex === 0 ? COLUMN_GAP / 2 : 0,
              }
            : undefined
        }
      >
        <FeedPostCard
          post={item}
          onOpenChannel={openChannel}
          onOpenComments={openComments}
          onSubscribe={subscribe}
          onShowLess={showLess}
          onHideChannel={hideChannel}
          onToggleReaction={toggleReaction}
        />
      </View>
    ),
    [columns, hideChannel, openChannel, openComments, showLess, subscribe, toggleReaction],
  );

  const renderPost = React.useCallback(
    ({ item }: { item: FeedPost }) => renderCard(item),
    [renderCard],
  );

  const renderMasonryPost = React.useCallback(
    ({ item, columnIndex }: MasonryListRenderItemInfo<FeedPost>) => renderCard(item, columnIndex),
    [renderCard],
  );

  // Пул рециклинга по типу контента: медиа-карточки и текстовые не мешают
  // друг другу переиспользовать ячейки.
  const getItemType = React.useCallback((post: FeedPost) => (post.media ? 'media' : 'text'), []);

  const empty = React.useMemo(() => {
    if (feed.isLoading) return <FeedSkeleton />;
    if (feed.isError) {
      return (
        <View style={{ minHeight: 320 }}>
          <EmptyState
            title={loraPath ? 'Лента по kMesh недоступна на LoRa' : 'Не удалось загрузить ленту'}
            subtitle={
              loraPath
                ? 'Узкий LoRa-канал не тянет страницу ленты. Показанные посты сохранены на устройстве; они обновятся при интернете или ESP-NOW.'
                : 'Проверьте соединение и попробуйте ещё раз'
            }
            actionLabel="Повторить"
            onAction={() => void onRefresh()}
            icon="cloud-offline-outline"
          />
        </View>
      );
    }
    if (posts.length && !visiblePosts.length) {
      return (
        <View style={{ minHeight: 320 }}>
          <EmptyState
            title="Все посты скрыты"
            subtitle="Вы скрыли каналы или нажали «меньше такого». Вернуть их можно в настройках ленты."
            actionLabel="Настроить"
            onAction={() => setManageOpen(true)}
            icon="eye-off-outline"
          />
        </View>
      );
    }
    return (
      <View style={{ minHeight: 320 }}>
        <EmptyState title="В ленте пока пусто" subtitle="Посты каналов появятся здесь" icon="newspaper-outline" />
      </View>
    );
  }, [feed.isLoading, feed.isError, onRefresh, posts.length, visiblePosts.length, loraPath]);

  const footer = feed.isFetchingNextPage ? (
    <View style={styles.footerSpinner}>
      <ActivityIndicator size="small" color={theme.accent} />
      <Text style={{ color: theme.textSecondary, fontSize: 13 }}>Загрузка…</Text>
    </View>
  ) : feed.hasNextPage ? (
    <Pressable
      onPress={loadMore}
      accessibilityRole="button"
      accessibilityLabel="Показать ещё посты"
      style={({ pressed }) => [styles.moreBtn, { backgroundColor: pressed ? theme.surfacePressed : theme.surface, borderColor: theme.line }]}
    >
      <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '700' }}>Показать ещё</Text>
    </Pressable>
  ) : (
    <View style={{ height: 8 }} />
  );

  /** Общие отступы списка: контент стартует под шапкой, viewport — на весь экран. */
  const listContentStyle = {
    paddingBottom: CONTENT_BOTTOM_PAD,
    paddingTop: headerHeight + 2,
    // ПК: воздух по краям панели (на телефоне отступы даёт AppShell).
    paddingHorizontal: wide ? 16 : 0,
  };

  // Баннеры живут в списке (ListHeaderComponent), а не над ним: так список
  // занимает всю высоту и уезжает под прозрачную шапку вместе с ними.
  const listBanners = (
    <>
      {/* Ошибка обновления при уже показанных постах: лента остаётся, сверху retry. */}
      {!searchActive && feed.isError && posts.length ? (
        <Pressable
          onPress={() => void onRefresh()}
          accessibilityRole="button"
          accessibilityLabel={`${loraPath ? 'Лента по kMesh недоступна на LoRa' : 'Не удалось обновить ленту'}. Повторить`}
          style={({ pressed }) => [
            styles.errorBanner,
            { backgroundColor: pressed ? theme.surfacePressed : theme.surface, borderColor: theme.line },
          ]}
        >
          <Ionicons name="cloud-offline-outline" size={17} color={theme.warning} />
          <Text numberOfLines={1} style={{ flex: 1, color: theme.textSecondary, fontSize: 13 }}>
            {loraPath ? 'Лента по kMesh недоступна на LoRa' : 'Не удалось обновить ленту'}
          </Text>
          <Text style={{ color: theme.accent, fontWeight: '800', fontSize: 13 }}>Повторить</Text>
        </Pressable>
      ) : null}

      {/* Локальный фильтр: часть постов убрана, но страницы/курсор живы. */}
      {filteredCount > 0 && visiblePosts.length ? (
        <Pressable
          onPress={() => setManageOpen(true)}
          accessibilityRole="button"
          accessibilityLabel={`Скрыто постов: ${filteredCount}. Настроить`}
          style={({ pressed }) => [
            styles.filterBanner,
            { backgroundColor: pressed ? theme.surfacePressed : theme.surface, borderColor: theme.line },
          ]}
        >
          <Ionicons name="eye-off-outline" size={16} color={theme.textSecondary} />
          <Text numberOfLines={1} style={{ flex: 1, color: theme.textSecondary, fontSize: 12.5 }}>
            Скрыто постов: {filteredCount}
          </Text>
          <Text style={{ color: theme.accent, fontWeight: '800', fontSize: 12.5 }}>Настроить</Text>
        </Pressable>
      ) : null}
    </>
  );

  return (
    <View style={styles.screen}>
      <View
        style={styles.column}
        onLayout={(e) => {
          // Только ширина: высота меняется от клавиатуры и не влияет на колонки.
          const w = e.nativeEvent.layout.width;
          setPaneWidth((prev) => (Math.abs(prev - w) > 0.5 ? w : prev));
        }}
      >
        {/* ------------------------------------------- шапка в стиле «Чатов» --
            Прозрачный оверлей без подложки и скрима: список занимает всю
            высоту, а его контент начинается с отступа на высоту шапки, поэтому
            строки уезжают ПОД шапку при скролле, как в «Чатах». */}
        <View
          style={styles.headerOverlay}
          onLayout={(e) => {
            const h = e.nativeEvent.layout.height;
            setHeaderHeight((prev) => (Math.abs(prev - h) > 0.5 ? h : prev));
          }}
        >
          <FeedHeader
            search={search}
            onSearchChange={setSearch}
            onSearchClear={clearSearch}
            refreshing={refreshing}
            onRefresh={() => void onRefresh()}
            prefsCount={prefsCount}
            onOpenPrefs={() => setManageOpen(true)}
            username={myUsername}
            avatar={me?.avatar ?? null}
            onOpenProfile={openProfile}
            wide={wide}
          />
        </View>

        {searchActive ? (
          <View style={{ flex: 1, paddingTop: headerHeight, paddingHorizontal: wide ? 16 : 0 }}>
            <FeedSearchResults
              query={debouncedSearch}
              data={feedSearch.data}
              loading={feedSearch.isLoading}
              error={feedSearch.isError ? humanError(feedSearch.error) : null}
              onOpenPost={openSearchPost}
              onOpenChannel={openChannel}
            />
          </View>
        ) : columns > 1 ? (
          // ПК: две независимые колонки (masonry), поэтому карточки разной
          // высоты не оставляют дыр под короткими постами.
          <MasonryFlashList
            key="feed-masonry"
            data={visiblePosts}
            renderItem={renderMasonryPost}
            numColumns={2}
            keyExtractor={keyPost}
            getItemType={getItemType}
            estimatedItemSize={LIST_ESTIMATED_ROW}
            onEndReached={loadMore}
            onEndReachedThreshold={0.6}
            onRefresh={onRefresh}
            refreshing={refreshing}
            progressViewOffset={headerHeight}
            ListHeaderComponent={listBanners}
            ListEmptyComponent={empty}
            ListFooterComponent={posts.length ? footer : null}
            contentContainerStyle={listContentStyle}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          />
        ) : (
          <FlashList
            key="feed-list"
            data={visiblePosts}
            renderItem={renderPost}
            keyExtractor={keyPost}
            getItemType={getItemType}
            estimatedItemSize={LIST_ESTIMATED_ROW}
            onEndReached={loadMore}
            onEndReachedThreshold={0.6}
            onRefresh={onRefresh}
            refreshing={refreshing}
            // Спиннер pull-to-refresh не прячется за прозрачной шапкой.
            progressViewOffset={headerHeight}
            ListHeaderComponent={listBanners}
            ListEmptyComponent={empty}
            ListFooterComponent={posts.length ? footer : null}
            contentContainerStyle={listContentStyle}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          />
        )}
        <FeedPrefsSheet visible={manageOpen} onClose={() => setManageOpen(false)} />
      </View>
    </View>
  );
}

/** Нижняя шторка «Скрытые каналы»: вернуть канал или сбросить все настройки ленты. */
function FeedPrefsSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const theme = useTheme();
  const prefs = useFeedPrefs();
  const rows = React.useMemo(
    () => [
      ...prefs.hidden.map((c) => ({ ...c, kind: 'hidden' as const, weight: 0 })),
      ...prefs.less.map((c) => ({ ...c, kind: 'less' as const })),
    ],
    [prefs],
  );
  const hasTopics = Object.keys(prefs.topics).length > 0;
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.sheetBackdrop}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Закрыть настройки ленты"
        />
        <View style={[styles.sheetCard, { backgroundColor: theme.surfaceElevated, borderColor: theme.line }]}>
          <View style={styles.sheetHead}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ color: theme.textPrimary, fontSize: 17, fontWeight: '800' }}>Скрытые каналы</Text>
              <Text style={{ color: theme.textSecondary, fontSize: 12, marginTop: 1 }}>
                {rows.length ? 'Посты этих каналов не попадают в ленту' : 'Пока ничего не скрыто'}
              </Text>
            </View>
            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel="Закрыть"
              hitSlop={8}
              style={({ pressed }) => [styles.sheetClose, { opacity: pressed ? 0.55 : 1 }]}
            >
              <Ionicons name="close" size={20} color={theme.textSecondary} />
            </Pressable>
          </View>
          {rows.length ? (
            <ScrollView style={{ maxHeight: 380 }} bounces={false}>
              {rows.map((row) => (
                <View key={`${row.kind}:${row.id}`} style={[styles.sheetRow, { borderTopColor: theme.line }]}>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={{ color: theme.textPrimary, fontSize: 14.5, fontWeight: '700' }}>
                      {row.name}
                    </Text>
                    <Text style={{ color: theme.textSecondary, fontSize: 11.5, marginTop: 1 }}>
                      {row.kind === 'hidden' ? 'Скрыт' : `«Меньше такого» · вес ${row.weight}`}
                    </Text>
                  </View>
                  <Pressable
                    onPress={() => restoreFeedChannel(row.id)}
                    accessibilityRole="button"
                    accessibilityLabel={`Вернуть канал ${row.name}`}
                    hitSlop={6}
                    style={({ pressed }) => [styles.sheetAction, { opacity: pressed ? 0.6 : 1 }]}
                  >
                    <Text style={{ color: theme.accent, fontWeight: '800', fontSize: 12.5 }}>Вернуть</Text>
                  </Pressable>
                </View>
              ))}
            </ScrollView>
          ) : null}
          {hasTopics || rows.length ? (
            <Pressable
              onPress={() => resetFeedPrefs()}
              accessibilityRole="button"
              accessibilityLabel="Сбросить все настройки ленты"
              style={({ pressed }) => [styles.sheetReset, { opacity: pressed ? 0.6 : 1 }]}
            >
              <Ionicons name="refresh-outline" size={16} color={theme.textSecondary} />
              <Text style={{ color: theme.textSecondary, fontSize: 13, fontWeight: '700' }}>Сбросить всё</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

export default function FeedRoute() {
  return (
    <TabSlide>
      <FeedScreen />
    </TabSlide>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  // Вся оставшаяся ширина панели: меню навигации и внешние отступы уже отнял
  // AppShell. Внутренний воздух дают отступы списка, а не maxWidth колонки.
  column: { flex: 1, width: '100%' },
  // Прозрачная шапка: без фоновой полосы и скрима, список виден под ней.
  headerOverlay: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 20, backgroundColor: 'transparent' },
  filterBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    height: 38,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    marginBottom: 10,
  },
  sheetBackdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    padding: 14,
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
  sheetCard: {
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    paddingBottom: 6,
    overflow: 'hidden',
  },
  sheetHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingTop: 14,
    paddingBottom: 10,
  },
  sheetClose: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  sheetRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  sheetAction: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 10 },
  sheetReset: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    marginTop: 4,
    marginHorizontal: 8,
    paddingVertical: 10,
    borderRadius: 12,
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    height: 42,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    marginBottom: 10,
  },
  footerSpinner: {
    paddingVertical: 18,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  moreBtn: {
    alignSelf: 'center',
    marginVertical: 12,
    height: 40,
    paddingHorizontal: 20,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
