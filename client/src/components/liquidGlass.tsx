/** Вне iOS «жидкого стекла» нет: всегда фирменный вид. Реализация для iOS — liquidGlass.ios.tsx. */
import type React from 'react';
import type { StyleProp, ViewStyle } from 'react-native';

export const LIQUID_GLASS_SUPPORTED = false;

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

export function useLiquidGlass(): boolean {
  return false;
}

export function LiquidGlass(_props: LiquidGlassProps) {
  return null;
}
