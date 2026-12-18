/**
 * Логотип auth-экранов: круглый знак Kinto с вращающимся градиентным бликом,
 * дышащим свечением и пружинным входом.
 *
 * Вращение и «дыхание» — бесконечные Reanimated-циклы на UI-потоке; при
 * reduced-motion/«Скорости» остаётся статичный кадр. Тень акцентная, поэтому
 * знак мягко светится в тёмной теме и остаётся чистым в светлой.
 */
import React from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Reanimated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useTheme } from '../../theme/useTheme';
import { useEffectiveReduceMotion } from '../../theme/perf';
import { authMotion, authSpring } from './authMotion';
import { tint } from './AuthBackground';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const LOGO = require('../../../assets/logo.png');

export function AuthLogo({ size = 64 }: { size?: number }) {
  const theme = useTheme();
  const reduced = useEffectiveReduceMotion();
  const enter = useSharedValue(reduced ? 1 : 0);
  const spin = useSharedValue(0);
  const breathe = useSharedValue(0);
  const radius = size / 2;

  React.useEffect(() => {
    enter.value = reduced ? 1 : withSpring(1, authSpring(authMotion.springs.logo));
  }, [enter, reduced]);

  React.useEffect(() => {
    if (reduced) {
      cancelAnimation(spin);
      cancelAnimation(breathe);
      spin.value = 0;
      breathe.value = 0.4;
      return undefined;
    }
    spin.value = withRepeat(withTiming(1, { duration: 9000, easing: Easing.linear }), -1, false);
    breathe.value = withRepeat(withTiming(1, { duration: 2600, easing: Easing.inOut(Easing.sin) }), -1, true);
    return () => {
      cancelAnimation(spin);
      cancelAnimation(breathe);
    };
  }, [breathe, reduced, spin]);

  const enterStyle = useAnimatedStyle(() => ({
    opacity: enter.value,
    transform: [{ scale: 0.62 + 0.38 * enter.value }, { translateY: (1 - enter.value) * 10 }],
  }));
  const spinStyle = useAnimatedStyle(() => ({ transform: [{ rotate: `${spin.value * 360}deg` }] }));
  const glowStyle = useAnimatedStyle(() => ({
    opacity: 0.28 + 0.3 * breathe.value,
    transform: [{ scale: 1 + 0.07 * breathe.value }],
  }));

  return (
    <Reanimated.View
      style={[
        enterStyle,
        {
          width: size,
          height: size,
          shadowColor: theme.accent,
          shadowOpacity: theme.dark ? 0.5 : 0.2,
          shadowRadius: 20,
          shadowOffset: { width: 0, height: 8 },
          elevation: 8,
        },
      ]}
    >
      {/* Дышащее свечение под знаком: декор, из дерева доступности убираем. */}
      <Reanimated.View
        pointerEvents="none"
        accessible={false}
        importantForAccessibility="no"
        style={[
          StyleSheet.absoluteFill,
          glowStyle,
          { borderRadius: radius, backgroundColor: theme.accentSoft },
        ]}
      />

      <View
        style={{
          width: size,
          height: size,
          borderRadius: radius,
          overflow: 'hidden',
          borderWidth: 1,
          borderColor: theme.dark ? 'rgba(255,255,255,0.14)' : 'rgba(16,24,40,0.08)',
          backgroundColor: theme.dark ? 'rgba(255,255,255,0.04)' : 'rgba(255,255,255,0.72)',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {/* Вращающийся градиентный блик по кромке. */}
        <Reanimated.View
          pointerEvents="none"
          style={[
            { position: 'absolute', width: size * 2, height: size * 2, left: -size / 2, top: -size / 2 },
            spinStyle,
          ]}
        >
          <LinearGradient
            colors={['transparent', tint(theme.accent, 0.85), 'transparent']}
            start={{ x: 0.1, y: 0 }}
            end={{ x: 0.9, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
        </Reanimated.View>

        <Image
          source={LOGO}
          resizeMode="contain"
          accessibilityRole="image"
          accessibilityLabel="Kinto"
          style={{ width: size * 0.6, height: size * 0.6, borderRadius: size * 0.18 }}
        />
      </View>
    </Reanimated.View>
  );
}
