/**
 * Сводка реакций поста: компактные чипсы «эмодзи + число».
 *
 * Лист memo: родительская карточка может перерисоваться (подписка, смена
 * ширины), но пока массив реакций сохраняет identity, чипсы не трогаются.
 * Если передан onToggle, чипсы становятся кнопками, а рядом появляется
 * быстрый пикер: тап по чипсу ставит/снимает мою реакцию, тап по «+» открывает
 * ряд быстрых эмодзи. Без onToggle это read-only сводка (подписчик ещё не
 * вступил в канал — Hub отклонил бы реакцию).
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../theme/useTheme';
import { QUICK_REACTIONS } from '../chat/ReactionPicker';
import { formatCount } from './feedFormat';
import type { FeedReaction } from './feedTypes';

/** Больше шести чипсов не влезает в одну строку на узком экране. */
const MAX_CHIPS = 6;

export const FeedReactions = React.memo(function FeedReactions({
  reactions,
  total,
  onToggle,
}: {
  reactions: FeedReaction[];
  /** Всего реакций у сообщения: Hub отдаёт только топ-3 группы. */
  total?: number;
  /** Поставить/снять реакцию: без колбэка сводка только для чтения. */
  onToggle?: (emoji: string) => void;
}) {
  const theme = useTheme();
  const [picker, setPicker] = React.useState(false);
  // ПК: подсветка чипса под курсором (на телефоне hover-событий нет).
  const [hovered, setHovered] = React.useState<string | null>(null);
  if (!reactions.length && !onToggle) return null;
  const shown = reactions.slice(0, MAX_CHIPS);
  const shownSum = shown.reduce((sum, r) => sum + r.count, 0);
  const rest = total !== undefined && total > shownSum ? total - shownSum : 0;
  return (
    <View style={styles.wrap}>
      <View style={styles.row} accessibilityLabel="Реакции">
        {shown.map((r) => {
          const hover = hovered === r.emoji;
          const chip = [
            styles.chip,
            {
              backgroundColor: r.mine ? theme.accentSoft : hover ? theme.surfacePressed : theme.surfaceElevated,
              borderColor: r.mine ? theme.accent : hover ? theme.textDisabled : theme.line,
            },
          ];
          const content = (
            <>
              <Text style={{ fontSize: 12.5 }}>{r.emoji}</Text>
              <Text style={{ color: r.mine ? theme.accent : theme.textSecondary, fontSize: 12, fontWeight: '700' }}>
                {formatCount(r.count)}
              </Text>
            </>
          );
          return onToggle ? (
            <Pressable
              key={r.emoji}
              onPress={() => onToggle(r.emoji)}
              onHoverIn={() => setHovered(r.emoji)}
              onHoverOut={() => setHovered((cur) => (cur === r.emoji ? null : cur))}
              accessibilityRole="button"
              accessibilityLabel={`Реакция ${r.emoji}, ${r.count}`}
              accessibilityHint="Поставить или снять реакцию"
              style={({ pressed }) => [...chip, { opacity: pressed ? 0.6 : 1 }]}
            >
              {content}
            </Pressable>
          ) : (
            <View key={r.emoji} style={chip}>
              {content}
            </View>
          );
        })}
        {rest > 0 ? (
          <View style={[styles.chip, { backgroundColor: theme.surfaceElevated, borderColor: theme.line }]}>
            <Text style={{ color: theme.textSecondary, fontSize: 12, fontWeight: '700' }}>+{formatCount(rest)}</Text>
          </View>
        ) : null}
        {onToggle ? (
          <Pressable
            onPress={() => setPicker((v) => !v)}
            hitSlop={6}
            onHoverIn={() => setHovered('__add')}
            onHoverOut={() => setHovered((cur) => (cur === '__add' ? null : cur))}
            accessibilityRole="button"
            accessibilityLabel={picker ? 'Скрыть быстрые реакции' : 'Добавить реакцию'}
            style={({ pressed }) => [
              styles.chip,
              {
                backgroundColor: hovered === '__add' ? theme.surfacePressed : theme.surfaceElevated,
                borderColor: hovered === '__add' ? theme.textDisabled : theme.line,
                opacity: pressed ? 0.6 : 1,
              },
            ]}
          >
            <Ionicons name={picker ? 'close' : 'happy-outline'} size={13} color={theme.textSecondary} />
          </Pressable>
        ) : null}
      </View>
      {picker && onToggle ? (
        <View style={[styles.row, styles.picker, { backgroundColor: theme.surfaceElevated, borderColor: theme.line }]}>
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
});

const styles = StyleSheet.create({
  wrap: { gap: 4 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 26,
    paddingHorizontal: 9,
    borderRadius: 13,
    borderWidth: StyleSheet.hairlineWidth,
  },
  picker: {
    alignSelf: 'flex-start',
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 6,
    paddingVertical: 3,
  },
  quick: { width: 30, height: 30, alignItems: 'center', justifyContent: 'center' },
});
