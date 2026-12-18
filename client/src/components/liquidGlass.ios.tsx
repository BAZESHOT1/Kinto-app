/**
 * «Жидкое стекло» iOS: нативный UIGlassEffect iOS 26 (modules/klinto-glass),
 * а на старых iOS / без нативной вью — те же универсальные слои, что на web и
 * Android (размытие + блики, см. GlassLayers).
 */
import React from 'react';
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core';
import { useStore } from '../state/useStore';
import { useTheme } from '../theme/useTheme';
import {
  GlassHighlights,
  LIQUID_TINT_DARK,
  UniversalGlassSurface,
  type UniversalGlassSurfaceProps,
} from './GlassLayers';

const native = requireOptionalNativeModule<{ isAvailable?: boolean }>('KlintoGlass');
// Нативный стеклянный контейнер живёт в отдельном модуле: Expo Modules держит
// только одну View-дефиницию на модуль.
const nativeContainer = requireOptionalNativeModule<{ isAvailable?: boolean }>('KlintoGlassContainer');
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
/**
 * UIGlassContainerEffect доступен: несколько стеклянных элементов могут
 * сливаться в один силуэт (нативная анимация стекла дока навигации).
 */
export const NATIVE_GLASS_CONTAINER_VIEW = Boolean(
  NATIVE_GLASS_VIEW && nativeContainer?.isAvailable === true,
);

/** Диагностика гейта (для отчёта/логов, не влияет на рендер). */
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
    iosMajor,
    nativeModule: NATIVE_GLASS_VIEW,
    nativeIsAvailable: native?.isAvailable,
    nativeContainer: nativeContainer?.isAvailable,
    supported: LIQUID_GLASS_SUPPORTED,
    renderNative: LIQUID_GLASS_RENDER,
  };
}

export interface LiquidGlassProps extends UniversalGlassSurfaceProps {
  /** Интерактивное нативное стекло: реагирует на касание (кнопки, вкладки). */
  interactive?: boolean;
}

const NativeGlass: React.ComponentType<{
  radius?: number;
  clear?: boolean;
  tint?: string;
  scheme?: 'light' | 'dark';
  fade?: 'top' | 'bottom' | 'left' | 'right';
  material?: 'glass' | 'blur';
  interactive?: boolean;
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
 *
 * В жидком варианте режим качества НЕ применяется: «Скорость» оставляла бы
 * плотную заливку вместо стекла, а пользователь выбирает именно жидкий вид.
 * Настройка качества продолжает работать только для классического варианта.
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
  interactive,
  priority = 'normal',
  ...rest
}: LiquidGlassProps) {
  const theme = useTheme();
  if (!NativeGlass) {
    return (
      <UniversalGlassSurface
        style={style}
        pointerEvents={pointerEvents}
        radius={radius}
        fill={fill}
        scheme={scheme}
        fade={fade}
        material={material}
        priority={priority}
        {...rest}
      >
        {children}
      </UniversalGlassSurface>
    );
  }
  const { intensity: _intensity, blur: _blur, ...viewProps } = rest;
  const dark = scheme ? scheme === 'dark' : theme.dark;
  // Прямые пользователи LiquidGlass (карточки, панели, профиль) не передают
  // тинт. В тёмной теме подставляем тёмный, иначе нативное стекло остаётся
  // слишком светлым; светлая тема сохраняет прежний вид.
  const effectiveTint = tint ?? (dark ? LIQUID_TINT_DARK : undefined);
  return (
    <View {...viewProps} style={style} pointerEvents={pointerEvents}>
      <NativeGlass
        radius={radius}
        clear={clear}
        tint={effectiveTint}
        scheme={scheme}
        fade={fade}
        material={material}
        interactive={interactive}
        style={StyleSheet.absoluteFill}
        pointerEvents="none"
      />
      {fill ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: fill }]} /> : null}
      {/* Усиленная спекулярная кромка и верхний блик: нативное преломление
          остаётся у UIGlassEffect, а читаемость грани добавляем сами. Только
          тёмная тема: в светлой белые градиенты снова «выбеливали» поверхность.
          Строки длинных списков (low) блики не получают — важен бюджет кадров. */}
      {radius > 0 && priority !== 'low' && dark ? (
        <GlassHighlights radius={radius} dark intensity={0.95} />
      ) : null}
      {children}
    </View>
  );
}

/** Геометрия дока для нативного стеклянного фона. */
export interface LiquidGlassDockProps {
  /** Число вкладок в доке. */
  count: number;
  /** Индекс активной вкладки (-1 — нет активной). */
  activeIndex: number;
  /** Ширина слота вкладки; 0 — поровну из ширины контейнера. */
  itemWidth?: number;
  itemHeight?: number;
  gap?: number;
  padding?: number;
  radius?: number;
  /** Дистанция слияния стеклянных элементов (UIGlassContainerEffect.spacing). */
  spacing?: number;
  scheme?: 'light' | 'dark';
  tint?: string;
  interactive?: boolean;
  /** Совместимость: перелёт индикатора анимирует React-слой, фон статичен. */
  animated?: boolean;
  style?: StyleProp<ViewStyle>;
  children?: React.ReactNode;
}

const NativeGlassContainer: React.ComponentType<{
  count?: number;
  activeIndex?: number;
  itemWidth?: number;
  itemHeight?: number;
  gap?: number;
  padding?: number;
  radius?: number;
  spacing?: number;
  scheme?: 'light' | 'dark';
  tint?: string;
  interactive?: boolean;
  animated?: boolean;
  style?: unknown;
  pointerEvents?: string;
}> | null = NATIVE_GLASS_CONTAINER_VIEW ? requireNativeViewManager('KlintoGlassContainer') : null;

/**
 * Док навигации на нативном стекле: Swift-контейнер держит
 * UIGlassContainerEffect с ОДНОЙ стеклянной пилюлей на весь док (та же
 * геометрия, что у классического Glass). Дети (подсветка активной вкладки и
 * кнопки) остаются обычными React-вью поверх стекла.
 */
export function LiquidGlassDock({
  children,
  style,
  count,
  activeIndex,
  itemWidth = 0,
  itemHeight = 0,
  gap = 0,
  padding = 0,
  radius = 0,
  spacing = 20,
  scheme,
  tint,
  interactive = true,
  animated = true,
}: LiquidGlassDockProps) {
  return (
    <View style={style} pointerEvents="box-none">
      {NativeGlassContainer ? (
        <NativeGlassContainer
          count={count}
          activeIndex={activeIndex}
          itemWidth={itemWidth}
          itemHeight={itemHeight}
          gap={gap}
          padding={padding}
          radius={radius}
          spacing={spacing}
          scheme={scheme}
          tint={tint}
          interactive={interactive}
          animated={animated}
          style={StyleSheet.absoluteFill}
          pointerEvents="none"
        />
      ) : null}
      {children}
    </View>
  );
}

/** Есть ли нативный контейнер для дока и включён ли жидкий вариант. */
export function useNativeGlassDock(): boolean {
  const variant = useStore((s) => s.uiVariant);
  return variant === 'liquid' && LIQUID_GLASS_RENDER && NATIVE_GLASS_CONTAINER_VIEW;
}
