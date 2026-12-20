/**
 * Экран «Mini»: магазин мини-приложений Kinto.
 *
 * Композиция слияния нашего дизайна и App Store:
 *  - крупный заголовок страницы с аватаром и входом в кабинет разработчика;
 *  - заметный поиск (debounce, история запросов), фильтры-категории;
 *  - hero-карусель баннеров, 2–3-колоночный «Обзор» подборок;
 *  - «Мои приложения» (свои с модерацией + добавленные), недавние, избранное;
 *  - ранжированный «Рекомендуем», «Новинки»; pull-to-refresh, скелетоны,
 *    пустые состояния и повтор ошибки.
 *
 * Все данные — существующие запросы: /mini/store, /mini/my, /mini/apps и
 * локальные added/recents/favorites. Широкая раскладка (≥900) добавляет
 * боковую панель категорий и сетки, мобильная остаётся одной колонкой.
 */
import React from 'react';
import { Animated, Pressable, ScrollView, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import * as api from '../../src/data/api';
import { MINI_CATEGORY_LIST, type MiniApp } from '../../src/data/api';
import { useTheme } from '../../src/theme/useTheme';
import { useIsWide } from '../../src/theme/useIsWide';
import { useShellMetrics } from '../../src/components/AppShell';
import { CONTENT_BOTTOM_PAD } from '../../src/theme/layout';
import { TabSlide } from '../../src/components/transitions/TabSlide';
import { useAutoHideHeader } from '../../src/components/useAutoHideHeader';
import { Glass, GLASS_FILL_BUTTON } from '../../src/components/Glass';
import { EmptyState } from '../../src/components/EmptyState';
import { Avatar } from '../../src/components/Avatar';
import { AppIcon } from '../../src/components/mini/AppIcon';
import { LottieLoader } from '../../src/components/lottie/LottieLoader';
import { LottieRefreshControl, RefreshLottieOverlay } from '../../src/components/lottie/LottieRefreshControl';
import {
  AppRow,
  FilterChip,
  RankedList,
  RecentSearches,
  ResultsSkeleton,
  Reveal,
  SectionHeader,
  Shelf,
  StoreSkeleton,
  catLabel,
  ownedStatusLabel,
} from '../../src/components/mini/StoreParts';
import { BannerCarousel, CollectionCard, MyAppsShelf, collectionGradient } from '../../src/components/mini/StoreSections';
import { MiniDetailSheet, SectionSheet } from '../../src/components/mini/StoreSheets';
import { mergeOwnedMiniApps, useMiniAdded } from '../../src/state/miniAdded';
import { useStore } from '../../src/state/useStore';
import { useMiniFavorites, useMiniRecents } from '../../src/state/miniHome';
import { clearMiniSearchHistory, rememberMiniSearch, useMiniSearchHistory } from '../../src/state/miniSearchHistory';
import { getCachedMiniSearchApps, getCachedMiniStore, miniSearchCacheKey, saveMiniSearchApps, saveMiniStore } from '../../src/data/queries';

const SORTS = [['popular', 'Популярные'], ['new', 'Новые'], ['name', 'По алфавиту']] as const;
/** Страница поиска: Hub поддерживает offset/limit (limit <= 100), длиннее списка — следующая страница по offset. */
const PAGE = 30;

type Sort = (typeof SORTS)[number][0];
type StoreSection = { title: string; subtitle?: string; apps: MiniApp[] };

/** Магазин мини-приложений Kinto: витрина, подборки, поиск и фильтры. */
function MiniScreen() {
  const theme = useTheme();
  const wide = useIsWide();
  // Отступ оболочки: скролл доходит до края экрана, контент остаётся под
  // прозрачной шапкой за счёт paddingTop (см. contentContainerStyle ниже).
  const shell = useShellMetrics();
  const { width: windowWidth } = useWindowDimensions();
  // Внутренняя боковая панель нужна только когда после глобального сайдбара
  // остаётся место: на 900–1179 контент уже узкий, категории остаются чипсами.
  const desktopSidebar = wide && windowWidth >= 1180;
  const overviewCols: 2 | 3 = wide && windowWidth >= 1280 ? 3 : 2;
  const me = useStore((s) => s.me);
  const [q, setQ] = React.useState('');
  const [debounced, setDebounced] = React.useState('');
  const [category, setCategory] = React.useState('');
  const [sort, setSort] = React.useState<Sort>('popular');
  const [detail, setDetail] = React.useState<MiniApp | null>(null);
  const [section, setSection] = React.useState<StoreSection | null>(null);
  const [searchFocused, setSearchFocused] = React.useState(false);
  /** Высота шапки-оверлея (заголовок страницы): контент резервирует её сверху. */
  const [headerH, setHeaderH] = React.useState(58);
  // Умное автоскрытие шапки: вниз ≥300px — спрятать, вверх ≥400px / 5с покоя /
  // верх списка — показать. Layout списка не меняется: заголовок лежит оверлеем.
  const autoHideHeader = useAutoHideHeader({ headerHeight: headerH });
  const searchHistory = useMiniSearchHistory();
  const blurTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);

  // Скрытие «недавних запросов» откладываем: на web blur приходит раньше
  // onPress чипса, и без задержки список исчезал бы из-под пальца.
  React.useEffect(() => () => {
    if (blurTimer.current) clearTimeout(blurTimer.current);
  }, []);

  // Холодный старт (SWR): последний успешный ответ витрины лежит в syncKv
  // (sg:mini-store-v1, queries.ts) — первый кадр рендерится из снимка,
  // initialDataUpdatedAt: 0 заставляет сеть обновить его в фоне.
  const store = useQuery({
    queryKey: ['mini', 'store'],
    queryFn: () => api.api.miniStore(),
    staleTime: 60_000,
    initialData: () => getCachedMiniStore() ?? undefined,
    initialDataUpdatedAt: 0,
    placeholderData: (prev) => prev ?? getCachedMiniStore() ?? undefined,
  });
  React.useEffect(() => {
    if (store.data && store.dataUpdatedAt > 0) saveMiniStore(store.data);
  }, [store.data, store.dataUpdatedAt]);

  const searching = debounced.length > 0 || category !== '';

  // Поиск: бесконечная прокрутка страницами offset/limit. Первая страница — снимок
  // в syncKv (карта ≤20 ключей запрос/категория/сортировка): повторный запрос
  // после перезапуска рендерится мгновенно, сеть в фоне заменяет страницу свежей.
  const searchCacheKey = miniSearchCacheKey(debounced, category, sort);
  const cachedFirstApps = React.useMemo(
    () => (searching ? getCachedMiniSearchApps(searchCacheKey) : null),
    [searching, searchCacheKey],
  );
  const results = useInfiniteQuery({
    queryKey: ['mini', 'apps', debounced, category, sort],
    queryFn: ({ pageParam }) => api.api.miniApps(debounced, category, pageParam, sort, PAGE),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => (last.apps.length < PAGE ? undefined : pages.reduce((n, p) => n + p.apps.length, 0)),
    enabled: searching,
    initialData: cachedFirstApps ? { pages: [{ apps: cachedFirstApps }], pageParams: [0] } : undefined,
    initialDataUpdatedAt: 0,
  });
  React.useEffect(() => {
    const first = results.data?.pages[0];
    if (searching && first && results.dataUpdatedAt > 0) saveMiniSearchApps(searchCacheKey, first.apps);
  }, [results.data, results.dataUpdatedAt, searching, searchCacheKey]);
  const resultApps = React.useMemo(() => {
    const seen = new Set<string>();
    const out: MiniApp[] = [];
    for (const p of results.data?.pages ?? []) {
      for (const a of p.apps) {
        if (!seen.has(a.id)) {
          seen.add(a.id);
          out.push(a);
        }
      }
    }
    return out;
  }, [results.data]);

  const added = useMiniAdded();
  const recentIds = useMiniRecents();
  const favoriteIds = useMiniFavorites();
  // Свои приложения (/v1/mini/my, со status/reviewNote) нужны полке «Мои приложения»
  // всегда: созданное через Father приложение могло не попасть ни в каталог
  // (там только approved), ни в локально добавленные.
  const mine = useQuery({ queryKey: ['mini', 'my'], queryFn: () => api.api.miniMy(), staleTime: 30_000 });
  const ownedApps = React.useMemo(() => mine.data?.apps ?? [], [mine.data]);
  const ownedById = React.useMemo(() => new Map(ownedApps.map((a) => [a.id, a])), [ownedApps]);

  /** Статус именно из серверного /mini/my (не из локальных снимков): только он отличает своё pending/rejected. */
  const ownedPendingStatus = (a: MiniApp): string | null => {
    const s = ownedById.get(a.id)?.status;
    return s && s !== 'approved' ? s : null;
  };

  /**
   * Согласие на права показывается при запуске. Собственное неодобренное
   * приложение НЕ запускаем из стора: ведём в кабинет разработчика, чтобы
   * pending/rejected не выглядели опубликованными.
   */
  const open = (a: MiniApp) => {
    if (debounced.trim()) rememberMiniSearch(debounced);
    const st = ownedPendingStatus(a);
    if (st) {
      useStore.getState().pushToast({
        kind: 'info',
        message: st === 'pending'
          ? `«${a.name}» на модерации: приложение, статус и тестовый запуск — в кабинете разработчика`
          : `«${a.name}»: ${ownedStatusLabel(st)?.toLowerCase() ?? st} — посмотреть и исправить можно в кабинете разработчика`,
      });
      router.push({ pathname: '/mini-dev', params: { appId: a.id } } as never);
      return;
    }
    router.push({ pathname: '/mini-app', params: { id: a.id, name: a.name, ...(a.iconUrl ? { iconUrl: a.iconUrl } : {}) } } as never);
  };

  const data = store.data;
  // «Недавние»/«Избранное» хранят id: разрешаем их по уже загруженным данным
  // (витрина + «Мои приложения» + поиск); неизвестные id молча отбрасываются.
  // Отдельного GET /mini/apps/:id на Hub нет, поэтому detail-fetch по id невозможен.
  const byId = React.useMemo(() => {
    const m = new Map<string, MiniApp>();
    const put = (a: MiniApp) => {
      if (!m.has(a.id)) m.set(a.id, a);
    };
    (data?.banners ?? []).forEach(put);
    (data?.collections ?? []).forEach((c) => c.apps.forEach(put));
    (data?.top ?? []).forEach(put);
    (data?.fresh ?? []).forEach(put);
    added.forEach(put);
    resultApps.forEach(put);
    return m;
  }, [data, added, resultApps]);
  // Свои приложения перекрывают каталог/снимки в разрешении id: свежий status/reviewNote.
  const lookup = React.useMemo(() => {
    if (!ownedApps.length) return byId;
    const m = new Map(byId);
    ownedApps.forEach((a) => m.set(a.id, a));
    return m;
  }, [byId, ownedApps]);
  const recentApps = recentIds.map((id) => lookup.get(id)).filter((a): a is MiniApp => Boolean(a));
  const favoriteApps = favoriteIds.map((id) => lookup.get(id)).filter((a): a is MiniApp => Boolean(a));
  // Полка «Мои приложения»: union своих с Hub и локально добавленных (свои — с приоритетом статуса).
  const myApps = React.useMemo(() => mergeOwnedMiniApps(added, ownedApps), [added, ownedApps]);

  // «Обзор»: подборки редакции + топ + новинки как градиентные карточки.
  const overview = React.useMemo(() => {
    const cards: { key: string; title: string; subtitle?: string; count: number; icon: string; colors: [string, string]; apps: MiniApp[] }[] = [];
    const collections = data?.collections ?? [];
    collections.forEach((c, i) => {
      if (!c.apps.length) return;
      cards.push({ key: `c:${c.id || i}`, title: c.title, subtitle: c.subtitle, count: c.apps.length, icon: 'albums-outline', colors: collectionGradient(i), apps: c.apps });
    });
    const top = data?.top ?? [];
    const fresh = data?.fresh ?? [];
    if (top.length) cards.push({ key: 'top', title: 'Топ приложений', subtitle: 'Самое популярное', count: top.length, icon: 'flame-outline', colors: collectionGradient(collections.length), apps: top });
    if (fresh.length) cards.push({ key: 'fresh', title: 'Новинки', subtitle: 'Только что появились', count: fresh.length, icon: 'sparkles-outline', colors: collectionGradient(collections.length + 1), apps: fresh });
    return cards;
  }, [data]);

  const banners = data?.banners ?? [];
  const top = data?.top ?? [];
  const fresh = data?.fresh ?? [];

  const openAll = (title: string, apps: MiniApp[], subtitle?: string) => {
    if (apps.length) setSection({ title, subtitle, apps });
  };

  const refreshing = store.isRefetching || mine.isRefetching || (searching && results.isRefetching);
  const onRefresh = () => {
    void store.refetch();
    void mine.refetch();
    if (searching) void results.refetch();
  };

  const onScroll = (e: { nativeEvent: { contentOffset: { y: number }; layoutMeasurement: { height: number }; contentSize: { height: number } } }) => {
    autoHideHeader.onScroll(e.nativeEvent.contentOffset.y);
    if (!searching || !results.hasNextPage || results.isFetchingNextPage) return;
    const { contentOffset, layoutMeasurement, contentSize } = e.nativeEvent;
    if (contentOffset.y + layoutMeasurement.height >= contentSize.height - 320) void results.fetchNextPage();
  };

  const pickCategory = (id: string) => setCategory((cur) => (cur === id ? '' : id));
  const commitSearch = () => {
    if (q.trim()) rememberMiniSearch(q);
  };

  const categoryChips = (
    <>
      <FilterChip label="Все" active={category === ''} vertical={desktopSidebar && !searching} onPress={() => setCategory('')} />
      {MINI_CATEGORY_LIST.map((c) => {
        const n = data?.categories.find((x) => x.id === c.id)?.count ?? 0;
        if (data && !n && category !== c.id) return null;
        return (
          <FilterChip
            key={c.id}
            label={c.label}
            icon={c.icon}
            count={n || undefined}
            active={category === c.id}
            vertical={desktopSidebar && !searching}
            onPress={() => pickCategory(c.id)}
          />
        );
      })}
    </>
  );

  const categoryRail = (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }} style={{ flexGrow: 0 }}>
      {categoryChips}
    </ScrollView>
  );

  const sidebar = desktopSidebar && !searching ? (
    <View style={{ width: 264, gap: 14 }}>
      <View style={{ padding: 10, borderRadius: 18, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.line }}>
        <Text style={{ color: theme.textSecondary, fontSize: 12, fontWeight: '700', letterSpacing: 0.4, textTransform: 'uppercase', paddingHorizontal: 12, paddingVertical: 6 }}>Категории</Text>
        <View style={{ gap: 2 }}>{categoryChips}</View>
      </View>
      <View style={{ padding: 14, borderRadius: 18, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.line, gap: 6 }}>
        <View style={{ width: 36, height: 36, borderRadius: 12, backgroundColor: theme.accentSoft, alignItems: 'center', justifyContent: 'center' }}>
          <Ionicons name="code-slash-outline" size={19} color={theme.accent} />
        </View>
        <Text style={{ color: theme.textPrimary, fontSize: 15, fontWeight: '800' }}>Своё приложение</Text>
        <Text style={{ color: theme.textSecondary, fontSize: 12.5, lineHeight: 17 }}>Кабинет разработчика: создание, обновление, модерация и тестовый запуск.</Text>
        <Pressable onPress={() => router.push('/mini-dev' as never)} accessibilityRole="button" accessibilityLabel="Открыть кабинет разработчика" style={({ pressed }) => ({ marginTop: 4, height: 36, borderRadius: 18, backgroundColor: pressed ? theme.surfacePressed : theme.accentSoft, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 })}>
          <Text style={{ color: theme.accent, fontWeight: '800', fontSize: 13 }}>Открыть кабинет</Text>
          <Ionicons name="arrow-forward" size={14} color={theme.accent} />
        </Pressable>
      </View>
    </View>
  ) : null;

  return (
    <>
      {/* Шапка-оверлей: заголовок страницы закреплён сверху и уезжает при
          прокрутке вниз; список резервирует её высоту отступом и прокручивается
          под ней (отступ не анимируется вместе со скрытием). */}
      <Animated.View
        pointerEvents={autoHideHeader.hidden ? 'none' : 'box-none'}
        onLayout={(e) => {
          const h = e.nativeEvent.layout.height;
          setHeaderH((prev) => (Math.abs(prev - h) > 0.5 ? h : prev));
        }}
        style={[
          { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 20, paddingTop: 2 },
          autoHideHeader.animatedStyle,
        ]}
      >
        <View pointerEvents="box-none" style={{ width: '100%', maxWidth: wide ? 1180 : undefined, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <View pointerEvents="none" style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ color: theme.textPrimary, fontSize: wide ? 34 : 30, fontWeight: '800', letterSpacing: -0.8 }}>Mini</Text>
            <Text style={{ color: theme.textSecondary, fontSize: 13, marginTop: 1 }}>Магазин мини-приложений</Text>
          </View>
          <Pressable
            onPress={() => router.push('/mini-dev' as never)}
            accessibilityRole="button"
            accessibilityLabel="Кабинет разработчика"
            style={({ pressed }) => ({ borderRadius: 21, opacity: pressed ? 0.7 : 1 })}
          >
            <Glass radius={21} fill={GLASS_FILL_BUTTON} style={{ width: 42, height: 42, alignItems: 'center', justifyContent: 'center' }}>
              <Ionicons name="code-slash-outline" size={19} color={theme.textPrimary} />
            </Glass>
          </Pressable>
          <Pressable onPress={() => router.push('/settings' as never)} accessibilityRole="button" accessibilityLabel="Профиль и настройки" hitSlop={4}>
            <Avatar name={me?.displayName ?? me?.username ?? 'K'} avatar={me?.avatar ?? null} size={42} hasModule={false} />
          </Pressable>
        </View>
      </Animated.View>
      <ScrollView
        style={{ marginTop: -shell.paddingTop }}
        contentContainerStyle={{ paddingBottom: CONTENT_BOTTOM_PAD, paddingTop: headerH + 16 + shell.paddingTop }}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        onScroll={onScroll}
        scrollEventThrottle={32}
        refreshControl={<LottieRefreshControl refreshing={refreshing} onRefresh={onRefresh} progressViewOffset={headerH + shell.paddingTop} />}
      >
        <View style={{ width: '100%', maxWidth: wide ? 1180 : undefined, alignSelf: 'center', gap: 16 }}>

          {/* ---------------------------------------------------------- поиск -- */}
          <View style={{ gap: 10 }}>
            <Glass radius={18} fill={GLASS_FILL_BUTTON} style={{ height: 50, maxWidth: wide ? 720 : undefined, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14 }}>
              <Ionicons name="search" size={19} color={theme.textSecondary} />
              <TextInput
                value={q}
                onChangeText={setQ}
                onFocus={() => {
                  if (blurTimer.current) clearTimeout(blurTimer.current);
                  setSearchFocused(true);
                }}
                onBlur={() => {
                  blurTimer.current = setTimeout(() => setSearchFocused(false), 150);
                }}
                onSubmitEditing={commitSearch}
                returnKeyType="search"
                placeholder="Приложения, игры, инструменты"
                placeholderTextColor={theme.textSecondary}
                style={{ flex: 1, color: theme.textPrimary, fontSize: 16, paddingVertical: 0 }}
                accessibilityLabel="Поиск мини-приложений"
              />
              {q ? (
                <Pressable onPress={() => setQ('')} hitSlop={8} accessibilityRole="button" accessibilityLabel="Очистить поиск">
                  <Ionicons name="close-circle" size={19} color={theme.textDisabled} />
                </Pressable>
              ) : null}
            </Glass>
            {searchFocused && !q && !category ? (
              <RecentSearches items={searchHistory} onPick={(term) => setQ(term)} onClear={clearMiniSearchHistory} />
            ) : null}
          </View>

          {/* --------------------------------------------------- поиск/каталог -- */}
          {searching ? (
            <View style={{ gap: 12 }}>
              {categoryRail}
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <Text style={{ color: theme.textPrimary, fontSize: 21, fontWeight: '800', flexGrow: 1, minWidth: 140, letterSpacing: -0.3 }} numberOfLines={1}>
                  {debounced ? `«${debounced}»` : category ? catLabel(category) : 'Все приложения'}
                </Text>
                <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                  {SORTS.map(([k, l]) => <FilterChip key={k} label={l} small active={sort === k} onPress={() => setSort(k)} />)}
                </View>
              </View>
              <View style={{ flexDirection: wide ? 'row' : 'column', flexWrap: 'wrap', gap: 8 }}>
                {resultApps.map((a) => (
                  <View key={a.id} style={wide ? { flexBasis: '48%', flexGrow: 1, minWidth: 280 } : undefined}>
                    <AppRow app={a} onOpen={open} onInfo={setDetail} />
                  </View>
                ))}
              </View>
              {results.isLoading ? <ResultsSkeleton /> : null}
              {results.isError && !resultApps.length ? (
                <View style={{ minHeight: 220 }}>
                  <EmptyState title="Не удалось выполнить поиск" subtitle="Проверьте соединение и повторите" actionLabel="Повторить" onAction={() => void results.refetch()} icon="cloud-offline-outline" />
                </View>
              ) : null}
              {results.data && !resultApps.length && !results.isLoading && !results.isError ? (
                <View style={{ minHeight: 220 }}>
                  <EmptyState title="Ничего не найдено" subtitle="Попробуйте другой запрос или категорию" icon="search-outline" />
                </View>
              ) : null}
              {results.isFetchingNextPage ? (
                <View style={{ alignItems: 'center', paddingVertical: 4 }}>
                  <LottieLoader size={44} accessibilityLabel="Загрузка…" />
                </View>
              ) : null}
              {results.hasNextPage && resultApps.length ? (
                <Pressable
                  onPress={() => void results.fetchNextPage()}
                  disabled={results.isFetchingNextPage}
                  accessibilityRole="button"
                  accessibilityLabel="Показать ещё"
                  style={({ pressed }) => ({ alignSelf: 'center', height: 42, paddingHorizontal: 20, borderRadius: 21, backgroundColor: pressed ? theme.surfacePressed : theme.surface, borderWidth: 1, borderColor: theme.line, alignItems: 'center', justifyContent: 'center' })}
                >
                  <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>Показать ещё</Text>
                </Pressable>
              ) : null}
            </View>
          ) : (
            <View style={{ flexDirection: 'row', gap: 24, alignItems: 'flex-start' }}>
              {sidebar}
              <View style={{ flex: 1, minWidth: 0, gap: 20 }}>
                {!desktopSidebar ? <Reveal index={0}>{categoryRail}</Reveal> : null}
                {store.isError && data ? (
                  <Reveal index={0}>
                    <Pressable
                      onPress={() => void store.refetch()}
                      accessibilityRole="button"
                      accessibilityLabel="Не удалось обновить каталог. Повторить"
                      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, height: 42, borderRadius: 14, backgroundColor: pressed ? theme.surfacePressed : theme.surface, borderWidth: 1, borderColor: theme.line })}
                    >
                      <Ionicons name="cloud-offline-outline" size={17} color={theme.warning} />
                      <Text style={{ flex: 1, color: theme.textSecondary, fontSize: 13 }} numberOfLines={1}>Не удалось обновить каталог</Text>
                      <Text style={{ color: theme.accent, fontWeight: '800', fontSize: 13 }}>Повторить</Text>
                    </Pressable>
                  </Reveal>
                ) : null}
                {banners.length ? <Reveal index={1}><BannerCarousel banners={banners} onOpen={open} /></Reveal> : null}
                {myApps.length ? (
                  <Reveal index={2}>
                    <MyAppsShelf apps={myApps} ownedById={ownedById} onOpen={open} onInfo={setDetail} onSeeAll={() => openAll('Мои приложения', myApps, 'Свои и добавленные')} />
                  </Reveal>
                ) : null}
                {recentApps.length ? <Reveal index={3}><RecentsRail apps={recentApps} statusOf={(a) => ownedStatusLabel(ownedPendingStatus(a) ?? undefined)} onOpen={open} /></Reveal> : null}
                {overview.length ? (
                  <Reveal index={4}>
                    <View style={{ gap: 10 }}>
                      <SectionHeader title="Обзор" subtitle="Подборки, топ и новинки" />
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                        {overview.map((card) => (
                          <View key={card.key} style={{ flexBasis: overviewCols === 3 ? '31.5%' : '48.5%', flexGrow: 0, minWidth: 130 }}>
                            <CollectionCard title={card.title} subtitle={card.subtitle} count={card.count} icon={card.icon} colors={card.colors} onPress={() => openAll(card.title, card.apps, card.subtitle)} />
                          </View>
                        ))}
                      </View>
                    </View>
                  </Reveal>
                ) : null}
                {top.length ? (
                  <Reveal index={5}>
                    <RankedList title="Рекомендуем" subtitle="Что стоит попробовать" apps={top} limit={wide ? 6 : 5} onOpen={open} onInfo={setDetail} onSeeAll={() => openAll('Рекомендуем', top)} />
                  </Reveal>
                ) : null}
                {fresh.length ? (
                  <Reveal index={6}>
                    <Shelf title="Новинки" subtitle="Недавно в магазине" apps={fresh} onOpen={open} onInfo={setDetail} onSeeAll={() => openAll('Новинки', fresh)} grid={wide ? 2 : undefined} />
                  </Reveal>
                ) : null}
                {favoriteApps.length ? (
                  <Reveal index={7}>
                    <Shelf title="Избранное" apps={favoriteApps} onOpen={open} onInfo={setDetail} onSeeAll={() => openAll('Избранное', favoriteApps)} />
                  </Reveal>
                ) : null}
                {store.isLoading && !data ? <StoreSkeleton /> : null}
                {store.isError && !data ? (
                  <View style={{ minHeight: 240 }}>
                    <EmptyState title="Не удалось загрузить каталог" subtitle="Проверьте соединение и попробуйте ещё раз" actionLabel="Повторить" onAction={() => void store.refetch()} icon="cloud-offline-outline" />
                  </View>
                ) : null}
                {data && !banners.length && !top.length && !fresh.length && !overview.length ? (
                  <View style={{ minHeight: 240 }}>
                    <EmptyState title="Магазин пока пуст" subtitle="Здесь появятся мини-приложения" icon="storefront-outline" />
                  </View>
                ) : null}
              </View>
            </View>
          )}
        </View>
      </ScrollView>
      <RefreshLottieOverlay visible={refreshing} top={headerH + shell.paddingTop + 6} />
      <MiniDetailSheet app={detail} onClose={() => setDetail(null)} onLaunch={(a) => { setDetail(null); open(a); }} />
      {section ? (
        <SectionSheet
          title={section.title}
          subtitle={section.subtitle}
          apps={section.apps}
          onClose={() => setSection(null)}
          onOpen={(a) => { setSection(null); open(a); }}
          onInfo={(a) => { setSection(null); setDetail(a); }}
        />
      ) : null}
    </>
  );
}

