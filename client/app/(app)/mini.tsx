import React from 'react';
import { Modal, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import * as api from '../../src/data/api';
import { MINI_CATEGORY_LIST, MINI_SCOPES, type MiniApp } from '../../src/data/api';
import { useTheme } from '../../src/theme/useTheme';
import { TabSlide } from '../../src/components/transitions/TabSlide';
import { AppIcon } from '../../src/components/mini/AppIcon';
import { AddButton, AppRow, BannerCarousel, FavoriteStar, InfoButton, Shelf } from '../../src/components/mini/StoreParts';
import { mergeOwnedMiniApps, useMiniAdded } from '../../src/state/miniAdded';
import { useStore } from '../../src/state/useStore';
import { useMiniFavorites, useMiniRecents } from '../../src/state/miniHome';
import { getCachedMiniSearchApps, getCachedMiniStore, miniSearchCacheKey, saveMiniSearchApps, saveMiniStore } from '../../src/data/queries';

const SORTS = [['popular', 'Популярные'], ['new', 'Новые'], ['name', 'По алфавиту']] as const;
/** Страница поиска: Hub поддерживает offset/limit (limit <= 100), длиннее списка — следующая страница по offset. */
const PAGE = 30;

const catLabel = (id: string) => MINI_CATEGORY_LIST.find((c) => c.id === id)?.label ?? 'Другое';

/** Чип статуса своего приложения на полке; опубликованным и чужим (без статуса) чип не нужен. */
const ownedStatusLabel = (status?: string): string | null =>
  status === 'pending' ? 'На модерации'
  : status === 'rejected' ? 'Отклонено'
  : status === 'suspended' ? 'Приостановлено'
  : null;

/** Магазин мини-приложений Kinto: витрина с каруселью, категориями и подборками; поиск и фильтры. */
function MiniScreen() {
  const theme = useTheme();
  const [q, setQ] = React.useState('');
  const [debounced, setDebounced] = React.useState('');
  const [category, setCategory] = React.useState('');
  const [sort, setSort] = React.useState<'popular' | 'new' | 'name'>('popular');
  const [detail, setDetail] = React.useState<MiniApp | null>(null);
  React.useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  // Холодный старт (SWR): последний успешный ответ витрины лежит в syncKv
  // (sg:mini-store-v1, queries.ts) — первый кадр рендерится из снимка,
  // initialDataUpdatedAt: 0 заставляет сеть обновить его в фоне. Внутри
  // сессии обычный кэш react-query и так отдаёт stale при ремаунте.
  const store = useQuery({
    queryKey: ['mini', 'store'],
    queryFn: () => api.api.miniStore(),
    staleTime: 60_000,
    initialData: () => getCachedMiniStore() ?? undefined,
    initialDataUpdatedAt: 0,
    placeholderData: (prev) => prev ?? getCachedMiniStore() ?? undefined,
  });
  React.useEffect(() => {
    // Только свежий сетевой ответ (dataUpdatedAt > 0): снимок сам себя не «омолаживает».
    if (store.data && store.dataUpdatedAt > 0) saveMiniStore(store.data);
  }, [store.data, store.dataUpdatedAt]);
  const searching = debounced.length > 0 || category !== '';
  // Поиск: бесконечная прокрутка страницами offset/limit. Полки витрины (/mini/store) — курируемые
  // списки сервера (LIMIT 12 и подборки целиком), их API пагинацию не отдаёт, показываем как есть.
  // Первая страница поиска — тоже снимок в syncKv (карта ≤20 ключей
  // запрос/категория/сортировка): повторный запрос после перезапуска
  // рендерится мгновенно, сеть в фоне заменяет страницу свежей.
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
        if (!seen.has(a.id)) { seen.add(a.id); out.push(a); }
      }
    }
    return out;
  }, [results.data]);
  const added = useMiniAdded();
  const recentIds = useMiniRecents();
  const favoriteIds = useMiniFavorites();
  // Свои приложения (/v1/mini/my, со status/reviewNote) нужны полке «Мои приложения»
  // всегда: созданное через Father приложение могло не попасть ни в каталог
  // (там только approved), ни в локально добавленные. Запрос безусловный, но дешёвый
  // (staleTime 30 с); при ошибке полка просто остаётся на добавленных снимках.
  const mine = useQuery({ queryKey: ['mini', 'my'], queryFn: () => api.api.miniMy(), staleTime: 30_000 });
  const ownedApps = React.useMemo(() => mine.data?.apps ?? [], [mine.data]);
  const ownedById = React.useMemo(() => new Map(ownedApps.map((a) => [a.id, a])), [ownedApps]);
  /** Статус именно из серверного /mini/my (не из локальных снимков): только он отличает своё pending/rejected. */
  const ownedPendingStatus = (a: MiniApp): string | null => {
    const s = ownedById.get(a.id)?.status;
    return s && s !== 'approved' ? s : null;
  };
  // Согласие на права показывается при запуске (и только если оно ещё не получено).
  // name/iconUrl летят параметрами ради splash в MiniAppHost до ответа Hub.
  // Собственное неодобренное приложение НЕ запускаем из стора: ведём в кабинет
  // разработчика (там тестовый запуск «Тест» — Hub и так пускает только владельца),
  // чтобы pending/rejected не выглядели опубликованными для пользователя.
  const open = (a: MiniApp) => {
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
  // «Недавние»/«Избранное» хранят id: разрешаем их по уже загруженным данным экрана
  // (витрина + «Мои приложения» + поиск); неизвестные id молча отбрасываются.
  // Отдельного GET /mini/apps/:id на Hub нет (проверено по routes/mini.ts: только icon/cover/consent),
  // поэтому detail-fetch по id невозможен без изменения Hub — неразрешённые id остаются отброшенными.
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

  const onScroll = (e: { nativeEvent: { contentOffset: { y: number }; layoutMeasurement: { height: number }; contentSize: { height: number } } }) => {
    if (!searching || !results.hasNextPage || results.isFetchingNextPage) return;
    const { contentOffset, layoutMeasurement, contentSize } = e.nativeEvent;
    if (contentOffset.y + layoutMeasurement.height >= contentSize.height - 320) void results.fetchNextPage();
  };

  return (
    <>
      <ScrollView contentContainerStyle={{ paddingBottom: 120, gap: 18 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} onScroll={onScroll} scrollEventThrottle={32}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, height: 46, paddingHorizontal: 14, borderRadius: 16, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.line }}>
            <Ionicons name="search" size={18} color={theme.textSecondary} />
            <TextInput value={q} onChangeText={setQ} placeholder="Поиск приложений" placeholderTextColor={theme.textSecondary} style={{ flex: 1, color: theme.textPrimary, fontSize: 16 }} accessibilityLabel="Поиск мини-приложений" />
            {q ? <Pressable onPress={() => setQ('')} hitSlop={8} accessibilityRole="button" accessibilityLabel="Очистить поиск"><Ionicons name="close-circle" size={18} color={theme.textDisabled} /></Pressable> : null}
          </View>
          <Pressable onPress={() => router.push('/mini-dev' as never)} accessibilityRole="button" accessibilityLabel="Мои приложения" style={{ height: 46, paddingHorizontal: 14, borderRadius: 16, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.line, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6 }}>
            <Ionicons name="code-slash-outline" size={18} color={theme.textPrimary} />
            <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>Разработчикам</Text>
          </Pressable>
        </View>

        {!searching && recentApps.length ? (
          <View style={{ gap: 8 }}>
            <Text style={{ color: theme.textPrimary, fontSize: 20, fontWeight: '800' }}>Недавние</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10 }} style={{ flexGrow: 0 }}>
              {recentApps.map((a) => {
                const stLabel = ownedStatusLabel(ownedPendingStatus(a) ?? undefined);
                return (
                <Pressable
                  key={a.id}
                  onPress={() => open(a)}
                  accessibilityRole="button"
                  accessibilityLabel={stLabel ? `${a.name}: ${stLabel.toLowerCase()}` : `Открыть ${a.name}`}
                  style={({ pressed }) => ({ width: 92, gap: 6, alignItems: 'center', padding: 10, borderRadius: 18, backgroundColor: pressed ? theme.surfacePressed : theme.surface, borderWidth: 1, borderColor: theme.line })}
                >
                  <AppIcon app={a} size={52} />
                  <Text style={{ color: theme.textPrimary, fontSize: 12.5, fontWeight: '700', textAlign: 'center' }} numberOfLines={2}>{a.name}</Text>
                  {stLabel ? <Text style={{ color: theme.textSecondary, fontSize: 10.5, fontWeight: '700', textAlign: 'center' }}>{stLabel}</Text> : null}
                </Pressable>
                );
              })}
            </ScrollView>
          </View>
        ) : null}

        {!searching && data?.banners.length ? <BannerCarousel banners={data.banners} onOpen={open} /> : null}

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }} style={{ flexGrow: 0 }}>
          <Chip label="Все" active={category === ''} onPress={() => setCategory('')} />
          {MINI_CATEGORY_LIST.map((c) => {
            const n = data?.categories.find((x) => x.id === c.id)?.count ?? 0;
            if (data && !n && category !== c.id) return null;
            return <Chip key={c.id} label={c.label} icon={c.icon} count={n || undefined} active={category === c.id} onPress={() => setCategory(category === c.id ? '' : c.id)} />;
          })}
        </ScrollView>

        {searching ? (
          <View style={{ gap: 10 }}>
            <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
              <Text style={{ color: theme.textSecondary, fontWeight: '600' }}>Сортировка:</Text>
              {SORTS.map(([k, l]) => <Chip key={k} label={l} small active={sort === k} onPress={() => setSort(k)} />)}
            </View>
            {resultApps.map((a) => <AppRow key={a.id} app={a} onOpen={open} onInfo={setDetail} />)}
            {results.data && !resultApps.length && !results.isLoading ? <Text style={{ color: theme.textSecondary, textAlign: 'center', marginTop: 30 }}>Ничего не найдено</Text> : null}
            {results.isLoading ? <Text style={{ color: theme.textSecondary, textAlign: 'center' }}>Поиск…</Text> : null}
            {results.isError ? (
              <View style={{ alignItems: 'center', gap: 12, marginTop: 24 }}>
                <Text style={{ color: theme.textSecondary, textAlign: 'center' }}>Не удалось выполнить поиск</Text>
                <RetryButton onPress={() => void results.refetch()} />
              </View>
            ) : null}
            {results.isFetchingNextPage ? <Text style={{ color: theme.textSecondary, textAlign: 'center' }}>Загрузка…</Text> : null}
            {results.hasNextPage && resultApps.length ? (
              <Pressable onPress={() => void results.fetchNextPage()} disabled={results.isFetchingNextPage} accessibilityRole="button" accessibilityLabel="Показать ещё"
                style={({ pressed }) => ({ alignSelf: 'center', height: 42, paddingHorizontal: 20, borderRadius: 21, backgroundColor: pressed ? theme.surfacePressed : theme.surface, borderWidth: 1, borderColor: theme.line, alignItems: 'center', justifyContent: 'center' })}>
                <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>Показать ещё</Text>
              </Pressable>
            ) : null}
          </View>
        ) : (
          <>
            {myApps.length ? <MyAppsShelf apps={myApps} ownedById={ownedById} onOpen={open} onInfo={setDetail} /> : null}
            {favoriteApps.length ? <Shelf title="Избранное" apps={favoriteApps} onOpen={open} onInfo={setDetail} /> : null}
            {(data?.collections ?? []).map((c) => <Shelf key={c.id} title={c.title} subtitle={c.subtitle} apps={c.apps} onOpen={open} onInfo={setDetail} />)}
            <Shelf title="Популярное" apps={data?.top ?? []} onOpen={open} onInfo={setDetail} />
            <Shelf title="Новинки" apps={data?.fresh ?? []} onOpen={open} onInfo={setDetail} />
            {store.isLoading ? <Text style={{ color: theme.textSecondary, textAlign: 'center', marginTop: 30 }}>Загрузка…</Text> : null}
            {store.isError ? (
              <View style={{ alignItems: 'center', gap: 12, marginTop: 30 }}>
                <Text style={{ color: theme.textSecondary, textAlign: 'center' }}>Не удалось загрузить каталог</Text>
                <RetryButton onPress={() => void store.refetch()} />
              </View>
            ) : null}
            {data && !data.top.length && !data.fresh.length ? <Text style={{ color: theme.textSecondary, textAlign: 'center', marginTop: 30 }}>Приложений пока нет</Text> : null}
          </>
        )}
      </ScrollView>
      <MiniDetailSheet app={detail} onClose={() => setDetail(null)} onLaunch={(a) => { setDetail(null); open(a); }} />
    </>
  );
}

