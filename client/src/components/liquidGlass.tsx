/** Вне iOS «жидкого стекла» нет: всегда фирменный вид. Реализация для iOS — liquidGlass.ios.tsx. */
import type React from 'react';
import type { StyleProp, ViewStyle } from 'react-native';

export const LIQUID_GLASS_SUPPORTED = false;
/** Нативной вью стекла вне iOS нет. */
export const NATIVE_GLASS_VIEW = false;
/** Рендер нативной вью: только iOS (здесь — нет). */
export const LIQUID_GLASS_RENDER = false;

export interface LiquidGlassDiagnostics {
  platform: string;
  iosMajor: number;
  nativeModule: boolean;
  nativeIsAvailable: boolean | undefined;
  supported: boolean;
  renderNative: boolean;
}

export function liquidGlassDiagnostics(): LiquidGlassDiagnostics {
  return {
    platform: 'other',
    iosMajor: 0,
    nativeModule: false,
    nativeIsAvailable: undefined,
    supported: false,
    renderNative: false,
  };
}

export interface LiquidGlassProps {
  children?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  radius?: number;
  clear?: boolean;
  tint?: string;
  scheme?: 'light' | 'dark';
  pointerEvents?: 'none' | 'auto' | 'box-none' | 'box-only';
  /** Прогрессивная маска края (испарение под шапкой/полем ввода): непрозрачно у края экрана. */
  fade?: 'top' | 'bottom' | 'left' | 'right';
  /** 'glass' — нативное стекло iOS 26 (если доступно), 'blur' — обычный материал. */
  material?: 'glass' | 'blur';
}

export function useLiquidGlass(): boolean {
  return false;
}

export function LiquidGlass(_props: LiquidGlassProps) {
  return null;
}
