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
import { LiquidGlassDock, useLiquidGlass, useNativeGlassDock } from './liquidGlass';
import { decode as decodeBlurhash } from 'blurhash';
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
    return (
      <MobileDock
        unread={unread}
        reduced={reduced}
        haptics={haptics}
        chats={Array.isArray(chatsQuery.data) ? chatsQuery.data : []}
      />
    );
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

/* --------------------------------------------- адаптивный контраст дока -- */

type Rgb = [number, number, number];

/** Строка списка чатов, нужная оценке яркости: заголовок и blurhash аватарки. */
interface DockChatSample {
  title: string;
  avatar?: { blur?: string } | null;
}

/** CSS-цвет (#rgb/#rrggbb/rgb()/rgba()) → компоненты; null для остального. */
function parseColor(input: string | null | undefined): { rgb: Rgb; alpha: number } | null {
  if (!input) return null;
  const value = input.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
  if (hex) {
    const raw = hex[1];
    const full = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw;
    const n = parseInt(full, 16);
    return { rgb: [(n >> 16) & 255, (n >> 8) & 255, n & 255], alpha: 1 };
  }
  const m = /^rgba?\(([^)]+)\)$/i.exec(value);
  if (!m) return null;
  const parts = m[1].split(',').map((p) => Number(p.trim()));
  if (parts.length < 3 || parts.slice(0, 3).some((p) => !Number.isFinite(p))) return null;
  return {
    rgb: [parts[0], parts[1], parts[2]],
    alpha: parts.length > 3 && Number.isFinite(parts[3]) ? Math.max(0, Math.min(1, parts[3])) : 1,
  };
}

function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  const k = Math.max(0, Math.min(1, t));
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

/** Относительная яркость WCAG 0..1: sRGB → линейный свет. */
function relativeLuminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Те же градиентные пары и hash по имени, что в Avatar.pairOf: навбар не
 * грузит аватарки, но хочет тот же доминирующий цвет строки списка.
 */
const DOCK_AVATAR_PAIRS: [string, string][] = [
  ['#F5A623', '#E8620C'],
  ['#2ED47A', '#0E9C60'],
  ['#4D7CFE', '#2B4EDB'],
  ['#B95CF4', '#7B2EDB'],
  ['#F2555A', '#C01F2C'],
  ['#23C4C4', '#0E8C8C'],
  ['#F973B1', '#D63189'],
];

function dockAvatarColor(name: string): Rgb {
  const initial = (name.trim()[0] ?? '?').toUpperCase();
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) hash = (hash * 31 + name.charCodeAt(i)) & 0x7fffffff;
  const pair = DOCK_AVATAR_PAIRS[(initial.charCodeAt(0) + hash) % DOCK_AVATAR_PAIRS.length] ?? DOCK_AVATAR_PAIRS[0];
  const c1 = parseColor(pair[0])?.rgb ?? [245, 166, 35];
  const c2 = parseColor(pair[1])?.rgb ?? [232, 98, 12];
  return mixRgb(c1, c2, 0.5);
}

const dockBlurCache = new Map<string, Rgb>();
/** Средний цвет blurhash-наброска аватарки: 4×4 достаточно для оценки яркости. */
function dockBlurColor(blur: string): Rgb | null {
  const hit = dockBlurCache.get(blur);
  if (hit) return hit;
  try {
    const pixels = decodeBlurhash(blur, 4, 4);
    let r = 0;
    let g = 0;
    let b = 0;
    const count = pixels.length / 4;
    for (let i = 0; i < pixels.length; i += 4) {
      r += pixels[i];
      g += pixels[i + 1];
      b += pixels[i + 2];
    }
    const rgb: Rgb = [r / count, g / count, b / count];
    if (dockBlurCache.size > 200) dockBlurCache.clear();
    dockBlurCache.set(blur, rgb);
    return rgb;
  } catch {
    return null;
  }
}