function RetryButton({ onPress }: { onPress: () => void }) {
  const theme = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel="Повторить"
      style={({ pressed }) => ({ height: 40, paddingHorizontal: 18, borderRadius: 20, backgroundColor: pressed ? theme.surfacePressed : theme.accent, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6 })}>
      <Ionicons name="refresh" size={16} color={theme.onAccent} />
      <Text style={{ color: theme.onAccent, fontWeight: '800' }}>Повторить</Text>
    </Pressable>
  );
}

/**
 * Полка «Мои приложения»: свои приложения с Hub (pending/rejected — с чипом статуса)
 * и локально добавленные. Карточка повторяет AppRow из StoreParts (тот не умеет чип),
 * поэтому полка своя; тап по неодобренному своему ведёт в кабинет (см. open выше).
 */
function MyAppsShelf({ apps, ownedById, onOpen, onInfo }: { apps: MiniApp[]; ownedById: ReadonlyMap<string, MiniApp>; onOpen: (a: MiniApp) => void; onInfo: (a: MiniApp) => void }) {
  const theme = useTheme();
  if (!apps.length) return null;
  return (
    <View style={{ gap: 8 }}>
      <Text style={{ color: theme.textPrimary, fontSize: 20, fontWeight: '800' }}>Мои приложения</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10 }}>
        {apps.map((a) => {
          const st = ownedById.get(a.id)?.status ?? a.status;
          const label = ownedStatusLabel(st);
          const bad = st === 'rejected' || st === 'suspended';
          return (
            <Pressable key={a.id} onPress={() => onOpen(a)} accessibilityRole="button" accessibilityLabel={label ? `${a.name}: ${label.toLowerCase()}` : `Открыть ${a.name}`}
              style={({ pressed }) => ({ width: 300, flexDirection: 'row', gap: 12, alignItems: 'center', padding: 10, borderRadius: 18, backgroundColor: pressed ? theme.surfacePressed : theme.surface, borderWidth: 1, borderColor: theme.line })}>
              <AppIcon app={a} size={56} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Text style={{ color: theme.textPrimary, fontSize: 16, fontWeight: '700', flexShrink: 1 }} numberOfLines={1}>{a.name}</Text>
                  {label ? (
                    <View style={{ paddingHorizontal: 8, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: bad ? theme.surface : theme.accentSoft, borderWidth: bad ? 1 : 0, borderColor: theme.danger }}>
                      <Text style={{ color: bad ? theme.danger : theme.accent, fontSize: 11, fontWeight: '800' }}>{label}</Text>
                    </View>
                  ) : null}
                </View>
                <Text style={{ color: theme.textDisabled, fontSize: 11, marginTop: 1 }} numberOfLines={1}>{catLabel(a.category)}</Text>
                <Text style={{ color: theme.textSecondary, fontSize: 13, marginTop: 2 }} numberOfLines={1}>{a.description || 'Без описания'}</Text>
              </View>
              <InfoButton app={a} onInfo={onInfo} />
              <FavoriteStar app={a} />
              <View style={{ height: 32, paddingHorizontal: 14, borderRadius: 16, backgroundColor: theme.accentSoft, alignItems: 'center', justifyContent: 'center' }}>
                <Text style={{ color: theme.accent, fontWeight: '800', fontSize: 13 }}>{label ? 'В кабинет' : 'Открыть'}</Text>
              </View>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

/**
 * Детальный лист приложения (кнопка ⓘ на карточке): иконка, название, описание,
 * заявленные права (поле scopes есть в payload магазина Hub) и запуск.
 * Издателя Hub в payload не публикует — показываем только если поле когда-нибудь появится.
 */
function MiniDetailSheet({ app, onClose, onLaunch }: { app: MiniApp | null; onClose: () => void; onLaunch: (a: MiniApp) => void }) {
  const theme = useTheme();
  if (!app) return null;
  const publisher = (app as MiniApp & { publisher?: unknown }).publisher;
  const scopeMeta = (id: string) => MINI_SCOPES.find((m) => m.id === id);
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'flex-end' }} onPress={onClose}>
        <Pressable onPress={() => undefined} style={{ backgroundColor: theme.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, borderWidth: 1, borderColor: theme.line, padding: 20, paddingBottom: 28, maxHeight: '88%' }}>
          <ScrollView showsVerticalScrollIndicator={false}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
              <AppIcon app={app} size={64} />
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text style={{ color: theme.textPrimary, fontSize: 20, fontWeight: '800' }} numberOfLines={2}>{app.name}</Text>
                <Text style={{ color: theme.textSecondary, fontSize: 13 }}>{catLabel(app.category)}{app.launches > 0 ? ` · запусков: ${app.launches}` : ''}</Text>
              </View>
              <FavoriteStar app={app} />
            </View>
            <Text style={{ color: theme.textSecondary, fontSize: 14, lineHeight: 20, marginTop: 14 }}>
              {app.description || 'Без описания'}
            </Text>
            {typeof publisher === 'string' && publisher ? (
              <Text style={{ color: theme.textSecondary, fontSize: 13, marginTop: 10 }}>Разработчик: {publisher}</Text>
            ) : null}
            {app.status ? (
              <View style={{ marginTop: 14, padding: 12, borderRadius: 14, borderWidth: 1, borderColor: app.status === 'pending' ? theme.line : theme.danger, backgroundColor: theme.surfacePressed, gap: 4 }}>
                <Text style={{ color: app.status === 'approved' ? theme.success : app.status === 'pending' ? theme.textPrimary : theme.danger, fontWeight: '800' }}>
                  {app.status === 'pending' ? 'На модерации' : app.status === 'rejected' ? 'Отклонено модератором' : app.status === 'suspended' ? 'Приостановлено' : 'Опубликовано в магазине'}
                </Text>
                {app.status === 'pending' ? (
                  <Text style={{ color: theme.textSecondary, fontSize: 13, lineHeight: 18 }}>
                    Приложение видно только вам — в разделе «Мои приложения» и в кабинете разработчика. Другим пользователям оно появится в магазине после проверки администратора. Протестировать его можно из кабинета разработчика («Тест»).
                  </Text>
                ) : null}
                {app.status === 'rejected' ? (
                  <Text style={{ color: theme.textSecondary, fontSize: 13, lineHeight: 18 }}>
                    {app.reviewNote ? `Комментарий модератора: ${app.reviewNote}` : 'Исправьте замечания модератора и обновите приложение в кабинете разработчика — оно снова уйдёт на проверку.'}
                  </Text>
                ) : null}
                {app.reviewNote && app.status !== 'rejected' ? (
                  <Text style={{ color: theme.textSecondary, fontSize: 13, lineHeight: 18 }}>Комментарий модератора: {app.reviewNote}</Text>
                ) : null}
              </View>
            ) : null}
            <Text style={{ color: theme.textPrimary, fontWeight: '700', marginTop: 18 }}>Приложение запрашивает доступ:</Text>
            {app.scopes.length ? (
              <View style={{ gap: 10, marginTop: 10 }}>
                {app.scopes.map((s) => {
                  const m = scopeMeta(s);
                  return (
                    <View key={s} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
                      <Ionicons name="shield-checkmark-outline" size={19} color={theme.accent} style={{ marginTop: 1 }} />
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: theme.textPrimary }}>{m?.label ?? s}{m?.locked ? ' · обязательно' : ''}</Text>
                        {m?.hint ? <Text style={{ color: theme.textSecondary, fontSize: 12 }}>{m.hint}</Text> : null}
                      </View>
                    </View>
                  );
                })}
              </View>
            ) : (
              <Text style={{ color: theme.textSecondary, fontSize: 13, marginTop: 8 }}>Приложение не запрашивает доступ к данным профиля.</Text>
            )}
          </ScrollView>
          <View style={{ flexDirection: 'row', gap: 10, marginTop: 18 }}>
            <AddButton app={app} />
            <Pressable onPress={() => onLaunch(app)} accessibilityRole="button" accessibilityLabel={app.status && app.status !== 'approved' ? `Открыть кабинет разработчика: ${app.name}` : `Запустить ${app.name}`}
              style={({ pressed }) => ({ flex: 1, height: 48, borderRadius: 24, backgroundColor: pressed ? theme.surfacePressed : theme.accent, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6 })}>
              <Ionicons name={app.status && app.status !== 'approved' ? 'code-slash-outline' : 'play'} size={16} color={theme.onAccent} />
              <Text style={{ color: theme.onAccent, fontWeight: '800', fontSize: 15 }}>{app.status && app.status !== 'approved' ? 'В кабинет разработчика' : 'Запустить'}</Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function Chip({ label, icon, count, active, small, onPress }: { label: string; icon?: string; count?: number; active: boolean; small?: boolean; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: active }}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: small ? 11 : 14, minHeight: small ? 30 : 38, paddingVertical: 4, borderRadius: 19, backgroundColor: active ? theme.accent : theme.surface, borderWidth: 1, borderColor: active ? theme.accent : theme.line }}>
      {icon ? <Ionicons name={icon as never} size={16} color={active ? theme.onAccent : theme.textSecondary} /> : null}
      <Text style={{ color: active ? theme.onAccent : theme.textPrimary, fontWeight: '700', fontSize: small ? 12.5 : 14 }}>{label}</Text>
      {count ? <Text style={{ color: active ? theme.onAccent : theme.textDisabled, fontSize: 12 }}>{count}</Text> : null}
    </Pressable>
  );
}

export default function MiniRoute() {
  return (
    <TabSlide>
      <MiniScreen />
    </TabSlide>
  );
}