/** «Недавно открытые»: компактные плитки, статус модерации своих приложений сохраняется. */
function RecentsRail({ apps, statusOf, onOpen }: { apps: MiniApp[]; statusOf: (a: MiniApp) => string | null; onOpen: (a: MiniApp) => void }) {
  const theme = useTheme();
  return (
    <View style={{ gap: 10 }}>
      <SectionHeader title="Недавно открытые" />
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10 }}>
        {apps.map((a) => {
          const stLabel = statusOf(a);
          return (
            <Pressable
              key={a.id}
              onPress={() => onOpen(a)}
              accessibilityRole="button"
              accessibilityLabel={stLabel ? `${a.name}: ${stLabel.toLowerCase()}` : `Открыть ${a.name}`}
              style={({ pressed }) => ({ width: 96, gap: 6, alignItems: 'center', padding: 10, borderRadius: 18, backgroundColor: pressed ? theme.surfacePressed : theme.surface, borderWidth: 1, borderColor: theme.line })}
            >
              <AppIcon app={a} size={52} />
              <Text style={{ color: theme.textPrimary, fontSize: 12.5, fontWeight: '700', textAlign: 'center' }} numberOfLines={2}>{a.name}</Text>
              {stLabel ? <Text style={{ color: theme.textSecondary, fontSize: 10.5, fontWeight: '700', textAlign: 'center' }}>{stLabel}</Text> : null}
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

export default function MiniRoute() {
  return (
    <TabSlide>
      <MiniScreen />
    </TabSlide>
  );
}
