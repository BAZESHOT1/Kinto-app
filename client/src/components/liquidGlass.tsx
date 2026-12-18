/**
 * Жидкое стекло вне iOS: та же настройка варианта, что и на iOS, но без
 * нативной вью UIGlassEffect. Рисуем собственное многослойное стекло
 * (размытие + спекулярная кромка + отблеск) через GlassLayers.
 * Реализация для iOS с нативным материалом — liquidGlass.ios.tsx.
 */
import React from 'react';
import { Platform, type StyleProp, type ViewStyle } from 'react-native';
import { useStore } from '../state/useStore';
import {
  UniversalGlassSurface,
  type UniversalGlassSurfaceProps,
} from './GlassLayers';

export const LIQUID_GLASS_SUPPORTED = false;
/** Нативной вью стекла вне iOS нет. */
export const NATIVE_GLASS_VIEW = false;
/** Рендер нативной вью: только iOS (здесь — нет). */
export const LIQUID_GLASS_RENDER = false;
/** Нативного стеклянного контейнера вне iOS нет. */
export const NATIVE_GLASS_CONTAINER_VIEW = false;

export interface LiquidGlassDiagnostics {
  platform: string;
  iosMajor: number;
  nativeModule: boolean;
  nativeIsAvailable: boolean | undefined;
  nativeContainer: boolean | undefined;
  supported: boolean;
  renderNative: boolean;
}

export function liquidGlassDiagnostics(): LiquidGlassDiagnostics {
  return {
    platform: Platform.OS,
    iosMajor: 0,
    nativeModule: false,
    nativeIsAvailable: undefined,
    nativeContainer: undefined,
    // Жидкое стекло есть только на iOS 26+ с нативной вью; здесь всегда классика.
    supported: false,
    renderNative: false,
  };
}

export interface LiquidGlassProps extends UniversalGlassSurfaceProps {
  /** Интерактивное нативное стекло (iOS): реакция на касание. */
  interactive?: boolean;
}

/**
 * Включено ли «жидкое стекло»: только iOS 26+ (нативная вью UIGlassEffect).
 * На остальных платформах всегда классическое стекло: аппроксимация бликами
 * вне iOS выглядела чужеродно и стоила лишних слоёв.
 */
export function useLiquidGlass(): boolean {
  const variant = useStore((s) => s.uiVariant);
  return variant === 'liquid' && LIQUID_GLASS_RENDER;
}

/** Универсальное стекло: один слой размытия плюс блики и кромка. */
export function LiquidGlass({ interactive: _interactive, ...props }: LiquidGlassProps) {
  return <UniversalGlassSurface {...props} />;
}

/** Геометрия дока для нативного стеклянного фона (на других платформах не нужна). */
export interface LiquidGlassDockProps {
  count: number;
  activeIndex: number;
  itemWidth?: number;
  itemHeight?: number;
  gap?: number;
  padding?: number;
  radius?: number;
  spacing?: number;
  scheme?: 'light' | 'dark';
  tint?: string;
  interactive?: boolean;
  /** Совместимость: перелёт индикатора анимирует React-слой, фон статичен. */
  animated?: boolean;
  style?: StyleProp<ViewStyle>;
  children?: React.ReactNode;
}

/** Вне iOS нативного дока нет: AppNavbar остаётся на обычном Glass. */
export function LiquidGlassDock(_props: LiquidGlassDockProps): null {
  return null;
}

export function useNativeGlassDock(): boolean {
  return false;
}
