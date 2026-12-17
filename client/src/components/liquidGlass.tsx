/**
 * Жидкое стекло вне iOS: та же настройка варианта, что и на iOS, но без
 * нативной вью UIGlassEffect. Рисуем собственное многослойное стекло
 * (размытие + спекулярная кромка + отблеск) через GlassLayers.
 * Реализация для iOS с нативным материалом — liquidGlass.ios.tsx.
 */
import React from 'react';
import { Platform } from 'react-native';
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
    platform: Platform.OS,
    iosMajor: 0,
    nativeModule: false,
    nativeIsAvailable: undefined,
    // Жидкий вид доступен везде за счёт собственных слоёв, нативной вью нет.
    supported: true,
    renderNative: false,
  };
}

export interface LiquidGlassProps extends UniversalGlassSurfaceProps {}

/** Включено ли «жидкое стекло»: выбор пользователя, без привязки к платформе. */
export function useLiquidGlass(): boolean {
  const variant = useStore((s) => s.uiVariant);
  return variant === 'liquid';
}

/** Универсальное стекло: один слой размытия плюс блики и кромка. */
export function LiquidGlass(props: LiquidGlassProps) {
  return <UniversalGlassSurface {...props} />;
}
