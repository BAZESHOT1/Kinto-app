import React from 'react';
import { Image as BrandImage } from 'react-native';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const BRAND_LOGO = require('../../assets/logo.png');
import { Animated, Keyboard, Modal, Pressable, View, Text, StyleSheet, Platform, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { usePathname, router } from 'expo-router';
import { MotiView } from 'moti';
import Reanimated, {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { useTheme } from '../theme/useTheme';
import { useHaptics } from './useHaptics';
import { useReducedMotion } from './useReducedMotion';
import { useIsWide } from '../theme/useIsWide';
import { useLayoutInsets } from '../theme/useLayoutInsets';
import { useMotionScale } from '../theme/perf';
import { spacing } from '../theme/layout';
import { Glass, GLASS_FILL_DOCK, LIQUID_TINT_DARK, LIQUID_TINT_LIGHT } from './Glass';
import { LiquidGlassDock, useNativeGlassDock } from './liquidGlass';
import { useChatSearchActive } from '../state/chatSearchState';
import { PCMenuDropdown } from './PCMenuDropdown';
import { PressableScale } from './chat/PressableScale';
import { motion } from '../theme/motion';
import { useStore } from '../state/useStore';
import { requestReadAll } from '../state/chatEvents';
import { useChats } from '../data/queries';
import { logout } from '../data/auth';
import { setTabDirection } from './transitions/transitionState';
import { requestChatsScrollToTop } from '../state/chatsScrollToTop';
import { APP_VERSION } from '../version';

export const SIDEBAR_WIDTH = 250;

/** Геометрия мобильной плавающей капсулы (только !wide; ПК-сайдбар не затронут). */
export const MOBILE_CAPSULE_HEIGHT = 64;
export const MOBILE_CAPSULE_RADIUS = 27;
const MOBILE_CAPSULE_MARGIN = 16;
/** Зазор над нижним краем (сверх safe-area): капсула ближе к краю экрана. */
const MOBILE_CAPSULE_BOTTOM_GAP = 6;
const MOBILE_CAPSULE_PADDING = 6;
const MOBILE_TAB_GAP = 4;
const MOBILE_TAB_HEIGHT = MOBILE_CAPSULE_HEIGHT - MOBILE_CAPSULE_PADDING * 2;
const MOBILE_TAB_ORDER = ['/mini', '/feed', '/chats', '/settings'];

const BASE_ITEMS = [
  { key: 'chats', href: '/chats', label: 'Чаты', icon: 'chatbubbles-outline' as const },
  { key: 'feed', href: '/feed', label: 'Лента', icon: 'newspaper-outline' as const },
  { key: 'mini', href: '/mini', label: 'Mini', icon: 'grid-outline' as const },
  { key: 'settings', href: '/settings', label: 'Настройки', icon: 'settings-outline' as const },
];

/**
 * Навигация:
 *  - смартфон: плавающий док снизу (LiveActivityDock-стиль: тайлы + live-карта);
 *  - ПК: узкий сайдбар слева с лого; тап по лого открывает ПК-dropdown (inline-dropdown).
 * Админка — только для роли admin.
 */
export function AppNavbar() {
  const theme = useTheme();
  const pathname = usePathname();
  const wide = useIsWide();
  const haptics = useHaptics();
  const reduced = useReducedMotion();
  const isAdmin = useStore((s) => s.me?.role === 'admin') === true;
  const [menuOpen, setMenuOpen] = React.useState(false);
  const [chatsMenuOpen, setChatsMenuOpen] = React.useState(false);
  const [hoverKey, setHoverKey] = React.useState<string | null>(null);
  const chatsQuery = useChats();
  const mutedChats = useStore((s) => s.mutedChats);
  const transportOnline = useStore((s) => s.transportOnline);
  const directPeer = useStore((s) => s.transportDirectPeer);
  const transportModule = useStore((s) => s.transportModule);
  const transportGateway = useStore((s) => s.transportGateway);
  const unread = React.useMemo(() => {
    const muted = new Set(mutedChats);
    const list = Array.isArray(chatsQuery.data) ? chatsQuery.data : [];
    return list.reduce(
      (sum, c) => sum + (muted.has(c.id) ? 0 : Math.max(0, c.unread ?? 0)),
      0,
    );
  }, [chatsQuery.data, mutedChats]);

  const items = isAdmin
    ? [...BASE_ITEMS, { key: 'admin', href: '/admin-web', label: 'Дашборд', icon: 'speedometer-outline' as const }]
    : BASE_ITEMS;

  // Маленький индикатор транспорта: websocket → прямое P2P → модуль → офлайн.
  const moduleOn = Boolean(transportModule?.gateway || transportModule);
  const netColor = transportOnline
    ? theme.success
    : directPeer
      ? theme.accent
      : moduleOn
        ? theme.warning
        : theme.textDisabled;
  const netIcon: keyof typeof Ionicons.glyphMap = transportOnline
    ? 'wifi'
    : transportGateway
      ? 'git-network'
      : directPeer
        ? 'git-network'
        : moduleOn
          ? 'hardware-chip-outline'
          : 'cloud-offline-outline';
  const netLabel = transportOnline
    ? 'Сеть онлайн'
    : transportGateway
      ? 'Через шлюз модулей'
      : directPeer
        ? 'Прямое соединение'
        : moduleOn
          ? 'Через модуль'
          : 'Нет связи';
  const netPulse = !transportOnline && !reduced;

  const activeKey =
    pathname.startsWith('/settings') ||
    pathname.startsWith('/modules') ||
    pathname.startsWith('/language')
      ? 'settings'
      : pathname.startsWith('/admin-web')
        ? 'admin'
        : pathname.startsWith('/feed')
          ? 'feed'
          : pathname.startsWith('/mini')
            ? 'mini'
            : pathname.startsWith('/chats') || pathname.startsWith('/chat/')
              ? 'chats'
              : '';

  /** Переход по разделу: не блокируем его, если раздел уже подсвечен. */
  const navigateTo = (href: string) => {
    // ПК: боковое меню вертикальное — Чаты, Лента, Mini, Настройки; направление нужно только для сдвига.
    const order = ['/chats', '/feed', '/mini', '/settings'];
    const from = order.findIndex((h) => pathname.startsWith(h) || (h === '/chats' && pathname.startsWith('/chat/')));
    const to = order.indexOf(href);
    if (from >= 0 && to >= 0 && from !== to) setTabDirection(Math.sign(to - from));
    if (typeof router.navigate === 'function') router.navigate(href as never);
    else router.push(href as never);
  };

  if (!wide) {
    /* ------- смартфоны: плавающая стеклянная капсула снизу ------- */
    return <MobileDock unread={unread} reduced={reduced} haptics={haptics} />;
  }

  /* --------------------------- ПК: сайдбар как в макете --------------------------- */
  return (
    <View style={[styles.sidebar, { width: SIDEBAR_WIDTH, backgroundColor: theme.background }]}>
      <PressableScale
        pressedScale={0.97}
        onPress={() => setMenuOpen((v) => !v)}
        accessibilityRole="button"
        accessibilityLabel="Меню приложения"
        style={styles.logoRow}
      >
        <Text style={{ color: theme.accent, fontWeight: '900', fontSize: 34, letterSpacing: -0.5 }}>KINTO</Text>
        <Text style={{ color: theme.textDisabled, fontSize: 12, fontWeight: '600', marginTop: 12 }}>v{APP_VERSION}</Text>
      </PressableScale>

      {menuOpen && pathname ? <PCMenuDropdown onHide={() => setMenuOpen(false)} /> : null}

      {items.map((item) => {
        const active = item.key === activeKey;
        const hovered = hoverKey === item.key;
        return (
          <PressableScale
            key={item.key}
            pressedScale={0.98}
            onPress={() => {
              haptics.tap();
              // Повторный тап по активной «Чатам» (мы уже в списке) — наверх,
              // как в Telegram; из открытого диалога (/chat/…) обычный переход.
              if (item.href === '/chats' && pathname.startsWith('/chats')) {
                requestChatsScrollToTop();
                return;
              }
              navigateTo(item.href);
            }}
            onLongPress={item.key === 'chats' ? () => {
              haptics.tap();
              setChatsMenuOpen(true);
            } : undefined}
            delayLongPress={350}
            onHoverIn={() => setHoverKey(item.key)}
            onHoverOut={() => setHoverKey((cur) => (cur === item.key ? null : cur))}
            accessibilityRole="tab"
            accessibilityLabel={item.label}
            accessibilityHint={item.key === 'chats' ? 'Долгое нажатие — прочитать все сообщения' : undefined}
            accessibilityState={{ selected: active }}
            style={[
              styles.sideItem,
              active ? { borderColor: theme.textSecondary, backgroundColor: theme.surface } : hovered ? { backgroundColor: theme.surface } : null,
            ]}
          >
            <Ionicons name={item.icon} size={26} color={active ? theme.textPrimary : theme.textSecondary} />
            <Text maxFontSizeMultiplier={1.3} style={{ color: active ? theme.textPrimary : theme.textSecondary, fontWeight: active ? '800' : '500', fontSize: 22 }}>
              {item.label}
            </Text>
            {item.key === 'chats' && unread > 0 ? (
              <View style={[styles.navBadge, { backgroundColor: theme.accent }]}>
                <Text style={{ color: theme.onAccent, fontSize: 11, fontWeight: '800' }}>{unread > 99 ? '99+' : unread}</Text>
              </View>
            ) : null}
          </PressableScale>
        );
      })}

      <View style={{ marginTop: 'auto', paddingHorizontal: 22, paddingBottom: 22, gap: 14 }}>
        <Pressable
          onPress={() => {
            haptics.tap();
            void logout().then(() => router.replace('/login' as never));
          }}
          accessibilityRole="button"
          accessibilityLabel="Выйти"
          style={styles.logout}
        >
          <Ionicons name="log-out-outline" size={22} color={theme.textSecondary} />
          <Text style={{ color: theme.textSecondary, fontSize: 15, fontWeight: '700' }}>Выйти</Text>
        </Pressable>
      </View>

      <Modal visible={chatsMenuOpen} transparent animationType="fade" onRequestClose={() => setChatsMenuOpen(false)}>
        <Pressable style={{ flex: 1 }} onPress={() => setChatsMenuOpen(false)} accessibilityLabel="Закрыть меню чатов">
          <View style={{ position: 'absolute', top: 150, left: 12, width: SIDEBAR_WIDTH - 24 }}>
            <MotiView
              from={{ opacity: 0, translateY: reduced ? 0 : 8, scale: reduced ? 1 : 0.97 }}
              animate={{ opacity: 1, translateY: 0, scale: 1 }}
              transition={reduced ? { type: 'timing', duration: 0 } : motion.spring}
              style={[styles.chatsMenu, theme.shadow]}
            >
              <Glass radius={16} fill={GLASS_FILL_DOCK} priority="high" pointerEvents="none" style={StyleSheet.absoluteFill} />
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
                style={({ pressed }) => [styles.chatsMenuItem, { opacity: unread ? (pressed ? 0.65 : 1) : 0.45 }]}
              >
                <View style={[styles.chatsMenuIcon, { backgroundColor: theme.accentSoft }]}>
                  <Ionicons name="checkmark-done" size={17} color={theme.accent} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '600' }}>Прочитать все</Text>
                  <Text style={{ color: theme.textSecondary, fontSize: 11, marginTop: 1 }}>
                    {unread ? `${unread} непрочитанных` : 'Нет непрочитанных'}
                  </Text>
                </View>
              </Pressable>
            </MotiView>
          </View>
        </Pressable>
      </Modal>
    </View>
  );
}

