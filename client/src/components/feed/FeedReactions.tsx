/**
 * Сводка реакций поста: компактные чипсы «реакция + число».
 *
 * Лист memo: родительская карточка может перерисоваться (подписка, смена
 * ширины), но пока массив реакций сохраняет identity, чипсы не трогаются.
 * Если передан onToggle, чипсы становятся кнопками, а рядом появляется
 * быстрый пикер: тап по чипсу ставит/снимает мою реакцию, тап по «+» открывает
 * ряд быстрых эмодзи и разрешённых стикеров-реакций. Без onToggle это
 * read-only сводка (подписчик ещё не вступил в канал — Hub отклонил бы реакцию).
 *
 * Мои реакции всегда идут первыми: Hub отдаёт только топ-3 группы, и без этого
 * только что поставленная реакция с count=1 могла не попасть в видимые чипсы
 * (баг «нажал +, а подсветки нет»). Один пользователь = одна реакция, поэтому
 * подсветка ровно одна; замена делает это правило видимым и в пикере.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useQuery } from '@tanstack/react-query';
import { useTheme } from '../../theme/useTheme';
import { QUICK_REACTIONS } from '../chat/ReactionPicker';
import { ReactionGlyph } from '../chat/ReactionRow';
import { StickerView } from '../stickers/StickerView';
import * as api from '../../data/api';
import { formatCount } from './feedFormat';
import type { FeedReaction } from './feedTypes';

/** Больше шести чипсов не влезает в одну строку на узком экране. */
const MAX_CHIPS = 6;

/** Мои реакции первыми, остальные в исходном порядке Hub. */
function mineFirst(reactions: FeedReaction[]): FeedReaction[] {
  return [...reactions.filter((r) => r.mine), ...reactions.filter((r) => !r.mine)];
}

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
  // Стикеры-реакции грузятся только когда пикер открыт: это общий кэш чата.
  const stickerReactions = useQuery({
    queryKey: ['stickers', 'reactions'],
    queryFn: () => api.api.stickerReactions(),
    enabled: picker && Boolean(onToggle),
    staleTime: 60_000,
  });
  if (!reactions.length && !onToggle) return null;
  const shown = mineFirst(reactions).slice(0, MAX_CHIPS);
  const shownSum = shown.reduce((sum, r) => sum + r.count, 0);
  const rest = total !== undefined && total > shownSum ? total - shownSum : 0;
  const mineSet = new Set(reactions.filter((r) => r.mine).map((r) => r.emoji));
  const chipStyle = (key: string, mine: boolean) => [
    styles.chip,
    {
      backgroundColor: mine ? theme.accentSoft : hovered === key ? theme.surfacePressed : theme.surfaceElevated,
      borderColor: mine ? theme.accent : hovered === key ? theme.textDisabled : theme.line,
    },
  ];
  return (
    <View style={styles.wrap}>
      <View style={styles.row} accessibilityLabel="Реакции">
        {shown.map((r) => {
          const content = (
            <>
              <ReactionGlyph emoji={r.emoji} playOnce={r.mine} />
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
              accessibilityLabel={`Реакция ${r.emoji.startsWith(api.REACTION_STICKER_PREFIX) ? 'стикер' : r.emoji}, ${r.count}`}
              accessibilityHint="Поставить или снять реакцию"
              style={({ pressed }) => [...chipStyle(r.emoji, r.mine), { opacity: pressed ? 0.6 : 1 }]}
            >
              {content}
            </Pressable>
          ) : (
            <View key={r.emoji} style={chipStyle(r.emoji, r.mine)}>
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
                backgroundColor: picker
                  ? theme.accentSoft
                  : hovered === '__add'
                    ? theme.surfacePressed
                    : theme.surfaceElevated,
                borderColor: picker ? theme.accent : hovered === '__add' ? theme.textDisabled : theme.line,
                opacity: pressed ? 0.6 : 1,
              },
            ]}
          >
            <Ionicons name={picker ? 'close' : 'happy-outline'} size={13} color={picker ? theme.accent : theme.textSecondary} />
          </Pressable>
        ) : null}
      </View>
      {picker && onToggle ? (
        <View style={[styles.row, styles.picker, { backgroundColor: theme.surfaceElevated, borderColor: theme.line }]}>
          {QUICK_REACTIONS.map((emoji) => {
            const active = mineSet.has(emoji);
            return (
              <Pressable
                key={emoji}
                onPress={() => {
                  onToggle(emoji);
                  setPicker(false);
                }}
                accessibilityRole="button"
                accessibilityLabel={`Реакция ${emoji}${active ? ', выбрана' : ''}`}
                style={({ pressed }) => [
                  styles.quick,
                  active && { backgroundColor: theme.accentSoft, borderColor: theme.accent },
                  { opacity: pressed ? 0.5 : 1 },
                ]}
              >
                <Text style={{ fontSize: 17 }}>{emoji}</Text>
              </Pressable>
            );
          })}
          {stickerReactions.data?.stickers.map((st) => {
            const emoji = `${api.REACTION_STICKER_PREFIX}${st.id}`;
            const active = mineSet.has(emoji);
            return (
              <Pressable
                key={st.id}
                onPress={() => {
                  onToggle(emoji);
                  setPicker(false);
                }}
                accessibilityRole="button"
                accessibilityLabel={`Реакция-стикер ${st.emoji}${active ? ', выбрана' : ''}`}
                style={({ pressed }) => [
                  styles.quick,
                  active && { backgroundColor: theme.accentSoft, borderColor: theme.accent },
                  { opacity: pressed ? 0.5 : 1 },
                ]}
              >
                <StickerView sticker={st} size={24} animate />
              </Pressable>
            );
          })}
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
    minHeight: 26,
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
  quick: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
