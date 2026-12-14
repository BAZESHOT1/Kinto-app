/**
 * Подложка поверх фона чата (свои сообщения в личных чатах, системные сообщения, закреп, плашка звонка):
 * сильнее размыта и затемнена в тёмной теме / засветлена в светлой, чтобы текст читался на любых кастомных фонах.
 */
import React from 'react';
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { BlurView } from '../AppBlur';
import { useTheme } from '../../theme/useTheme';
import { usePerfReduced } from '../../theme/perf';
import { LiquidGlass, useLiquidGlass } from '../liquidGlass';

export const PLATE_DARK = 'rgba(6,6,8,0.66)';
export const PLATE_LIGHT = 'rgba(255,255,255,0.78)';
export const PLATE_BLUR = 'blur(28px) saturate(1.3)';

export function plateFill(dark: boolean): string {
  return dark ? PLATE_DARK : PLATE_LIGHT;
}

/** Контейнер с размытой подложкой; радиус и отступы задаёт style. */
export function Plate({ children, style, radius = 14 }: { children: React.ReactNode; style?: StyleProp<ViewStyle>; radius?: number }) {
  const theme = useTheme();
  const liquid = useLiquidGlass();
  // Облегчённый режим качества (theme/perf): без размытия и без LiquidGlass — плотная заливка.
  const perfReduced = usePerfReduced();
  const fill = perfReduced ? theme.glassStrong : plateFill(theme.dark);
  if (liquid && !perfReduced) {
    return (
      <LiquidGlass style={[{ borderRadius: radius }, style]} radius={radius} scheme={theme.dark ? 'dark' : 'light'}>
        {children}
      </LiquidGlass>
    );
  }
  if (Platform.OS === 'web') {
    return (
      <View
        style={[
          perfReduced
            ? { borderRadius: radius, backgroundColor: fill }
            : ({ borderRadius: radius, backgroundColor: fill, backdropFilter: PLATE_BLUR, WebkitBackdropFilter: PLATE_BLUR } as object),
          style,
        ]}
      >
        {children}
      </View>
    );
  }
  return (
    <View style={[{ borderRadius: radius, overflow: 'hidden' }, style]}>
      {!perfReduced ? (
        <BlurView intensity={70} tint={theme.dark ? 'dark' : 'light'} experimentalBlurMethod="dimezisBlurView" style={StyleSheet.absoluteFill} pointerEvents="none" />
      ) : null}
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: fill }]} />
      {children}
    </View>
  );
}
