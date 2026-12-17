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
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { FlashList } from '@shopify/flash-list';
import * as api from '../../src/data/api';
import { humanError } from '../../src/data/queries';
import { useTheme } from '../../src/theme/useTheme';
import { useIsWide } from '../../src/theme/useIsWide';
import { CONTENT_BOTTOM_PAD } from '../../src/theme/layout';
import { Glass, GLASS_FILL_BUTTON } from '../../src/components/Glass';
import { EmptyState } from '../../src/components/EmptyState';
import { TabSlide } from '../../src/components/transitions/TabSlide';
import { PressableScale } from '../../src/components/chat/PressableScale';
import { FeedPostCard } from '../../src/components/feed/FeedPostCard';
import { FeedSkeleton } from '../../src/components/feed/FeedSkeleton';
import { getCachedFeedPage, saveFeedPage } from '../../src/components/feed/feedCache';
import { FEED_QUERY_KEY, patchFeedChannel } from '../../src/components/feed/feedQuery';
import { normalizeFeedPage, type FeedChannel, type FeedPost } from '../../src/components/feed/feedTypes';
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

/** Колонка ленты: длинные строки читаются до ~720px, на ПК остаётся по центру. */
const FEED_MAX_WIDTH = 720;
const LIST_ESTIMATED_ROW = 280;

const keyPost = (post: FeedPost) => post.id;

function FeedScreen() {
  const theme = useTheme();
  const wide = useIsWide();
  const qc = useQueryClient();
  // Локальные фильтры ленты: скрытые/приглушённые каналы и веса тем.
  const prefs = useFeedPrefs();
  const prefsCount = feedPrefsActiveCount(prefs);
  const [manageOpen, setManageOpen] = React.useState(false);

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

  const openComments = React.useCallback((post: FeedPost) => {
    if (!post.chatId) return;
    // Своя страница обсуждения в «Ленте» (feed/comments.tsx): пост = messageId,
    // chat = канал, в котором лежат и пост, и post_comments.
    router.push(`/feed/comments?post=${encodeURIComponent(post.id)}&chat=${encodeURIComponent(post.chatId)}` as never);
  }, []);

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

  const renderPost = React.useCallback(
    ({ item }: { item: FeedPost }) => (
      <FeedPostCard
        post={item}
        onOpenChannel={openChannel}
        onOpenComments={openComments}
        onSubscribe={subscribe}
        onShowLess={showLess}
        onHideChannel={hideChannel}
      />
    ),
    [hideChannel, openChannel, openComments, showLess, subscribe],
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
            title="Не удалось загрузить ленту"
            subtitle="Проверьте соединение и попробуйте ещё раз"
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
  }, [feed.isLoading, feed.isError, onRefresh, posts.length, visiblePosts.length]);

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

  return (
    <View style={styles.screen}>
      <View style={styles.column}>
        {/* ----------------------------------------------------------- шапка -- */}
        <View style={styles.header}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ color: theme.textPrimary, fontSize: wide ? 34 : 30, fontWeight: '800', letterSpacing: -0.8 }}>
              Лента
            </Text>
            <Text style={{ color: theme.textSecondary, fontSize: 13, marginTop: 1 }}>Посты каналов</Text>
          </View>
          {prefsCount ? (
            <PressableScale
              pressedScale={0.92}
              onPress={() => setManageOpen(true)}
              accessibilityRole="button"
              accessibilityLabel={`Скрытые каналы: ${prefsCount}. Настроить ленту`}
            >
              <Glass radius={21} fill={GLASS_FILL_BUTTON} style={styles.refreshBtn}>
                <Ionicons name="eye-off-outline" size={19} color={theme.textPrimary} />
                <View style={[styles.prefsBadge, { backgroundColor: theme.accent }]}>
                  <Text style={{ color: theme.onAccent, fontSize: 9.5, fontWeight: '800' }}>
                    {prefsCount > 99 ? '99+' : prefsCount}
                  </Text>
                </View>
              </Glass>
            </PressableScale>
          ) : null}
          <PressableScale
            pressedScale={0.92}
            onPress={() => void onRefresh()}
            accessibilityRole="button"
            accessibilityLabel="Обновить ленту"
          >
            <Glass radius={21} fill={GLASS_FILL_BUTTON} style={styles.refreshBtn}>
              {refreshing ? (
                <ActivityIndicator size="small" color={theme.accent} />
              ) : (
                <Ionicons name="refresh-outline" size={19} color={theme.textPrimary} />
              )}
            </Glass>
          </PressableScale>
        </View>

        {/* Ошибка обновления при уже показанных постах: лента остаётся, сверху retry. */}
        {feed.isError && posts.length ? (
          <Pressable
            onPress={() => void onRefresh()}
            accessibilityRole="button"
            accessibilityLabel="Не удалось обновить ленту. Повторить"
            style={({ pressed }) => [
              styles.errorBanner,
              { backgroundColor: pressed ? theme.surfacePressed : theme.surface, borderColor: theme.line },
            ]}
          >
            <Ionicons name="cloud-offline-outline" size={17} color={theme.warning} />
            <Text numberOfLines={1} style={{ flex: 1, color: theme.textSecondary, fontSize: 13 }}>
              Не удалось обновить ленту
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

        <FlashList
          data={visiblePosts}
          renderItem={renderPost}
          keyExtractor={keyPost}
          getItemType={getItemType}
          estimatedItemSize={LIST_ESTIMATED_ROW}
          onEndReached={loadMore}
          onEndReachedThreshold={0.6}
          onRefresh={onRefresh}
          refreshing={refreshing}
          ListEmptyComponent={empty}
          ListFooterComponent={posts.length ? footer : null}
          contentContainerStyle={{ paddingBottom: CONTENT_BOTTOM_PAD, paddingTop: 2 }}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        />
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
  column: { flex: 1, width: '100%', maxWidth: FEED_MAX_WIDTH, alignSelf: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 2, paddingBottom: 12 },
  refreshBtn: { width: 42, height: 42, alignItems: 'center', justifyContent: 'center' },
  prefsBadge: {
    position: 'absolute',
    top: 5,
    right: 5,
    minWidth: 15,
    height: 15,
    borderRadius: 999,
    paddingHorizontal: 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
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
