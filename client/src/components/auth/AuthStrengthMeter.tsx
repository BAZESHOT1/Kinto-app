/**
 * Индикатор силы пароля: четыре сегмента заполняются пружиной по мере роста
 * score (0–4), цвет меняется от опасного к успеху, подпись описывает уровень.
 * Шкала — та же, что была на старом экране (passwordScore в AuthCard).
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Reanimated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { useTheme } from '../../theme/useTheme';
import { useEffectiveReduceMotion } from '../../theme/perf';

function Segment({ filled, color }: { filled: boolean; color: string }) {
  const theme = useTheme();
  const reduced = useEffectiveReduceMotion();
  const p = useSharedValue(filled ? 1 : 0);

  React.useEffect(() => {
    p.value = reduced
      ? filled
        ? 1
        : 0
      : withSpring(filled ? 1 : 0, { damping: 20, stiffness: 280, mass: 0.7 });
  }, [filled, p, reduced]);

  const anim = useAnimatedStyle(() => ({
    opacity: 0.35 + 0.65 * p.value,
    transform: [{ scaleX: 0.18 + 0.82 * p.value }],
  }));

  return (
    <View style={[styles.track, { backgroundColor: theme.surfacePressed }]}>
      <Reanimated.View style={[styles.fill, { backgroundColor: color }, anim]} />
    </View>
  );
}

export function AuthStrengthMeter({ score, label }: { score: number; label?: string }) {
  const theme = useTheme();
  const clamped = Math.max(0, Math.min(4, score));
  const color =
    clamped >= 3 ? theme.success : clamped === 2 ? theme.warning : theme.danger;
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label ?? 'Надёжность пароля'}
      accessibilityValue={{ min: 0, max: 4, now: clamped, text: label }}
      style={styles.wrap}
    >
      <View style={styles.row}>
        {[1, 2, 3, 4].map((n) => (
          <Segment key={n} filled={clamped >= n} color={color} />
        ))}
      </View>
      {label ? (
        <Text style={{ color, fontSize: 11, fontWeight: '700', marginTop: 5, letterSpacing: 0.2 }}>
          {label}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginTop: 8, paddingHorizontal: 4 },
  row: { flexDirection: 'row', gap: 5 },
  track: { flex: 1, height: 4, borderRadius: 999, overflow: 'hidden' },
  fill: { flex: 1, borderRadius: 999 },
});
