/**
 * Единые тайминги анимаций в iOS-подобном стиле.
 * Используем мягкие пружины и короткие easing-переходы.
 *
 * Правило: движение (сдвиг/масштаб/свайп) — пружина; тайминг остаётся только
 * для прозрачности и прогресса. Все значения должны крутиться на UI-потоке
 * (Reanimated-ворклеты или RN Animated с useNativeDriver: true).
 */
/** Масштаб/длительности из perf-режима: тяжёлые анимации могут усыновить через scaledDuration/useMotionScale (theme/perf). */
export { getMotionScale, scaledDuration, useMotionScale } from './perf';

export const motion = {
  /** Основная пружина для карточек, меню, кнопок. */
  spring: { type: 'spring' as const, damping: 22, stiffness: 260, mass: 0.9 },
  /** Более мягкая пружина для больших поверхностей. */
  softSpring: { type: 'spring' as const, damping: 26, stiffness: 210, mass: 1 },
  /** Быстрый пружинный отклик на нажатие. */
  pressSpring: { type: 'spring' as const, damping: 18, stiffness: 420, mass: 0.6 },
  /**
   * Въезд строк списков и новых сообщений: почти критическое демпфирование
   * (ζ≈0.91) — движение без заметного отскока, как вставка в Telegram.
   */
  enterSpring: { type: 'spring' as const, damping: 26, stiffness: 240, mass: 0.85 },
  /** Снап свайп-действий: доводим скорость жеста в withSpring.velocity. */
  snapSpring: { type: 'spring' as const, damping: 26, stiffness: 280, mass: 0.8 },
  /** Toast: мягкий вход; выход отдельный короткий fade. */
  toastSpring: { type: 'spring' as const, damping: 24, stiffness: 300, mass: 0.8 },
  /** Переход между страницами навбара (контентная часть; индикатор вкладки живёт в AppNavbar). */
  tabSpring: { type: 'spring' as const, damping: 30, stiffness: 300, mass: 0.9 },
  /** Короткий fade/сдвиг. */
  quick: { type: 'timing' as const, duration: 180 },
  base: { type: 'timing' as const, duration: 240 },
  /** Только прозрачность: короткие фейды без движения. */
  fadeIn: { type: 'timing' as const, duration: 140 },
  fadeOut: { type: 'timing' as const, duration: 120 },
  staggerStepMs: 40,
} as const;

export interface SpringConfig {
  damping: number;
  stiffness: number;
  mass?: number;
}

/**
 * Пружинный конфиг для Reanimated (withSpring не понимает moti-поле type).
 * Moti принимает токен как есть: transition={{ ...motion.enterSpring }}.
 */
export function springConfig(token: SpringConfig): { damping: number; stiffness: number; mass: number } {
  return { damping: token.damping, stiffness: token.stiffness, mass: token.mass ?? 1 };
}
