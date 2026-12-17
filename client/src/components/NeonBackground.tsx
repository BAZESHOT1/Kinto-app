/**
 * Статичный фоновый слой подложки.
 *
 * Тёмная тема: чистый чёрный фон (theme.background) и два мягких свечения,
 * которые живут в ЭТОМ ЖЕ слое (одно правило одного фона — никаких отдельных
 * оверлеев):
 *  - нижний левый угол — акцент выбранной темы (theme.accent);
 *  - верхний правый — акцент СОСЕДНЕЙ темы из палитры ACCENT_ORDER (следующая
 *    запись, после последней — первая; см. neighborAccent в theme/theme.ts).
 * Свечения низкоальфные (0.16/0.12) и широкие: текст поверх остаётся
 * контрастным. На web это два CSS radial-gradient в одном div; на native —
 * приближение диагональными линейными градиентами, прижатыми к углам
 * (expo-linear-gradient не умеет radial, а svg/новых зависимостей нет).
 *
 * Светлая тема не меняется: прежний тёплый оранжево-лавандовый wash.
 *
 * Слой не анимируется и не перехватывает касания; монтируется один раз первым
 * ребёнком корневого View в app/_layout.tsx — под навигацией и всем контентом
 * (включая auth-экраны и стеклянные поверхности). В облегчённом режиме
 * качества / при motionScale 0 — null: остаётся плоский фон корня.
 */
import React from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useTheme } from '../theme/useTheme';
import { useMotionScale, usePerfReduced } from '../theme/perf';
import { ACCENTS, neighborAccent } from '../theme/theme';
import { useStore } from '../state/useStore';

/** Альфа свечений: мягкий намёк на цвет, не мешающий контрасту текста. */
const GLOW_ALPHA_CURRENT = 0.16;
const GLOW_ALPHA_NEIGHBOR = 0.12;

export function NeonBackground() {
  const theme = useTheme();
  const accentName = useStore((s) => s.accentName);
  const perfReduced = usePerfReduced();
  const motionScale = useMotionScale();
  if (perfReduced || motionScale === 0) return null;

  if (!theme.dark) {
    // Светлая тема без изменений: тёплая дымка сверху-справа в лаванду снизу-слева.
    return (
      <LinearGradient
        pointerEvents="none"
        colors={['rgba(245,166,35,0.04)', 'rgba(245,166,35,0)', 'rgba(124,108,255,0)', 'rgba(124,108,255,0.05)']}
        locations={[0, 0.45, 0.55, 1]}
        start={{ x: 1, y: 0 }}
        end={{ x: 0, y: 1 }}
        dither
        style={StyleSheet.absoluteFill}
      />
    );
  }

  const current = ACCENTS[accentName]?.color ?? theme.accent;
  const neighbor = ACCENTS[neighborAccent(accentName)]?.color ?? current;

  if (Platform.OS === 'web') {
    // Один фоновый слой: два радиальных свечения в углах поверх чёрного корня.
    const background =
      `radial-gradient(58% 58% at 0% 100%, ${withAlpha(current, GLOW_ALPHA_CURRENT)} 0%, ${withAlpha(current, 0)} 70%), ` +
      `radial-gradient(52% 52% at 100% 0%, ${withAlpha(neighbor, GLOW_ALPHA_NEIGHBOR)} 0%, ${withAlpha(neighbor, 0)} 70%)`;
    return React.createElement('div', {
      'aria-hidden': true,
      style: {
        position: 'absolute',
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
        pointerEvents: 'none',
        background,
      },
    });
  }

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <CornerGlow color={current} corner="bottomLeft" />
      <CornerGlow color={neighbor} corner="topRight" />
    </View>
  );
}

/** Угловое свечение для native: диагональный градиент в прямоугольнике у угла. */
function CornerGlow({ color, corner }: { color: string; corner: 'bottomLeft' | 'topRight' }) {
  const bottomLeft = corner === 'bottomLeft';
  const alpha = bottomLeft ? GLOW_ALPHA_CURRENT : GLOW_ALPHA_NEIGHBOR;
  return (
    <View pointerEvents="none" style={[styles.glow, bottomLeft ? styles.glowBottomLeft : styles.glowTopRight]}>
      <LinearGradient
        pointerEvents="none"
        colors={[withAlpha(color, alpha), withAlpha(color, 0.05), withAlpha(color, 0.015), withAlpha(color, 0)]}
        locations={[0, 0.4, 0.7, 1]}
        start={bottomLeft ? { x: 0, y: 1 } : { x: 1, y: 0 }}
        end={bottomLeft ? { x: 1, y: 0 } : { x: 0, y: 1 }}
        style={StyleSheet.absoluteFill}
      />
    </View>
  );
}

/** #RRGGBB → rgba(...); прочие форматы (rgba-токены) при нулевой альфе → прозрачный. */
function withAlpha(color: string, a: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(color);
  if (m) {
    const n = parseInt(m[1], 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
  }
  return a === 0 ? 'rgba(0,0,0,0)' : color;
}

const styles = StyleSheet.create({
  glow: { position: 'absolute', width: '85%', height: '70%' },
  glowBottomLeft: { left: 0, bottom: 0 },
  glowTopRight: { right: 0, top: 0 },
});
