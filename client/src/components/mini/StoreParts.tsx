/** Части магазина Mini: карусель обложек (ленивая), карточки приложений, горизонтальные полки. */
import React from 'react';
import { Image as RNImage, Pressable, ScrollView, Text, View, type LayoutChangeEvent } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import { miniImageUrl, MINI_CATEGORY_LIST, type MiniApp } from '../../data/api';
import { toggleMiniAdded, useMiniAdded } from '../../state/miniAdded';
import { toggleMiniFavorite, useMiniFavorites } from '../../state/miniHome';
import { useTheme } from '../../theme/useTheme';
import { AppIcon } from './AppIcon';

const catLabel = (id: string) => MINI_CATEGORY_LIST.find((c) => c.id === id)?.label ?? 'Другое';

/** Кнопка «Добавить» / «Добавлено»: приложение попадает в «Мои приложения» наверху магазина. */
export function AddButton({ app, onDark = false }: { app: MiniApp; onDark?: boolean }) {
  const theme = useTheme();
  const added = useMiniAdded().some((a) => a.id === app.id);
  return (
    <Pressable
      onPress={() => toggleMiniAdded(app)}
      accessibilityRole="button"
      accessibilityLabel={added ? `Убрать ${app.name} из моих` : `Добавить ${app.name}`}
      style={{ height: 36, paddingHorizontal: 16, borderRadius: 18, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6,
        backgroundColor: onDark ? 'rgba(255,255,255,0.22)' : theme.surface, borderWidth: 1, borderColor: onDark ? 'rgba(255,255,255,0.45)' : theme.line }}
    >
      <Ionicons name={added ? 'checkmark' : 'add'} size={16} color={onDark ? '#fff' : theme.textPrimary} />
      <Text style={{ color: onDark ? '#fff' : theme.textPrimary, fontWeight: '700' }}>{added ? 'Добавлено' : 'Добавить'}</Text>
    </Pressable>
  );
}

/**
 * Карусель обложек. Ленивая загрузка: монтируется сразу только текущий баннер; следующий подгружается
 * в фоне после того, как текущий загрузился. Остальные картинки не запрашиваются, пока до них не дойдёт очередь.
 */
export function BannerCarousel({ banners, onOpen }: { banners: MiniApp[]; onOpen: (a: MiniApp) => void }) {
  const theme = useTheme();
  const [w, setW] = React.useState(0);
  const [index, setIndex] = React.useState(0);
  const [mounted, setMounted] = React.useState<number[]>([0]);
  const scroller = React.useRef<ScrollView | null>(null);
  const n = banners.length;
  const interacted = React.useRef(0);

  const mount = React.useCallback((i: number) => setMounted((m) => (m.includes(i) ? m : [...m, i])), []);
  const onLoaded = (i: number) => { if (n > 1 && i === index) mount((i + 1) % n); };
  const go = React.useCallback((i: number, animated = true) => {
    const k = ((i % n) + n) % n;
    mount(k);
    setIndex(k);
    scroller.current?.scrollTo({ x: k * w, animated });
  }, [n, w, mount]);

  React.useEffect(() => {
    if (n < 2 || !w) return undefined;
    const t = setInterval(() => { if (Date.now() - interacted.current > 8000) go(index + 1); }, 6000);
    return () => clearInterval(t);
  }, [n, w, index, go]);

  if (!n) return null;
  const h = Math.max(150, Math.min(w / 4.8 + 70, 300));
  return (
    <View onLayout={(e: LayoutChangeEvent) => setW(e.nativeEvent.layout.width)} style={{ borderRadius: 22, overflow: 'hidden', height: h, backgroundColor: theme.surface }}>
      {w ? (
        <ScrollView ref={scroller} horizontal pagingEnabled showsHorizontalScrollIndicator={false} scrollEventThrottle={32}
          onMomentumScrollEnd={(e) => { interacted.current = Date.now(); const i = Math.round(e.nativeEvent.contentOffset.x / w); setIndex(i); mount(i); }}>
          {banners.map((b, i) => {
            const uri = miniImageUrl(b.coverUrl);
            return (
              <Pressable key={b.id} onPress={() => onOpen(b)} accessibilityRole="button" accessibilityLabel={`Открыть ${b.name}`} style={{ width: w, height: h, justifyContent: 'space-between' }}>
                {uri && mounted.includes(i) ? <RNImage source={{ uri }} onLoad={() => onLoaded(i)} style={{ position: 'absolute', width: w, height: h }} resizeMode="cover" /> : null}
                <LinearGradient colors={['rgba(0,0,0,0.62)', 'rgba(0,0,0,0)', 'rgba(0,0,0,0.5)']} style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }} />
                <View style={{ padding: 16, maxWidth: '75%' }}>
                  <Text style={{ color: '#fff', fontSize: 22, fontWeight: '800', textShadowColor: 'rgba(0,0,0,0.5)', textShadowRadius: 6 }} numberOfLines={1}>{b.name}</Text>
                  {b.description ? <Text style={{ color: 'rgba(255,255,255,0.92)', fontSize: 14, marginTop: 2 }} numberOfLines={2}>{b.description}</Text> : null}
                </View>
                <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8, padding: 14 }}>
                  <AddButton app={b} onDark />
                  <Pressable onPress={() => onOpen(b)} accessibilityRole="button" accessibilityLabel={`Запустить ${b.name}`} style={{ height: 36, paddingHorizontal: 18, borderRadius: 18, backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6 }}>
                    <Ionicons name="play" size={14} color={theme.onAccent} />
                    <Text style={{ color: theme.onAccent, fontWeight: '800' }}>Запустить</Text>
                  </Pressable>
                </View>
              </Pressable>
            );
          })}
        </ScrollView>
      ) : null}
      {n > 1 ? (
        <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, bottom: 8, flexDirection: 'row', justifyContent: 'center', gap: 5 }}>
          {banners.map((b, i) => <View key={b.id} style={{ width: i === index ? 16 : 6, height: 6, borderRadius: 3, backgroundColor: i === index ? '#fff' : 'rgba(255,255,255,0.5)' }} />)}
        </View>
      ) : null}
    </View>
  );
}

