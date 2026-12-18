/**
 * Живой фон auth-экранов: медленная «аврора» из градиентных вуалей в цветах
 * текущего акцента и соседнего по палитре.
 *
 * Почему не blur: размытие больших поверхностей дорого на телефонах и в режиме
 * «Скорость» всё равно отключается. Вуали сделаны из expo-linear-gradient с
 * прозрачными краями — мягкие края получаются бесплатно, а двигаются только
 * transform/opacity (UI-поток Reanimated).
 *
 * Уважает reduced-motion и режим качества: при сокращении движения слои
 * замирают в середине траектории (картинка остаётся, движение исчезает).
 */
import React from 'react';
import { StyleSheet, View, useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Reanimated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { ACCENTS, neighborAccent } from '../../theme/theme';
import { useTheme } from '../../theme/useTheme';
import { useEffectiveReduceMotion } from '../../theme/perf';
import { useStore } from '../../state/useStore';
import { authMotion } from './authMotion';

/** #RRGGBB → rgba(). Не-хекс цвета возвращаются как есть. */
export function tint(color: string, alpha: number): string {
  if (!color.startsWith('#')) return color;
  const raw = color.slice(1);
  const hex = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw;
  const r = Number.parseInt(hex.slice(0, 2), 16);
  const g = Number.parseInt(hex.slice(2, 4), 16);
  const b = Number.parseInt(hex.slice(4, 6), 16);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return color;
  return `rgba(${r},${g},${b},${alpha})`;
}

function Veil({
  color,
  size,
  position,
  duration,
  drift,
  intensity,
}: {
  color: string;
  size: number;
  position: StyleProp<ViewStyle>;
  duration: number;
  drift: { x: number; y: number; scale: number };
  intensity: number;
}) {
  const reduced = useEffectiveReduceMotion();
  const progress = useSharedValue(reduced ? 0.5 : 0);

  React.useEffect(() => {
    if (reduced) {
      cancelAnimation(progress);
      progress.value = 0.5;
      return undefined;
    }
    progress.value = withRepeat(
      withTiming(1, { duration, easing: Easing.inOut(Easing.sin) }),
      -1,
      true,
    );
    return () => cancelAnimation(progress);
  }, [duration, progress, reduced]);

  const style = useAnimatedStyle(() => ({
    opacity: (0.5 + 0.5 * progress.value) * intensity,
    transform: [
      { translateX: drift.x * progress.value },
      { translateY: drift.y * progress.value },
      { scale: 1 + drift.scale * progress.value },
    ],
  }));

  return (
    <Reanimated.View pointerEvents="none" style={[styles.veil, { width: size, height: size }, position, style]}>
      <LinearGradient
        colors={[tint(color, 0.30), tint(color, 0.10), 'transparent']}
        locations={[0, 0.52, 1]}
        start={{ x: 0.15, y: 0.05 }}
        end={{ x: 0.85, y: 0.95 }}
        style={StyleSheet.absoluteFill}
      />
    </Reanimated.View>
  );
}

/** Тонкая световая линия под логотипом: «дорогая» деталь без стоимости. */
function Beam() {
  const theme = useTheme();
  const reduced = useEffectiveReduceMotion();
  const progress = useSharedValue(reduced ? 0.5 : 0);
  React.useEffect(() => {
    if (reduced) {
      progress.value = 0.5;
      return undefined;
    }
    progress.value = withRepeat(withTiming(1, { duration: 4200, easing: Easing.inOut(Easing.quad) }), -1, true);
    return () => cancelAnimation(progress);
  }, [progress, reduced]);
  const style = useAnimatedStyle(() => ({ opacity: 0.18 + 0.24 * progress.value }));
  return (
    <Reanimated.View pointerEvents="none" style={[styles.beam, style]}>
      <LinearGradient
        colors={['transparent', tint(theme.accent, 0.95), 'transparent']}
        start={{ x: 0, y: 0.5 }}
        end={{ x: 1, y: 0.5 }}
        style={StyleSheet.absoluteFill}
      />
    </Reanimated.View>
  );
}

export function AuthBackground() {
  const theme = useTheme();
  const accentName = useStore((s) => s.accentName);
  const secondary = ACCENTS[neighborAccent(accentName)]?.color ?? theme.accent;
  const { width, height } = useWindowDimensions();
  const size = Math.max(420, Math.min(width, height) * 0.95);
  // Светлая тема и так тёплая: аврора тише, чтобы карточка оставалась главной.
  const intensity = theme.dark ? 1 : 0.55;

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {/* Базовая вертикальная дымка: тёплый верх, холодный низ. */}
      <LinearGradient
        colors={[
          tint(theme.accent, theme.dark ? 0.05 : 0.04),
          'transparent',
          tint(secondary, theme.dark ? 0.05 : 0.03),
        ]}
        locations={[0, 0.55, 1]}
        style={StyleSheet.absoluteFill}
      />

      <Veil
        color={theme.accent}
        size={size}
        position={{ top: -size * 0.42, left: -size * 0.35 }}
        duration={authMotion.aurora.slow}
        drift={{ x: size * 0.10, y: size * 0.07, scale: 0.14 }}
        intensity={intensity}
      />
      <Veil
        color={secondary}
        size={size * 1.1}
        position={{ top: height * 0.18, right: -size * 0.55 }}
        duration={authMotion.aurora.medium}
        drift={{ x: -size * 0.08, y: size * 0.09, scale: 0.10 }}
        intensity={intensity * 0.9}
      />
      <Veil
        color={theme.accent}
        size={size * 0.85}
        position={{ bottom: -size * 0.38, left: -size * 0.12 }}
        duration={authMotion.aurora.fast}
        drift={{ x: size * 0.07, y: -size * 0.06, scale: 0.16 }}
        intensity={intensity * 0.8}
      />

      <Beam />

      {/* Виньетка: низ и верх растворяются в фоне, центр остаётся чистым. */}
      <LinearGradient
        colors={[tint(theme.background, 0.55), 'transparent', 'transparent', tint(theme.background, 0.75)]}
        locations={[0, 0.22, 0.72, 1]}
        style={StyleSheet.absoluteFill}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  veil: { position: 'absolute', borderRadius: 999, overflow: 'hidden' },
  beam: { position: 'absolute', top: '17%', left: '18%', right: '18%', height: 1 },
});
