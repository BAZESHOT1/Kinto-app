/**
 * Тайминги и пружины auth-дизайн-системы.
 *
 * Единый источник для всех экранов входа/регистрации/восстановления: карточка,
 * логотип, поля, переключатели шагов и кнопки двигаются согласованно. Значения
 * намеренно спокойнее общих motion-токенов (банковское приложение, а не чат):
 * никаких резких отскоков, только мягкие пружины и короткие фейды.
 *
 * Правило (react-native-design): движение (сдвиг/масштаб/высота) — пружиной,
 * прозрачность и прогресс — таймингом. Все значения крутятся в Reanimated на
 * UI-потоке; потребители обязаны уважать reduced-motion и режим качества
 * «Скорость» через useEffectiveReduceMotion()/useMotionScale(): при reduced
 * анимации становятся мгновенными, а не просто быстрее.
 */
import { motion, springConfig, type SpringConfig } from '../../theme/motion';
import { useEffectiveReduceMotion } from '../../theme/perf';

/** Пружины auth-слоя (формат общих motion-токенов). */
export const authSprings: {
  card: SpringConfig;
  logo: SpringConfig;
  field: SpringConfig;
  step: SpringConfig;
  eye: SpringConfig;
  press: SpringConfig;
} = {
  /** Въезд стеклянной карточки: мягко, почти без отскока. */
  card: { damping: 24, stiffness: 220, mass: 0.9 },
  /** Логотип: чуть живее, с лёгким перелётом. */
  logo: { damping: 15, stiffness: 170, mass: 0.9 },
  /** Поля и мелкие элементы: быстрый отклик без раскачки. */
  field: { damping: 26, stiffness: 300, mass: 0.8 },
  /** Морф высоты/шагов и индикаторов: критическое демпфирование. */
  step: { damping: 30, stiffness: 320, mass: 0.9 },
  /** Глазок пароля: короткий упругий переворот. */
  eye: { damping: 20, stiffness: 340, mass: 0.7 },
  /** Нажатие основной кнопки. */
  press: { damping: 20, stiffness: 420, mass: 0.6 },
};

export const authMotion = {
  springs: authSprings,
  /** Шаг stagger-входа полей. */
  staggerStepMs: motion.staggerStepMs,
  /** Кроссфейд контента шага: старый уходит, новый приходит. */
  stepOutMs: 150,
  stepInMs: 210,
  /** Морф высоты контейнера шага. */
  heightMs: 300,
  /** Плавающий label / focus-ring. */
  focusMs: 180,
  /** Одна «восьмёрка» shake ошибки. */
  shakeMs: 42,
  /** Вход карточки после логотипа. */
  cardDelayMs: 70,
  /** Вход бренда до карточки. */
  brandMs: 320,
} as const;

/** Хук-удобрение: пружины + флаг reduced-motion одним объектом. */
export function useAuthMotion() {
  const reduced = useEffectiveReduceMotion();
  return { reduced, springs: authSprings, config: authMotion };
}

/** Готовый spring-конфиг для withSpring(). */
export function authSpring(token: SpringConfig) {
  return springConfig(token);
}
