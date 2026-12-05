/** Нативное «жидкое стекло» iOS 26 (modules/klinto-glass). */
import React from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core';
import { useStore } from '../state/useStore';

const native = requireOptionalNativeModule<{ isAvailable: boolean }>('KlintoGlass');
export const LIQUID_GLASS_SUPPORTED = Boolean(native?.isAvailable);

export interface LiquidGlassProps {
  children?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  radius?: number;
  clear?: boolean;
  interactive?: boolean;
  tint?: string;
  scheme?: 'light' | 'dark';
  pointerEvents?: 'none' | 'auto' | 'box-none' | 'box-only';
}

const NativeGlass: React.ComponentType<LiquidGlassProps> | null = LIQUID_GLASS_SUPPORTED
  ? requireNativeViewManager<LiquidGlassProps>('KlintoGlass')
  : null;

/** Включено ли стекло сейчас: устройство умеет и пользователь не выбрал фирменный вид. */
export function useLiquidGlass(): boolean {
  const variant = useStore((s) => s.uiVariant);
  return LIQUID_GLASS_SUPPORTED && variant === 'liquid';
}

/** Стекло — фон контейнера: размеры, отступы и касания остаются у обычного View. */
export function LiquidGlass({ children, style, radius = 0, pointerEvents, ...glass }: LiquidGlassProps) {
  return (
    <View style={style} pointerEvents={pointerEvents}>
      {NativeGlass ? <NativeGlass {...glass} radius={radius} style={StyleSheet.absoluteFill} pointerEvents="none" /> : null}
      {children}
    </View>
  );
}
