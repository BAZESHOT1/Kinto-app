/** Страница навбара: въезжает со стороны, зависящей от направления перехода (Mini ← Чаты → Настройки). */
import React from 'react';
import { StyleSheet, useWindowDimensions } from 'react-native';
import { useFocusEffect } from 'expo-router';
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { useIsWide } from '../../theme/useIsWide';
import { useEffectiveReduceMotion } from '../../theme/perf';
import { motion, springConfig } from '../../theme/motion';
import { consumeTabDirection } from './transitionState';

export function TabSlide({ children }: { children: React.ReactNode }) {
  const { width: W } = useWindowDimensions();
  const wide = useIsWide();
  const reduced = useEffectiveReduceMotion();
  const x = useSharedValue(0);
  const o = useSharedValue(1);

  useFocusEffect(
    React.useCallback(() => {
      const dir = consumeTabDirection();
      if (!dir || reduced) return;
      // ПК: порядок в боковом меню вертикальный — лёгкий сдвиг и проявление; телефон: полноценный слайд.
      x.value = dir * (wide ? 36 : W);
      o.value = wide ? 0 : 1;
      // Движение — пружина без отскока (критически задемпфированная), прозрачность — короткий timing.
      x.value = withSpring(0, springConfig(motion.tabSpring));
      o.value = withTiming(1, { duration: motion.fadeIn.duration });
    }, [W, wide, reduced, x, o]),
  );

  const style = useAnimatedStyle(() => ({ opacity: o.value, transform: [{ translateX: x.value }] }));
  return <Animated.View style={[styles.fill, style]}>{children}</Animated.View>;
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
