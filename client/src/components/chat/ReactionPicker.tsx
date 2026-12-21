/**
 * Панель реакций по долгому нажатию на сообщение — в стиле Telegram:
 * стеклянная «пилюля» с быстрыми эмодзи и круглой кнопкой-шевроном, которая раскрывает полный набор.
 * Панель выравнивается по стороне сообщения (своё — вправо, чужое — влево) и стоит над ним.
 */
import React from 'react';
import { Platform, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { BlurView } from '../AppBlur';
import { Ionicons } from '@expo/vector-icons';
import { MotiView } from 'moti';
import { useTheme } from '../../theme/useTheme';
import { usePerfReduced } from '../../theme/perf';
import { useReducedMotion } from '../useReducedMotion';
import { useQuery } from '@tanstack/react-query';
import * as api from '../../data/api';
import { StickerView } from '../stickers/StickerView';
import { PressableScale } from './PressableScale';
import { motion } from '../../theme/motion';
import type { HoldSlotFrame } from './HoldOverlay';

export const QUICK_REACTIONS = ['❤️', '👍', '😂', '😮', '😢', '🔥', '🙏'] as const;

/** Полный набор — раскрывается шевроном. */
/** Текст самого меню не выделяется (выделяется только текст сообщения). */
const NO_SELECT = { userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none' } as never;

const MORE_REACTIONS = [
  '👍', '👎', '❤️', '🔥', '🥰', '👏', '😁', '🤔',
  '🤯', '😱', '🤬', '😢', '🎉', '🤩', '🤮', '💩',
  '🙏', '👌', '🕊', '🤡', '🥱', '🥴', '😍', '🐳',
  '❤️‍🔥', '🌚', '🌭', '💯', '🤣', '⚡', '🍌', '🏆',
  '💔', '🤨', '😐', '🍓', '🍾', '💋', '🖕', '😈',
  '😴', '😭', '🤓', '👻', '👨‍💻', '👀', '🎃', '🙈',
] as const;

export type BubbleFrame = { x: number; y: number; width: number; height: number };

export function ReactionPicker({
  visible,
  onClose,
  onPick,
  anchor,
  mine = false,
  inline = false,
  inlineFrame,
  onLayoutHeight,
  selected = [],
}: {
  visible: boolean;
  onClose: () => void;
  onPick: (emoji: string) => void;
  /**
   * Реакции, которые пользователь уже поставил этому сообщению. Подсвечиваем
   * первую (правило Hub: одна реакция на пользователя), повторный тап по ней
   * снимает отметку - ту же toggle-семантику держит сервер.
   */
  selected?: string[];
  /** Оставлено для совместимости: кнопка-шеврон раскрывает набор внутри панели. */
  onMore?: () => void;
  /** Экранные координаты сообщения — панель всплывает над ним. */
  anchor?: BubbleFrame | null;
  /** Своё сообщение: панель прижимается к правому краю пузыря. */
  mine?: boolean;
  /** Встроенный режим: панель лежит в потоке оверлея (он сам расставляет меню и прокручивается). */
  inline?: boolean;
  /** Горизонтальная рамка пузыря и колонки диалога для inline-режима (из HoldOverlay). */
  inlineFrame?: HoldSlotFrame | null;
  onLayoutHeight?: (h: number) => void;
}) {
  const theme = useTheme();
  const perfReduced = usePerfReduced();
  const reduced = useReducedMotion();
  const { width: screenW, height: screenH } = useWindowDimensions();
  const [expanded, setExpanded] = React.useState(false);
  // Одна подсвеченная реакция на пользователя, даже если в легаси-данных их несколько.
  const active = React.useMemo(() => new Set(selected.slice(0, 1)), [selected]);
  // Выбранная реакция всегда видна в быстром ряду: если её там нет, она занимает
  // место последней - иначе подсветку было бы негде увидеть.
  const quickReactions = React.useMemo<readonly string[]>(() => {
    const mine = selected[0];
    if (!mine || mine.startsWith(api.REACTION_STICKER_PREFIX) || (QUICK_REACTIONS as readonly string[]).includes(mine)) {
      return QUICK_REACTIONS;
    }
    return [mine, ...QUICK_REACTIONS.slice(0, -1)];
  }, [selected]);
  // Стикеры, которые администрация разрешила для реакций.
  const stickerReactions = useQuery({ queryKey: ['stickers', 'reactions'], queryFn: () => api.api.stickerReactions(), enabled: visible && expanded, staleTime: 60_000 });
  React.useEffect(() => {
    if (!visible) setExpanded(false);
  }, [visible]);

  // Горизонталь: край пузыря (своё — правый, чужое — левый), зажатый в колонку
  // диалога. В inline-режиме рамку даёт HoldOverlay: на широком экране это
  // колонка чата, а не всё окно.
  const paneLeft = inlineFrame ? inlineFrame.paneLeft : 0;
  const paneRight = inlineFrame ? Math.min(screenW, inlineFrame.paneRight) : screenW;
  const cardW = Math.min(expanded ? 372 : 396, screenW - 24, Math.max(120, paneRight - paneLeft - 24));
  const edgeLeft = inlineFrame ? inlineFrame.left : anchor ? anchor.x : 12;
  const edgeRight = inlineFrame ? inlineFrame.right : anchor ? anchor.x + anchor.width : screenW - 12;
  const rawLeft = inlineFrame || anchor ? (mine ? edgeRight - cardW : edgeLeft) : (screenW - cardW) / 2;
  const left = Math.max(paneLeft + 12, Math.min(rawLeft, paneRight - cardW - 12));
  // Панель над сообщением; если сверху мало места — под ним.
  const flip = anchor ? anchor.y < 80 : false;
  const position = anchor
    ? flip
      ? { top: anchor.y + anchor.height + 8 }
      : { bottom: screenH - anchor.y + 8 }
    : { top: screenH / 2 };

  if (!visible) return null;

  const fill = theme.dark ? 'rgba(34,34,38,0.62)' : 'rgba(250,250,252,0.78)';
  const border = theme.dark ? 'rgba(255,255,255,0.10)' : 'rgba(0,0,0,0.06)';
  // Один слой размытия на холд-меню: его держит оверлей (HoldOverlay). В inline-режиме свой BlurView
  // не рендерим (фон прозрачный); standalone — BlurView как раньше, в облегчённом режиме — glassStrong.
  const showBlur = !inline && !perfReduced;
  const cardBg = perfReduced ? theme.glassStrong : inline ? 'transparent' : undefined;

  const Wrapper = inline ? View : View;
  return (
    <Wrapper
      pointerEvents="box-none"
      style={[
        inline ? { alignSelf: inlineFrame ? 'stretch' : mine ? 'flex-end' : 'flex-start' } : StyleSheet.absoluteFill,
        NO_SELECT,
      ]}
    >
      <MotiView
        from={{ opacity: 0, scale: reduced ? 1 : 0.86, translateY: reduced ? 0 : 10 }}
        animate={{ opacity: 1, scale: 1, translateY: 0 }}
        transition={reduced ? { type: 'timing', duration: 0 } : motion.spring}
        style={[
          styles.card,
          expanded ? styles.cardExpanded : null,
          inline
            ? {
                borderColor: border,
                width: cardW,
                ...(inlineFrame ? { alignSelf: 'flex-start' as const, marginLeft: left - 12 } : null),
              }
            : { borderColor: border, position: 'absolute' as const, left, width: cardW, ...position },
          cardBg ? { backgroundColor: cardBg } : null,
        ]}
        onLayout={(e) => onLayoutHeight?.(Math.round(e.nativeEvent.layout.height))}
      >
        {showBlur ? (
          <BlurView
            intensity={Platform.OS === 'web' ? 0 : 70}
            tint={theme.dark ? 'dark' : 'light'}
            style={[StyleSheet.absoluteFill, { backgroundColor: fill }, Platform.OS === 'web' ? ({ backdropFilter: 'blur(36px) saturate(1.7)', WebkitBackdropFilter: 'blur(36px) saturate(1.7)' } as object) : null]}
            pointerEvents="none"
          />
        ) : null}
        {expanded ? (
          <ScrollView style={{ maxHeight: 232 }} showsVerticalScrollIndicator={false} contentContainerStyle={styles.grid}>
            {MORE_REACTIONS.map((emoji) => {
              const isActive = active.has(emoji);
              return (
                <PressableScale
                  key={emoji}
                  pressedScale={0.86}
                  onPress={() => onPick(emoji)}
                  accessibilityRole="button"
                  accessibilityLabel={isActive ? `Убрать реакцию ${emoji}` : `Реакция ${emoji}`}
                  accessibilityState={{ selected: isActive }}
                  style={[styles.gridCell, isActive ? { backgroundColor: theme.accentSoft, borderRadius: 12 } : null]}
                >
                  <Text style={styles.emoji}>{emoji}</Text>
                  {isActive ? (
                    <View style={[styles.check, { backgroundColor: theme.accent, borderColor: theme.accentSoft }]}>
                      <Ionicons name="checkmark" size={9} color={theme.onAccent} />
                    </View>
                  ) : null}
                </PressableScale>
              );
            })}
            {stickerReactions.data?.stickers.length ? (
              <>
                <Text style={[styles.section, { color: theme.textSecondary }]}>Стикеры</Text>
                {stickerReactions.data.stickers.map((st) => {
                  const key = `${api.REACTION_STICKER_PREFIX}${st.id}`;
                  const isActive = active.has(key);
                  return (
                    <PressableScale
                      key={st.id}
                      pressedScale={0.86}
                      onPress={() => onPick(key)}
                      accessibilityRole="button"
                      accessibilityLabel={isActive ? `Убрать реакцию-стикер ${st.emoji}` : `Реакция-стикер ${st.emoji}`}
                      accessibilityState={{ selected: isActive }}
                      style={[styles.gridCell, isActive ? { backgroundColor: theme.accentSoft, borderRadius: 12 } : null]}
                    >
                      <StickerView sticker={st} size={38} animate />
                      {isActive ? (
                        <View style={[styles.check, { backgroundColor: theme.accent, borderColor: theme.accentSoft }]}>
                          <Ionicons name="checkmark" size={9} color={theme.onAccent} />
                        </View>
                      ) : null}
                    </PressableScale>
                  );
                })}
              </>
            ) : null}
          </ScrollView>
        ) : (
          <View style={styles.row}>
            {quickReactions.map((emoji, index) => {
              const isActive = active.has(emoji);
              return (
                <MotiView
                  key={emoji}
                  from={{ opacity: 0, scale: reduced ? 1 : 0.6, translateY: reduced ? 0 : 8 }}
                  animate={{ opacity: 1, scale: 1, translateY: 0 }}
                  transition={reduced ? { type: 'timing', duration: 0 } : { ...motion.spring, delay: index * motion.staggerStepMs }}
                >
                  <PressableScale
                    pressedScale={0.84}
                    onPress={() => onPick(emoji)}
                    accessibilityRole="button"
                    accessibilityLabel={isActive ? `Убрать реакцию ${emoji}` : `Реакция ${emoji}`}
                    accessibilityState={{ selected: isActive }}
                    style={[
                      styles.emojiBtn,
                      isActive
                        ? { backgroundColor: theme.accentSoft, borderColor: theme.accent, borderWidth: 1.5, borderRadius: 22 }
                        : null,
                    ]}
                  >
                    <Text style={styles.emoji}>{emoji}</Text>
                    {isActive ? (
                      <View style={[styles.check, { backgroundColor: theme.accent, borderColor: theme.accentSoft }]}>
                        <Ionicons name="checkmark" size={9} color={theme.onAccent} />
                      </View>
                    ) : null}
                  </PressableScale>
                </MotiView>
              );
            })}
            <PressableScale
              pressedScale={0.9}
              onPress={() => setExpanded(true)}
              accessibilityRole="button"
              accessibilityLabel="Больше реакций"
              style={[styles.moreBtn, { backgroundColor: theme.dark ? 'rgba(120,120,128,0.55)' : 'rgba(120,120,128,0.28)' }]}
            >
              <Ionicons name="chevron-down" size={22} color={theme.dark ? '#FFFFFF' : '#1C1C1E'} />
            </PressableScale>
          </View>
        )}
      </MotiView>
    </Wrapper>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 22,
    shadowOffset: { width: 0, height: 10 },
    elevation: 14,
  },
  cardExpanded: { borderRadius: 26 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 10, paddingVertical: 8 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', padding: 10 },
  gridCell: { width: '12.5%', height: 44, alignItems: 'center', justifyContent: 'center' },
  emojiBtn: { width: 40, height: 44, alignItems: 'center', justifyContent: 'center' },
  emoji: { fontSize: 28 },
  check: {
    position: 'absolute',
    top: 1,
    right: 1,
    width: 14,
    height: 14,
    borderRadius: 7,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  section: { width: '100%', fontSize: 12, fontWeight: '700', paddingHorizontal: 6, paddingTop: 10, paddingBottom: 4 },
  moreBtn: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
});
