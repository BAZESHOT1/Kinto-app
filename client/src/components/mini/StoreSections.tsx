/**
 * Крупные секции магазина Mini: hero-карусель баннеров, карточка подборки
 * и полка «Мои приложения» (свои с модерацией + добавленные).
 */
import React from 'react';
import { Image as RNImage, Pressable, ScrollView, Text, View, type LayoutChangeEvent } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import { miniImageUrl, type MiniApp } from '../../data/api';
import { useMotionScale } from '../../theme/perf';
import { useTheme } from '../../theme/useTheme';
import { PressableScale } from '../profile/PressableScale';
import { AppIcon } from './AppIcon';
import { AddButton, FavoriteStar, InfoButton, SectionHeader, catLabel, ownedStatusLabel } from './StoreParts';

/* Градиенты карточек «Обзор»: по кругу, не зависят от темы (белый текст читается на всех). */
const COLLECTION_GRADIENTS: [string, string][] = [
  ['#F5A623', '#D9480F'],
  ['#4C8DFF', '#2242B8'],
  ['#2ED47A', '#0B7A4B'],
  ['#A78BFA', '#5B21B6'],
  ['#F472B6', '#9D174D'],
  ['#22D3EE', '#0E7490'],
];
export const collectionGradient = (index: number): [string, string] =>
  COLLECTION_GRADIENTS[index % COLLECTION_GRADIENTS.length] ?? COLLECTION_GRADIENTS[0]!;

/**
 * Карусель обложек. Ленивая загрузка сохранена: монтируется сразу только текущий
 * баннер; следующий подгружается в фоне после загрузки текущего. Остальные
 * картинки не запрашиваются, пока до них не дойдёт очередь.
 */
export function BannerCarousel({ banners, onOpen }: { banners: MiniApp[]; onOpen: (a: MiniApp) => void }) {
  const theme = useTheme();
  const reduced = useMotionScale() === 0;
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
    if (n < 2 || !w || reduced) return undefined;
    const t = setInterval(() => { if (Date.now() - interacted.current > 8000) go(index + 1); }, 6000);
    return () => clearInterval(t);
  }, [n, w, index, go, reduced]);

  if (!n) return null;
  const h = Math.max(170, Math.min(w / 3.6 + 84, 340));
  return (
    <View
      onLayout={(e: LayoutChangeEvent) => setW(e.nativeEvent.layout.width)}
      style={{ borderRadius: 24, overflow: 'hidden', height: h, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.line }}
    >
      {w ? (
        <ScrollView
          ref={scroller}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          scrollEventThrottle={32}
          onMomentumScrollEnd={(e) => {
            interacted.current = Date.now();
            const i = Math.round(e.nativeEvent.contentOffset.x / w);
            setIndex(i);
            mount(i);
          }}
        >
          {banners.map((b, i) => {
            const uri = miniImageUrl(b.coverUrl);
            return (
              <Pressable key={b.id} onPress={() => onOpen(b)} accessibilityRole="button" accessibilityLabel={`Открыть ${b.name}`} style={{ width: w, height: h, justifyContent: 'space-between' }}>
                <LinearGradient
                  colors={[theme.accentSoft, theme.surfaceElevated]}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 1 }}
                  style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }}
                />
                {uri && mounted.includes(i) ? (
                  <RNImage source={{ uri }} onLoad={() => onLoaded(i)} style={{ position: 'absolute', width: w, height: h }} resizeMode="cover" />
                ) : null}
                <LinearGradient colors={['rgba(0,0,0,0.5)', 'rgba(0,0,0,0)', 'rgba(0,0,0,0.62)']} style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }} />
                <View style={{ padding: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                  <View style={{ height: 24, paddingHorizontal: 10, borderRadius: 8, backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center' }}>
                    <Text style={{ color: theme.onAccent, fontSize: 11, fontWeight: '800', letterSpacing: 0.3 }}>Уже доступно</Text>
                  </View>
                  {n > 1 ? (
                    <View style={{ flexDirection: 'row', gap: 4 }}>
                      {banners.map((x, j) => (
                        <View key={x.id} style={{ width: j === index ? 16 : 6, height: 6, borderRadius: 3, backgroundColor: j === index ? '#fff' : 'rgba(255,255,255,0.5)' }} />
                      ))}
                    </View>
                  ) : null}
                </View>
                <View style={{ padding: 16, gap: 8 }}>
                  <View style={{ gap: 2, maxWidth: '82%' }}>
                    <Text style={{ color: '#fff', fontSize: 23, fontWeight: '800', letterSpacing: -0.4, textShadowColor: 'rgba(0,0,0,0.5)', textShadowRadius: 6 }} numberOfLines={1}>{b.name}</Text>
                    {b.description ? <Text style={{ color: 'rgba(255,255,255,0.92)', fontSize: 14, lineHeight: 19 }} numberOfLines={2}>{b.description}</Text> : null}
                  </View>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Pressable
                      onPress={(e) => {
                        e.stopPropagation();
                        onOpen(b);
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={`Запустить ${b.name}`}
                      style={({ pressed }) => ({ height: 36, paddingHorizontal: 18, borderRadius: 18, backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6, opacity: pressed ? 0.82 : 1 })}
                    >
                      <Ionicons name="play" size={14} color={theme.onAccent} />
                      <Text style={{ color: theme.onAccent, fontWeight: '800' }}>Открыть</Text>
                    </Pressable>
                    <AddButton app={b} onDark />
                  </View>
                </View>
              </Pressable>
            );
          })}
        </ScrollView>
      ) : null}
    </View>
  );
}

