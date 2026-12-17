/**
 * Сводка реакций поста: компактные чипсы «эмодзи + число».
 *
 * Лист memo: родительская карточка может перерисоваться (подписка, смена
 * ширины), но пока массив реакций сохраняет identity, чипсы не трогаются.
 * Отдельный компонент нужен и для будущих patch-обновлений реакций: меняется
 * только этот кусок строки, а не весь пост.
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../theme/useTheme';
import { formatCount } from './feedFormat';
import type { FeedReaction } from './feedTypes';

/** Больше шести чипсов не влезает в одну строку на узком экране. */
const MAX_CHIPS = 6;

export const FeedReactions = React.memo(function FeedReactions({ reactions }: { reactions: FeedReaction[] }) {
  const theme = useTheme();
  if (!reactions.length) return null;
  return (
    <View style={styles.row} accessibilityLabel="Реакции">
      {reactions.slice(0, MAX_CHIPS).map((r) => (
        <View
          key={r.emoji}
          style={[
            styles.chip,
            {
              backgroundColor: r.mine ? theme.accentSoft : theme.surfaceElevated,
              borderColor: r.mine ? theme.accent : theme.line,
            },
          ]}
        >
          <Text style={{ fontSize: 12.5 }}>{r.emoji}</Text>
          <Text style={{ color: r.mine ? theme.accent : theme.textSecondary, fontSize: 12, fontWeight: '700' }}>
            {formatCount(r.count)}
          </Text>
        </View>
      ))}
    </View>
  );
});

const styles = StyleSheet.create({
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
});
