/**
 * AuthField — поле ввода auth-форм: плавающий label, анимированное фокус-кольцо,
 * глазок пароля с упругим переворотом, подсказка Caps Lock, красные чернила и
 * shake при ошибке.
 *
 * Ввод остаётся обычным TextInput: autofill-пропсы (autoComplete/textContentType),
 * клавиатура, returnKeyType и accessibility пробрасываются как есть. Вся
 * анимация живёт в Reanimated и уважает reduced-motion/«Скорость».
 */
import React from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type NativeSyntheticEvent,
  type StyleProp,
  type TextInputKeyPressEventData,
  type TextInputProps,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Reanimated, {
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useTheme } from '../../theme/useTheme';
import { useEffectiveReduceMotion } from '../../theme/perf';
import { useHaptics } from '../useHaptics';
import { authMotion, authSpring } from './authMotion';
import { useAuthStatic } from './authContext';

export type AuthFieldHintTone = 'muted' | 'success' | 'danger' | 'warning';

export interface AuthFieldProps extends Omit<TextInputProps, 'style' | 'onChangeText' | 'secureTextEntry'> {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  /** Ведущая иконка. */
  icon?: React.ComponentProps<typeof Ionicons>['name'];
  /** Скрытый ввод (пароль). */
  secure?: boolean;
  onToggleSecure?: () => void;
  /** Внешний переключатель видимости: true — пароль показан. */
  passwordVisible?: boolean;
  /** Текст ошибки: красная кромка, shake и подпись. */
  error?: string | null;
  /** Нейтральная подсказка под полем (когда ошибки нет). */
  hint?: string | null;
  hintTone?: AuthFieldHintTone;
  /** Успешное состояние (галочка в подсказке). */
  success?: boolean;
  /** Кастомный правый аксессуар вместо глазка. */
  trailing?: React.ReactNode;
  /** Очистка/нормализация значения (пробелы, цифры кода и т. п.). */
  sanitize?: (value: string) => string;
  /** Стиль самого TextInput (например, центрирование кода). */
  inputStyle?: StyleProp<TextStyle>;
  containerStyle?: StyleProp<ViewStyle>;
  /** Локализация глазка. */
  secureToggleLabel?: { show: string; hide: string };
  /** Локализация подсказки Caps Lock. */
  capsLockLabel?: string;
}

/** Маленькая анимированная подпись под полем (ошибка/подсказка). */
function FieldNote({
  text,
  color,
  icon,
  reduced,
}: {
  text: string;
  color: string;
  icon?: React.ComponentProps<typeof Ionicons>['name'];
  reduced: boolean;
}) {
  const p = useSharedValue(reduced ? 1 : 0);
  React.useEffect(() => {
    p.value = reduced
      ? 1
      : withTiming(1, { duration: 200, easing: (v) => v * v * (3 - 2 * v) });
  }, [p, reduced]);
  const style = useAnimatedStyle(() => ({
    opacity: p.value,
    transform: [{ translateY: (1 - p.value) * 5 }],
  }));
  return (
    <Reanimated.View style={[styles.noteRow, style]}>
      {icon ? (
        <View accessible={false} importantForAccessibility="no">
          <Ionicons name={icon} size={12} color={color} />
        </View>
      ) : null}
      <Text style={[styles.noteText, { color }]}>{text}</Text>
    </Reanimated.View>
  );
}

