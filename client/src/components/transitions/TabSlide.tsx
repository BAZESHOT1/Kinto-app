/**
 * Страница навбара: ОДНА анимация — сдвиг со стороны направления перехода
 * (Mini ← Чаты → Настройки → Лента). Направление приходит из transitionState
 * (setTabDirection при нажатии вкладки).
 *
 * Прозрачность больше не анимируется: прежний fade поверх слайда давал две
 * анимации на переключение и лишний слой композитинга. Ширина экрана на
 * телефоне, 36px на ПК (там порядок вкладок вертикальный в боковом меню).
 */
import React from 'react';
import { StyleSheet, useWindowDimensions } from 'react-native';
import { useFocusEffect } from 'expo-router';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { useIsWide } from '../../theme/useIsWide';
import { useEffectiveReduceMotion } from '../../theme/perf';
import { motion, springConfig } from '../../theme/motion';
import { consumeTabDirection } from './transitionState';

export function TabSlide({ children }: { children: React.ReactNode }) {
  const { width: W } = useWindowDimensions();
  const wide = useIsWide();
  const reduced = useEffectiveReduceMotion();
  const x = useSharedValue(0);

  useFocusEffect(
    React.useCallback(() => {
      const dir = consumeTabDirection();
      if (!dir || reduced) return;
      // Единственное движение: пружина без отскока из стороны перехода в 0.
      x.value = dir * (wide ? 36 : W);
      x.value = withSpring(0, springConfig(motion.tabSpring));
    }, [W, wide, reduced, x]),
  );

  const style = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  return <Animated.View style={[styles.fill, style]}>{children}</Animated.View>;
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
