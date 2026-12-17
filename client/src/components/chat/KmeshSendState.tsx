/** Отправка через kMesh внутри пузыря: заливка по ходу пути с мягкой пульсацией и короткая подпись. */
import React from 'react';
import { Animated, Easing, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useReducedMotion } from '../useReducedMotion';

export interface KmeshStage {
  /** Доля пути 0…1. */
  progress: number;
  caption: string;
}

/** Подробные статусы транспорта сворачиваются в путь сообщения: очередь → модуль → сеть → шлюз. */
export function kmeshStage(label: string | undefined, sent = 0, total = 0): KmeshStage {
  const text = label ?? '';
  const queue = /^Очередь: (\d+)/.exec(text);
  if (queue) return { progress: 0.08, caption: `в очереди · ${queue[1]}` };
  if (/Нет ключа/.test(text)) return { progress: 0.05, caption: 'ждёт ключ чата' };
  if (/сохранено, отправится позже/.test(text)) return { progress: 0.05, caption: 'отправится позже' };
  // Взят в очередь телефона (sendTextViaMesh), модуль ещё не принял: не притворяемся «передано».
  if (/В очереди kMesh/.test(text)) return { progress: 0.1, caption: 'в очереди' };
  // Очередь модуля поднял элемент и отправляет прямо сейчас (meshLink position 0).
  if (/Отправляется в kMesh/.test(text)) return { progress: 0.5, caption: 'отправляется' };
  if (/Шлюз принял/.test(text)) return { progress: 0.88, caption: 'на шлюзе' };
  if (/Передано в mesh/.test(text)) return { progress: 0.7, caption: 'идёт по сети' };
  if (/Передано в модуль/.test(text)) return { progress: 0.55, caption: 'в модуле' };
  if (/очереди модуля/.test(text)) return { progress: 0.5, caption: 'в модуле' };
  const share = total > 0 ? Math.min(1, sent / total) : 0;
  return { progress: 0.12 + share * 0.38, caption: 'передаётся' };
}

/** Заливка под содержимым пузыря: растёт по ходу пути и «дышит», пока подтверждения нет. */
export function KmeshFill({ progress, color }: { progress: number; color: string }) {
  const reduced = useReducedMotion();
  const pulse = React.useRef(new Animated.Value(0)).current;
  const width = React.useRef(new Animated.Value(progress)).current;

  React.useEffect(() => {
    if (reduced) return undefined;
    // Заливка ниже анимирует только transform/opacity — работаем на нативном драйвере.
    const half = { duration: 850, easing: Easing.inOut(Easing.quad), useNativeDriver: true };
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, ...half }),
        Animated.timing(pulse, { toValue: 0, ...half }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse, reduced]);

  React.useEffect(() => {
    Animated.timing(width, { toValue: progress, duration: reduced ? 0 : 420, useNativeDriver: true }).start();
  }, [progress, reduced, width]);

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Animated.View
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          bottom: 0,
          width: '100%',
          transformOrigin: 'left',
          transform: [{ scaleX: width }],
          backgroundColor: color,
          opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.1, 0.24] }),
        }}
      />
    </View>
  );
}

export function KmeshCaption({ text, color }: { text: string; color: string }) {
  return (
    <View style={styles.caption} accessibilityLiveRegion="polite">
      <Ionicons name="radio-outline" size={10} color={color} />
      <Text style={[styles.text, { color }]} numberOfLines={1}>
        kMesh · {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  caption: { flexDirection: 'row', alignItems: 'center', gap: 3, marginRight: 'auto', paddingRight: 8 },
  text: { fontSize: 9, fontWeight: '600', letterSpacing: 0.1 },
});
