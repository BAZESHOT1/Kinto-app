import React from 'react';
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../theme/useTheme';
import type { Theme } from '../../theme/theme';
import type { BotMenuButton } from '../../data/api';

/** #RGB/#RRGGBB → #RRGGBB (или null для не-hex). */
function normalizeHex(raw: string): string | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(raw.trim());
  if (!m) return null;
  const hex = m[1]!;
  return `#${(hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex).toUpperCase()}`;
}

/** Контрастный текст для произвольного фона (яркость по sRGB-весам). */
function contrastText(background: string): string {
  const hex = normalizeHex(background)?.slice(1) ?? '000000';
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.6 ? '#111111' : '#FFFFFF';
}

/** Пресет/hex цвета меню-кнопки → фон и контрастный текст в текущей теме. */
export function resolveMenuButtonColors(color: string, theme: Theme): { background: string; text: string } {
  const preset = (color || 'accent').trim().toLowerCase();
  if (preset === 'accent') return { background: theme.accent, text: theme.onAccent };
  if (preset === 'success') return { background: theme.success, text: contrastText(theme.success) };
  if (preset === 'danger') return { background: theme.danger, text: contrastText(theme.danger) };
  if (preset === 'warning') return { background: theme.warning, text: contrastText(theme.warning) };
  if (preset === 'neutral') return { background: theme.surfaceElevated, text: theme.textPrimary };
  const hex = normalizeHex(preset);
  if (hex) return { background: hex, text: contrastText(hex) };
  return { background: theme.accent, text: theme.onAccent };
}

/**
 * Меню-кнопка бота в прямом чате (Telegram-like): пилюля с настраиваемым
 * текстом и цветом над композером. Запускает привязанное мини-приложение
 * (или webAppUrl), поэтому сама ничего не знает о навигации.
 */
export function MiniAppButton({
  button,
  onPress,
  style,
}: {
  button: BotMenuButton;
  onPress: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  const theme = useTheme();
  const colors = resolveMenuButtonColors(button.color, theme);
  return (
    <View style={[styles.row, style]}>
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={button.text}
        style={({ pressed }) => [styles.pill, { backgroundColor: colors.background, opacity: pressed ? 0.78 : 1 }]}
      >
        <Ionicons name="apps-outline" size={15} color={colors.text} />
        <Text numberOfLines={1} style={[styles.label, { color: colors.text }]}>
          {button.text}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', paddingHorizontal: 14, paddingBottom: 6 },
  pill: {
    maxWidth: 260,
    height: 34,
    borderRadius: 17,
    paddingHorizontal: 13,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  label: { fontSize: 13, fontWeight: '800', flexShrink: 1 },
});
