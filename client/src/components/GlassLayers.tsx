/**
 * Общие слои универсального «жидкого стекла» Kinto.
 *
 * Один и тот же вид на всех платформах:
 *  - фон: размытие (web backdrop-filter / expo-blur) ЛИБО плотная заливка;
 *  - тонкая кромка для определения границы поверхности: световые блики
 *    (верхний отблеск, угловой глеам, внутреннее кольцо) убраны.
 *
 * Бюджет размытий ограничивает число одновременных backdrop-слоёв на экран:
 * док/шапка/меню бронируют слоты high, карточки настроек и списков — normal,
 * строки длинных списков — low (или blur={false}). Это защищает Android от
 * десятков вложенных BlurView в одном списке.
 */
import React from 'react';
import { Platform, StyleSheet, View, type ViewProps } from 'react-native';
import { BlurView } from 'expo-blur';
import { useTheme } from '../theme/useTheme';
import { usePerfReduced } from '../theme/perf';
import { NATIVE_BLUR_OK } from './blurSupport';

/** Приоритет поверхности в бюджете размытий. */
export type GlassBlurPriority = 'high' | 'normal' | 'low';

/**
 * Сколько backdrop-слоёв одновременно разрешено на экран.
 * high — док, шапка, открытые меню; normal — карточки; low — строки списков.
 */
const BLUR_CAPS: Record<GlassBlurPriority, number> = Platform.select({
  android: { high: 3, normal: 2, low: 1 },
  web: { high: 4, normal: 5, low: 1 },
  default: { high: 4, normal: 6, low: 1 },
}) as Record<GlassBlurPriority, number>;

const activeBlurs: Record<GlassBlurPriority, number> = { high: 0, normal: 0, low: 0 };

/**
 * Слот на размытие: true, пока в бюджете своего приоритета есть место.
 * Освобождается при размонтировании. Если слот не достался, поверхность
 * рисуется плотной заливкой с бликами (вид варианта сохраняется).
 */
export function useGlassBlurSlot(enabled: boolean, priority: GlassBlurPriority = 'normal'): boolean {
  const [granted, setGranted] = React.useState(false);
  React.useEffect(() => {
    if (!enabled) {
      setGranted(false);
      return undefined;
    }
    if (activeBlurs[priority] >= BLUR_CAPS[priority]) {
      setGranted(false);
      return undefined;
    }
    activeBlurs[priority] += 1;
    setGranted(true);
    return () => {
      activeBlurs[priority] = Math.max(0, activeBlurs[priority] - 1);
    };
  }, [enabled, priority]);
  return granted;
}

/*
 * Тонировка и заливка жидкого стекла.
 *
 * Белая плёнка и тонировка убраны: поверхность остаётся нейтральной в обеих
 * темах, вид делает преломление материала (UIGlassEffect на iOS 26, размытие
 * на остальных платформах) и тонкая кромка. Заливка почти прозрачна, чтобы
 * даже fallback без нативного стекла не выбеливал фон.
 *
 * Тинт задаётся hex-ом RRGGBBAA, а не rgba(): нативный UIColor-проп iOS
 * принимает hex, а тот же тинт уходит и в web/Android-слои. Полностью
 * прозрачный тинт = «не тонировать».
 */
export const LIQUID_TINT_DARK = '#00000000';
export const LIQUID_TINT_LIGHT = '#00000000';
export const LIQUID_FILL_DARK = 'rgba(255,255,255,0.01)';
export const LIQUID_FILL_LIGHT = 'rgba(255,255,255,0.01)';

/**
 * Кромка жидкого стекла. Раньше здесь были спекулярный блик сверху, угловой
 * отблеск и внутреннее кольцо; на iOS они выбеливали поверхность поверх
 * UIGlassEffect, поэтому оставлена только самая тонкая обводка:
 *  - тёмная тема: еле заметная белая линия (граница на чёрном фоне);
 *  - светлая тема: тёмная полупрозрачная линия (белая была бы невидимой).
 *
 * compact/intensity сохранены в API: intensity гасит кромку, compact её не
 * усиливает (бликов больше нет).
 */
export function GlassHighlights({
  radius = 0,
  dark,
  compact: _compact = false,
  intensity = 1,
}: {
  radius?: number;
  dark: boolean;
  compact?: boolean;
  intensity?: number;
}) {
  const border = dark
    ? `rgba(255,255,255,${0.06 * intensity})`
    : `rgba(16,24,40,${0.08 * intensity})`;
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: radius, overflow: 'hidden' }]}>
      {/* Единственный слой: тонкая кромка для определения границы поверхности. */}
      <View
        style={[
          StyleSheet.absoluteFillObject,
          {
            borderRadius: Math.max(0, radius - 1),
            borderWidth: 1,
            borderColor: border,
          },
        ]}
      />
    </View>
  );
}

