/**
 * Нижняя парящая навигация Kinto (OLED-стиль).
 *
 * Центральная капсула «Mini / Чаты / Настройки», слева — статус соединения,
 * справа — капсула носимого модуля KMesh_v1. Боковые капсулы появляются
 * только при необходимости и анимируются пружиной.
 */
import React from 'react';
import { Animated, Modal, Platform, Pressable, Text, View, StyleSheet, useWindowDimensions, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';
import Reanimated, { FadeOut, useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import { router, usePathname } from 'expo-router';
import { MotiView } from 'moti';
import { useTheme } from '../theme/useTheme';
import { useHaptics } from './useHaptics';
import { useReducedMotion } from './useReducedMotion';
import { useChats } from '../data/queries';
import { useStore } from '../state/useStore';
import { requestReadAll } from '../state/chatEvents';
import { useChatSearchActive } from '../state/chatSearchState';
import { PressableScale } from './chat/PressableScale';
import { Avatar } from './Avatar';
import { motion } from '../theme/motion';
import { setTabDirection } from './transitions/transitionState';
import { Glass, GLASS_FILL_DOCK } from './Glass';
import { useGlassSurface } from './profile/Glass';
import { useLayoutInsets } from '../theme/useLayoutInsets';
import { DOCK_BOTTOM_GAP, DOCK_HEIGHT, spacing } from '../theme/layout';

const DOCK_PADDING = spacing.xxs + 1;
const TILE_GAP = spacing.xxs;
const TAB_ORDER = ['/mini', '/chats', '/settings'];
function tabIndexOf(path: string): number {
  if (path.startsWith('/mini')) return 0;
  if (path.startsWith('/chats') || path.startsWith('/chat/')) return 1;
  if (path.startsWith('/settings') || path.startsWith('/admin') || path.startsWith('/modules') || path.startsWith('/language')) return 2;
  return -1;
}
const DOCK_WIDTH = 240;
const DOCK_WIDTH_COMPACT = 216;

/** Установленное PWA (Домой / standalone): там нижний зазор под доком на 4 px меньше. */
function isStandalonePwa(): boolean {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return false;
  try {
    return (navigator as unknown as { standalone?: boolean }).standalone === true || window.matchMedia?.('(display-mode: standalone)').matches === true;
  } catch {
    return false;
  }
}

export function PhoneDock() {
  const theme = useTheme();
  const { width: screenWidth } = useWindowDimensions();
  const narrow = screenWidth < 360;
  const compact = screenWidth < 390;
  const dockWidthTarget = narrow ? 196 : compact ? DOCK_WIDTH_COMPACT : DOCK_WIDTH;
  const haptics = useHaptics();
  const capsuleGlass = useGlassSurface(24);
  const menuGlass = useGlassSurface(20);
  const reduced = useReducedMotion();
  const pathname = usePathname();
  const searchActive = useChatSearchActive();
  const chats = useChats();
  const me = useStore((s) => s.me);
  const myUsername = useStore((s) => s.me?.username ?? s.session?.username ?? '');
  const mutedChats = useStore((s) => s.mutedChats);
  const directPeer = useStore((s) => s.transportDirectPeer);
  const transportModule = useStore((s) => s.transportModule);
  const meshPeers = useStore((s) => s.meshPeers);

  const [dockWidth, setDockWidth] = React.useState(0);
  const [chatsMenuOpen, setChatsMenuOpen] = React.useState(false);

  const mutedSet = React.useMemo(() => new Set(mutedChats), [mutedChats]);
  const unread = React.useMemo(
    () => (Array.isArray(chats.data) ? chats.data : []).reduce(
      (sum, c) => sum + (mutedSet.has(c.id) ? 0 : Math.max(0, c.unread ?? 0)),
      0,
    ),
    [chats.data, mutedSet],
  );

  const hidden =
    searchActive ||
    pathname === '/' ||
    pathname === '/login' ||
    pathname.startsWith('/register') ||
    pathname.startsWith('/verify') ||
    pathname.startsWith('/chat/') ||
    pathname.startsWith('/compose');

  const enter = React.useRef(new Animated.Value(0)).current;
  const [mounted, setMounted] = React.useState(!hidden);
  React.useEffect(() => setChatsMenuOpen(false), [pathname]);
  React.useEffect(() => {
    if (reduced) {
      enter.setValue(hidden ? 0 : 1);
      setMounted(!hidden);
      return undefined;
    }
    if (!hidden) setMounted(true);
    const animation = Animated.spring(enter, {
      toValue: hidden ? 0 : 1,
      damping: motion.softSpring.damping,
      stiffness: motion.softSpring.stiffness,
      mass: motion.softSpring.mass,
      useNativeDriver: true,
    });
    animation.start(({ finished }) => {
      if (finished && hidden) setMounted(false);
    });
    return () => animation.stop();
  }, [pathname, hidden, reduced, enter]);

  // Хук обязан вызываться до любых ранних return (иначе React error #300).
  const insets = useLayoutInsets();
  if (hidden && !mounted) return null;

  const tiles = [
    { id: 'mini', label: 'Mini', icon: 'grid-outline' as const, href: '/mini' },
    { id: 'chats', label: 'Чаты', icon: 'chatbubbles' as const, href: '/chats', badge: unread },
    { id: 'settings', label: 'Настройки', icon: 'settings-outline' as const, href: '/settings' },
  ];

  const activeId = pathname.startsWith('/mini')
    ? 'mini'
    : pathname.startsWith('/chats')
    ? 'chats'
    : pathname.startsWith('/settings') ||
        pathname.startsWith('/admin') ||
        pathname.startsWith('/nodes') ||
        pathname.startsWith('/modules') ||
        pathname.startsWith('/language')
      ? 'settings'
      : '';
  const activeIndex = tiles.findIndex((t) => t.id === activeId);

  const navigateTo = (href: string) => {
    const from = tabIndexOf(pathname);
    const to = TAB_ORDER.indexOf(href);
    if (from >= 0 && to >= 0 && from !== to) setTabDirection(Math.sign(to - from));
    if (href === '/chats') {
      router.navigate('/chats' as never);
      return;
    }
    if (typeof router.navigate === 'function') router.navigate(href as never);
    else router.push(href as never);
  };

  const tileWidth = dockWidth > 0 ? (dockWidth - DOCK_PADDING * 2 - TILE_GAP * (tiles.length - 1)) / tiles.length : 0;
  const onDockLayout = (e: LayoutChangeEvent) => setDockWidth(e.nativeEvent.layout.width);
  const enterTranslateY = enter.interpolate({ inputRange: [0, 1], outputRange: [16, 0] });
  // Единый источник: инсет снизу + зазор из layout-токенов.
  // На смартфонах (нативные сборки) док на 4 px ниже; web/PWA без изменений.
  const dockBottom = insets.bottom + DOCK_BOTTOM_GAP - (Platform.OS === 'web' ? (isStandalonePwa() ? 4 : 0) : 4);

  const userMatch = /^\/user\/([^/]+)(?:\/edit)?/.exec(pathname);
  const viewingOtherProfile =
    Boolean(userMatch) &&
    !pathname.endsWith('/edit') &&
    decodeURIComponent(userMatch?.[1] ?? '').toLowerCase() !== myUsername.toLowerCase();
  const dockVisible =
    pathname.startsWith('/chats') || pathname.startsWith('/mini') || pathname.startsWith('/settings') || viewingOtherProfile;
  if (!dockVisible) return null;

  // Капсула «Соединение/Обновление» слева от навбара убрана: статус уже
  // показывается в строке поиска на странице чатов.
  const moduleOn = Boolean(transportModule || directPeer);
  const routeCount = Math.max(1, Object.keys(meshPeers || {}).length + 1);

  return (
    <Animated.View
      pointerEvents="box-none"
      style={[
        styles.host,
        { bottom: dockBottom, opacity: enter, transform: [{ translateY: enterTranslateY }], gap: compact ? 6 : 8 },
      ]}
    >
      {/* Капсулы статуса слева больше нет — держим место для центрирования дока. */}
      <View style={styles.sideSpacer} />

      <Glass
        onLayout={onDockLayout}
        radius={36}
        intensity={58}
        fill={GLASS_FILL_DOCK}
        style={[styles.dock, { width: dockWidthTarget }]}
      >
        {tileWidth > 0 && activeIndex >= 0 ? (
          <MotiView
            animate={{ translateX: activeIndex * (tileWidth + TILE_GAP) }}
            transition={reduced ? { type: 'timing', duration: 0 } : motion.softSpring}
            style={{
              position: 'absolute',
              left: DOCK_PADDING,
              top: DOCK_PADDING,
              width: tileWidth,
              height: 60,
              borderRadius: 30,
              backgroundColor: theme.dark ? '#2C2C2E' : 'rgba(0,0,0,0.07)',
            }}
          />
        ) : null}

        {tiles.map((tile) => {
          const active = tile.id === activeId;
          return (
            <PressableScale
              key={tile.id}
              pressedScale={0.96}
              onPress={() => {
                haptics.tap();
                navigateTo(tile.href);
              }}
              onLongPress={tile.id === 'chats' ? () => {
                haptics.tap();
                setChatsMenuOpen(true);
              } : undefined}
              delayLongPress={350}
              accessibilityRole="tab"
              accessibilityLabel={`${tile.label}${tile.badge ? `, непрочитанных ${tile.badge}` : ''}`}
              accessibilityState={{ selected: active }}
              containerStyle={{ flex: 1 }}
              style={styles.tile}
            >
              <View style={{ alignItems: 'center', gap: 3 }}>
                <View>
                  {tile.id === 'settings' && me ? (
                    <Avatar name={me.displayName || me.username || 'Я'} size={24} radius={8} avatar={me.avatar ?? null} />
                  ) : (
                    <Ionicons name={tile.icon} size={24} color={active ? theme.textPrimary : theme.textSecondary} />
                  )}
                  {tile.badge ? (
                    <View style={[styles.badge, { backgroundColor: '#3A3A3C' }]}>
                      <Text style={{ color: '#FFFFFF', fontSize: 9, fontWeight: '700' }}>
                        {tile.badge > 99 ? '99+' : tile.badge}
                      </Text>
                    </View>
                  ) : null}
                </View>
                <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} style={{ color: active ? theme.textPrimary : theme.textSecondary, fontSize: 12, fontWeight: active ? '600' : '500', maxWidth: '100%' }}>
                  {tile.label}
                </Text>
              </View>
            </PressableScale>
          );
        })}
      </Glass>

      {/* Правая капсула носимого модуля KMesh_v1. */}
      {moduleOn ? (
        <SideCapsule fromX={20} reduced={reduced} style={styles.sideRight}>
          <Pressable
            onPress={() => {
              haptics.tap();
              router.navigate('/modules' as never);
            }}
            accessibilityRole="button"
            accessibilityLabel={`Модуль Kinto подключён, узлов ${routeCount}`}
            style={[styles.sideCapsule, { backgroundColor: theme.dark ? '#161618' : 'rgba(255,255,255,0.92)', borderColor: theme.dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)', maxWidth: narrow ? 52 : compact ? 58 : 68 }, capsuleGlass.backdrop ? capsuleGlass.surface : null]}
          >
            {capsuleGlass.backdrop}
            <View style={[styles.dot, { backgroundColor: '#30D158' }]} />
            <Text style={{ color: theme.textPrimary, fontSize: 13, fontWeight: '600' }}>{routeCount}</Text>
            <Ionicons name="swap-horizontal" size={15} color="#FFD60A" />
          </Pressable>
        </SideCapsule>
      ) : (
        <View style={styles.sideSpacer} />
      )}

      <Modal visible={chatsMenuOpen} transparent animationType="fade" onRequestClose={() => setChatsMenuOpen(false)}>
        <Pressable style={styles.menuBackdrop} onPress={() => setChatsMenuOpen(false)} accessibilityLabel="Закрыть меню чатов">
          <View style={[styles.menuHost, { bottom: dockBottom + DOCK_HEIGHT + spacing.sm }]}>
            <MotiView
              from={{ opacity: 0, translateY: reduced ? 0 : 10, scale: reduced ? 1 : 0.96 }}
              animate={{ opacity: 1, translateY: 0, scale: 1 }}
              transition={reduced ? { type: 'timing', duration: 0 } : motion.spring}
              style={[styles.menuCard, { backgroundColor: theme.dark ? '#161618' : 'rgba(255,255,255,0.92)', borderColor: theme.dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)' }, menuGlass.backdrop ? menuGlass.surface : null]}
            >
              {menuGlass.backdrop}
              <Pressable
                onPress={() => {
                  if (!unread) return;
                  haptics.tap();
                  requestReadAll();
                  setChatsMenuOpen(false);
                }}
                disabled={!unread}
                accessibilityRole="button"
                accessibilityLabel={unread ? `Прочитать все, непрочитанных ${unread}` : 'Нет непрочитанных сообщений'}
                style={({ pressed }) => [styles.menuItem, { opacity: unread ? (pressed ? 0.65 : 1) : 0.45 }]}
              >
                <View style={[styles.menuIcon, { backgroundColor: theme.dark ? '#2C2C2E' : 'rgba(0,0,0,0.06)' }]}>
                  <Ionicons name="checkmark-done" size={17} color={theme.textPrimary} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: theme.textPrimary, fontSize: 14, fontWeight: '600' }}>Прочитать все</Text>
                  <Text style={{ color: theme.textSecondary, fontSize: 11.5, marginTop: 1 }}>
                    {unread ? `${unread} непрочитанных` : 'Нет непрочитанных'}
                  </Text>
                </View>
              </Pressable>
            </MotiView>
          </View>
        </Pressable>
      </Modal>
    </Animated.View>
  );
}

/**
 * Капсула статуса с пружинным появлением.
 * Монтируется только при необходимости и «выезжает» из стороны.
 */
function SideCapsule({
  fromX,
  reduced,
  style,
  children,
}: {
  fromX: number;
  reduced: boolean;
  style?: StyleProp<ViewStyle>;
  children?: React.ReactNode;
}) {
  const progress = useSharedValue(0);
  React.useEffect(() => {
    progress.value = reduced ? 1 : withSpring(1, motion.softSpring);
  }, [progress, reduced]);
  const animatedStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ translateX: fromX * (1 - progress.value) }],
  }));
  return (
    <Reanimated.View
      exiting={reduced ? undefined : FadeOut.duration(160)}
      style={[style, animatedStyle]}
    >
      {children}
    </Reanimated.View>
  );
}