/**
 * Оценка яркости полосы под КАЖДОЙ вкладкой дока по данным, доступным навбару.
 *
 * Пиксели содержимого на native снять нечем: react-native-view-shot в
 * клиенте не установлен, expo-gl даёт пиксели только собственного
 * GL-контекста, а не готового экрана. Поэтому считаем по слоям, которые
 * знаем:
 *  - фон экрана (тема);
 *  - на «Чатах» — ожидаемый вклад аватарок строк списка: blurhash, если
 *    Hub его прислал, иначе тот же градиент по имени, что рисует Avatar;
 *    аватарка засчитывается той вкладке, под которую попадает по горизонтали;
 *  - заливка стекла дока (жидкая почти прозрачна, классическая в светлой
 *    теме почти белая).
 * Точный срез строк под доком навбару недоступен (offset списка живёт внутри
 * экрана чатов), поэтому аватарки берутся из первых 12 строк: это оценка
 * среднего по списку, а не притязание на попиксельную правду. На web рядом
 * работает настоящий замер DOM, и его результат важнее оценки.
 */
function estimateDockLuminances(opts: {
  background: string;
  dark: boolean;
  liquid: boolean;
  chatsRoute: boolean;
  chats: DockChatSample[];
  /** Ширина капсулы дока: по ней раскладываются вкладки. */
  capsuleWidth: number;
  tabCount: number;
}): number[] {
  const base: Rgb = parseColor(opts.background)?.rgb ?? (opts.dark ? [0, 0, 0] : [250, 248, 245]);
  const content: Rgb[] = Array.from({ length: opts.tabCount }, () => base);
  if (opts.chatsRoute && opts.chats.length && opts.capsuleWidth > 0) {
    const tileWidth =
      (opts.capsuleWidth - MOBILE_CAPSULE_PADDING * 2 - MOBILE_TAB_GAP * (opts.tabCount - 1)) / opts.tabCount;
    if (tileWidth > 0) {
      const slot = tileWidth + MOBILE_TAB_GAP;
      // Строка списка чатов: аватар 54px с отступом 12 от края экрана, а док
      // отступает на 16. В координатах капсулы аватар начинается на -4.
      const avatarLeft = 12 - MOBILE_CAPSULE_MARGIN;
      const avatarSize = 54;
      const weights = new Array<number>(opts.tabCount).fill(0);
      const sums: Rgb[] = Array.from({ length: opts.tabCount }, (): Rgb => [0, 0, 0]);
      for (const chat of opts.chats.slice(0, 12)) {
        const c = (chat.avatar?.blur ? dockBlurColor(chat.avatar.blur) : null) ?? dockAvatarColor(chat.title ?? '');
        for (let i = 0; i < opts.tabCount; i += 1) {
          const tabLeft = MOBILE_CAPSULE_PADDING + i * slot;
          const overlap = Math.max(
            0,
            Math.min(tabLeft + tileWidth, avatarLeft + avatarSize) - Math.max(tabLeft, avatarLeft),
          );
          if (overlap <= 0) continue;
          const w = overlap / avatarSize;
          weights[i] += w;
          sums[i] = [sums[i][0] + c[0] * w, sums[i][1] + c[1] * w, sums[i][2] + c[2] * w];
        }
      }
      for (let i = 0; i < opts.tabCount; i += 1) {
        if (weights[i] <= 0) continue;
        const avg: Rgb = [sums[i][0] / weights[i], sums[i][1] / weights[i], sums[i][2] / weights[i]];
        // Док высотой 64 накрывает ~одну строку списка: аватар 54px в строке
        // шириной ~390 занимает около 9% площади, плюс текст и бейджи.
        content[i] = mixRgb(content[i], avg, 0.1 * Math.min(1, weights[i]));
      }
    }
  }
  // Заливка стекла поверх размытия: жидкий вариант — 1% белого, классический
  // в тёмной теме — 6%, в светлой Glass поднимает заливку GLASS_FILL_DOCK до 72%.
  const glassWhite = opts.liquid ? 0.01 : opts.dark ? 0.06 : 0.72;
  return content.map((c) => relativeLuminance(mixRgb(c, [255, 255, 255], glassWhite)));
}

