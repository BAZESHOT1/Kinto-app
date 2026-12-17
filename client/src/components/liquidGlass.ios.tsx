/** Нативное «жидкое стекло» iOS 26 (modules/klinto-glass). */
import React from 'react';
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core';
import { useStore } from '../state/useStore';

const native = requireOptionalNativeModule<{ isAvailable?: boolean }>('KlintoGlass');
/**
 * Нативный эффект iOS 26 доступен.
 *
 * Основной источник — константа isAvailable из Swift (там же проверка SDK
 * сборки). Но JS может обновиться по OTA поверх старого нативного бинарника,
 * где константы ещё нет: тогда решаем по версии ОС и наличию самой вью, иначе
 * «Жидкое стекло» навсегда оставалось бы выключенным без повторной проверки.
 */
const iosMajor = (() => {
  const raw = String(Platform.Version ?? '');
  const major = Number.parseInt(raw.split('.')[0] ?? '', 10);
  return Number.isFinite(major) ? major : 0;
})();
export const LIQUID_GLASS_SUPPORTED = Boolean(
  native && (native.isAvailable ?? (Platform.OS === 'ios' && iosMajor >= 26)),
);
/**
 * Нативная вью модуля есть на любой iOS: на старых ОС она рисует обычный
 * материал с маской (прогрессивное размытие работает и там).
 */
export const NATIVE_GLASS_VIEW = Boolean(native);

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
