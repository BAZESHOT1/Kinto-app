/**
 * Композер обсуждения: скрепка, поле с аватаркой, эмодзи, микрофон/отправка.
 *
 * Вложения и голосовые Hub в комментариях не принимает (только текст),
 * поэтому эти кнопки честно предлагают уйти в чат, а не имитируют отправку.
 * Эмодзи-панель здесь компактная: полный пикер со стикерами и GIF живёт в чате.
 */
import React from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Avatar } from '../../Avatar';
import { Glass, GLASS_FILL_BUTTON } from '../../Glass';
import { useTheme } from '../../../theme/useTheme';
import { EMOJI_CATEGORIES } from '../../../data/emoji';
import type { ReplyTarget } from './model';

function CircleButton({
  icon,
  label,
  onPress,
  active,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  onPress: () => void;
  active?: boolean;
}) {
  const theme = useTheme();
  return (
    <Glass
      radius={999}
      fill={active ? theme.accentSoft : GLASS_FILL_BUTTON}
      borderColor={active ? theme.accent : undefined}
      intensity={64}
      style={styles.circle}
    >
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={label}
        style={({ pressed }) => [styles.circlePress, { opacity: pressed ? 0.6 : 1 }]}
      >
        <Ionicons name={icon} size={18} color={active ? theme.accent : theme.textPrimary} />
      </Pressable>
    </Glass>
  );
}

export function CommentsComposer({
  text,
  onChangeText,
  onSend,
  sending,
  canSend,
  myUsername,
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
  myUsername: string;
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
                  style={[
                    styles.emojiTab,
                    { backgroundColor: active ? theme.accentSoft : 'transparent' },
                  ]}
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
        <CircleButton icon="add" label="Вложения" onPress={onAttach} />
        <View style={[styles.inputPill, { backgroundColor: theme.surface, borderColor: theme.line }]}>
          <Avatar name={myUsername || '?'} size={24} hasModule={false} />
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
        </View>
        <CircleButton
          icon="happy-outline"
          label="Эмодзи"
          active={emojiOpen}
          onPress={() => setEmojiOpen((v) => !v)}
        />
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
              <ActivityIndicator size="small" color={theme.onAccent} />
            ) : (
              <Ionicons name="paper-plane" size={17} color={theme.onAccent} />
            )}
          </Pressable>
        ) : (
          <CircleButton icon="mic-outline" label="Голосовое" onPress={onMic} />
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { paddingHorizontal: 12, paddingTop: 6, paddingBottom: 8, gap: 6 },
  row: { flexDirection: 'row', alignItems: 'flex-end', gap: 6 },
  circle: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center' },
  circlePress: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  inputPill: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 7,
    borderWidth: 1,
    borderRadius: 22,
    paddingLeft: 7,
    paddingRight: 10,
    paddingVertical: 6,
    minHeight: 38,
  },
  input: { flex: 1, minWidth: 0, fontSize: 14.5, lineHeight: 19, maxHeight: 96, paddingTop: 2, paddingBottom: 2 },
  send: { width: 38, height: 38, borderRadius: 999, alignItems: 'center', justifyContent: 'center' },
  emojiPanel: { borderWidth: 1, borderRadius: 16, overflow: 'hidden', maxHeight: 230 },
  emojiTabs: { paddingHorizontal: 6, paddingVertical: 5, gap: 2 },
  emojiTab: { width: 34, height: 30, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  emojiList: { maxHeight: 186 },
  emojiGrid: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 6, paddingBottom: 8 },
  emojiCell: { width: 36, height: 32, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  replyBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 9,
    paddingVertical: 6,
  },
  replyBarLine: { width: 3, alignSelf: 'stretch', borderRadius: 2 },
  replyClose: { width: 22, height: 22, alignItems: 'center', justifyContent: 'center' },
});
