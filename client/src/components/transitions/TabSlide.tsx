/** Страница навбара: въезжает со стороны, зависящей от направления перехода (Mini ← Чаты → Настройки). */
import React from 'react';
import { StyleSheet, useWindowDimensions } from 'react-native';
import { useFocusEffect } from 'expo-router';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useIsWide } from '../../theme/useIsWide';
import { useReducedMotion } from '../useReducedMotion';
import { consumeTabDirection } from './transitionState';

export function TabSlide({ children }: { children: React.ReactNode }) {
  const { width: W } = useWindowDimensions();
  const wide = useIsWide();
  const reduced = useReducedMotion();
  const x = useSharedValue(0);
  const o = useSharedValue(1);

  useFocusEffect(
    React.useCallback(() => {
      const dir = consumeTabDirection();
      if (!dir || reduced) return;
      // ПК: порядок в боковом меню вертикальный — лёгкий сдвиг и проявление; телефон: полноценный слайд.
      x.value = dir * (wide ? 36 : W);
      o.value = wide ? 0 : 1;
      x.value = withTiming(0, { duration: 300, easing: Easing.out(Easing.cubic) });
      o.value = withTiming(1, { duration: 260 });
    }, [W, wide, reduced, x, o]),
  );

  const style = useAnimatedStyle(() => ({ opacity: o.value, transform: [{ translateX: x.value }] }));
  return <Animated.View style={[styles.fill, style]}>{children}</Animated.View>;
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
