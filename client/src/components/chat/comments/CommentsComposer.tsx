/**
 * Композер обсуждения в духе Telegram: скрепка слева, поле «Комментарий»
 * с эмодзи внутри, микрофон или акцентная отправка справа. Над полем -
 * компактная плашка ответа с акцентной полосой и отменой.
 *
 * Вложения и голосовые Hub в комментариях не принимает (только текст),
 * поэтому эти кнопки честно предлагают уйти в чат, а не имитируют отправку.
 * Эмодзи-панель здесь компактная: полный пикер со стикерами и GIF живёт в чате.
 */
import React from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../../theme/useTheme';
import { LottieLoader } from '../../lottie/LottieLoader';
import { EMOJI_CATEGORIES } from '../../../data/emoji';
import type { ReplyTarget } from './model';

export function CommentsComposer({
  text,
  onChangeText,
  onSend,
  sending,
  canSend,
  reply,
  onCancelReply,
  onAttach,
  onMic,
  bottomInset = 0,
}: {
  text: string;
  onChangeText: (value: string) => void;
  onSend: () => void;
  sending: boolean;
  canSend: boolean;
  /** Оставлено для совместимости с лентой (FeedComments): композер больше не рисует аватар в поле. */
  myUsername?: string;
  reply: ReplyTarget | null;
  onCancelReply: () => void;
  onAttach: () => void;
  onMic: () => void;
  /** Нижний safe-area: композер не должен уходить под home indicator. */
  bottomInset?: number;
}) {
  const theme = useTheme();
  const inputRef = React.useRef<TextInput | null>(null);
  const [emojiOpen, setEmojiOpen] = React.useState(false);
  const [emojiCategory, setEmojiCategory] = React.useState(EMOJI_CATEGORIES[0].id);
  const category = EMOJI_CATEGORIES.find((c) => c.id === emojiCategory) ?? EMOJI_CATEGORIES[0];

  React.useEffect(() => {
    if (reply) inputRef.current?.focus();
  }, [reply]);

  const addEmoji = (emoji: string) => {
    onChangeText(text + emoji);
  };

  // На web Enter отправляет, Shift+Enter переносит строку (как в чате).
  const onKeyPress = (event: { nativeEvent: { key: string; shiftKey?: boolean }; preventDefault?: () => void }) => {
    if (Platform.OS !== 'web') return;
    if (event.nativeEvent.key !== 'Enter' || event.nativeEvent.shiftKey) return;
    event.preventDefault?.();
    if (canSend && !sending) onSend();
  };

  return (
    <View style={[styles.root, { paddingBottom: Math.max(bottomInset, 8) }]}>
      {emojiOpen ? (
        <View style={[styles.emojiPanel, { backgroundColor: theme.surface, borderColor: theme.line }]}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.emojiTabs}
            keyboardShouldPersistTaps="handled"
          >
            {EMOJI_CATEGORIES.map((item) => {
              const active = item.id === category.id;
              return (
                <Pressable
                  key={item.id}
                  onPress={() => setEmojiCategory(item.id)}
                  accessibilityRole="button"
                  accessibilityLabel={item.label}
                  style={[styles.emojiTab, { backgroundColor: active ? theme.accentSoft : 'transparent' }]}
                >
                  <Text style={{ fontSize: 16 }}>{item.icon}</Text>
                </Pressable>
              );
            })}
          </ScrollView>
          <ScrollView
            style={styles.emojiList}
            contentContainerStyle={styles.emojiGrid}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {category.items.map((emoji) => (
              <Pressable
                key={emoji}
                onPress={() => addEmoji(emoji)}
                accessibilityRole="button"
                accessibilityLabel={`Эмодзи ${emoji}`}
                style={({ pressed }) => [styles.emojiCell, { backgroundColor: pressed ? theme.surfacePressed : 'transparent' }]}
              >
                <Text style={{ fontSize: 20 }}>{emoji}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      ) : null}

      {reply ? (
        <View style={[styles.replyBar, { backgroundColor: theme.surface, borderColor: theme.line }]}>
          <View style={[styles.replyBarLine, { backgroundColor: theme.accent }]} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ color: theme.accent, fontSize: 11.5, fontWeight: '800' }} numberOfLines={1}>
              @{reply.username}
            </Text>
            <Text style={{ color: theme.textSecondary, fontSize: 12 }} numberOfLines={1}>
              {reply.text || '…'}
            </Text>
          </View>
          <Pressable
            onPress={onCancelReply}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Отменить ответ"
            style={({ pressed }) => [styles.replyClose, { opacity: pressed ? 0.5 : 1 }]}
          >
            <Ionicons name="close" size={15} color={theme.textSecondary} />
          </Pressable>
        </View>
      ) : null}

      <View style={styles.row}>
        <Pressable
          onPress={onAttach}
          accessibilityRole="button"
          accessibilityLabel="Вложения"
          hitSlop={6}
          style={({ pressed }) => [styles.side, { opacity: pressed ? 0.55 : 1 }]}
        >
          <Ionicons name="attach" size={23} color={theme.textSecondary} />
        </Pressable>
        <View style={[styles.inputPill, { backgroundColor: theme.surface, borderColor: theme.line }]}>
          <TextInput
            ref={inputRef}
            value={text}
            onChangeText={onChangeText}
            multiline
            maxLength={2000}
            placeholder="Комментарий"
            placeholderTextColor={theme.textSecondary}
            accessibilityLabel="Текст комментария"
            onKeyPress={onKeyPress as never}
            style={[styles.input, { color: theme.textPrimary }]}
          />
          <Pressable
            onPress={() => setEmojiOpen((v) => !v)}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={emojiOpen ? 'Скрыть эмодзи' : 'Эмодзи'}
            style={({ pressed }) => [styles.emojiBtn, { opacity: pressed ? 0.55 : 1 }]}
          >
            <Ionicons
              name={emojiOpen ? 'close-circle' : 'happy-outline'}
              size={19}
              color={emojiOpen ? theme.accent : theme.textSecondary}
            />
          </Pressable>
        </View>
        {canSend || sending ? (
          <Pressable
            onPress={onSend}
            disabled={sending}
            accessibilityRole="button"
            accessibilityLabel="Отправить комментарий"
            style={({ pressed }) => [
              styles.send,
              { backgroundColor: theme.accent, opacity: sending ? 0.6 : pressed ? 0.85 : 1 },
            ]}
          >
            {sending ? (
              <LottieLoader size={20} color={theme.onAccent} mutedColor={theme.onAccent} />
            ) : (
              <Ionicons name="arrow-up" size={19} color={theme.onAccent} />
            )}
          </Pressable>
        ) : (
          <Pressable
            onPress={onMic}
            accessibilityRole="button"
            accessibilityLabel="Голосовое"
            hitSlop={6}
            style={({ pressed }) => [styles.side, { opacity: pressed ? 0.55 : 1 }]}
          >
            <Ionicons name="mic-outline" size={22} color={theme.textSecondary} />
          </Pressable>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { paddingHorizontal: 10, paddingTop: 6, paddingBottom: 8, gap: 6 },
  row: { flexDirection: 'row', alignItems: 'flex-end', gap: 4 },
  side: { width: 36, height: 38, alignItems: 'center', justifyContent: 'center' },
  inputPill: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 4,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 20,
    paddingLeft: 12,
    paddingRight: 6,
    paddingVertical: 4,
    minHeight: 38,
  },
  input: { flex: 1, minWidth: 0, fontSize: 14.5, lineHeight: 19, maxHeight: 96, paddingTop: 6, paddingBottom: 6 },
  emojiBtn: { width: 30, height: 30, alignItems: 'center', justifyContent: 'center', alignSelf: 'flex-end' },
  send: { width: 38, height: 38, borderRadius: 999, alignItems: 'center', justifyContent: 'center' },
  emojiPanel: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 14, overflow: 'hidden', maxHeight: 230 },
  emojiTabs: { paddingHorizontal: 6, paddingVertical: 5, gap: 2 },
  emojiTab: { width: 34, height: 30, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  emojiList: { maxHeight: 186 },
  emojiGrid: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 6, paddingBottom: 8 },
  emojiCell: { width: 36, height: 32, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  replyBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 10,
    paddingHorizontal: 9,
    paddingVertical: 6,
  },
  replyBarLine: { width: 3, alignSelf: 'stretch', borderRadius: 2 },
  replyClose: { width: 22, height: 22, alignItems: 'center', justifyContent: 'center' },
});
