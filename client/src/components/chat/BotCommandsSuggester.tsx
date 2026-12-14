import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../theme/useTheme';
import type { BotCommand } from '../../data/api';

export interface BotCommandGroup {
  botLabel: string;
  commands: BotCommand[];
}

/**
 * Всплывающий список команд ботов над композером: показ — когда текст
 * совпадает с ^/[a-z0-9_]*$ (решает экран чата), фильтр по префиксу — здесь.
 * Несколько ботов в чате группируются заголовками с именем бота.
 */
export function BotCommandsSuggester({
  groups,
  prefix,
  onPick,
}: {
  groups: BotCommandGroup[];
  prefix: string;
  onPick: (command: string) => void;
}) {
  const theme = useTheme();
  const needle = prefix.trim().toLowerCase();
  const shown = groups
    .map((g) => ({
      botLabel: g.botLabel,
      commands: g.commands.filter((c) => c.command.toLowerCase().startsWith(needle)),
    }))
    .filter((g) => g.commands.length > 0);
  if (!shown.length) return null;
  const multi = shown.length > 1;

  return (
    <View
      style={[styles.panel, { backgroundColor: theme.surfaceElevated, borderColor: theme.line }]}
      accessibilityLabel="Команды бота"
    >
      <ScrollView style={styles.list} keyboardShouldPersistTaps="always">
        {shown.map((g) => (
          <View key={g.botLabel}>
            {multi ? (
              <Text style={[styles.groupTitle, { color: theme.textDisabled }]} numberOfLines={1}>
                {g.botLabel}
              </Text>
            ) : null}
            {g.commands.map((c) => (
              <Pressable
                key={`${g.botLabel}:${c.command}`}
                onPress={() => onPick(c.command)}
                accessibilityRole="button"
                accessibilityLabel={`Команда /${c.command}${c.description ? ` — ${c.description}` : ''}`}
                style={({ pressed }) => [styles.row, { backgroundColor: pressed ? theme.surfacePressed : 'transparent' }]}
              >
                <Ionicons name="terminal-outline" size={15} color={theme.accent} />
                <Text style={[styles.command, { color: theme.accent }]} numberOfLines={1}>
                  /{c.command}
                </Text>
                {c.description ? (
                  <Text style={[styles.description, { color: theme.textSecondary }]} numberOfLines={1}>
                    {c.description}
                  </Text>
                ) : null}
              </Pressable>
            ))}
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    marginHorizontal: 12,
    marginBottom: 6,
    borderRadius: 16,
    borderWidth: 1,
    overflow: 'hidden',
  },
  list: { maxHeight: 220 },
  groupTitle: { fontSize: 11, fontWeight: '700', paddingHorizontal: 14, paddingTop: 8, paddingBottom: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 9 },
  command: { fontSize: 14, fontWeight: '800' },
  description: { fontSize: 12.5, flex: 1 },
});
