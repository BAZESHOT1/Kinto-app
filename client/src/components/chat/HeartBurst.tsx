/**
 * Взрыв маленьких сердечек при быстром ❤️ двойным тапом (Telegram-style):
 * до 8 частиц взлетают вверх от центра пузыря с дрейфом и затуханием.
 * Всё на UI-потоке (Reanimated), по истечении таймаута слой размонтируется.
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Reanimated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';
import { useReducedMotion } from '../useReducedMotion';

interface ParticleSpec {
  emoji: string;
  dx: number;
  dy: number;
  size: number;
  delay: number;
}

/** Детерминированный разброс: одинаковый «взрыв» не зависит от рендера. */
const PARTICLES: ParticleSpec[] = [
  { emoji: '❤️', dx: -6, dy: -92, size: 16, delay: 0 },
  { emoji: '💗', dx: -34, dy: -72, size: 14, delay: 40 },
  { emoji: '❤️', dx: 30, dy: -80, size: 15, delay: 70 },
  { emoji: '💗', dx: -18, dy: -110, size: 12, delay: 110 },
  { emoji: '❤️', dx: 14, dy: -64, size: 13, delay: 30 },
  { emoji: '💗', dx: 44, dy: -96, size: 12, delay: 90 },
  { emoji: '❤️', dx: -48, dy: -100, size: 11, delay: 130 },
  { emoji: '💗', dx: 2, dy: -122, size: 11, delay: 160 },
];

const FLIGHT_MS = 850;
const VISIBLE_MS = 1250;

function Particle({ burstKey, spec }: { burstKey: number; spec: ParticleSpec }) {
  const t = useSharedValue(0);

  React.useEffect(() => {
    if (!burstKey) return undefined;
    t.value = 0;
    t.value = withDelay(
      spec.delay,
      withTiming(1, { duration: FLIGHT_MS, easing: Easing.out(Easing.quad) }),
    );
    return () => cancelAnimation(t);
    // spec — статичная константа из PARTICLES, burstKey — триггер перезапуска.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [burstKey, t]);

  const style = useAnimatedStyle(() => {
    const v = t.value;
    // Быстрое появление, долгое затухание в конце полёта.
    const fadeIn = Math.min(1, v * 6);
    const fadeOut = v <= 0.55 ? 1 : 1 - (v - 0.55) / 0.45;
    return {
      opacity: v === 0 ? 0 : fadeIn * Math.max(0, fadeOut),
      transform: [
        { translateX: spec.dx * v },
        { translateY: spec.dy * v },
        { scale: 0.7 + 0.45 * v },
      ],
    };
  });

  return (
    <View style={styles.particleWrap} pointerEvents="none">
      <Reanimated.View style={style}>
        <Text style={{ fontSize: spec.size, lineHeight: spec.size + 3 }}>{spec.emoji}</Text>
      </Reanimated.View>
    </View>
  );
}

/**
 * Слой сердечек поверх пузыря. `burstKey` растёт при каждом добавлении реакции —
 * это перезапускает анимацию; компонент сам прячется по таймауту.
 */
export function HeartBurst({ burstKey }: { burstKey: number }) {
  const reduced = useReducedMotion();
  const [visible, setVisible] = React.useState(false);

  React.useEffect(() => {
    if (!burstKey || reduced) return undefined;
    setVisible(true);
    const id = setTimeout(() => setVisible(false), VISIBLE_MS);
    return () => clearTimeout(id);
  }, [burstKey, reduced]);

  if (!visible || reduced) return null;

  return (
    <View pointerEvents="none" style={styles.root}>
      {PARTICLES.map((spec, i) => (
        <Particle key={`${burstKey}-${i}`} spec={spec} burstKey={burstKey} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { ...StyleSheet.absoluteFillObject, zIndex: 30 },
  particleWrap: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