/** Градиентная карточка «Обзор»: подборка редакции, топ или новинки. */
export function CollectionCard({ title, subtitle, count, icon, colors, onPress, height }: {
  title: string;
  subtitle?: string;
  count?: number;
  icon: string;
  colors: [string, string];
  onPress: () => void;
  height?: number;
}) {
  return (
    <PressableScale
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${title}${subtitle ? `: ${subtitle}` : ''}`}
      style={{ width: '100%' }}
    >
      <LinearGradient
        colors={colors}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={{ borderRadius: 20, padding: 14, minHeight: height ?? 128, justifyContent: 'space-between', overflow: 'hidden' }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <View style={{ width: 34, height: 34, borderRadius: 10, backgroundColor: 'rgba(255,255,255,0.22)', alignItems: 'center', justifyContent: 'center' }}>
            <Ionicons name={icon as never} size={18} color="#fff" />
          </View>
          <Ionicons name="chevron-forward" size={16} color="rgba(255,255,255,0.85)" />
        </View>
        <View style={{ marginTop: 10 }}>
          <Text style={{ color: '#fff', fontSize: 16, fontWeight: '800', letterSpacing: -0.2 }} numberOfLines={2}>{title}</Text>
          {subtitle ? <Text style={{ color: 'rgba(255,255,255,0.85)', fontSize: 12, marginTop: 2 }} numberOfLines={1}>{subtitle}</Text> : null}
          {typeof count === 'number' ? <Text style={{ color: 'rgba(255,255,255,0.75)', fontSize: 11, fontWeight: '700', marginTop: 4 }}>{count} приложений</Text> : null}
        </View>
      </LinearGradient>
    </PressableScale>
  );
}

/**
 * Полка «Мои приложения»: свои приложения с Hub (pending/rejected — с чипом статуса)
 * и локально добавленные. Тап по неодобренному своему ведёт в кабинет (см. open в mini.tsx).
 */
export function MyAppsShelf({ apps, ownedById, onOpen, onInfo, onSeeAll }: {
  apps: MiniApp[];
  ownedById: ReadonlyMap<string, MiniApp>;
  onOpen: (a: MiniApp) => void;
  onInfo: (a: MiniApp) => void;
  onSeeAll?: () => void;
}) {
  const theme = useTheme();
  if (!apps.length) return null;
  return (
    <View style={{ gap: 10 }}>
      <SectionHeader title="Мои приложения" subtitle="Свои и добавленные из каталога" onPress={onSeeAll} />
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10 }}>
        {apps.map((a) => {
          const st = ownedById.get(a.id)?.status ?? a.status;
          const label = ownedStatusLabel(st);
          const bad = st === 'rejected' || st === 'suspended';
          return (
            <Pressable
              key={a.id}
              onPress={() => onOpen(a)}
              accessibilityRole="button"
              accessibilityLabel={label ? `${a.name}: ${label.toLowerCase()}` : `Открыть ${a.name}`}
              style={({ pressed }) => ({
                width: 320,
                padding: 12,
                borderRadius: 20,
                backgroundColor: pressed ? theme.surfacePressed : theme.surface,
                borderWidth: 1,
                borderColor: bad ? theme.danger : theme.line,
                gap: 6,
              })}
            >
              <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
                <AppIcon app={a} size={52} />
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
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <FavoriteStar app={a} compact />
                <InfoButton app={a} onInfo={onInfo} compact />
                <View style={{ flex: 1 }} />
                <View style={{ height: 30, paddingHorizontal: 14, borderRadius: 15, backgroundColor: theme.accentSoft, alignItems: 'center', justifyContent: 'center' }}>
                  <Text style={{ color: theme.accent, fontWeight: '800', fontSize: 12.5 }}>{label ? 'В кабинет' : 'Открыть'}</Text>
                </View>
              </View>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}
