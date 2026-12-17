/**
 * Статичный фоновый слой подложки.
 *
 * Тёмная тема: чистый чёрный фон (theme.background) без свечений. Угловые
 * NEON-свечения (нижний левый — акцент темы, верхний правый — акцент соседней
 * темы) сняты: две широкие градиентные полосы на весь экран дорого стоили
 * композитору на iPhone и не несли функции. Корневой View рисует плоский
 * theme.background, этот слой для тёмной темы ничего не добавляет.
 *
 * Светлая тема не меняется: прежний тёплый оранжево-лавандовый wash
 * (один диагональный LinearGradient).
 *
 * Слой не анимируется и не перехватывает касания; монтируется один раз первым
 * ребёнком корневого View в app/_layout.tsx — под навигацией и всем контентом
 * (включая auth-экраны и стеклянные поверхности). В облегчённом режиме
 * качества / при motionScale 0 wash не рисуется: остаётся плоский фон корня.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useTheme } from '../theme/useTheme';
import { useMotionScale, usePerfReduced } from '../theme/perf';

export function NeonBackground() {
  const theme = useTheme();
  // Тёмная тема: свечений больше нет, фон рисует корневой View.
  if (theme.dark) return null;
  return <LightWash />;
}

/** Светлая тема: прежняя тёплая дымка. Отдельный компонент, чтобы подписки
 *  на perf-сторы не висели в тёмной теме вовсе (ранний return без хуков). */
function LightWash() {
  const perfReduced = usePerfReduced();
  const motionScale = useMotionScale();
  if (perfReduced || motionScale === 0) return null;
  // Тёплая дымка сверху-справа в лаванду снизу-слева.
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
