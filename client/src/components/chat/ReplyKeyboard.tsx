import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useTheme } from '../../theme/useTheme';
import type { ReplyKeyboard as ReplyKeyboardData } from '../../data/api';

/**
 * Reply-клавиатура бота (Telegram ReplyKeyboardMarkup): пилюли над композером,
 * каждая строка тянется на всю ширину. Тап отправляет текст кнопки обычным
 * сообщением пользователя (колбэк экрана); жизненным циклом клавиатуры
 * управляет бот (Hub присылает новый набор в chatInfo.replyKeyboard).
 */
export function ReplyKeyboard({
  keyboard,
  onPress,
  disabled,
}: {
  keyboard: ReplyKeyboardData;
  onPress: (text: string) => void;
  disabled?: boolean;
}) {
  const theme = useTheme();
  if (!keyboard.rows.length) return null;
  return (
    <View
      accessibilityLabel="Клавиатура бота"
      style={{ gap: 8, paddingHorizontal: 14, paddingBottom: 8 }}
    >
      {keyboard.rows.map((row, ri) => (
        <View key={`rk-row-${ri}`} style={{ flexDirection: 'row', gap: 8 }}>
          {row.map((label, ci) => (
            <Pressable
              key={`rk-${ri}-${ci}-${label}`}
              onPress={() => onPress(label)}
              disabled={disabled}
              accessibilityRole="button"
              accessibilityLabel={label}
              accessibilityState={{ disabled: Boolean(disabled) }}
              style={({ pressed }) => ({
                flex: 1,
                minHeight: 44,
                paddingHorizontal: 12,
                paddingVertical: 10,
                borderRadius: 14,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: pressed ? theme.accentSoft : theme.surfacePressed,
                borderWidth: 1,
                borderColor: pressed ? theme.accent : theme.line,
                opacity: disabled ? 0.5 : 1,
                transform: [{ scale: pressed ? 0.96 : 1 }],
              })}
            >
              <Text
                numberOfLines={2}
                style={{ color: theme.textPrimary, fontSize: 14.5, fontWeight: '700', textAlign: 'center' }}
              >
                {label}
              </Text>
            </Pressable>
          ))}
        </View>
      ))}
    </View>
  );
}