export const AuthField = React.forwardRef<TextInput, AuthFieldProps>(function AuthField(
  {
    label,
    value,
    onChangeText,
    icon,
    secure = false,
    onToggleSecure,
    passwordVisible = false,
    error,
    hint,
    hintTone = 'muted',
    success = false,
    trailing,
    sanitize,
    inputStyle,
    containerStyle,
    secureToggleLabel,
    capsLockLabel = 'Caps Lock включён',
    onFocus,
    onBlur,
    onKeyPress,
    accessibilityLabel,
    ...rest
  },
  ref,
) {
  const theme = useTheme();
  const haptics = useHaptics();
  const reducedMotion = useEffectiveReduceMotion();
  // В уходящем слое шага входные анимации не переигрываются.
  const staticFrame = useAuthStatic();
  const reduced = reducedMotion || staticFrame;
  const [focused, setFocused] = React.useState(false);
  const [caps, setCaps] = React.useState(false);
  const capsTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const float = useSharedValue(value ? 1 : 0);
  const focusP = useSharedValue(0);
  const errorP = useSharedValue(error ? 1 : 0);
  const shake = useSharedValue(0);
  const eyeP = useSharedValue(passwordVisible ? 1 : 0);
  const successP = useSharedValue(success ? 1 : 0);

  React.useEffect(() => {
    float.value = withTiming(focused || value.length > 0 ? 1 : 0, {
      duration: reduced ? 0 : authMotion.focusMs,
    });
  }, [float, focused, reduced, value]);

  React.useEffect(() => {
    focusP.value = withTiming(focused ? 1 : 0, { duration: reduced ? 0 : authMotion.focusMs });
  }, [focusP, focused, reduced]);

  React.useEffect(() => {
    eyeP.value = reduced
      ? passwordVisible
        ? 1
        : 0
      : withSpring(passwordVisible ? 1 : 0, authSpring(authMotion.springs.eye));
  }, [eyeP, passwordVisible, reduced]);

  React.useEffect(() => {
    errorP.value = withTiming(error ? 1 : 0, { duration: reduced ? 0 : 160 });
    if (!error) {
      shake.value = 0;
      return;
    }
    if (reduced) {
      shake.value = 0;
      return;
    }
    const d = authMotion.shakeMs;
    shake.value = withSequence(
      withTiming(-7, { duration: d }),
      withTiming(6, { duration: d }),
      withTiming(-4, { duration: d }),
      withTiming(3, { duration: d }),
      withTiming(0, { duration: d }),
    );
  }, [error, errorP, reduced, shake]);

  React.useEffect(
    () => () => {
      if (capsTimer.current) clearTimeout(capsTimer.current);
    },
    [],
  );

  const flagCaps = React.useCallback((on: boolean) => {
    setCaps(on);
    if (capsTimer.current) clearTimeout(capsTimer.current);
    if (on) capsTimer.current = setTimeout(() => setCaps(false), 3200);
  }, []);

  const watchCaps = (key: string) => {
    if (!secure) return;
    if (key === 'CapsLock') {
      flagCaps(!caps);
      return;
    }
    if (key.length !== 1) return;
    if (/[A-ZА-ЯЁ]/.test(key)) flagCaps(true);
    else if (/[a-zа-яё]/.test(key)) flagCaps(false);
  };

  React.useEffect(() => {
    successP.value = reduced
      ? success
        ? 1
        : 0
      : withSpring(success ? 1 : 0, authSpring(authMotion.springs.field));
  }, [reduced, success, successP]);

  const labelStyle = useAnimatedStyle(() => ({
    opacity: 1 - float.value,
    transform: [{ translateY: -3 * float.value }],
  }));
  const smallLabelStyle = useAnimatedStyle(() => ({
    opacity: float.value,
    transform: [{ translateY: 3 * (1 - float.value) }],
  }));
  const haloStyle = useAnimatedStyle(() => ({
    opacity: Math.max(focusP.value, errorP.value) * (error ? 0.2 : 0.28),
    borderColor: interpolateColor(errorP.value, [0, 1], [theme.accent, theme.danger]),
  }));
  const borderStyle = useAnimatedStyle(() => ({
    opacity: Math.max(focusP.value, errorP.value),
    borderColor: interpolateColor(errorP.value, [0, 1], [theme.accent, theme.danger]),
  }));
  const shakeStyle = useAnimatedStyle(() => ({ transform: [{ translateX: shake.value }] }));
  const eyeShowStyle = useAnimatedStyle(() => ({
    opacity: 1 - eyeP.value,
    transform: [{ rotate: `${(1 - eyeP.value) * -18}deg` }, { scale: 0.82 + 0.18 * (1 - eyeP.value) }],
  }));
  const eyeHideStyle = useAnimatedStyle(() => ({
    opacity: eyeP.value,
    transform: [{ rotate: `${eyeP.value * 18}deg` }, { scale: 0.82 + 0.18 * eyeP.value }],
  }));
  const successStyle = useAnimatedStyle(() => ({
    opacity: successP.value,
    transform: [{ scale: 0.6 + 0.4 * successP.value }],
  }));

  const hintColor =
    hintTone === 'success'
      ? theme.success
      : hintTone === 'danger'
        ? theme.danger
        : hintTone === 'warning'
          ? theme.warning
          : theme.textDisabled;
  const hasAccessory = Boolean(trailing || onToggleSecure);
  const showCaps = secure && caps && focused;
  // В светлой теме theme.line почти растворяется на белой карточке — полю нужна
  // чуть более заметная кромка.
  const baseBorder = theme.dark ? theme.line : 'rgba(16,24,40,0.12)';

  return (
    <View style={containerStyle}>
      <Reanimated.View style={shakeStyle}>
        <View style={styles.fieldWrap}>
          {/* Фоновое стекло поля. */}
          <View
            pointerEvents="none"
            style={[
              StyleSheet.absoluteFill,
              styles.surface,
              {
                backgroundColor: theme.dark ? 'rgba(255,255,255,0.045)' : 'rgba(16,24,40,0.025)',
              },
            ]}
          />
          {/* Базовая кромка. */}
          <View pointerEvents="none" style={[styles.border, { borderColor: baseBorder }]} />
          {/* Активная/ошибочная кромка. */}
          <Reanimated.View pointerEvents="none" style={[styles.border, borderStyle]} />
          {/* Усиленная кромка фокуса/ошибки (внутри поля — не обрезается контейнером шага). */}
          <Reanimated.View pointerEvents="none" style={[styles.halo, haloStyle]} />

          {icon ? (
            <View pointerEvents="none" accessible={false} importantForAccessibility="no" style={styles.leading}>
              <Ionicons name={icon} size={18} color={focused ? theme.accent : theme.textSecondary} />
            </View>
          ) : null}

          {/* Плавающий label: большой в поле, маленький над вводом. */}
          <Reanimated.View
            pointerEvents="none"
            style={[styles.bigLabel, { left: icon ? 46 : 15, right: hasAccessory ? 48 : 15 }, labelStyle]}
          >
            <Text numberOfLines={1} style={[styles.bigLabelText, { color: theme.textDisabled }]}>
              {label}
            </Text>
          </Reanimated.View>
          <Reanimated.View
            pointerEvents="none"
            style={[styles.smallLabel, { left: icon ? 46 : 15, right: hasAccessory ? 48 : 15 }, smallLabelStyle]}
          >
            <Text
              numberOfLines={1}
              style={[
                styles.smallLabelText,
                { color: error ? theme.danger : focused ? theme.accent : theme.textSecondary },
              ]}
            >
              {label}
            </Text>
          </Reanimated.View>

          <TextInput
            ref={ref}
            value={value}
            onChangeText={sanitize ? (v) => onChangeText(sanitize(v)) : onChangeText}
            secureTextEntry={secure}
            placeholderTextColor={theme.textDisabled}
            selectionColor={theme.accent}
            accessibilityLabel={accessibilityLabel ?? label}
            onFocus={(e) => {
              setFocused(true);
              haptics.tap();
              onFocus?.(e);
            }}
            onBlur={(e) => {
              setFocused(false);
              setCaps(false);
              onBlur?.(e);
            }}
            onKeyPress={(e: NativeSyntheticEvent<TextInputKeyPressEventData>) => {
              watchCaps(e.nativeEvent.key);
              onKeyPress?.(e);
            }}
            style={[
              styles.input,
              {
                color: theme.textPrimary,
                paddingLeft: icon ? 46 : 15,
                paddingRight: hasAccessory ? 48 : 15,
              },
              inputStyle,
            ]}
            {...rest}
          />

          {trailing ? (
            <View style={styles.trailing}>{trailing}</View>
          ) : onToggleSecure ? (
            <Pressable
              onPress={() => {
                haptics.tap();
                onToggleSecure();
              }}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={
                passwordVisible
                  ? secureToggleLabel?.hide ?? 'Скрыть пароль'
                  : secureToggleLabel?.show ?? 'Показать пароль'
              }
              style={styles.eye}
            >
              <Reanimated.View style={[styles.eyeIcon, eyeShowStyle]}>
                <Ionicons name="eye-outline" size={20} color={theme.textSecondary} />
              </Reanimated.View>
              <Reanimated.View style={[styles.eyeIcon, eyeHideStyle]}>
                <Ionicons name="eye-off-outline" size={20} color={theme.textSecondary} />
              </Reanimated.View>
            </Pressable>
          ) : null}
        </View>
      </Reanimated.View>

      {showCaps ? (
        <FieldNote
          text={capsLockLabel}
          color={theme.warning}
          icon="warning-outline"
          reduced={reduced}
        />
      ) : null}

      {error ? (
        <FieldNote key={error} text={error} color={theme.danger} icon="alert-circle-outline" reduced={reduced} />
      ) : hint ? (
        <View style={styles.noteRow}>
          {success ? (
            <Reanimated.View style={successStyle} accessible={false} importantForAccessibility="no">
              <Ionicons name="checkmark-circle" size={12} color={theme.success} />
            </Reanimated.View>
          ) : null}
          <Text style={[styles.noteText, { color: hintColor }]}>{hint}</Text>
        </View>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  fieldWrap: { height: 56, justifyContent: 'center', overflow: 'visible' },
  surface: { borderRadius: 14 },
  border: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: 14,
    borderWidth: 1.5,
  },
  halo: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: 14,
    borderWidth: 2,
  },
  leading: { position: 'absolute', left: 14, top: 0, bottom: 0, justifyContent: 'center' },
  bigLabel: { position: 'absolute', top: 18, right: 15 },
  bigLabelText: { fontSize: 15.5 },
  smallLabel: { position: 'absolute', top: 7, right: 15 },
  smallLabelText: { fontSize: 10.5, fontWeight: '700', letterSpacing: 0.4 },
  input: {
    height: 56,
    paddingTop: 19,
    paddingBottom: 5,
    fontSize: 15.5,
  },
  trailing: { position: 'absolute', right: 4, top: 0, bottom: 0, justifyContent: 'center' },
  eye: { position: 'absolute', right: 4, top: 0, bottom: 0, width: 44, alignItems: 'center', justifyContent: 'center' },
  eyeIcon: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  noteRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 5,
    paddingHorizontal: 4,
  },
  noteText: { fontSize: 11.5, lineHeight: 15, flexShrink: 1 },
});
