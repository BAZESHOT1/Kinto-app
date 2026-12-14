/**
 * Размытие приложения: вместо expo-blur. На iOS 26 с вариантом «Жидкое стекло» любой такой слой становится нативным
 * стеклом, в остальных случаях это обычный BlurView с теми же свойствами.
 * В облегчённом режиме качества (theme/perf) — плотная поверхность вместо размытия.
 */
import React from 'react';
import { StyleSheet, View } from 'react-native';
import { BlurView as ExpoBlurView, type BlurViewProps } from 'expo-blur';
import { LiquidGlass, useLiquidGlass } from './liquidGlass';
import { useTheme } from '../theme/useTheme';
import { usePerfReduced } from '../theme/perf';

export function BlurView(props: BlurViewProps) {
  const liquid = useLiquidGlass();
  const theme = useTheme();
  const perfReduced = usePerfReduced();
  if (perfReduced) {
    // Стиль вызывающего поверх нашей подложки: явный backgroundColor в style
    // (оверлеи с заливкой) выигрывает, иначе — плотное стекло из токенов.
    return (
      <View style={[{ backgroundColor: theme.glassStrong }, props.style]} pointerEvents={props.pointerEvents}>
        {props.children}
      </View>
    );
  }
  if (!liquid) return <ExpoBlurView {...props} />;
  const flat = StyleSheet.flatten(props.style) ?? {};
  const radius = typeof flat.borderRadius === 'number' ? flat.borderRadius : 0;
  const tint = String(props.tint ?? '');
  return (
    <LiquidGlass
      style={props.style}
      radius={radius}
      scheme={tint.includes('light') ? 'light' : tint.includes('dark') ? 'dark' : undefined}
      pointerEvents={props.pointerEvents as 'none' | undefined}
    >
      {props.children}
    </LiquidGlass>
  );
}