export interface UniversalGlassSurfaceProps extends ViewProps {
  /** Радиус скругления: по нему обрезаются размытие и кромка. */
  radius?: number;
  /** Тема материала, если нужна не текущая (нативная ветка iOS). */
  scheme?: 'light' | 'dark';
  /** Прогрессивная маска края на web (на native аппроксимируется заливкой). */
  fade?: 'top' | 'bottom' | 'left' | 'right';
  /** 'glass' — полное размытие, 'blur' — умеренное (панели под контентом). */
  material?: 'glass' | 'blur';
  /** Интенсивность размытия expo-blur (1–100), умеренная по умолчанию. */
  intensity?: number;
  /** Заливка поверх размытия. */
  fill?: string;
  /** Приоритет в бюджете размытий. */
  priority?: GlassBlurPriority;
  /** Выключить размытие, оставив заливку и кромку (строки списков). */
  blur?: boolean;
  /** Прозрачный вариант нативного стекла (iOS). */
  clear?: boolean;
  /** Тонировка нативного стекла (iOS). */
  tint?: string;
}

/**
 * Универсальная стеклянная поверхность без нативного стекла.
 * Ровно ОДИН слой размытия на поверхность: web backdrop-filter или expo-blur.
 * В режиме «Скорость», на старом Android и при исчерпанном бюджете размытие
 * заменяется плотной заливкой, но блики и кромка остаются.
 */
export function UniversalGlassSurface({
  children,
  style,
  radius = 0,
  scheme,
  fade,
  material = 'glass',
  intensity = 52,
  fill,
  priority = 'normal',
  blur = true,
  clear: _clear,
  tint: _tint,
  pointerEvents,
  ...rest
}: UniversalGlassSurfaceProps) {
  const theme = useTheme();
  const perfReduced = usePerfReduced();
  const dark = scheme ? scheme === 'dark' : theme.dark;
  const web = Platform.OS === 'web';
  const canBlur = blur && !perfReduced && (web || NATIVE_BLUR_OK);
  const slot = useGlassBlurSlot(canBlur, priority);
  const showBlur = canBlur && slot;

  // Заливки-«плёнки» нет: с размытием поверхность почти прозрачна, вид делает
  // blur и кромка. Без размытия ниже включается плотная подложка solidFill.
  const tintFill = fill ?? 'rgba(255,255,255,0.01)';
  const solidFill = dark ? 'rgba(16,17,24,0.88)' : 'rgba(252,251,249,0.88)';
  const blurPx = material === 'blur' ? 14 : 24;

  const webFilter =
    showBlur && web
      ? ({
          backdropFilter: `blur(${blurPx}px) saturate(1.7)`,
          WebkitBackdropFilter: `blur(${blurPx}px) saturate(1.7)`,
        } as object)
      : null;
  const maskStyle =
    fade && web
      ? ({
          maskImage: fadeMask(fade),
          WebkitMaskImage: fadeMask(fade),
        } as object)
      : null;

  return (
    <View
      {...rest}
      pointerEvents={pointerEvents}
      style={[
        {
          borderRadius: radius,
          overflow: 'hidden',
          // С размытием фон прозрачный/лёгкий, без него — плотный, но всё ещё стеклянный.
          backgroundColor: showBlur ? (web ? tintFill : 'transparent') : solidFill,
        },
        webFilter,
        maskStyle,
        style,
      ]}
    >
      {showBlur && !web ? (
        <BlurView
          intensity={Math.min(60, intensity)}
          tint={dark ? 'dark' : 'light'}
          experimentalBlurMethod={Platform.OS === 'android' ? 'dimezisBlurView' : undefined}
          style={StyleSheet.absoluteFill}
          pointerEvents="none"
        />
      ) : null}
      {showBlur && !web ? (
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: tintFill }]} />
      ) : null}
      {/* Кромка имеет смысл только у ограниченной скруглённой поверхности:
          полноэкранные подложки (radius 0) остаются чистым размытием. */}
      {radius > 0 ? <GlassHighlights radius={radius} dark={dark} compact={priority === 'low'} /> : null}
      {children}
    </View>
  );
}

/** Маска прогрессивного края для web: непрозрачно у края экрана. */
function fadeMask(fade: 'top' | 'bottom' | 'left' | 'right'): string {
  const direction = fade === 'top' ? 'to bottom' : fade === 'bottom' ? 'to top' : fade === 'left' ? 'to right' : 'to left';
  return `linear-gradient(${direction}, #000 0%, rgba(0,0,0,0.75) 35%, rgba(0,0,0,0.35) 70%, transparent 100%)`;
}
