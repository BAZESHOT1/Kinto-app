/**
 * Спокойный фон auth-экранов: одна вертикальная градиентная дымка в цветах
 * темы и тонкая акцентная линия под логотипом.
 *
 * Никаких цветных кругов/«авроры»: большие размытые пятна читались как
 * случайный декор, спорили с карточкой и стоили лишних слоёв на телефонах.
 * Фон статичен (только expo-linear-gradient), двигается лишь прозрачность
 * луча — это opacity на UI-потоке Reanimated, поэтому JS-поток свободен.
 *
 * Уважает reduced-motion и режим качества: при сокращении движения луч
 * замирает в середине, картинка остаётся.
 */
import React from 'react';
import { StyleSheet, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Reanimated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { useTheme } from '../../theme/useTheme';
import { useEffectiveReduceMotion } from '../../theme/perf';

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

/** Тонкая световая линия под логотипом: «дорогая» деталь без стоимости. */
function Beam() {
  const theme = useTheme();
  const reduced = useEffectiveReduceMotion();
  const progress = useSharedValue(reduced ? 0.5 : 0);
  React.useEffect(() => {
    if (reduced) {
      cancelAnimation(progress);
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

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {/* Одна спокойная вертикаль: оттенок акцента сверху растворяется в фоне. */}
      <LinearGradient
        colors={[
          tint(theme.accent, theme.dark ? 0.06 : 0.045),
          'transparent',
          tint(theme.background, theme.dark ? 0.9 : 0.6),
        ]}
        locations={[0, 0.5, 1]}
        style={StyleSheet.absoluteFill}
      />

      {/* Виньетка: верх и низ мягко уходят в фон, центр остаётся чистым. */}
      <LinearGradient
        colors={[tint(theme.background, 0.6), 'transparent', 'transparent', tint(theme.background, 0.8)]}
        locations={[0, 0.22, 0.72, 1]}
        style={StyleSheet.absoluteFill}
      />

      <Beam />
    </View>
  );
}

const styles = StyleSheet.create({
  beam: { position: 'absolute', top: '17%', left: '18%', right: '18%', height: 1 },
});