/**
 * Мобильная нижняя навигация: парящая стеклянная капсула во всю ширину
 * (поля 16px, низ = safe-area + 6px). Рендерится только при !wide.
 * Скрытие: экран чата/композита, полноэкранный поиск чатов и открытая
 * клавиатура — капсула никогда не перекрывает композер.
 */
function MobileDock({
  unread,
  reduced,
  haptics,
}: {
  unread: number;
  reduced: boolean;
  haptics: ReturnType<typeof useHaptics>;
}) {
  const theme = useTheme();
  const pathname = usePathname();
  const insets = useLayoutInsets();
  const { height: windowHeight } = useWindowDimensions();
  const searchActive = useChatSearchActive();
  const motionScale = useMotionScale();
  // На iOS 26 в жидком варианте фон дока рисует нативная стеклянная пилюля.
  const nativeDock = useNativeGlassDock();
  const myUsername = useStore((s) => s.me?.username ?? s.session?.username ?? '');
  const animReduced = reduced || motionScale === 0;

  const [capsuleWidth, setCapsuleWidth] = React.useState(0);
  const [chatsMenuOpen, setChatsMenuOpen] = React.useState(false);
  const [keyboardOpen, setKeyboardOpen] = React.useState(false);
  /** Вкладка под пальцем во время драга по доку (null — драга нет). */
  const [dragIndex, setDragIndex] = React.useState<number | null>(null);

  const hidden =
    searchActive ||
    keyboardOpen ||
    pathname === '/' ||
    pathname === '/login' ||
    pathname.startsWith('/register') ||
    pathname.startsWith('/verify') ||
    pathname.startsWith('/chat/') ||
    pathname.startsWith('/compose');

  const enter = React.useRef(new Animated.Value(0)).current;
  const [mounted, setMounted] = React.useState(() => !hidden);
  React.useEffect(() => {
    setChatsMenuOpen(false);
    // Маршрут сменился (в том числе после драга дока) — подсветка под
    // пальцем больше не актуальна.
    setDragIndex(null);
  }, [pathname]);
  React.useEffect(() => {
    if (animReduced) {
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
  }, [pathname, hidden, animReduced, enter]);

  // Клавиатура открыта — капсулу прячем (тот же паттерн, что в чате/[id].tsx).
  React.useEffect(() => {
    if (Platform.OS === 'web') return undefined;
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSub = Keyboard.addListener(showEvent, () => setKeyboardOpen(true));
    const hideSub = Keyboard.addListener(hideEvent, () => setKeyboardOpen(false));
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  const tiles = [
    { id: 'mini', label: 'Mini', icon: 'grid-outline' as const, href: '/mini' },
    { id: 'feed', label: 'Лента', icon: 'newspaper-outline' as const, href: '/feed' },
    { id: 'chats', label: 'Чаты', icon: 'chatbubbles' as const, href: '/chats', badge: unread },
    { id: 'settings', label: 'Настройки', icon: 'settings-outline' as const, href: '/settings' },
  ];
  const activeId = pathname.startsWith('/mini')
    ? 'mini'
    : pathname.startsWith('/feed')
      ? 'feed'
      : pathname.startsWith('/chats')
        ? 'chats'
        : pathname.startsWith('/settings') ||
            pathname.startsWith('/admin-web') ||
            pathname.startsWith('/modules') ||
            pathname.startsWith('/language')
          ? 'settings'
          : '';
  const activeIndex = tiles.findIndex((t) => t.id === activeId);
  const tabCount = tiles.length;
  const tileWidth =
    capsuleWidth > 0
      ? (capsuleWidth - MOBILE_CAPSULE_PADDING * 2 - MOBILE_TAB_GAP * (tiles.length - 1)) / tiles.length
      : 0;
  /** Шаг слота вкладки и максимальный сдвиг капли внутри пилюли. */
  const tabSlot = tileWidth + MOBILE_TAB_GAP;
  const maxIndicatorX = Math.max(0, (tabCount - 1) * tabSlot);

  /*
   * Индикатор активной вкладки — «жидкая капля»: позиция едет пружиной с лёгким
   * перелётом, а на время перелёта капля вытягивается по направлению движения
   * (scaleX вверх / scaleY вниз) и округляется. Всё на UI-потоке Reanimated:
   * transform + borderRadius, без пересчёта layout. При reduced motion или
   * режиме «Скорость» значения ставятся сразу, без анимации.
   */
  const indicatorX = useSharedValue(0);
  const indicatorStretch = useSharedValue(0);
  const indicatorDir = useSharedValue(0);
  /*
   * Драг по доку (жидкое стекло): пока палец держит и ведёт по капсуле,
   * капля едет за ним (dragX), слегка вытягивается по скорости (dragStretch)
   * и подсвечивает вкладку под пальцем (dragIndexSV → setDragIndex).
   * На отпускании капля пружиной снапается к ближайшему слоту, а уже
   * JS-колбэк решает, нужен ли переход на другую вкладку.
   */
  const dragActive = useSharedValue(0);
  const dragX = useSharedValue(0);
  const dragStretch = useSharedValue(0);
  const dragDir = useSharedValue(0);
  const dragIndexSV = useSharedValue(-1);
  /** Последний обработчик release: жест мемоизирован и читает его через ref. */
  const dragReleaseRef = React.useRef<(index: number) => void>(() => {});
  const onDockDragRelease = React.useCallback((index: number) => {
    dragReleaseRef.current(index);
  }, []);
  const indicatorReadyRef = React.useRef(false);
  const prevActiveIndexRef = React.useRef(-1);
  React.useEffect(() => {
    if (tileWidth <= 0 || activeIndex < 0) return;
    const to = activeIndex * (tileWidth + MOBILE_TAB_GAP);
    const indexChanged = prevActiveIndexRef.current !== activeIndex;
    const from = indicatorX.value;
    prevActiveIndexRef.current = activeIndex;
    if (!indicatorReadyRef.current || !indexChanged || animReduced) {
      indicatorX.value = to;
      indicatorStretch.value = 0;
      indicatorDir.value = 0;
      indicatorReadyRef.current = true;
      return;
    }
    indicatorDir.value = to >= from ? 1 : -1;
    // Пружина с перелётом: капля догоняет палец и чуть проскакивает.
    indicatorX.value = withSpring(to, { damping: 17, stiffness: 230, mass: 0.8 });
    indicatorStretch.value = withSequence(
      withTiming(1, { duration: 110, easing: Easing.out(Easing.quad) }),
      withSpring(0, { damping: 12, stiffness: 180, mass: 0.7 }),
    );
  }, [activeIndex, tileWidth, animReduced, indicatorX, indicatorStretch, indicatorDir]);
  const indicatorStyle = useAnimatedStyle(() => {
    const width = tileWidth || 0;
    // Драг: капля следует за пальцем и тянется по направлению скорости.
    if (dragActive.value === 1) {
      const dragStretchValue = dragStretch.value;
      return {
        transform: [
          { translateX: dragX.value + dragDir.value * dragStretchValue * width * 0.06 },
          { scaleX: 1 + dragStretchValue * 0.2 },
          { scaleY: 1 - dragStretchValue * 0.07 },
        ],
        borderRadius: 20 + dragStretchValue * 5,
      };
    }
    const stretch = indicatorStretch.value;
    const dir = indicatorDir.value;
    return {
      // Центр капли смещается в сторону движения, чтобы вытягивание читалось
      // как «капля тянется вперёд», а не растёт симметрично.
      transform: [
        { translateX: indicatorX.value + dir * stretch * width * 0.09 },
        { scaleX: 1 + stretch * 0.18 },
        { scaleY: 1 - stretch * 0.08 },
      ],
      borderRadius: 20 + stretch * 5,
    };
  });

  /*
   * Pan по доку. Порог minDistance, а не таймер: короткий тап и длинное
   * нажатие (меню «прочитать все») должны доходить до Pressable нетронутыми.
   * Активный жест отменяет нажатие вкладки, поэтому переход делает onEnd.
   */
  const dockPan = React.useMemo(
    () =>
      Gesture.Pan()
        .enabled(tileWidth > 0)
        .maxPointers(1)
        .minDistance(8)
        .onStart((event) => {
          const x = Math.max(0, Math.min(capsuleWidth, event.x));
          dragActive.value = 1;
          dragX.value = Math.max(0, Math.min(maxIndicatorX, x - MOBILE_CAPSULE_PADDING - tileWidth / 2));
          dragStretch.value = 0;
          dragDir.value = 0;
          const index = tabSlot > 0
            ? Math.max(0, Math.min(tabCount - 1, Math.floor((x - MOBILE_CAPSULE_PADDING) / tabSlot)))
            : 0;
          dragIndexSV.value = index;
          runOnJS(setDragIndex)(index);
        })
        .onUpdate((event) => {
          const x = Math.max(0, Math.min(capsuleWidth, event.x));
          dragX.value = Math.max(0, Math.min(maxIndicatorX, x - MOBILE_CAPSULE_PADDING - tileWidth / 2));
          const stretch = Math.min(1, Math.abs(event.velocityX) / 1400);
          dragStretch.value = stretch;
          if (event.velocityX !== 0) dragDir.value = event.velocityX > 0 ? 1 : -1;
          const index = tabSlot > 0
            ? Math.max(0, Math.min(tabCount - 1, Math.floor((x - MOBILE_CAPSULE_PADDING) / tabSlot)))
            : 0;
          if (index !== dragIndexSV.value) {
            dragIndexSV.value = index;
            runOnJS(setDragIndex)(index);
          }
        })
        .onEnd((event) => {
          const index = tabSlot > 0
            ? Math.max(0, Math.min(tabCount - 1, Math.round(dragX.value / tabSlot)))
            : 0;
          const target = index * tabSlot;
          indicatorX.value = dragX.value;
          indicatorDir.value = target >= dragX.value ? 1 : -1;
          // Скорость пальца подхватывает пружина: снап не стартует с нуля.
          indicatorX.value = withSpring(target, {
            damping: 17,
            stiffness: 230,
            mass: 0.8,
            velocity: Math.max(-2000, Math.min(2000, event.velocityX)),
          });
          indicatorStretch.value = withSequence(
            withTiming(1, { duration: 80, easing: Easing.out(Easing.quad) }),
            withSpring(0, { damping: 12, stiffness: 180, mass: 0.7 }),
          );
          dragActive.value = 0;
          dragStretch.value = 0;
          dragIndexSV.value = -1;
          runOnJS(onDockDragRelease)(index);
        })
        .onFinalize(() => {
          // Отмена/перехват без onEnd: возвращаем каплю к активной вкладке.
          if (dragActive.value !== 1) return;
          const target = Math.max(0, activeIndex) * tabSlot;
          indicatorX.value = withSpring(target, { damping: 17, stiffness: 230, mass: 0.8 });
          dragActive.value = 0;
          dragStretch.value = 0;
          dragIndexSV.value = -1;
          runOnJS(setDragIndex)(null);
        }),
    [
      activeIndex,
      capsuleWidth,
      dragActive,
      dragDir,
      dragIndexSV,
      dragStretch,
      dragX,
      indicatorDir,
      indicatorStretch,
      indicatorX,
      maxIndicatorX,
      onDockDragRelease,
      tabCount,
      tabSlot,
      tileWidth,
    ],
  );

  /*
   * Подсветка активной вкладки общая для обеих веток дока: и классический
   * Glass, и нативная стеклянная пилюля iOS рисуют её этим же элементом.
   * Так форма дока и индикатора совпадает с классическим дизайном независимо
   * от варианта стекла.
   */
  const activeIndicator =
    tileWidth > 0 && (activeIndex >= 0 || dragIndex !== null) ? (
      <Reanimated.View
        pointerEvents="none"
        style={[
          styles.mobileIndicator,
          { width: tileWidth, backgroundColor: theme.accentSoft, borderColor: theme.glassBorder },
          indicatorStyle,
        ]}
      />
    ) : null;

  if (hidden && !mounted) return null;

  const userMatch = /^\/user\/([^/]+)(?:\/edit)?/.exec(pathname);
  const viewingOtherProfile =
    Boolean(userMatch) &&
    !pathname.endsWith('/edit') &&
    decodeURIComponent(userMatch?.[1] ?? '').toLowerCase() !== myUsername.toLowerCase();
  const dockVisible =
    pathname.startsWith('/chats') ||
    pathname.startsWith('/feed') ||
    pathname.startsWith('/mini') ||
    pathname.startsWith('/settings') ||
    viewingOtherProfile;
  if (!dockVisible) return null;

  const tabIndexOf = (path: string): number => {
    if (path.startsWith('/mini')) return 0;
    if (path.startsWith('/feed')) return 1;
    if (path.startsWith('/chats') || path.startsWith('/chat/')) return 2;
    if (path.startsWith('/settings') || path.startsWith('/admin-web') || path.startsWith('/modules') || path.startsWith('/language')) return 3;
    return -1;
  };
  const navigateTo = (href: string) => {
    const from = tabIndexOf(pathname);
    const to = MOBILE_TAB_ORDER.indexOf(href);
    if (from >= 0 && to >= 0 && from !== to) setTabDirection(Math.sign(to - from));
    if (href === '/chats') {
      router.navigate('/chats' as never);
      return;
    }
    if (typeof router.navigate === 'function') router.navigate(href as never);
    else router.push(href as never);
  };

  // Отпускание драга: капля уже снапится на UI-потоке, здесь — переход,
  // если ближайшая вкладка отличается от текущей (Telegram переключает
  // вкладку на отпускании, а не в процессе ведения пальца).
  dragReleaseRef.current = (index: number) => {
    const tile = tiles[index];
    if (!tile || tile.id === activeId) {
      setDragIndex(null);
      return;
    }
    haptics.tap();
    navigateTo(tile.href);
  };

  const enterTranslateY = enter.interpolate({ inputRange: [0, 1], outputRange: [16, 0] });
  // Низ — над safe-area; в ландшафте (низкая высота) зазор меньше.
  const bottomGap = windowHeight < 500 ? MOBILE_CAPSULE_BOTTOM_GAP / 2 : MOBILE_CAPSULE_BOTTOM_GAP;
  const dockBottom = insets.bottom + bottomGap;
  const marginLeft = Math.max(MOBILE_CAPSULE_MARGIN, insets.left || 0);
  const marginRight = Math.max(MOBILE_CAPSULE_MARGIN, insets.right || 0);

  const tabs = tiles.map((tile, index) => {
    const active = tile.id === activeId;
    // Во время драга подсвечивается вкладка под пальцем, а не текущая.
    const highlighted = dragIndex === null ? active : index === dragIndex;
    const color = highlighted ? theme.accent : theme.textSecondary;
    return (
      <PressableScale
        key={tile.id}
        // Лёгкий «отклик» нажатия: тайл чуть сжимается (PressableScale),
        // а под пальцем проявляется мягкая подсветка поверхности.
        pressedScale={0.92}
        onPress={() => {
          haptics.tap();
          // Повторный тап по активной «Чатам»: список наверх, без перехода.
          if (tile.href === '/chats' && pathname.startsWith('/chats')) {
            requestChatsScrollToTop();
            return;
          }
          navigateTo(tile.href);
        }}
        onLongPress={tile.id === 'chats' ? () => {
          haptics.tap();
          setChatsMenuOpen(true);
        } : undefined}
        delayLongPress={350}
        accessibilityRole="tab"
        accessibilityLabel={`${tile.label}${tile.badge ? `, непрочитанных ${tile.badge}` : ''}`}
        accessibilityHint={tile.id === 'chats' ? 'Долгое нажатие — прочитать все сообщения' : undefined}
        accessibilityState={{ selected: active }}
        containerStyle={{ flex: 1 }}
        style={({ pressed }) => [
          styles.mobileTile,
          pressed ? { backgroundColor: theme.surfacePressed } : null,
        ]}
      >
        <View style={styles.mobileTileInner}>
          <View>
            <Ionicons name={tile.icon} size={22} color={color} />
            {tile.badge ? (
              <View style={styles.mobileBadge}>
                <Text style={styles.mobileBadgeText}>{tile.badge > 99 ? '99+' : tile.badge}</Text>
              </View>
            ) : null}
          </View>
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.8}
            maxFontSizeMultiplier={1.3}
            style={{ color, fontSize: 11, fontWeight: highlighted ? '700' : '500', maxWidth: '100%' }}
          >
            {tile.label}
          </Text>
        </View>
      </PressableScale>
    );
  });

  return (
    <Animated.View
      pointerEvents={hidden ? 'none' : 'box-none'}
      style={[
        styles.mobileHost,
        { left: marginLeft, right: marginRight, bottom: dockBottom, opacity: enter, transform: [{ translateY: enterTranslateY }] },
      ]}
    >
      <GestureDetector gesture={dockPan}>
        <View onLayout={(e) => setCapsuleWidth(e.nativeEvent.layout.width)} style={[styles.mobileCapsuleShadow, theme.shadow]}>
        {nativeDock ? (
          /* iOS 26, жидкий вариант: одна непрерывная стеклянная пилюля во всю
             капсулу (та же геометрия: радиус MOBILE_CAPSULE_RADIUS, паддинг и
             зазоры, что у классического Glass) плюс общая подсветка активной
             вкладки. Раньше здесь был отдельный стеклянный элемент на каждую
             вкладку, из-за чего док распадался на «колбаски». */
          <LiquidGlassDock
            count={tiles.length}
            activeIndex={dragIndex ?? activeIndex}
            itemWidth={tileWidth}
            itemHeight={MOBILE_TAB_HEIGHT}
            gap={MOBILE_TAB_GAP}
            padding={MOBILE_CAPSULE_PADDING}
            radius={MOBILE_CAPSULE_RADIUS}
            spacing={16}
            scheme={theme.dark ? 'dark' : 'light'}
            tint={theme.dark ? LIQUID_TINT_DARK : LIQUID_TINT_LIGHT}
            interactive
            animated={!reduced}
            style={styles.mobileCapsule}
          >
            {activeIndicator}
            {tabs}
          </LiquidGlassDock>
        ) : (
          <Glass
            radius={MOBILE_CAPSULE_RADIUS}
            intensity={58}
            fill={GLASS_FILL_DOCK}
            borderColor={theme.line}
            priority="high"
            style={styles.mobileCapsule}
          >
            {activeIndicator}
            {tabs}
          </Glass>
        )}
        </View>
      </GestureDetector>

      <Modal visible={chatsMenuOpen} transparent animationType="fade" onRequestClose={() => setChatsMenuOpen(false)}>
        <Pressable style={styles.mobileMenuBackdrop} onPress={() => setChatsMenuOpen(false)} accessibilityLabel="Закрыть меню чатов">
          <View style={[styles.mobileMenuHost, { bottom: dockBottom + MOBILE_CAPSULE_HEIGHT + spacing.sm }]}>
            <MotiView
              from={{ opacity: 0, translateY: animReduced ? 0 : 10, scale: animReduced ? 1 : 0.96 }}
              animate={{ opacity: 1, translateY: 0, scale: 1 }}
              transition={animReduced ? { type: 'timing', duration: 0 } : motion.spring}
              style={[styles.mobileMenuCard, theme.shadow]}
            >
              <Glass radius={18} fill={GLASS_FILL_DOCK} priority="high" pointerEvents="none" style={StyleSheet.absoluteFill} />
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
                style={({ pressed }) => [styles.mobileMenuItem, { opacity: unread ? (pressed ? 0.65 : 1) : 0.45 }]}
              >
                <View style={[styles.mobileMenuIcon, { backgroundColor: theme.accentSoft }]}>
                  <Ionicons name="checkmark-done" size={17} color={theme.accent} />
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

const styles = StyleSheet.create({
  sidebar: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    zIndex: 40,
    paddingTop: 22,
    gap: 4,
  },
  logoRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, paddingHorizontal: 24, paddingBottom: 18 },
  sideItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    marginHorizontal: 12,
    marginBottom: 2,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  navBadge: { marginLeft: 'auto', minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center' },
  logout: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  rail: { position: 'absolute', left: 0, top: 8, bottom: 8, width: 3, borderRadius: 999 },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 18 },
  chatsMenu: { borderRadius: 16, borderWidth: 1, padding: 6 },
  chatsMenuItem: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 8, paddingVertical: 9, borderRadius: 12 },
  chatsMenuIcon: { width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  mobileHost: { position: 'absolute', zIndex: 50 },
  mobileCapsuleShadow: { borderRadius: MOBILE_CAPSULE_RADIUS, height: MOBILE_CAPSULE_HEIGHT },
  mobileCapsule: {
    flexDirection: 'row',
    borderRadius: MOBILE_CAPSULE_RADIUS,
    padding: MOBILE_CAPSULE_PADDING,
    gap: MOBILE_TAB_GAP,
    height: MOBILE_CAPSULE_HEIGHT,
  },
  mobileIndicator: {
    position: 'absolute',
    left: MOBILE_CAPSULE_PADDING,
    top: MOBILE_CAPSULE_PADDING,
    height: MOBILE_TAB_HEIGHT,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
  },
  mobileTile: {
    height: MOBILE_TAB_HEIGHT,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
    zIndex: 1,
  },
  mobileTileInner: { alignItems: 'center', gap: 2 },
  mobileBadge: {
    position: 'absolute',
    right: -8,
    top: -5,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: '#000000',
    backgroundColor: '#3A3A3C',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 3,
  },
  mobileBadgeText: { color: '#FFFFFF', fontSize: 9, fontWeight: '700' },
  mobileMenuBackdrop: { flex: 1 },
  mobileMenuHost: { position: 'absolute', left: 16, right: 16, alignItems: 'center' },
  mobileMenuCard: { width: '100%', maxWidth: 380, borderRadius: 18, padding: 6, overflow: 'hidden' },
  mobileMenuItem: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 8, paddingVertical: 9, borderRadius: 12 },
  mobileMenuIcon: { width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
});
