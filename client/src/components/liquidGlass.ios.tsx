/** Нативное «жидкое стекло» iOS 26 (modules/klinto-glass). */
import React from 'react';
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core';
import { useStore } from '../state/useStore';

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
 * Это гейт для ПУНКТА НАСТРОЕК «Жидкое стекло»: true только когда эффект есть.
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
 * лучше нативное размытие, чем пустая/плоская заливка. Настройка варианта
 * при этом остаётся под LIQUID_GLASS_SUPPORTED.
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

const NativeGlass: React.ComponentType<LiquidGlassProps> | null = NATIVE_GLASS_VIEW
  ? requireNativeViewManager<LiquidGlassProps>('KlintoGlass')
  : null;

/** Включено ли стекло сейчас: устройство умеет и пользователь не выбрал фирменный вид. */
export function useLiquidGlass(): boolean {
  const variant = useStore((s) => s.uiVariant);
  return LIQUID_GLASS_RENDER && variant === 'liquid';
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
