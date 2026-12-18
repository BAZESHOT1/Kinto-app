/**
 * Экран запуска Kinto: фирменный знак, спокойный градиент и неопределённый прогресс.
 *
 * Зачем отдельный компонент: стартовый оверлей жил прямо в app/_layout.tsx и
 * повторял логотип тремя разными способами (центр / скелетон списка чатов).
 * Здесь один источник анимации и один визуальный язык с auth-экранами:
 * те же AuthLogo и AuthBackground из auth-дизайн-системы плюс мягкое
 * появление подписи и shimmer-прогресс.
 *
 * Анимации:
 *  - знак: AuthLogo (spring + вращающийся блик + дыхание свечения);
 *  - фон: AuthBackground (статичный градиент темы + тонкий луч на UI-потоке);
 *  - подпись: fade + подъём 8→0 после появления знака;
 *  - прогресс: неопределённый shimmer-блик по тонкой полосе;
 *  - выход: fade + scale 1→1.035 за 280 мс, после чего оверлей размонтируется.
 *
 * Reduced motion / режим «Скорость»: анимации выключаются внутри AuthLogo /
 * AuthBackground (useEffectiveReduceMotion), остаётся статичная композиция и
 * короткий fade выхода. Web/native: без новых зависимостей.
 */
import React from 'react';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Reanimated, {
  cancelAnimation,
  Easing,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useTheme } from '../../theme/useTheme';
import { useEffectiveReduceMotion } from '../../theme/perf';
import { APP_VERSION_LABEL } from '../../version';
import { SkeletonBlock, SkeletonChatList } from '../skeletons/Skeleton';
import { AuthBackground } from '../auth/AuthBackground';
import { AuthLogo } from '../auth/AuthLogo';

/** Длительность выхода: совпадает с fade в LaunchSplash и failsafe в RootLayout. */
export const SPLASH_EXIT_MS = 280;

export function LaunchSplash({
  detailed = false,
  visible = true,
  onExited,
}: {
  /** Долгое ожидание сессии: вместо центрального знака показываем скелетон списка чатов. */
  detailed?: boolean;
  /** false — запускаем анимацию выхода и зовём onExited после неё. */
  visible?: boolean;
  onExited?: () => void;
}) {
  const theme = useTheme();
  const reduced = useEffectiveReduceMotion();
  const { width } = useWindowDimensions();
  const compact = width < 420;

  const intro = useSharedValue(0);
  const shimmer = useSharedValue(0);
  const exit = useSharedValue(0);

  const exitedRef = React.useRef(false);
  const onExitedRef = React.useRef(onExited);
  onExitedRef.current = onExited;
  // Вызывается уже на JS-потоке из worklet-колбэка ниже: мутации ref'ов
  // внутри worklet не долетают до JS, поэтому вся логика «один раз» здесь.
  const finishExit = React.useCallback(() => {
    if (exitedRef.current) return;
    exitedRef.current = true;
    onExitedRef.current?.();
  }, []);

  React.useEffect(() => {
    intro.value = reduced ? 1 : withSpring(1, { damping: 16, stiffness: 140, mass: 0.9 });
    if (reduced) {
      shimmer.value = 0;
      return undefined;
    }
    shimmer.value = withRepeat(withTiming(1, { duration: 1500, easing: Easing.inOut(Easing.quad) }), -1, false);
    return () => {
      // Значение оверлея одноразовое: на размонтировании просто останавливаем цикл.
      cancelAnimation(shimmer);
    };
  }, [intro, reduced, shimmer]);

  React.useEffect(() => {
    if (visible || exitedRef.current) return;
    exit.value = withTiming(1, { duration: reduced ? 140 : SPLASH_EXIT_MS, easing: Easing.out(Easing.cubic) }, (finished) => {
      if (finished) runOnJS(finishExit)();
    });
  }, [exit, finishExit, reduced, visible]);

  const rootStyle = useAnimatedStyle(() => ({
    opacity: 1 - exit.value,
    transform: [{ scale: 1 + exit.value * 0.035 }],
  }));

  const wordmarkStyle = useAnimatedStyle(() => ({
    opacity: intro.value,
    transform: [{ translateY: interpolate(intro.value, [0, 1], [8, 0]) }],
  }));

  const shimmerStyle = useAnimatedStyle(() => ({
    opacity: interpolate(shimmer.value, [0, 0.15, 0.85, 1], [0, 1, 1, 0]),
    transform: [{ translateX: interpolate(shimmer.value, [0, 1], [-72, 148]) }],
  }));

  return (
    <Reanimated.View
      style={[StyleSheet.absoluteFill, styles.root, { backgroundColor: theme.background }, rootStyle]}
      pointerEvents={visible ? 'auto' : 'none'}
      accessibilityLabel="Kinto загружается"
    >
      <AuthBackground />

      {detailed ? (
        <View style={[styles.detailed, compact && styles.detailedCompact]}>
          <View style={styles.detailedHead}>
            <AuthLogo size={48} />
            <View style={{ flex: 1, gap: 8 }}>
              <SkeletonBlock width="42%" height={15} radius={8} />
              <SkeletonBlock width="26%" height={11} radius={6} />
            </View>
          </View>
          <SkeletonChatList rows={8} />
          <View style={styles.detailedProgress}>
            <ProgressTrack theme={theme} shimmerStyle={shimmerStyle} />
          </View>
        </View>
      ) : (
        <View style={styles.center}>
          <View style={styles.logoWrap}>
            <AuthLogo size={compact ? 64 : 74} />
          </View>

          <Reanimated.View style={[styles.wordmark, wordmarkStyle]}>
            <Text style={[styles.title, { color: theme.textPrimary }]}>Kinto</Text>
            <Text style={[styles.version, { color: theme.textSecondary }]}>{APP_VERSION_LABEL}</Text>
          </Reanimated.View>

          <View style={styles.progressWrap}>
            <ProgressTrack theme={theme} shimmerStyle={shimmerStyle} />
          </View>
          <Text style={[styles.hint, { color: theme.textSecondary }]}>Проверяем сессию…</Text>
        </View>
      )}
    </Reanimated.View>
  );
}

