import { Plate } from './Plate';
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { MotiView } from 'moti';
import { useTheme } from '../../theme/useTheme';

/**
 * Плашка закреплённого сообщения под шапкой (Telegram-style): иконка, подпись
 * «Закреплённое сообщение», одна строка сниппета с иконкой типа вложения.
 * Тап ведёт к сообщению, крестик открепляет (только при наличии права).
 *
 * Данные: Hub хранит одно закреплённое сообщение на чат, поэтому count/index
 * сегодня всегда 1. Пропсы count/index/onPrev/onNext уже поддерживают стек,
 * чтобы плашка не переделывалась, когда сервер начнёт отдавать несколько пинов.
 */
export function PinnedBanner({
  text,
  username,
  mediaIcon,
  count = 1,
  index = 0,
  onPrev,
  onNext,
  onPress,
  onUnpin,
}: {
  text: string;
  username?: string;
  /** Иконка типа вложения в сниппете (фото, видео, опрос…). */
  mediaIcon?: keyof typeof Ionicons.glyphMap;
  /** Сколько сообщений закреплено. */
  count?: number;
  /** Текущий индекс в стеке закреплённых (0-based). */
  index?: number;
  onPrev?: () => void;
  onNext?: () => void;
  onPress: () => void;
  /** Не передан — нет права откреплять, крестик скрыт. */
  onUnpin?: () => void;
}) {
  const theme = useTheme();
  const multiple = count > 1;
  const label = multiple ? `Закреплённое сообщение · ${count}` : 'Закреплённое сообщение';
  // Свайп по плашке листает стек закреплённых (когда он появится на сервере).
  const touchX = React.useRef<number | null>(null);
  const swiped = React.useRef(false);
  return (
    <MotiView
      from={{ opacity: 0, translateY: -8 }}
      animate={{ opacity: 1, translateY: 0 }}
      transition={{ type: 'spring', damping: 24, stiffness: 300 }}
      style={[styles.wrap, { borderColor: theme.line }]}
    >
      <Plate radius={14} style={StyleSheet.absoluteFillObject}>
        <View />
      </Plate>
      <Pressable
        onPress={() => {
          if (swiped.current) {
            swiped.current = false;
            return;
          }
          onPress();
        }}
        onTouchStart={
          multiple
            ? (e) => {
                touchX.current = e.nativeEvent.pageX;
              }
            : undefined
        }
        onTouchEnd={
          multiple
            ? (e) => {
                if (touchX.current == null) return;
                const dx = e.nativeEvent.pageX - touchX.current;
                touchX.current = null;
                if (dx < -32 && onNext) {
                  swiped.current = true;
                  onNext();
                } else if (dx > 32 && onPrev) {
                  swiped.current = true;
                  onPrev();
                }
              }
            : undefined
        }
        accessibilityRole="button"
        accessibilityLabel={multiple ? `Перейти к закреплённому сообщению ${index + 1} из ${count}` : 'Перейти к закреплённому сообщению'}
        style={({ pressed }) => [styles.body, { backgroundColor: pressed ? theme.surfacePressed : 'transparent' }]}
      >
        <View style={[styles.iconChip, { backgroundColor: theme.accentSoft }]}>
          <Ionicons name="pin" size={15} color={theme.accent} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={[styles.label, { color: theme.accent }]} numberOfLines={1}>
            {label}
            {multiple ? <Text style={{ color: theme.textSecondary, fontWeight: '600' }}>{`  ${index + 1}/${count}`}</Text> : null}
          </Text>
          <View style={styles.snippetRow}>
            {mediaIcon ? <Ionicons name={mediaIcon} size={11} color={theme.textSecondary} /> : null}
            <Text style={[styles.snippet, { color: theme.textSecondary }]} numberOfLines={1}>
              {username ? <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>{username}: </Text> : null}
              {text}
            </Text>
          </View>
        </View>
      </Pressable>
      {multiple && onNext ? (
        <Pressable
          onPress={onNext}
          accessibilityRole="button"
          accessibilityLabel="Следующее закреплённое сообщение"
          hitSlop={6}
          style={({ pressed }) => [styles.side, { opacity: pressed ? 0.5 : 1 }]}
        >
          <Ionicons name="chevron-forward" size={16} color={theme.textSecondary} />
        </Pressable>
      ) : multiple && onPrev ? (
        <Pressable
          onPress={onPrev}
          accessibilityRole="button"
          accessibilityLabel="Предыдущее закреплённое сообщение"
          hitSlop={6}
          style={({ pressed }) => [styles.side, { opacity: pressed ? 0.5 : 1 }]}
        >
          <Ionicons name="chevron-back" size={16} color={theme.textSecondary} />
        </Pressable>
      ) : null}
      {onUnpin ? (
        <Pressable
          onPress={onUnpin}
          accessibilityRole="button"
          accessibilityLabel="Открепить сообщение"
          hitSlop={8}
          style={({ pressed }) => [styles.side, { opacity: pressed ? 0.5 : 1 }]}
        >
          <Ionicons name="close" size={17} color={theme.textSecondary} />
        </Pressable>
      ) : null}
    </MotiView>
  );
}

const styles = StyleSheet.create({
  wrap: {
    marginHorizontal: 10,
    marginTop: 8,
    borderRadius: 14,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    overflow: 'hidden',
  },
  body: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6, paddingLeft: 8, paddingRight: 4 },
  iconChip: { width: 30, height: 30, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  label: { fontSize: 11.5, fontWeight: '800' },
  snippetRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 1 },
  snippet: { fontSize: 12.5, flexShrink: 1 },
  side: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
});
