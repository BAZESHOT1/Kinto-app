/**
 * Страница навбара: ОДНА анимация — сдвиг со стороны направления перехода
 * (Mini ← Чаты → Настройки → Лента). Направление приходит из transitionState
 * (setTabDirection при нажатии вкладки).
 *
 * Прозрачность не анимируется: fade поверх слайда давал две анимации на
 * переключение и лишний слой композитинга. Ширина экрана на телефоне,
 * 36px на ПК (там порядок вкладок вертикальный в боковом меню).
 *
 * Сдвиг выставляется в layout-эффекте, ДО первого кадра новой страницы:
 * прежний useFocusEffect срабатывал после отрисовки, страница на один кадр
 * показывалась на месте, прыгала за край и только потом ехала назад — этот
 * кадр и был видимым «дёрганьем» при каждом переключении вкладки.
 */
import React from 'react';
import { StyleSheet, useWindowDimensions } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useIsWide } from '../../theme/useIsWide';
import { useEffectiveReduceMotion } from '../../theme/perf';
import { consumeTabDirection, peekTabDirection } from './transitionState';

/** 220 мс — как нативный push (240 мс), но чуть короче: вкладка должна успевать раньше. */
const TAB_SLIDE_MS = 220;
/** Быстрый старт, мягкое торможение — как системный слайд iOS. */
const EASE_OUT = Easing.bezier(0.2, 0.8, 0.2, 1);

export function TabSlide({ children }: { children: React.ReactNode }) {
  const { width: W } = useWindowDimensions();
  const wide = useIsWide();
  const reduced = useEffectiveReduceMotion();
  const focused = useIsFocused();
  // Первый рендер вкладки (обычно она монтируется именно в момент нажатия)
  // получает сдвиг сразу, без кадра «на месте»: направление читаем без сброса,
  // сбросит его layout-эффект ниже.
  const initialDir = React.useRef<number | null>(null);
  if (initialDir.current === null) initialDir.current = reduced ? 0 : peekTabDirection();
  const x = useSharedValue(initialDir.current * (wide ? 36 : W));

  React.useLayoutEffect(() => {
    // На blur ничего не трогаем: экран ещё виден под уезжающей страницей,
    // сброс сдвига посреди перехода был бы рывком. Порядок наводим на focus.
    if (!focused) return;
    const dir = consumeTabDirection();
    if (dir && !reduced) {
      // Единственное движение: из стороны перехода в 0 за фиксированное время.
      x.value = dir * (wide ? 36 : W);
      x.value = withTiming(0, { duration: TAB_SLIDE_MS, easing: EASE_OUT });
      return;
    }
    // Без направления (или reduce-motion) вкладка обязана стоять ровно:
    // добиваем возможный недоехавший сдвиг прошлого переключения.
    cancelAnimation(x);
    x.value = 0;
  }, [focused, W, wide, reduced, x]);

  const style = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  return <Animated.View style={[styles.fill, style]}>{children}</Animated.View>;
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