/** Средний цвет картинки в точке (x,y): реальные пиксели, если canvas не «испорчен». */
function sampleImagePixels(
  img: HTMLImageElement,
  x: number,
  y: number,
  ctx: CanvasRenderingContext2D | null,
): Rgb | null {
  if (!ctx || !img.complete || !img.naturalWidth || !img.naturalHeight) return null;
  const rect = img.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const relX = Math.max(0, Math.min(1, (x - rect.left) / rect.width));
  const relY = Math.max(0, Math.min(1, (y - rect.top) / rect.height));
  // Небольшое окно вокруг точки, а не вся картинка: у большого фото важна
  // именно полоса под доком, а не средний цвет постера.
  const sw = Math.max(4, Math.min(img.naturalWidth, Math.round(img.naturalWidth * 0.12)));
  const sh = Math.max(4, Math.min(img.naturalHeight, Math.round(img.naturalHeight * 0.12)));
  const sx = Math.max(0, Math.min(img.naturalWidth - sw, Math.round(relX * img.naturalWidth - sw / 2)));
  const sy = Math.max(0, Math.min(img.naturalHeight - sh, Math.round(relY * img.naturalHeight - sh / 2)));
  try {
    ctx.clearRect(0, 0, 4, 4);
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, 4, 4);
    const data = ctx.getImageData(0, 0, 4, 4).data;
    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 16) continue;
      r += data[i];
      g += data[i + 1];
      b += data[i + 2];
      n += 1;
    }
    return n ? [r / n, g / n, b / n] : null;
  } catch {
    // Кросс-доменное фото «пачкает» canvas: честно отказываемся, остаётся оценка.
    return null;
  }
}

/** Цвет под точкой: пиксели картинки или первый заметно окрашенный фон предка. */
function colorUnderPoint(
  start: Element,
  x: number,
  y: number,
  ctx: CanvasRenderingContext2D | null,
): Rgb | null {
  let node: Element | null = start;
  for (let depth = 0; node && depth < 8; depth += 1) {
    if (node instanceof HTMLImageElement) {
      const sampled = sampleImagePixels(node, x, y, ctx);
      if (sampled) return sampled;
    }
    const bg = parseColor(window.getComputedStyle(node).backgroundColor);
    if (bg && bg.alpha > 0.05) return bg.rgb;
    node = node.parentElement;
  }
  return null;
}

/**
 * Настоящая яркость полосы под КАЖДОЙ вкладкой дока на web (0..1). DOM
 * доступен без новых зависимостей: elementsFromPoint + computed style,
 * пиксели <img> читаются через canvas (data/blob-URI его не «пачкают»).
 * На native возвращает null.
 *
 * Стоимость: 4 точки на вкладку (16 на замер), и не чаще дебаунса скролла
 * 180 мс / 2 с. Замеряется только пока док на экране; в фоновой вкладке
 * пропускается.
 */
function useWebDockLuminances(
  hostRef: React.RefObject<View>,
  enabled: boolean,
  routeKey: string,
): (number | null)[] | null {
  const [luminances, setLuminances] = React.useState<(number | null)[] | null>(null);
  React.useEffect(() => {
    if (Platform.OS !== 'web' || !enabled || typeof document === 'undefined') {
      setLuminances(null);
      return undefined;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;
    const canvas = document.createElement('canvas');
    canvas.width = 4;
    canvas.height = 4;
    const ctx = canvas.getContext('2d');
    const sample = () => {
      if (cancelled || document.hidden) return;
      const host = hostRef.current as unknown as HTMLElement | null;
      if (!host) return;
      const rect = host.getBoundingClientRect();
      if (rect.width < 40 || rect.height < 20) return;
      // Вкладки делят капсулу поровну: тот же паддинг и зазор, что в стилях.
      const count = MOBILE_TAB_ORDER.length;
      const tileWidth = (rect.width - MOBILE_CAPSULE_PADDING * 2 - MOBILE_TAB_GAP * (count - 1)) / count;
      if (tileWidth <= 0) return;
      const slot = tileWidth + MOBILE_TAB_GAP;
      const cols = 2;
      const rows = 2;
      const next: (number | null)[] = [];
      for (let tab = 0; tab < count; tab += 1) {
        const left = rect.left + MOBILE_CAPSULE_PADDING + tab * slot;
        let sum = 0;
        let n = 0;
        for (let ix = 0; ix < cols; ix += 1) {
          for (let iy = 0; iy < rows; iy += 1) {
            const x = left + (tileWidth * (ix + 0.5)) / cols;
            const y = rect.top + 6 + ((rect.height - 12) * (iy + 0.5)) / rows;
            // Стекло и вкладки дока лежат поверх: их пропускаем и смотрим, что под ними.
            const under = document.elementsFromPoint(x, y).find((el) => !host.contains(el));
            if (!under) continue;
            const rgb = colorUnderPoint(under, x, y, ctx);
            if (!rgb) continue;
            sum += relativeLuminance(rgb);
            n += 1;
          }
        }
        next.push(n ? sum / n : null);
      }
      // Новый массив на каждый замер перерисовывал бы док даже без изменений:
      // при почти равных значениях оставляем прежний.
      setLuminances((prev) => {
        const same =
          prev &&
          prev.length === next.length &&
          next.every((value, i) => {
            const before = prev[i];
            if (value == null || before == null) return value === before;
            return Math.abs(before - value) < 0.001;
          });
        return same ? prev : next;
      });
    };
    const schedule = () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        sample();
      }, 180);
    };
    document.addEventListener('scroll', schedule, true);
    window.addEventListener('resize', schedule);
    const interval = setInterval(schedule, 2000);
    schedule();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      clearInterval(interval);
      document.removeEventListener('scroll', schedule, true);
      window.removeEventListener('resize', schedule);
    };
  }, [enabled, hostRef, routeKey]);
  return luminances;
}

