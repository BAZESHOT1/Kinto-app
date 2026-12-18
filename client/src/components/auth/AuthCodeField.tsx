/**
 * AuthCodeField — поле одноразового кода поверх AuthField.
 *
 * Отличия от обычного поля: цифровая клавиатура, autofill one-time-code,
 * центрированный «моноширинный» ввод и кнопка вставки из буфера обмена
 * (expo-clipboard, на web — с тихим fallback при отказе в доступе).
 */
import React from 'react';
import { Pressable, StyleSheet, type StyleProp, type TextInput, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { AuthField } from './AuthField';
import { useTheme } from '../../theme/useTheme';
import { useHaptics } from '../useHaptics';

export interface AuthCodeFieldProps {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  /** Максимум цифр (verify-код Hub'а — 4). Без значения длина не ограничивается. */
  length?: number;
  error?: string | null;
  hint?: string | null;
  autoFocus?: boolean;
  onSubmitEditing?: () => void;
  accessibilityLabel?: string;
  pasteLabel?: string;
  containerStyle?: StyleProp<ViewStyle>;
}

export const AuthCodeField = React.forwardRef<TextInput, AuthCodeFieldProps>(function AuthCodeField(
  {
    label,
    value,
    onChangeText,
    length,
    error,
    hint,
    autoFocus,
    onSubmitEditing,
    accessibilityLabel,
    pasteLabel = 'Вставить из буфера',
    containerStyle,
  },
  ref,
) {
  const theme = useTheme();
  const haptics = useHaptics();

  const paste = async () => {
    haptics.tap();
    try {
      const text = await Clipboard.getStringAsync();
      const digits = text.replace(/\D/g, '');
      const clipped = length ? digits.slice(0, length) : digits;
      if (clipped) onChangeText(clipped);
    } catch {
      /* нет разрешения на буфер обмена / пусто — молча */
    }
  };

  return (
    <AuthField
      ref={ref}
      label={label}
      value={value}
      onChangeText={onChangeText}
      sanitize={(v) => {
        const digits = v.replace(/\D/g, '');
        return length ? digits.slice(0, length) : digits;
      }}
      error={error}
      hint={hint}
      autoFocus={autoFocus}
      onSubmitEditing={onSubmitEditing}
      accessibilityLabel={accessibilityLabel ?? label}
      keyboardType="number-pad"
      inputMode="numeric"
      autoComplete="one-time-code"
      textContentType="oneTimeCode"
      maxLength={length}
      returnKeyType="done"
      containerStyle={containerStyle}
      inputStyle={styles.code}
      trailing={
        <Pressable
          onPress={() => void paste()}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={pasteLabel}
          style={({ pressed }) => [styles.paste, { opacity: pressed ? 0.55 : 1 }]}
        >
          <Ionicons name="clipboard-outline" size={18} color={theme.textSecondary} />
        </Pressable>
      }
    />
  );
});

const styles = StyleSheet.create({
  code: {
    textAlign: 'center',
    fontSize: 21,
    fontWeight: '700',
    letterSpacing: 10,
    paddingLeft: 48,
    paddingRight: 48,
  },
  paste: { width: 42, height: 42, alignItems: 'center', justifyContent: 'center' },
});
