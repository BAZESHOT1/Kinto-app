/**
 * Стеклянная поверхность Kinto.
 *
 * Единый слой стекла для поиска, кнопок создания чата, навбара, меню, карточек
 * настроек и панелей:
 *  - вариант «Жидкое стекло» (liquid) на ВСЕХ платформах: на iOS 26 с нативной
 *    вью — UIGlassEffect, иначе собственные слои (размытие + спекулярная кромка,
 *    внутренний отблеск и градиент преломления, см. GlassLayers);
 *  - вариант «Классический» (brand) — прежнее плоское матовое стекло.
 *
 * Размытие всегда обрезается по радиусу контейнера (`overflow: 'hidden'`).
 * Режим качества НЕ меняет вариант: «Скорость» убирает только backdrop-размытие
 * (плотная заливка + блики остаются), а число одновременных размытий на экран
 * ограничено бюджетом (priority: high для дока/шапки/меню, low для строк).
 * Исключение — жидкий вариант: он всегда рисуется полностью (см. LiquidGlass),
 * потому что «Скорость» превращала стекло в плотную заливку и убивала вид.
 */
import React from 'react';
import { Platform, StyleSheet, View, type ViewProps } from 'react-native';
import { BlurView } from './AppBlur';
import { useTheme } from '../theme/useTheme';
import { NATIVE_BLUR_OK } from './blurSupport';
import { LiquidGlass, useLiquidGlass } from './liquidGlass';
import { useGlassBlurSlot, type GlassBlurPriority } from './GlassLayers';
import { usePerfReduced } from '../theme/perf';

export const GLASS_BORDER = 'rgba(255, 255, 255, 0.10)';
/** Заливка кнопок шапки: 12% белого. */
export const GLASS_FILL_BUTTON = 'rgba(255, 255, 255, 0.08)';
/** Заливка навбара: 6% белого поверх размытия. */
export const GLASS_FILL_DOCK = 'rgba(255, 255, 255, 0.06)';
/** Фон закреплённых чатов: 6% белого. */
export const PINNED_SURFACE = 'rgba(255, 255, 255, 0.06)';

/*
 * Жидкое стекло: заливка заметно ниже классической (меньше «белой плёнки»),
 * зато нативная вью переключается на материал .clear, а GlassHighlights
 * усиливает кромку и верхний блик. Итог: прозрачнее, но с более сильным
 * преломлением по краю. Тинт слегка притемняет тёмную тему и выбеливает
 * светлую, чтобы текст оставался читаемым на любом фоне.
 */
export const LIQUID_FILL_DARK = 'rgba(255, 255, 255, 0.045)';
export const LIQUID_FILL_LIGHT = 'rgba(255, 255, 255, 0.48)';
// Нативный UIColor-проп принимает hex (RRGGBBAA), а не rgba(): 0x2E ≈ 18%, 0x14 ≈ 8%.
export const LIQUID_TINT_DARK = '#0E10182E';
export const LIQUID_TINT_LIGHT = '#FFFFFF14';

export type GlassPriority = GlassBlurPriority;

type GlassProps = ViewProps & {
  /** Заливка поверх размытия (процент белого). */
  fill?: string;
  /** Радиус скругления: по нему же обрезается размытие. */
  radius?: number;
  /** Цвет тонкой обводки. */
  borderColor?: string;
  /** Толщина обводки. */
  borderWidth?: number;
  /** Интенсивность размытия (1–100). */
  intensity?: number;
  /** Тон материала iOS. */
  tint?: 'light' | 'dark' | 'default';
  /** Полностью прозрачная поверхность: без размытия, заливки и обводки. */
  transparent?: boolean;
  /** Приоритет в бюджете размытий: high — док/шапка/меню, low — строки списков. */
  priority?: GlassBlurPriority;
  /** Выключить backdrop-размытие, оставив заливку и блики (длинные списки). */
  blur?: boolean;
};

