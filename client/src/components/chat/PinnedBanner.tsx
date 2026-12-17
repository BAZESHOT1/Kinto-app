import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { MotiView } from 'moti';
import { useTheme } from '../../theme/useTheme';
import { bubblePalette } from './bubbleTokens';

/**
 * Плашка закреплённого сообщения под шапкой (Telegram-style): одна строка
 * «отправитель · иконка вложения · сниппет», тап ведёт к сообщению и
 * подсвечивает его, крестик открепляет (только при наличии права).
 *
 * Иконка: контурная канцелярская кнопка `pin-outline`, повёрнутая на 45°.
 * Это осознанно другой знак, чем залитый `pin` в меню действий и в карточке
 * закрепа в информации о чате: контур читается легче в тонкой строке, а
 * наклон повторяет пушпин Telegram. Поворот только у иконки, строка остаётся
 * ровной.
 *
 * Данные: Hub хранит одно закреплённое сообщение на чат, поэтому count/index
 * сегодня всегда 1. Пропсы count/index/onPrev/onNext уже поддерживают стек,
 * чтобы плашка не переделывалась, когда сервер начнёт отдавать несколько пинов:
 * при count > 1 справа появляются счётчик и оба шеврона, а свайп по строке
 * листает стек.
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
  // Тот же нейтральный пузырь, что у входящих сообщений: плашка живёт в ленте
  // и не должна выглядеть отдельным стеклянным островом.
  const palette = bubblePalette(theme);
  const multiple = count > 1;
  const touchX = React.useRef<number | null>(null);
  const swiped = React.useRef(false);

  const sideButton = (
    icon: keyof typeof Ionicons.glyphMap,
    label: string,
    onPressSide: () => void,
  ) => (
    <Pressable
      onPress={onPressSide}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={6}
      style={({ pressed }) => [styles.side, { opacity: pressed ? 0.5 : 1 }]}
    >
      <Ionicons name={icon} size={16} color={palette.meta} />
    </Pressable>
  );

  return (
    <MotiView
      from={{ opacity: 0, translateY: -8 }}
      animate={{ opacity: 1, translateY: 0 }}
      transition={{ type: 'spring', damping: 24, stiffness: 300 }}
      style={[styles.wrap, { backgroundColor: palette.background, borderColor: palette.border }]}
    >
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
        accessibilityLabel={
          multiple
            ? `Перейти к закреплённому сообщению ${index + 1} из ${count}`
            : 'Перейти к закреплённому сообщению'
        }
        style={({ pressed }) => [
          styles.body,
          { backgroundColor: pressed ? palette.pressed : 'transparent' },
        ]}
      >
        <Ionicons name="pin-outline" size={15} color={theme.accent} style={styles.pinIcon} />
        <View style={styles.line}>
          {username ? (
            <Text style={[styles.sender, { color: theme.accent }]} numberOfLines={1}>
              {username}
            </Text>
          ) : null}
          {mediaIcon ? <Ionicons name={mediaIcon} size={12} color={palette.meta} /> : null}
          <Text style={[styles.snippet, { color: palette.meta }]} numberOfLines={1}>
            {text}
          </Text>
        </View>
      </Pressable>
      {multiple ? (
        <>
          <Text style={[styles.counter, { color: palette.meta }]}>
            {index + 1}/{count}
          </Text>
          {onPrev ? sideButton('chevron-back', 'Предыдущее закреплённое сообщение', onPrev) : null}
          {onNext ? sideButton('chevron-forward', 'Следующее закреплённое сообщение', onNext) : null}
        </>
      ) : null}
      {onUnpin ? sideButton('close', 'Открепить сообщение', onUnpin) : null}
    </MotiView>
  );
}

const styles = StyleSheet.create({
  wrap: {
    marginHorizontal: 10,
    marginTop: 8,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    overflow: 'hidden',
  },
  body: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    minHeight: 40,
    paddingVertical: 6,
    paddingLeft: 10,
    paddingRight: 4,
  },
  pinIcon: { transform: [{ rotate: '45deg' }] },
  line: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 4 },
  sender: { fontSize: 13, fontWeight: '800', flexShrink: 1, maxWidth: '45%' },
  snippet: { fontSize: 13, flexShrink: 1 },
  counter: { fontSize: 11, fontWeight: '700', fontVariant: ['tabular-nums'], marginRight: 2 },
  side: { width: 30, height: 38, alignItems: 'center', justifyContent: 'center' },
});
