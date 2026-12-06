import React from 'react';
import { Image as BrandImage } from 'react-native';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const BRAND_LOGO = require('../../assets/logo.png');
import { Modal, Pressable, View, Text, StyleSheet, Platform } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { usePathname, router } from 'expo-router';
import { MotiView } from 'moti';
import { useTheme } from '../theme/useTheme';
import { useHaptics } from './useHaptics';
import { useReducedMotion } from './useReducedMotion';
import { useIsWide } from '../theme/useIsWide';
import { PhoneDock } from './PhoneDock';
import { PCMenuDropdown } from './PCMenuDropdown';
import { PressableScale } from './chat/PressableScale';
import { motion } from '../theme/motion';
import { useStore } from '../state/useStore';
import { requestReadAll } from '../state/chatEvents';
import { useChats } from '../data/queries';
import { logout } from '../data/auth';
import { setTabDirection } from './transitions/transitionState';
import { APP_VERSION } from '../version';

export const SIDEBAR_WIDTH = 250;

const BASE_ITEMS = [
  { key: 'chats', href: '/chats', label: 'Чаты', icon: 'chatbubbles-outline' as const },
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
    ? [...BASE_ITEMS, { key: 'admin', href: '/admin', label: 'Дашборд', icon: 'speedometer-outline' as const }]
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
    pathname.startsWith('/nodes') ||
    pathname.startsWith('/modules') ||
    pathname.startsWith('/language')
      ? 'settings'
      : pathname.startsWith('/admin')
        ? 'admin'
        : pathname.startsWith('/mini')
          ? 'mini'
          : pathname.startsWith('/chats') || pathname.startsWith('/chat/')
            ? 'chats'
            : '';

  /** Переход по разделу: не блокируем его, если раздел уже подсвечен. */
  const navigateTo = (href: string) => {
    // ПК: боковое меню вертикальное — Чаты, Mini, Настройки; направление нужно только для сдвига.
    const order = ['/chats', '/mini', '/settings'];
    const from = order.findIndex((h) => pathname.startsWith(h) || (h === '/chats' && pathname.startsWith('/chat/')));
    const to = order.indexOf(href);
    if (from >= 0 && to >= 0 && from !== to) setTabDirection(Math.sign(to - from));
    if (typeof router.navigate === 'function') router.navigate(href as never);
    else router.push(href as never);
  };

  if (!wide) {
    /* ------- смартфоны: LiveActivityDock-стиль ------- */
    return <PhoneDock />;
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
            accessibilityState={{ selected: active }}
            style={[
              styles.sideItem,
              active ? { borderColor: theme.textSecondary, backgroundColor: theme.surface } : hovered ? { backgroundColor: theme.surface } : null,
            ]}
          >
            <Ionicons name={item.icon} size={26} color={active ? theme.textPrimary : theme.textSecondary} />
            <Text style={{ color: active ? theme.textPrimary : theme.textSecondary, fontWeight: active ? '800' : '500', fontSize: 22 }}>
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
              style={[styles.chatsMenu, { backgroundColor: theme.glass, borderColor: theme.glassBorder }, theme.shadow]}
            >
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
});