export function Glass({
  children,
  style,
  fill = GLASS_FILL_DOCK,
  radius = 20,
  borderColor = GLASS_BORDER,
  borderWidth = 1,
  intensity = 72,
  tint,
  transparent = false,
  priority = 'normal',
  blur = true,
  ...rest
}: GlassProps) {
  const theme = useTheme();
  const liquid = useLiquidGlass();
  const perfReduced = usePerfReduced();
  const web = Platform.OS === 'web';
  const light = !theme.dark;

  // Светлая тема: светлое стекло (белая заливка, светлое размытие, тёмная тонкая обводка).
  // Белые полупрозрачные заливки тёмной темы переводим в их светлый аналог.
  const lightFill = (value: string) => {
    const m = /^rgba\(255,\s*255,\s*255,\s*([0-9.]+)\)$/.exec(value.replace(/\s+/g, ' ').trim());
    if (!m) return value;
    return `rgba(255,255,255,${Math.min(0.92, 0.6 + Number(m[1]) * 2)})`;
  };
  const effFill = light ? lightFill(fill) : fill;
  const effBorder = light && borderColor === GLASS_BORDER ? 'rgba(16,24,40,0.06)' : borderColor;
  const effTint = tint ?? (light ? 'light' : 'dark');
  // Жидкая заливка заменяет только нейтральные «белые» заливки стекла:
  // семантические цвета (акцент отправки, опасность) остаются как передали.
  const neutralFill = fill === GLASS_FILL_DOCK || fill === GLASS_FILL_BUTTON || fill === PINNED_SURFACE;
  const liquidFill = neutralFill ? (light ? LIQUID_FILL_LIGHT : LIQUID_FILL_DARK) : effFill;
  const liquidTint = light ? LIQUID_TINT_LIGHT : LIQUID_TINT_DARK;
  // В светлой теме кромку делает тёмная тонкая линия (белые блики только слепили бы).
  const liquidBorder = light && borderColor === GLASS_BORDER ? 'rgba(16,24,40,0.10)' : effBorder;

  // Жидкий вариант не слушает «Скорость»: он всегда рисуется полностью.
  const blurEnabled = !transparent && blur && (liquid || !perfReduced) && (web || NATIVE_BLUR_OK);
  // Слот занимает только классическая ветка: жидкая делегирует отрисовку
  // LiquidGlass, который ведёт собственный бюджет (иначе слот «съедался» бы дважды).
  const blurSlot = useGlassBlurSlot(!liquid && blurEnabled, priority);
  const showBlur = blurEnabled && blurSlot;

  if (transparent) {
    return (
      <View
        {...rest}
        style={[
          styles.base,
          { borderRadius: radius, borderWidth: 0, borderColor: 'transparent', backgroundColor: 'transparent' },
          style,
        ]}
      >
        {children}
      </View>
    );
  }

  /* Жидкое стекло: вся отрисовка в LiquidGlass (нативная iOS или общие слои). */
  if (liquid) {
    return (
      <LiquidGlass
        {...rest}
        style={[{ borderRadius: radius, borderWidth, borderColor: liquidBorder, overflow: 'hidden' }, style]}
        radius={radius}
        scheme={theme.dark ? 'dark' : 'light'}
        fill={liquidFill}
        // clear-материал: прозрачнее обычного, но с более сильным преломлением.
        clear
        tint={liquidTint}
        // Интерактивное стекло — только на крупных поверхностях (док, шапка, меню).
        interactive={priority === 'high'}
        intensity={intensity}
        priority={priority}
        blur={blur}
      >
        {children}
      </LiquidGlass>
    );
  }

  /* Классический вариант: прежнее плоское матовое стекло. */
  const solidFill = perfReduced
    ? theme.glassStrong
    : light
      ? 'rgba(244,246,250,0.86)'
      : 'rgba(22,24,30,0.82)';
  return (
    <View
      {...rest}
      style={[
        styles.base,
        {
          borderRadius: radius,
          borderWidth,
          borderColor: effBorder,
          backgroundColor: showBlur
            ? web
              ? light
                ? 'rgba(255, 255, 255, 0.65)'
                : 'rgba(10, 10, 12, 0.50)'
              : 'transparent'
            : solidFill,
          ...(showBlur && web
            ? ({
                backdropFilter: 'blur(32px) saturate(1.6)',
                WebkitBackdropFilter: 'blur(20px) saturate(1.5)',
              } as object)
            : null),
        },
        style,
      ]}
    >
      {showBlur && !web ? (
        <BlurView
          intensity={intensity}
          tint={effTint}
          experimentalBlurMethod={Platform.OS === 'android' ? 'dimezisBlurView' : undefined}
          style={StyleSheet.absoluteFill}
          pointerEvents="none"
        />
      ) : null}
      {/* Заливка поверх стекла: задаёт точный процент белого. */}
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: effFill }]} />
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  // overflow: hidden — ключ к скруглённому стеклу без квадратных углов.
  base: { overflow: 'hidden' },
});
