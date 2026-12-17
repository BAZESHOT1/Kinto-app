/**
 * Реакции на комментарий: чипсы-агрегаты (эмодзи/стикер + число) и компактный
 * пикер быстрых эмодзи. Переиспользует ReactionGlyph и QUICK_REACTIONS из
 * реакций сообщений, но без «кто отреагировал»: у комментариев нет отдельного
 * списка реакторов, тап по чипсу ставит/снимает мою реакцию.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../../theme/useTheme';
import type { CommentReaction } from '../../../data/api';
import { ReactionGlyph } from '../ReactionRow';
import { QUICK_REACTIONS } from '../ReactionPicker';

export function CommentReactions({
  reactions,
  onToggle,
}: {
  reactions: CommentReaction[];
  onToggle: (emoji: string) => void;
}) {
  const theme = useTheme();
  const [picker, setPicker] = React.useState(false);

  return (
    <View style={styles.wrap}>
      <View style={styles.row}>
        {reactions.map((r) => (
          <Pressable
            key={r.emoji}
            onPress={() => onToggle(r.emoji)}
            accessibilityRole="button"
            accessibilityLabel={`Реакция ${r.emoji}, ${r.count}`}
            accessibilityHint="Поставить или снять реакцию"
            style={({ pressed }) => [
              styles.chip,
              {
                backgroundColor: r.mine ? theme.accentSoft : theme.surface,
                borderColor: r.mine ? theme.accent : theme.line,
                opacity: pressed ? 0.6 : 1,
              },
            ]}
          >
            <ReactionGlyph emoji={r.emoji} playOnce={false} />
            <Text style={{ fontSize: 11, fontWeight: '700', color: r.mine ? theme.accent : theme.textSecondary }}>
              {r.count}
            </Text>
          </Pressable>
        ))}
        <Pressable
          onPress={() => setPicker((v) => !v)}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel={picker ? 'Скрыть реакции' : 'Добавить реакцию'}
          style={({ pressed }) => [
            styles.chip,
            { borderColor: theme.line, backgroundColor: theme.surface, opacity: pressed ? 0.6 : 1 },
          ]}
        >
          <Ionicons name={picker ? 'close' : 'happy-outline'} size={13} color={theme.textSecondary} />
        </Pressable>
      </View>
      {picker ? (
        <View style={[styles.row, styles.picker, { backgroundColor: theme.surface, borderColor: theme.line }]}>
          {QUICK_REACTIONS.map((emoji) => (
            <Pressable
              key={emoji}
              onPress={() => {
                onToggle(emoji);
                setPicker(false);
              }}
              accessibilityRole="button"
              accessibilityLabel={`Реакция ${emoji}`}
              style={({ pressed }) => [styles.quick, { opacity: pressed ? 0.5 : 1 }]}
            >
              <Text style={{ fontSize: 17 }}>{emoji}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 4, marginTop: 3, paddingLeft: 2 },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 4 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 2,
    minHeight: 23,
  },
  picker: {
    alignSelf: 'flex-start',
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 6,
    paddingVertical: 4,
  },
  quick: { width: 30, height: 30, alignItems: 'center', justifyContent: 'center' },
});
