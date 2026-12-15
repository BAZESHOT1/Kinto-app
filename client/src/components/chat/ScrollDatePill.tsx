import React from 'react';
import { StyleSheet, Text } from 'react-native';
import Reanimated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { useTheme } from '../../theme/useTheme';
import { useReducedMotion } from '../useReducedMotion';
import { Glass, GLASS_FILL_BUTTON } from '../Glass';
import { motion, useMotionScale } from '../../theme/motion';

/**
 * Пилюля даты поверх ленты («Сегодня» / «Вчера» / «04.12.26») — подпись
 * большинства видимых сейчас сообщений, считает экран чата по viewable-снимку.
 * Остаётся смонтированной при `visible=false` и анимируется в обе стороны
 * (fade + лёгкие slide/scale на пружине; reduced-motion/облегчённый режим —
 * мгновенно и без сдвига). Касания не принимает: хост держит её pointerEvents=none.
 */
export function ScrollDatePill({ label, visible }: { label: string | null; visible: boolean }) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const motionScale = useMotionScale();
  const animated = !reduced && motionScale !== 0;

  const progress = useSharedValue(visible ? 1 : 0);
  React.useEffect(() => {
    if (!animated) {
      progress.value = visible ? 1 : 0;
      return;
    }
    progress.value = withSpring(visible ? 1 : 0, {
      damping: motion.softSpring.damping,
      stiffness: motion.softSpring.stiffness,
      mass: motion.softSpring.mass,
      overshootClamping: true,
    });
  }, [visible, animated, progress]);

  const pillStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [
      { translateY: (1 - progress.value) * -6 },
      { scale: animated ? 0.92 + progress.value * 0.08 : 1 },
    ],
  }));

  if (!label) return null;
  return (
    <Reanimated.View
      style={pillStyle}
      pointerEvents="none"
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
    >
      <Glass radius={14} fill={GLASS_FILL_BUTTON} intensity={72} style={styles.pill}>
        <Text
          numberOfLines={1}
          accessibilityLabel={`Дата видимых сообщений: ${label}`}
          style={[styles.text, { color: theme.textPrimary }]}
        >
          {label}
        </Text>
      </Glass>
    </Reanimated.View>
  );
}

const styles = StyleSheet.create({
  pill: { paddingHorizontal: 12, paddingVertical: 5, alignItems: 'center', justifyContent: 'center' },
  text: { fontSize: 12.5, fontWeight: '700' },
});