const styles = StyleSheet.create({
  host: {
    position: 'absolute',
    left: 10,
    right: spacing.sm,
    bottom: DOCK_BOTTOM_GAP,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    zIndex: 50,
  },
  dock: {
    flexDirection: 'row',
    borderRadius: 36,
    padding: DOCK_PADDING,
    gap: TILE_GAP,
    borderWidth: 1,
    height: 72,
    width: DOCK_WIDTH,
    maxWidth: '100%',
    justifyContent: 'space-between',
  },
  tile: {
    height: 60,
    borderRadius: 30,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
    zIndex: 1,
  },
  sideCapsule: {
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    paddingHorizontal: 11,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    maxWidth: 96,
    flexShrink: 1,
  },
  sideRight: { maxWidth: 68, flexShrink: 1 },
  sideText: { color: '#D1D1D6', fontSize: 12, flexShrink: 1 },
  sideSpacer: { width: 0 },
  dot: { width: 10, height: 10, borderRadius: 5 },
  badge: {
    position: 'absolute',
    right: -8,
    top: -5,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: '#000000',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 3,
  },
  menuBackdrop: { flex: 1 },
  menuHost: { position: 'absolute', left: 16, right: 16, alignItems: 'center' },
  menuCard: { width: '100%', maxWidth: 380, borderRadius: 18, borderWidth: 1, padding: 6 },
  menuItem: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 8, paddingVertical: 9, borderRadius: 12 },
  menuIcon: { width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
});