/** Звезда «Избранного»: переключает приложение в sg:mini-favorites-v1, запуск карточки не трогает. */
export function FavoriteStar({ app }: { app: MiniApp }) {
  const theme = useTheme();
  const fav = useMiniFavorites().includes(app.id);
  return (
    <Pressable
      onPress={(e) => {
        e.stopPropagation();
        toggleMiniFavorite(app.id);
      }}
      accessibilityRole="button"
      accessibilityState={{ selected: fav }}
      accessibilityLabel={fav ? `Убрать ${app.name} из избранного` : `Добавить ${app.name} в избранное`}
      hitSlop={8}
      style={{ width: 36, height: 36, alignItems: 'center', justifyContent: 'center' }}
    >
      <Ionicons name={fav ? 'star' : 'star-outline'} size={22} color={fav ? theme.accent : theme.textDisabled} />
    </Pressable>
  );
}

/** Кнопка «О приложении» (ⓘ): открывает детальный лист; запуск карточки не трогает. */
export function InfoButton({ app, onInfo }: { app: MiniApp; onInfo: (a: MiniApp) => void }) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={(e) => {
        e.stopPropagation();
        onInfo(app);
      }}
      accessibilityRole="button"
      accessibilityLabel={`Подробнее о приложении ${app.name}`}
      hitSlop={8}
      style={{ width: 36, height: 36, alignItems: 'center', justifyContent: 'center' }}
    >
      <Ionicons name="information-circle-outline" size={22} color={theme.textSecondary} />
    </Pressable>
  );
}

/** Строка приложения: иконка, название, категория, описание, информация, звезда избранного и кнопка запуска. */
export function AppRow({ app, onOpen, width, onInfo }: { app: MiniApp; onOpen: (a: MiniApp) => void; width?: number; onInfo?: (a: MiniApp) => void }) {
  const theme = useTheme();
  return (
    <Pressable onPress={() => onOpen(app)} accessibilityRole="button" accessibilityLabel={`Открыть ${app.name}`}
      style={({ pressed }) => ({ width, flexDirection: 'row', gap: 12, alignItems: 'center', padding: 10, borderRadius: 18, backgroundColor: pressed ? theme.surfacePressed : theme.surface, borderWidth: 1, borderColor: theme.line })}>
      <AppIcon app={app} size={56} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ color: theme.textPrimary, fontSize: 16, fontWeight: '700' }} numberOfLines={1}>{app.name}</Text>
        <Text style={{ color: theme.textDisabled, fontSize: 11, marginTop: 1 }} numberOfLines={1}>{catLabel(app.category)}</Text>
        <Text style={{ color: theme.textSecondary, fontSize: 13, marginTop: 2 }} numberOfLines={1}>{app.description || 'Без описания'}</Text>
      </View>
      {onInfo ? <InfoButton app={app} onInfo={onInfo} /> : null}
      <FavoriteStar app={app} />
      <View style={{ height: 32, paddingHorizontal: 14, borderRadius: 16, backgroundColor: theme.accentSoft, alignItems: 'center', justifyContent: 'center' }}>
        <Text style={{ color: theme.accent, fontWeight: '800', fontSize: 13 }}>Открыть</Text>
      </View>
    </Pressable>
  );
}

/** Горизонтальная полка («Популярное», подборка редакции…). */
export function Shelf({ title, subtitle, apps, onOpen, onInfo }: { title: string; subtitle?: string; apps: MiniApp[]; onOpen: (a: MiniApp) => void; onInfo?: (a: MiniApp) => void }) {
  const theme = useTheme();
  if (!apps.length) return null;
  return (
    <View style={{ gap: 8 }}>
      <View>
        <Text style={{ color: theme.textPrimary, fontSize: 20, fontWeight: '800' }}>{title}</Text>
        {subtitle ? <Text style={{ color: theme.textSecondary, fontSize: 13 }}>{subtitle}</Text> : null}
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10 }}>
        {apps.map((a) => <AppRow key={a.id} app={a} onOpen={onOpen} width={300} onInfo={onInfo} />)}
      </ScrollView>
    </View>
  );
}
