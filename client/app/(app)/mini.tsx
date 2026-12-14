import React from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import * as api from '../../src/data/api';
import { MINI_CATEGORY_LIST, type MiniApp } from '../../src/data/api';
import { useTheme } from '../../src/theme/useTheme';
import { TabSlide } from '../../src/components/transitions/TabSlide';
import { AppIcon } from '../../src/components/mini/AppIcon';
import { AppRow, BannerCarousel, Shelf } from '../../src/components/mini/StoreParts';
import { useMiniAdded } from '../../src/state/miniAdded';
import { useMiniFavorites, useMiniRecents } from '../../src/state/miniHome';

const SORTS = [['popular', 'Популярные'], ['new', 'Новые'], ['name', 'По алфавиту']] as const;

/** Магазин мини-приложений Kinto: витрина с каруселью, категориями и подборками; поиск и фильтры. */
function MiniScreen() {
  const theme = useTheme();
  const [q, setQ] = React.useState('');
  const [debounced, setDebounced] = React.useState('');
  const [category, setCategory] = React.useState('');
  const [sort, setSort] = React.useState<'popular' | 'new' | 'name'>('popular');
  React.useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  const store = useQuery({ queryKey: ['mini', 'store'], queryFn: () => api.api.miniStore(), staleTime: 60_000 });
  const searching = debounced.length > 0 || category !== '';
  const results = useQuery({
    queryKey: ['mini', 'apps', debounced, category, sort],
    queryFn: () => api.api.miniApps(debounced, category, 0, sort),
    enabled: searching,
  });
  const added = useMiniAdded();
  const recentIds = useMiniRecents();
  const favoriteIds = useMiniFavorites();
  // Согласие на права показывается при запуске (и только если оно ещё не получено).
  const open = (a: MiniApp) => router.push({ pathname: '/mini-app', params: { id: a.id } } as never);
  const data = store.data;
  // «Недавние»/«Избранное» хранят id: разрешаем их по уже загруженным данным экрана
  // (витрина + «Мои приложения» + поиск); неизвестные id молча отбрасываются.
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
    (results.data?.apps ?? []).forEach(put);
    return m;
  }, [data, added, results.data]);
  const hasUnresolved = [...recentIds, ...favoriteIds].some((id) => !byId.has(id));
  // Свои приложения могут отсутствовать в витрине — добираем из /v1/mini/my только когда нужно.
  const mine = useQuery({ queryKey: ['mini', 'my'], queryFn: () => api.api.miniMy(), enabled: hasUnresolved });
  const lookup = React.useMemo(() => {
    if (!mine.data?.apps.length) return byId;
    const m = new Map(byId);
    mine.data.apps.forEach((a) => {
      if (!m.has(a.id)) m.set(a.id, a);
    });
    return m;
  }, [byId, mine.data]);
  const recentApps = recentIds.map((id) => lookup.get(id)).filter((a): a is MiniApp => Boolean(a));
  const favoriteApps = favoriteIds.map((id) => lookup.get(id)).filter((a): a is MiniApp => Boolean(a));

  return (
    <ScrollView contentContainerStyle={{ paddingBottom: 120, gap: 18 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, height: 46, paddingHorizontal: 14, borderRadius: 16, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.line }}>
          <Ionicons name="search" size={18} color={theme.textSecondary} />
          <TextInput value={q} onChangeText={setQ} placeholder="Поиск приложений" placeholderTextColor={theme.textSecondary} style={{ flex: 1, color: theme.textPrimary, fontSize: 16 }} accessibilityLabel="Поиск мини-приложений" />
          {q ? <Pressable onPress={() => setQ('')} hitSlop={8} accessibilityLabel="Очистить поиск"><Ionicons name="close-circle" size={18} color={theme.textDisabled} /></Pressable> : null}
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
            {recentApps.map((a) => (
              <Pressable
                key={a.id}
                onPress={() => open(a)}
                accessibilityRole="button"
                accessibilityLabel={`Открыть ${a.name}`}
                style={({ pressed }) => ({ width: 92, gap: 6, alignItems: 'center', padding: 10, borderRadius: 18, backgroundColor: pressed ? theme.surfacePressed : theme.surface, borderWidth: 1, borderColor: theme.line })}
              >
                <AppIcon app={a} size={52} />
                <Text style={{ color: theme.textPrimary, fontSize: 12.5, fontWeight: '700', textAlign: 'center' }} numberOfLines={2}>{a.name}</Text>
              </Pressable>
            ))}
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
          {(results.data?.apps ?? []).map((a) => <AppRow key={a.id} app={a} onOpen={open} />)}
          {results.data && !results.data.apps.length ? <Text style={{ color: theme.textSecondary, textAlign: 'center', marginTop: 30 }}>Ничего не найдено</Text> : null}
          {results.isLoading ? <Text style={{ color: theme.textSecondary, textAlign: 'center' }}>Поиск…</Text> : null}
        </View>
      ) : (
        <>
          {added.length ? <Shelf title="Мои приложения" apps={added} onOpen={open} /> : null}
          {favoriteApps.length ? <Shelf title="Избранное" apps={favoriteApps} onOpen={open} /> : null}
          {(data?.collections ?? []).map((c) => <Shelf key={c.id} title={c.title} subtitle={c.subtitle} apps={c.apps} onOpen={open} />)}
          <Shelf title="Популярное" apps={data?.top ?? []} onOpen={open} />
          <Shelf title="Новинки" apps={data?.fresh ?? []} onOpen={open} />
          {store.isLoading ? <Text style={{ color: theme.textSecondary, textAlign: 'center', marginTop: 30 }}>Загрузка…</Text> : null}
          {store.isError ? <Text style={{ color: theme.textSecondary, textAlign: 'center', marginTop: 30 }}>Не удалось загрузить каталог</Text> : null}
          {data && !data.top.length && !data.fresh.length ? <Text style={{ color: theme.textSecondary, textAlign: 'center', marginTop: 30 }}>Приложений пока нет</Text> : null}
        </>
      )}
    </ScrollView>
  );
}

function Chip({ label, icon, count, active, small, onPress }: { label: string; icon?: string; count?: number; active: boolean; small?: boolean; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: active }}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: small ? 11 : 14, height: small ? 30 : 38, borderRadius: 19, backgroundColor: active ? theme.accent : theme.surface, borderWidth: 1, borderColor: active ? theme.accent : theme.line }}>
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