/** Порог с гистерезисом: не мигать между тёмной и светлой краской на границе. */
const INK_SWITCH_TO_DARK = 0.22;
const INK_SWITCH_TO_LIGHT = 0.14;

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
  chats,
}: {
  unread: number;
  reduced: boolean;
  haptics: ReturnType<typeof useHaptics>;
  /** Строки списка чатов для оценки яркости под доком (только доминирующие цвета). */
  chats: DockChatSample[];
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
  const liquid = useLiquidGlass();
  /** DOM-узел дока на web: по нему вырезается полоса содержимого под капсулой. */
  const dockHostRef = React.useRef<View>(null);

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
  const tabCount = tiles.length;

  /*
   * Контраст дока считается ПО ВКЛАДКАМ: на web яркость полосы под каждой
   * вкладкой замеряется по DOM (см. useWebDockLuminances), на native
   * оценивается по данным (см. estimateDockLuminances). Каждая вкладка
   * переключает краску независимо: гистерезис не даёт мигать на границе,
   * кроссфейд двух слоёв (opacity на нативном драйвере) плавно перетекает
   * между тёмной и светлой иконкой.
   *
   * На «Чатах» система выключена: там под доком свой список, и краска
   * остаётся темой по умолчанию (светлая в тёмной теме, тёмная в светлой).
   * Диалог чата скрывает док целиком (см. hidden), поэтому хватает /chats.
   */
  const contrastDisabled = pathname.startsWith('/chats');
  const webLuminances = useWebDockLuminances(dockHostRef, !hidden && !contrastDisabled, pathname);
  const estimatedLuminances = React.useMemo(
    () =>
      estimateDockLuminances({
        background: theme.background,
        dark: theme.dark,
        liquid,
        chatsRoute: pathname.startsWith('/chats') || pathname.startsWith('/chat/'),
        chats,
        capsuleWidth,
        tabCount,
      }),
    [theme.background, theme.dark, liquid, pathname, chats, capsuleWidth, tabCount],
  );
  /** Краска по умолчанию: в тёмной теме светлая, в светлой тёмная. */
  const defaultLightInk = theme.dark;
  /** Яркость под каждой вкладкой; null — контраст выключен или данных нет. */
  const itemLuminances = React.useMemo(() => {
    if (contrastDisabled) return null;
    const source = webLuminances ?? estimatedLuminances;
    return Array.from({ length: tabCount }, (_, i) => source[i] ?? estimatedLuminances[i] ?? null);
  }, [contrastDisabled, webLuminances, estimatedLuminances, tabCount]);

  const [lightInk, setLightInk] = React.useState<boolean[]>(() =>
    Array.from({ length: tabCount }, () => defaultLightInk),
  );
  React.useEffect(() => {
    setLightInk((prev) => {
      let changed = prev.length !== tabCount;
      const next = Array.from({ length: tabCount }, (_, i) => {
        const cur = prev[i] ?? defaultLightInk;
        const luminance = itemLuminances?.[i] ?? null;
        const value =
          luminance == null
            ? defaultLightInk
            : cur
              ? luminance < INK_SWITCH_TO_DARK
              : luminance <= INK_SWITCH_TO_LIGHT;
        if (value !== cur) changed = true;
        return value;
      });
      return changed ? next : prev;
    });
  }, [itemLuminances, defaultLightInk, tabCount]);

  /** Кроссфейд на вкладку: 1 — светлая краска (на тёмном), 0 — тёмная (на светлом). */
  const inkValues = React.useRef<Animated.Value[]>([]);
  if (inkValues.current.length !== tabCount) {
    inkValues.current = Array.from(
      { length: tabCount },
      (_, i) => inkValues.current[i] ?? new Animated.Value(defaultLightInk ? 1 : 0),
    );
  }
  React.useEffect(() => {
    inkValues.current.forEach((value, i) => {
      Animated.timing(value, {
        toValue: lightInk[i] ? 1 : 0,
        duration: animReduced ? 0 : 260,
        useNativeDriver: true,
      }).start();
    });
  }, [lightInk, animReduced]);

  const inkPalette = (light: boolean) => ({
    strong: light ? '#FFFFFF' : '#101828',
    muted: light ? 'rgba(255,255,255,0.70)' : 'rgba(16,24,40,0.62)',
    // Мягкий ореол противоположного тона: страховка там, где оценка яркости
    // не видит фото под доком (native).
    shadow: light ? 'rgba(0,0,0,0.50)' : 'rgba(255,255,255,0.60)',
  });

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
    // Два слоя одной вкладки: тёмная краска для светлой полосы и светлая для
    // тёмной. Кроссфейд opacity (нативный драйвер) переключает их плавно;
    // акцент остаётся в капле-индикаторе, а не в тексте.
    const lightPalette = inkPalette(true);
    const darkPalette = inkPalette(false);
    const lightColor = highlighted ? lightPalette.strong : lightPalette.muted;
    const darkColor = highlighted ? darkPalette.strong : darkPalette.muted;
    // Своя краска у каждой вкладки: контраст под ней считается отдельно.
    const tabInk = inkValues.current[index];
    const darkInkOpacity = tabInk.interpolate({ inputRange: [0, 1], outputRange: [1, 0] });
    const labelStyle = {
      fontSize: 11,
      fontWeight: highlighted ? ('700' as const) : ('500' as const),
      maxWidth: '100%' as const,
    };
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
            <View style={styles.mobileIconStack}>
              <Animated.View style={{ opacity: darkInkOpacity }}>
                <Ionicons
                  name={tile.icon}
                  size={22}
                  color={darkColor}
                  style={{ textShadowColor: darkPalette.shadow, textShadowRadius: 3 }}
                />
              </Animated.View>
              <Animated.View pointerEvents="none" style={[styles.mobileIconOverlay, { opacity: tabInk }]}>
                <Ionicons
                  name={tile.icon}
                  size={22}
                  color={lightColor}
                  style={{ textShadowColor: lightPalette.shadow, textShadowRadius: 3 }}
                />
              </Animated.View>
            </View>
            {tile.badge ? (
              <View style={styles.mobileBadge}>
                <Text style={styles.mobileBadgeText}>{tile.badge > 99 ? '99+' : tile.badge}</Text>
              </View>
            ) : null}
          </View>
          <View style={styles.mobileLabelStack}>
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.8}
              maxFontSizeMultiplier={1.3}
              style={[labelStyle, { color: darkColor, textShadowColor: darkPalette.shadow, textShadowRadius: 3 }]}
            >
              {tile.label}
            </Text>
            <Animated.Text
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.8}
              maxFontSizeMultiplier={1.3}
              style={[styles.mobileLabelOverlay, labelStyle, { color: lightColor, opacity: tabInk, textShadowColor: lightPalette.shadow, textShadowRadius: 3 }]}
            >
              {tile.label}
            </Animated.Text>
          </View>
        </View>
      </PressableScale>
    );
  });

  return (
    <Animated.View
      ref={dockHostRef}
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
  // Два слоя краски (тёмная/светлая) лежат друг на друге и переключаются opacity.
  mobileIconStack: { alignItems: 'center', justifyContent: 'center' },
  mobileIconOverlay: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  mobileLabelStack: { alignItems: 'center', maxWidth: '100%' },
  mobileLabelOverlay: { position: 'absolute', left: 0, right: 0, top: 0, textAlign: 'center' },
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
