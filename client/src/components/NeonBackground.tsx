/**
 * Статичный NEON-слой подложки: диагональный wash оранжевый (верхний правый угол)
 * → прозрачная середина → фиолетовый (нижний левый угол), поверх плоского
 * theme.background корня. Даёт тёмной теме глубину вместо плоского чёрного,
 * светлой — тёплую/лавандовую дымку вместо стерильного белого.
 *
 * Слой не анимируется и не перехватывает касания; монтируется один раз первым
 * ребёнком корневого View в app/_layout.tsx — под навигацией и всем контентом
 * (включая auth-экраны и стеклянные поверхности: Glass поверх него ожидаемо
 * подхватывает оттенок). В облегчённом режиме качества / при motionScale 0 —
 * null: остаётся плоский тонированный фон корня, градиент там не платим.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useTheme } from '../theme/useTheme';
import { useMotionScale, usePerfReduced } from '../theme/perf';

export function NeonBackground() {
  const theme = useTheme();
  const perfReduced = usePerfReduced();
  const motionScale = useMotionScale();
  if (perfReduced || motionScale === 0) return null;

  // 4 стопа: оранжевый фейдится в прозрачный, затем из прозрачного нарастает фиолетовый —
  // без интерполяции между чужими hue при ненулевой альфе.
  const colors = theme.dark
    ? (['rgba(245,166,35,0.06)', 'rgba(245,166,35,0)', 'rgba(124,108,255,0)', 'rgba(124,108,255,0.08)'] as const)
    : (['rgba(245,166,35,0.04)', 'rgba(245,166,35,0)', 'rgba(124,108,255,0)', 'rgba(124,108,255,0.05)'] as const);

  return (
    <LinearGradient
      pointerEvents="none"
      colors={colors}
      locations={[0, 0.45, 0.55, 1]}
      start={{ x: 1, y: 0 }}
      end={{ x: 0, y: 1 }}
      dither
      style={StyleSheet.absoluteFill}
    />
  );
}
