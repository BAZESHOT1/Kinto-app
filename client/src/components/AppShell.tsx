import React from 'react';
import { View, StyleSheet, Text } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme, useNativeBarStyle } from '../theme/useTheme';
import { useSecretPrivacyBlurVisible } from '../security/secretGuard';
import { usePerfMonitor } from '../theme/perf';
import { useIsWide } from '../theme/useIsWide';
import { useLayoutInsets, type LayoutInsets } from '../theme/useLayoutInsets';
import { SCREEN_X, WIDE_RIGHT_X, spacing } from '../theme/layout';
import { usePathname } from 'expo-router';
import { AppNavbar, SIDEBAR_WIDTH } from './AppNavbar';

/** Ширина колонки списка чатов в трёхпанельной раскладке ПК. */
export const LIST_PANE_WIDTH = 430;
/** Ширина правой панели эмодзи/стикеров/GIF рядом с диалогом (ПК). */
export const RIGHT_PANE_WIDTH = 340;
import { NeonBackground } from './NeonBackground';
import { SuspendedOverlay } from './SuspendedOverlay';
import { AppLockOverlay } from './AppLockOverlay';
import { PreviewHost } from './stickers/PreviewHost';
import { TourProvider } from './tour/TourProvider';

export type ShellMetrics = {
  insets: LayoutInsets;
  wide: boolean;
  paddingLeft: number;
  paddingRight: number;
  paddingTop: number;
  /** Ширина правой панели (эмодзи/стикеры на ПК), 0 если её нет. */
  rightPaneWidth: number;
};

export const ShellMetricsContext = React.createContext<ShellMetrics | null>(null);

/** Метрики оболочки — единственный источник для экранов, которым нужен full bleed. */
export function useShellMetrics(): ShellMetrics {
  const metrics = React.useContext(ShellMetricsContext);
  if (!metrics) throw new Error('useShellMetrics must be used inside AppShell');
  return metrics;
}

/**
 * Каркас приложения. Отступы НЕ зависят от pathname — это критично для
 * плавности переходов. Safe-area приходит из одного источника: CSS на web
 * и SafeAreaProvider на native (useLayoutInsets).
 */
export function AppShell({ children, pane, rightPane }: { children: React.ReactNode; pane?: React.ReactNode; rightPane?: React.ReactNode }) {
  const insets = useLayoutInsets();
  const wide = useIsWide();
  const theme = useTheme();
  // Единственный монтаж FPS-монитора автобаланса и стиля статус-бара.
  usePerfMonitor();
  useNativeBarStyle();

  // Открытое мини-приложение занимает весь экран: без навбара, списка чатов и боковой панели.
  const immersive = (usePathname() ?? '').startsWith('/mini-app');
  const split = wide && Boolean(pane) && !immersive;
  const paddingLeft = immersive ? (insets.left || 0) + 16 : wide ? (insets.left || 0) + SIDEBAR_WIDTH + (split ? LIST_PANE_WIDTH + 24 : 24) : SCREEN_X;
  const rightPaneWidth = wide && rightPane && !immersive ? RIGHT_PANE_WIDTH : 0;
  const paddingRight = immersive ? 16 : (wide ? WIDE_RIGHT_X : SCREEN_X) + rightPaneWidth;
  // Верхний отступ: на широком вебе фиксированные 24, на мобильном — safe-area (0 на вебе, там CSS env()) + 12.
  const paddingTop = (insets.top || 12) + 12;

  const metrics = React.useMemo<ShellMetrics>(
    () => ({ insets, wide, paddingLeft, paddingRight, paddingTop, rightPaneWidth }),
    [insets.top, insets.left, wide, paddingLeft, paddingRight, paddingTop, rightPaneWidth],
  );

  return (
    <ShellMetricsContext.Provider value={metrics}>
      <TourProvider>
      <View style={[styles.root, { backgroundColor: theme.background }]}>
        {/* Полная заливка истинного корня (без отступов): явный absoluteFill-слой под всем,
            чтобы фон не зависел от того, как рендерер красит padding-box паддрованного родителя,
            а NEON-градиент был absoluteFill именно истинного корня, а не паддрованного ребёнка. */}
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: theme.background }]} />
        {/* NEON-подложка: первый ребёнок — под всем контентом; null в perf-reduced (плоский theme.background выше). */}
        <NeonBackground />
        <View style={[styles.content, { paddingTop, paddingLeft, paddingRight, paddingBottom: 0 }]}>
          {children}
        </View>
        {split ? (
          <View
            style={[
              styles.pane,
              {
                left: (insets.left || 0) + SIDEBAR_WIDTH,
                width: LIST_PANE_WIDTH,
                paddingTop,
                // Прозрачно: виден общий фон оболочки (плоский в perf-reduced / NEON-градиент иначе) без шва между панелями.
                backgroundColor: 'transparent',
              },
            ]}
          >
            <ShellMetricsContext.Provider value={{ ...metrics, paddingLeft: 0, paddingRight: 0 }}>{pane}</ShellMetricsContext.Provider>
          </View>
        ) : null}
        {rightPaneWidth ? (
          <View style={[styles.rightPane, { width: rightPaneWidth, paddingTop, borderLeftColor: theme.line, backgroundColor: 'transparent' }]}>{rightPane}</View>
        ) : null}
        {immersive ? null : <AppNavbar />}
        <PreviewHost />
        <SuspendedOverlay />
        {/* Блокировка приложения (PIN/биометрия): UI-оверлей поверх всего, фоновая синхронизация не останавливается. */}
        <AppLockOverlay />
        {/* Размытие секретного чата при сворачивании: миниатюра переключателя
            приложений и фоновая вкладка на web не должны показывать содержимое
            E2E-чата. Ниже блокировки приложения (unlock по PIN важнее). */}
        <SecretPrivacyBlur />
      </View>
      </TourProvider>
    </ShellMetricsContext.Provider>
  );
}

/**
 * Непрозрачная завеса поверх всего при AppState != 'active' (native) или
 * скрытой вкладке (web), пока открыт секретный чат. pointerEvents выключены:
 * на возврат в active даётся 150 мс (см. useSecretPrivacyBlurVisible), и в
 * это окно тапы должны проходить как обычно.
 */
function SecretPrivacyBlur() {
  const theme = useTheme();
  const visible = useSecretPrivacyBlurVisible();
  if (!visible) return null;
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[StyleSheet.absoluteFill, styles.secretBlur, { backgroundColor: theme.surface, zIndex: 1500, elevation: 1500 }]}
    >
      <View style={[styles.secretBlurBadge, { backgroundColor: theme.surfaceElevated }]}>
        <Ionicons name="lock-closed" size={30} color={theme.accent} />
      </View>
      <Text style={{ color: theme.textPrimary, fontSize: 17, fontWeight: '800' }}>Kinto</Text>
      <Text style={{ color: theme.textSecondary, fontSize: 13 }}>Секретный чат</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { flex: 1 },
  rightPane: { position: 'absolute', top: 0, bottom: 0, right: 0, zIndex: 20, borderLeftWidth: 1 },
  pane: { position: 'absolute', top: 0, bottom: 0, zIndex: 20, paddingHorizontal: 12 },
  secretBlur: { alignItems: 'center', justifyContent: 'center', gap: 10 },
  secretBlurBadge: { width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center' },
});