function ProgressTrack({
  theme,
  shimmerStyle,
}: {
  theme: ReturnType<typeof useTheme>;
  shimmerStyle: ReturnType<typeof useAnimatedStyle<{ opacity: number; transform: { translateX: number }[] }>>;
}) {
  return (
    <View
      style={[styles.track, { backgroundColor: theme.line }]}
      accessibilityRole="progressbar"
      accessibilityLabel="Загрузка"
      // Неопределённый прогресс: значение неизвестно, но состояние озвучиваем.
      accessibilityValue={{ text: 'Загрузка' }}
      accessibilityState={{ busy: true }}
    >
      <Reanimated.View style={[styles.shimmer, shimmerStyle]}>
        <LinearGradient
          colors={['transparent', `${theme.accent}00`, theme.accent, `${theme.accent}00`, 'transparent']}
          start={{ x: 0, y: 0.5 }}
          end={{ x: 1, y: 0.5 }}
          style={StyleSheet.absoluteFill}
        />
      </Reanimated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  center: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24 },
  logoWrap: { marginBottom: 18 },
  wordmark: { alignItems: 'center', gap: 4 },
  title: { fontSize: 26, fontWeight: '800', letterSpacing: 1.1 },
  version: { fontSize: 12.5, fontWeight: '600', letterSpacing: 0.2, fontVariant: ['tabular-nums'] },
  progressWrap: { marginTop: 26 },
  track: { width: 148, height: 2.5, borderRadius: 999, overflow: 'hidden' },
  shimmer: { position: 'absolute', top: 0, bottom: 0, width: 72 },
  hint: { marginTop: 12, fontSize: 11.5, fontWeight: '500' },
  detailed: { flex: 1, width: '100%', maxWidth: 560, alignSelf: 'center', paddingHorizontal: 18, paddingTop: 26 },
  detailedCompact: { paddingHorizontal: 14, paddingTop: 18 },
  detailedHead: { flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 12 },
  detailedProgress: { alignItems: 'center', marginTop: 14 },
});
