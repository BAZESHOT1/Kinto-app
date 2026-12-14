import React from 'react';
import { Platform, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { LiquidGlass, useLiquidGlass } from '../liquidGlass';
import { useTheme } from '../../theme/useTheme';
import { usePerfReduced } from '../../theme/perf';

/**
 * Стеклянная поверхность: полупрозрачный фон, тонкая светлая рамка и
 * backdrop-blur на web. На нативных платформах остаётся лёгкая полупрозрачность.
 */
export function glassStyle(dark: boolean, radius = 20, reduced = false): any {
  return {
    backgroundColor: dark ? 'rgba(24,32,46,0.55)' : 'rgba(255,255,255,0.62)',
    borderColor: dark ? 'rgba(255,255,255,0.09)' : 'rgba(16,24,40,0.08)',
    borderWidth: 1,
    borderRadius: radius,
    ...(Platform.OS === 'web' && !reduced
      ? {
          backdropFilter: 'blur(18px) saturate(1.4)',
          WebkitBackdropFilter: 'blur(18px) saturate(1.4)',
        }
      : {}),
  };
}

/**
 * Для поверхностей со своей разметкой (плитки, капсулы, окна): `surface` — стиль контейнера,
 * `backdrop` — нативное стекло, которое ставится первым дочерним элементом.
 */
export function useGlassSurface(radius: number): { surface: any; backdrop: React.ReactNode } {
  const theme = useTheme();
  const liquid = useLiquidGlass();
  const perfReduced = usePerfReduced();
  if (!liquid || perfReduced) return { surface: glassStyle(theme.dark, radius, perfReduced), backdrop: null };
  return {
    surface: { borderRadius: radius, borderWidth: 0, backgroundColor: 'transparent' },
    backdrop: <LiquidGlass style={StyleSheet.absoluteFill} radius={radius} scheme={theme.dark ? 'dark' : 'light'} pointerEvents="none" />,
  };
}

export function GlassCard({
  children,
  style,
  padding = 16,
  radius = 20,
  glow,
}: {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  padding?: number;
  radius?: number;
  /** Акцентное свечение вокруг карточки (для hero/активных блоков). */
  glow?: boolean;
}) {
  const theme = useTheme();
  const liquid = useLiquidGlass();
  const perfReduced = usePerfReduced();
  if (liquid && !perfReduced) {
    return (
      <LiquidGlass style={[{ borderRadius: radius, padding }, style]} radius={radius} scheme={theme.dark ? 'dark' : 'light'}>
        {children}
      </LiquidGlass>
    );
  }
  return (
    <View
      style={[
        glassStyle(theme.dark, radius, perfReduced),
        { padding },
        glow && Platform.OS === 'web'
          ? ({ boxShadow: `0 12px 48px rgba(245,166,35,0.12)` } as any)
          : null,
        style,
      ]}
    >
      {children}
    </View>
  );
}

/** Заголовок секции внутри стеклянных карточек. */
export function GlassSectionTitle({ title, right }: { title: string; right?: React.ReactNode }) {
  const theme = useTheme();
  return (
    <View style={styles.sectionHead}>
      <Text style={{ color: theme.textSecondary, fontSize: 12, fontWeight: '700', letterSpacing: 0.7, textTransform: 'uppercase' }}>
        {title}
      </Text>
      {right}
    </View>
  );
}

const styles = StyleSheet.create({
  sectionHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
});
