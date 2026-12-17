/**
 * Анимация перехода между экранами стека.
 *
 * Одно правило: на ОДНУ навигацию — ОДНА анимация.
 *
 *  - native (iOS/Android): движение рисует только нативный стек
 *    react-native-screens (simple_push, 240 мс на iOS в app/(app)/_layout.tsx).
 *    Этот компонент там всегда пассивен: прежний
 *    второй слой (origin: scale+translate+opacity, fade: opacity+translateY)
 *    шёл поверх системного слайда и давал двойную анимацию с рывками.
 *  - web: анимации стека нет, поэтому единственное движение здесь — обычный
 *    push-сдвиг: экран въезжает справа (translateX W → 0), назад уезжает
 *    вправо (0 → W). Без opacity/scale/translateY. `pane` на ПК живёт в правой
 *    колонке и сдвигается на те же 28px, что и раньше.
 *
 * `webOnly` оставлен в типе для совместимости вызовов: теперь поведение
 * одинаковое на всех платформах (на native переход всегда нативный).
 *
 * Выход проигрывается перед router.back() — safeBack() сам находит активный
 * переход (playExit).
 */
import React from 'react';
import { Platform, StyleSheet, useWindowDimensions } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import Animated, { Easing, runOnJS, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useEffectiveReduceMotion } from '../../theme/perf';
import { useIsWide } from '../../theme/useIsWide';
import { registerExit } from './transitionState';

const EASE_OUT = Easing.bezier(0.2, 0.8, 0.2, 1);
const EASE_IN = Easing.bezier(0.4, 0, 1, 1);

/**
 * Длительности входных/выходных анимаций (мс) — единый источник: FLIP-переход
 * аватарки в ChatHeader стартует пружину на ~60% slide-въезда по этой шкале,
 * а не ждёт полной стабилизации рамки. Все виды перехода теперь одна и та же
 * длительность (один стиль движения).
 */
export const SCREEN_TRANSITION_ENTER_MS = { slide: 240, pane: 240, origin: 240, fade: 240 } as const;
export const SCREEN_TRANSITION_EXIT_MS = { slide: 180, pane: 180, origin: 180, fade: 180 } as const;

/** Вид перехода сохранён в API; движение у всех одно — горизонтальный сдвиг. */
export type TransitionKind = 'slide' | 'pane' | 'origin' | 'fade';

export function ScreenTransition({
  kind,
  children,
}: {
  kind: TransitionKind;
  children: React.ReactNode;
  /** Устарел: на native переход всегда нативный, на web всегда рисуется здесь. */
  webOnly?: boolean;
}) {
  const reduced = useEffectiveReduceMotion();
  const { width: W } = useWindowDimensions();
  const wide = useIsWide();
  // Единственная анимация на навигацию: на native её уже рисует стек.
  const active = Platform.OS === 'web' && !reduced;
  const p = useSharedValue(active ? 0 : 1);
  const focused = useIsFocused();
  // ПК-колонка въезжает на 28px. Полноэкранная страница на телефоне — на всю
  // ширину, но на широком ПК сдвиг в 1000-2000px выглядит прыжком: ограничиваем
  // его ~шириной колонки контента.
  const distance = kind === 'pane' ? 28 : wide ? Math.min(W, 420) : W;

  React.useEffect(() => {
    if (!active) {
      // Reduce-motion включили посреди перехода — сразу ставим конечное положение.
      p.value = 1;
      return undefined;
    }
    // Один кадр: экран уже отрисован в стартовом положении, дальше движение
    // идёт на UI-потоке. Двойной rAF давал лишнюю паузу перед стартом.
    const start = () => {
      p.value = withTiming(1, { duration: SCREEN_TRANSITION_ENTER_MS[kind], easing: EASE_OUT });
    };
    if (typeof requestAnimationFrame === 'function') {
      const raf = requestAnimationFrame(start);
      return () => cancelAnimationFrame(raf);
    }
    const timer = setTimeout(start, 16);
    return () => clearTimeout(timer);
  }, [active, kind, p]);

  // Выход регистрируется только на сфокусированном экране: иначе safeBack с
  // верхнего экрана без своего перехода проигрывал анимацию нижнего (профиль
  // уезжал под редактором профиля).
  React.useEffect(() => {
    if (!active || !focused) return undefined;
    return registerExit((done) => {
      p.value = withTiming(0, { duration: SCREEN_TRANSITION_EXIT_MS[kind], easing: EASE_IN }, (finished) => {
        if (finished) runOnJS(done)();
      });
    });
  }, [active, focused, kind, p]);

  const style = useAnimatedStyle(() => ({ transform: [{ translateX: (1 - p.value) * distance }] }));

  return (
    <Animated.View
      style={[
        styles.fill,
        // Краской не рисует на всех видах: единый фон приложения — корневой
        // NeonBackground позади стека.
        style,
        Platform.OS === 'web' ? ({ willChange: 'transform' } as object) : null,
      ]}
    >
      {children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
