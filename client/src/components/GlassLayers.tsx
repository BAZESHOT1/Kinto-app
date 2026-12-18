/**
 * Общие слои универсального «жидкого стекла» Kinto.
 *
 * Один и тот же вид на всех платформах:
 *  - фон: размытие (web backdrop-filter / expo-blur) ЛИБО плотная заливка;
 *  - спекулярный блик сверху, внутренний отблеск и градиентная кромка
 *    (имитация преломления) поверх фона;
 *  - тонкое внутреннее кольцо-обводка.
 *
 * Бюджет размытий ограничивает число одновременных backdrop-слоёв на экран:
 * док/шапка/меню бронируют слоты high, карточки настроек и списков — normal,
 * строки длинных списков — low (или blur={false}). Это защищает Android от
 * десятков вложенных BlurView в одном списке.
 */
import React from 'react';
import { Platform, StyleSheet, View, type ViewProps } from 'react-native';
import { BlurView } from 'expo-blur';
import { LinearGradient } from 'expo-linear-gradient';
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
 * Тёмная тема именно притемняет поверхность, а не выбеливает её: холодный
 * почти чёрный тинт (rgb 10,12,20) с прозрачностью ~35% и почти без белой
 * плёнки поверх. Светлая тема остаётся светлой (белый тинт и плотная заливка).
 *
 * Тинт задаётся hex-ом RRGGBBAA, а не rgba(): нативный UIColor-проп iOS
 * принимает hex, а тот же тинт уходит и в web/Android-слои.
 */
export const LIQUID_TINT_DARK = '#0A0C1459'; // rgba(10,12,20,0.35)
export const LIQUID_TINT_LIGHT = '#FFFFFF14';
export const LIQUID_FILL_DARK = 'rgba(255,255,255,0.02)';
export const LIQUID_FILL_LIGHT = 'rgba(255,255,255,0.48)';

/**
 * Блики жидкого стекла: спекулярная кромка, верхний отблеск и внутреннее
 * кольцо. compact (строки списков) убирает угловой отблеск, оставляя кромку,
 * верхний блик и кольцо.
 *
 * В тёмной теме блики приглушены: белые градиенты поверх тёмной тонировки
 * снова «выбеливали» стекло. Кромка и кольцо остаются заметными, чтобы
 * граница поверхности читалась на чёрном фоне.
 */
export function GlassHighlights({
  radius = 0,
  dark,
  compact = false,
  intensity = 1,
}: {
  radius?: number;
  dark: boolean;
  compact?: boolean;
  intensity?: number;
}) {
  const edge = dark
    ? (['rgba(255,255,255,0.10)', 'rgba(255,255,255,0.015)', 'rgba(255,255,255,0.06)'] as const)
    : (['rgba(255,255,255,0.85)', 'rgba(255,255,255,0.05)', 'rgba(16,24,40,0.08)'] as const);
  const top = dark
    ? `rgba(255,255,255,${0.12 * intensity})`
    : `rgba(255,255,255,${0.5 * intensity})`;
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: radius, overflow: 'hidden' }]}>
      {/* Преломление по кромке: диагональный градиент от верхнего левого угла. */}
      <LinearGradient
        colors={edge}
        locations={[0, 0.45, 1]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={StyleSheet.absoluteFill}
      />
      {/* Спекулярный блик сверху: яркая полоса, гаснущая к середине. */}
      <LinearGradient
        colors={[top, 'rgba(255,255,255,0)']}
        start={{ x: 0.5, y: 0 }}
        end={{ x: 0.5, y: 1 }}
        style={{ position: 'absolute', left: 0, right: 0, top: 0, height: '40%' }}
      />
      {compact ? null : (
        /* Внутренний отблеск в верхнем левом углу. */
        <LinearGradient
          colors={[`rgba(255,255,255,${(dark ? 0.06 : 0.22) * intensity})`, 'rgba(255,255,255,0)']}
          start={{ x: 0, y: 0 }}
          end={{ x: 0.7, y: 0.6 }}
          style={{ position: 'absolute', left: 0, top: 0, width: '72%', height: '58%' }}
        />
      )}
      {/* Тонкое внутреннее кольцо: читаемая грань стекла. */}
      <View
        style={[
          StyleSheet.absoluteFillObject,
          {
            borderRadius: Math.max(0, radius - 1),
            borderWidth: 1,
            borderColor: dark ? 'rgba(255,255,255,0.08)' : 'rgba(255,255,255,0.55)',
          },
        ]}
      />
    </View>
  );
}

export interface UniversalGlassSurfaceProps extends ViewProps {
  /** Радиус скругления: по нему обрезаются размытие и блики. */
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
  /** Выключить размытие, оставив заливку и блики (строки списков). */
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

  const tintFill = fill ?? (dark ? 'rgba(255,255,255,0.03)' : 'rgba(255,255,255,0.38)');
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
      {/* Блики имеют смысл только у ограниченной скруглённой поверхности:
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
