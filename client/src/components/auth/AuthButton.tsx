/**
 * AuthButton — основная кнопка auth-форм с трёхфазным содержимым:
 * подпись → спиннер (загрузка) → галочка (успех).
 *
 * Фазы не подменяют друг друга скачком: текст гаснет, спиннер всплывает,
 * галочка выпрыгивает пружиной, а фон в успехе плавно перетекает из акцента
 * в зелёный. Нажатие сжимает кнопку и даёт тактильный отклик (useHaptics
 * уважает пользовательскую настройку вибрации).
 */
import React from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import Reanimated, {
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useTheme } from '../../theme/useTheme';
import { useEffectiveReduceMotion } from '../../theme/perf';
import { useHaptics } from '../useHaptics';
import { authMotion, authSpring } from './authMotion';

export type AuthButtonVariant = 'primary' | 'ghost' | 'danger';

export function AuthButton({
  title,
  onPress,
  loading = false,
  success = false,
  disabled = false,
  variant = 'primary',
  icon,
  accessibilityLabel,
  style,
}: {
  title: string;
  onPress?: () => void;
  loading?: boolean;
  success?: boolean;
  disabled?: boolean;
  variant?: AuthButtonVariant;
  icon?: React.ComponentProps<typeof Ionicons>['name'];
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const theme = useTheme();
  const haptics = useHaptics();
  const reduced = useEffectiveReduceMotion();

  const scale = useSharedValue(1);
  const loadP = useSharedValue(loading ? 1 : 0);
  const successP = useSharedValue(success ? 1 : 0);

  React.useEffect(() => {
    loadP.value = withTiming(loading ? 1 : 0, { duration: reduced ? 0 : 160 });
  }, [loadP, loading, reduced]);

  React.useEffect(() => {
    successP.value = reduced
      ? success
        ? 1
        : 0
      : withSpring(success ? 1 : 0, authSpring(authMotion.springs.field));
  }, [reduced, success, successP]);

  const pressStyle = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  const bgStyle = useAnimatedStyle(() => {
    if (variant !== 'primary') return {};
    return { backgroundColor: interpolateColor(successP.value, [0, 1], [theme.accent, theme.success]) };
  });
  const labelStyle = useAnimatedStyle(() => ({
    opacity: 1 - Math.max(loadP.value, successP.value),
    transform: [{ translateY: -4 * Math.max(loadP.value, successP.value) }],
  }));
  const spinnerStyle = useAnimatedStyle(() => ({
    opacity: loadP.value,
    transform: [{ scale: 0.55 + 0.45 * loadP.value }],
  }));
  const checkStyle = useAnimatedStyle(() => ({
    opacity: successP.value,
    transform: [{ scale: 0.3 + 0.7 * successP.value }],
  }));

  const fg = variant === 'primary' || variant === 'danger' ? theme.onAccent : theme.textPrimary;
  const locked = disabled || loading;

  return (
    <Reanimated.View style={[pressStyle, style]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? title}
        accessibilityState={{ disabled: locked, busy: loading }}
        disabled={locked}
        onPressIn={() => {
          if (locked || reduced) return;
          scale.value = withSpring(0.972, authSpring(authMotion.springs.press));
        }}
        onPressOut={() => {
          if (reduced) return;
          scale.value = withSpring(1, authSpring(authMotion.springs.press));
        }}
        onPress={() => {
          if (locked) return;
          // «Impact» на главной кнопке; ghost-ссылки довольствуются лёгким tap.
          if (variant === 'primary' || variant === 'danger') haptics.send();
          else haptics.tap();
          onPress?.();
        }}
      >
        <Reanimated.View
          style={[
            styles.btn,
            bgStyle,
            {
              borderWidth: variant === 'ghost' ? 1 : 0,
              borderColor: theme.line,
              opacity: disabled ? 0.45 : 1,
            },
          ]}
        >
          {(variant === 'primary' || variant === 'danger') && !success ? (
            <LinearGradient
              pointerEvents="none"
              colors={['rgba(255,255,255,0.22)', 'rgba(255,255,255,0)']}
              start={{ x: 0.5, y: 0 }}
              end={{ x: 0.5, y: 1 }}
              style={[StyleSheet.absoluteFill, { borderRadius: 16 }]}
            />
          ) : null}

          <View style={styles.content}>
            <Reanimated.View style={[styles.row, labelStyle]}>
              {icon ? <Ionicons name={icon} size={18} color={fg} /> : null}
              <Text style={{ color: fg, fontWeight: '800', fontSize: 15.5, letterSpacing: 0.2 }}>
                {title}
              </Text>
            </Reanimated.View>

            <Reanimated.View pointerEvents="none" style={[styles.overlay, spinnerStyle]}>
              <ActivityIndicator size="small" color={fg} />
            </Reanimated.View>

            <Reanimated.View pointerEvents="none" style={[styles.overlay, checkStyle]}>
              <Ionicons name="checkmark" size={23} color={fg} />
            </Reanimated.View>
          </View>
        </Reanimated.View>
      </Pressable>
    </Reanimated.View>
  );
}

const styles = StyleSheet.create({
  btn: {
    minHeight: 52,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  content: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  overlay: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
});
