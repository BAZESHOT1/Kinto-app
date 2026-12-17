/**
 * «Жидкое стекло» iOS: нативный UIGlassEffect iOS 26 (modules/klinto-glass),
 * а на старых iOS / без нативной вью — те же универсальные слои, что на web и
 * Android (размытие + блики, см. GlassLayers).
 */
import React from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core';
import { useStore } from '../state/useStore';
import { usePerfReduced } from '../theme/perf';
import {
  UniversalGlassSurface,
  type UniversalGlassSurfaceProps,
} from './GlassLayers';

const native = requireOptionalNativeModule<{ isAvailable?: boolean }>('KlintoGlass');
const iosMajor = (() => {
  const raw = String(Platform.Version ?? '');
  const major = Number.parseInt(raw.split('.')[0] ?? '', 10);
  return Number.isFinite(major) ? major : 0;
})();
const ios26 = Platform.OS === 'ios' && iosMajor >= 26;

/**
 * Нативная вью модуля есть в этом бинарнике. Если модуль не попал в сборку
 * (старый бинарник + новый JS по OTA), рисовать стекло нечем: остаётся BlurView.
 */
export const NATIVE_GLASS_VIEW = Boolean(native);
/**
 * UIGlassEffect реально доступен (iOS 26+ и SDK сборки умеет его вызвать).
 * Это гейт для НАСТРОЙКИ «Жидкое стекло»: true только когда эффект есть.
 *
 * isAvailable приходит константой из Swift. Если её нет в старом бинарнике,
 * решаем по версии ОС; если она есть, но false (сборка старым SDK) — не врём.
 */
export const LIQUID_GLASS_SUPPORTED = Boolean(
  NATIVE_GLASS_VIEW && (native?.isAvailable === true || (native?.isAvailable === undefined && ios26)),
);
/**
 * Рендерить ли нативную вью. Отличается от LIQUID_GLASS_SUPPORTED: сама вью
 * умеет деградировать до обычного материала (UIBlurEffect), поэтому при
 * наличии модуля она рисуется и тогда, когда UIGlassEffect недоступен, —
 * лучше нативное размытие, чем пустая/плоская заливка.
 */
export const LIQUID_GLASS_RENDER = Boolean(NATIVE_GLASS_VIEW && ios26);

/** Диагностика гейта (для отчёта/логов, не влияет на рендер). */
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
    iosMajor,
    nativeModule: NATIVE_GLASS_VIEW,
    nativeIsAvailable: native?.isAvailable,
    supported: LIQUID_GLASS_SUPPORTED,
    renderNative: LIQUID_GLASS_RENDER,
  };
}

export interface LiquidGlassProps extends UniversalGlassSurfaceProps {}

const NativeGlass: React.ComponentType<{
  radius?: number;
  clear?: boolean;
  tint?: string;
  scheme?: 'light' | 'dark';
  fade?: 'top' | 'bottom' | 'left' | 'right';
  material?: 'glass' | 'blur';
  style?: unknown;
  pointerEvents?: string;
}> | null = NATIVE_GLASS_VIEW ? requireNativeViewManager('KlintoGlass') : null;

/**
 * Включено ли «жидкое стекло»: выбор пользователя И iOS 26+ с нативной вью
 * (UIGlassEffect). На старых iOS всегда классическое стекло.
 */
export function useLiquidGlass(): boolean {
  const variant = useStore((s) => s.uiVariant);
  return variant === 'liquid' && LIQUID_GLASS_RENDER;
}

/**
 * Стекло — фон контейнера: размеры, отступы и касания остаются у обычного View.
 * На iOS 26 с нативной вью рисуется UIGlassEffect; иначе — универсальные слои.
 */
export function LiquidGlass({
  children,
  style,
  radius = 0,
  pointerEvents,
  fill,
  clear,
  tint,
  scheme,
  fade,
  material,
  ...rest
}: LiquidGlassProps) {
  // «Скорость»: нативное стекло не ставим — остаются плотная заливка, блики и
  // кромка (вид варианта сохраняется, backdrop-эффектов нет).
  const perfReduced = usePerfReduced();
  if (!NativeGlass || perfReduced) {
    return (
      <UniversalGlassSurface
        style={style}
        pointerEvents={pointerEvents}
        radius={radius}
        fill={fill}
        scheme={scheme}
        fade={fade}
        material={material}
        {...rest}
      >
        {children}
      </UniversalGlassSurface>
    );
  }
  const { intensity: _intensity, priority: _priority, blur: _blur, ...viewProps } = rest;
  return (
    <View {...viewProps} style={style} pointerEvents={pointerEvents}>
      <NativeGlass
        radius={radius}
        clear={clear}
        tint={tint}
        scheme={scheme}
        fade={fade}
        material={material}
        style={StyleSheet.absoluteFill}
        pointerEvents="none"
      />
      {fill ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: fill }]} /> : null}
      {children}
    </View>
  );
}
