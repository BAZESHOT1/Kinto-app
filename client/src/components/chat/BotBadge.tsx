import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../theme/useTheme';

/** Маленький чип «бот» рядом с именем: список чатов, шапка, поиск, профиль. */
export function BotBadge() {
  const theme = useTheme();
  return (
    <View
      accessibilityLabel="бот"
      style={[styles.chip, { backgroundColor: theme.accentSoft }]}
    >
      <Ionicons name="hardware-chip-outline" size={10} color={theme.accent} />
      <Text style={[styles.text, { color: theme.accent }]}>бот</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    borderRadius: 6,
    paddingHorizontal: 5,
    paddingVertical: 2,
    flexShrink: 0,
  },
  text: { fontSize: 10, fontWeight: '800', lineHeight: 12 },
});
