/**
 * Мелкие элементы обсуждения: пилюля даты, подпись «Начало обсуждения»,
 * бейдж роли автора, метка OP, линии ветки, переключатель сортировки,
 * «Ещё N ответов» и разделитель непрочитанных. Стекло и токены темы
 * берём те же, что у шапки чата.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Glass, GLASS_FILL_BUTTON } from '../../Glass';
import { useTheme } from '../../../theme/useTheme';
import type { CommentSort } from './model';

export function DateChip({ label }: { label: string }) {
  const theme = useTheme();
  if (!label) return null;
  return (
    <View style={styles.center} pointerEvents="none">
      <Glass radius={13} fill={GLASS_FILL_BUTTON} intensity={64} style={styles.dateChip}>
        <Text style={[styles.dateText, { color: theme.textSecondary }]}>{label}</Text>
      </Glass>
    </View>
  );
}

/** Центральная подпись между постом и первым комментарием. */
export function DiscussionStart() {
  const theme = useTheme();
  return (
    <View style={styles.discussion} pointerEvents="none">
      <View style={[styles.line, { backgroundColor: theme.line }]} />
      <Text style={[styles.discussionText, { color: theme.textSecondary }]}>Начало обсуждения</Text>
      <View style={[styles.line, { backgroundColor: theme.line }]} />
    </View>
  );
}

/** «админ» / «мод» справа от имени автора. У обычных участников бейджа нет. */
export function RoleBadge({ role }: { role?: string | null }) {
  const theme = useTheme();
  const value = (role ?? '').toLowerCase();
  const staff = value === 'owner' || value === 'admin';
  const mod = value === 'moderator';
  if (!staff && !mod) return null;
  const color = staff ? theme.success : theme.warning;
  return (
    <View style={[styles.badge, { backgroundColor: theme.surfacePressed, borderColor: color }]}>
      <Text style={[styles.badgeText, { color }]}>{staff ? 'админ' : 'мод'}</Text>
    </View>
  );
}

/** Метка «автор» у комментариев автора исходного поста (OP). */
export function OpBadge() {
  const theme = useTheme();
  return (
    <View style={[styles.badge, { backgroundColor: theme.accentSoft, borderColor: theme.accent }]}>
      <Text style={[styles.badgeText, { color: theme.accent }]}>автор</Text>
    </View>
  );
}

/**
 * Вертикальные линии ветки слева от комментария: по одной на уровень.
 * Цвет нейтральный (как в Telegram), а не радужный по глубине: линия - это
 * структура, а не ещё один смысловой слой. После MAX_THREAD_INDENT новые
 * линии не добавляются - отступ перестаёт расти, но строка остаётся в ветке.
 */
export function ThreadLines({ depth, max = 4 }: { depth: number; max?: number }) {
  const theme = useTheme();
  const count = Math.max(0, Math.min(depth, max));
  if (!count) return null;
  return (
    <View style={styles.lines} pointerEvents="none">
      {Array.from({ length: count }, (_, level) => (
        <View key={level} style={styles.lineCol}>
          <View style={[styles.threadLine, { backgroundColor: theme.textDisabled }]} />
        </View>
      ))}
    </View>
  );
}

const SORT_OPTIONS: Array<{ value: CommentSort; label: string }> = [
  { value: 'new', label: 'Новые' },
  { value: 'top', label: 'Топ' },
  { value: 'old', label: 'Старые' },
];

/** Сегментированный переключатель сортировки веток: Новые / Топ / Старые. */
export function SortTabs({
  value,
  onChange,
}: {
  value: CommentSort;
  onChange: (value: CommentSort) => void;
}) {
  const theme = useTheme();
  return (
    <View style={[styles.sortWrap, { backgroundColor: theme.surface, borderColor: theme.line }]}>
      {SORT_OPTIONS.map((option) => {
        const active = option.value === value;
        return (
          <Pressable
            key={option.value}
            onPress={() => onChange(option.value)}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            accessibilityLabel={`Сортировка: ${option.label}`}
            style={({ pressed }) => [
              styles.sortOption,
              active ? { backgroundColor: theme.accent } : null,
              { opacity: pressed && !active ? 0.6 : 1 },
            ]}
          >
            <Text
              style={{
                color: active ? theme.onAccent : theme.textSecondary,
                fontSize: 11.5,
                fontWeight: '800',
              }}
            >
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * Переключатель ветки: «N ответов», «Продолжить ветку», остаток лимита.
 * Короткая вертикальная линия слева продолжает линию родителя и связывает
 * ссылку с деревом - тот же приём, что у строк комментариев.
 */
export function ThreadToggle({
  label,
  icon = 'chevron-down',
  indent = 0,
  onPress,
}: {
  label: string;
  icon?: React.ComponentProps<typeof Ionicons>['name'];
  indent?: number;
  onPress?: () => void;
}) {
  const theme = useTheme();
  const lineLeft = Math.max(0, indent - 12);
  return (
    <View style={[styles.threadToggleWrap, { marginLeft: lineLeft, borderLeftColor: theme.line }]}>
      <Pressable
        onPress={onPress}
        disabled={!onPress}
        accessibilityRole="button"
        accessibilityLabel={label}
        style={({ pressed }) => [styles.threadToggle, { opacity: pressed ? 0.6 : 1 }]}
      >
        <Text style={{ color: theme.accent, fontSize: 12.5, fontWeight: '700' }}>{label}</Text>
        <Ionicons name={icon} size={13} color={theme.accent} />
      </Pressable>
    </View>
  );
}

/** Разделитель «Новые» над первым непрочитанным комментарием. */
export function UnreadDivider() {
  const theme = useTheme();
  return (
    <View style={styles.unread} pointerEvents="none">
      <View style={[styles.unreadLine, { backgroundColor: theme.accent }]} />
      <View style={[styles.unreadPill, { backgroundColor: theme.accentSoft }]}>
        <Text style={{ color: theme.accent, fontSize: 10.5, fontWeight: '800' }}>Новые</Text>
      </View>
      <View style={[styles.unreadLine, { backgroundColor: theme.accent }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: 'center', paddingVertical: 4 },
  dateChip: { paddingHorizontal: 12, paddingVertical: 5, alignItems: 'center', justifyContent: 'center' },
  dateText: { fontSize: 12, fontWeight: '700' },
  discussion: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, paddingHorizontal: 6 },
  line: { flex: 1, height: StyleSheet.hairlineWidth },
  discussionText: { fontSize: 12, fontWeight: '600' },
  badge: { borderRadius: 7, borderWidth: 1, paddingHorizontal: 5, paddingVertical: 1 },
  badgeText: { fontSize: 9.5, fontWeight: '800', textTransform: 'lowercase' },
  lines: { flexDirection: 'row', alignSelf: 'stretch' },
  lineCol: { width: 12, alignItems: 'center', alignSelf: 'stretch' },
  threadLine: { width: 1.5, flex: 1, opacity: 0.3, borderRadius: 1 },
  sortWrap: {
    flexDirection: 'row',
    alignSelf: 'flex-start',
    alignItems: 'center',
    gap: 2,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 999,
    padding: 2,
  },
  sortOption: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  threadToggleWrap: {
    alignSelf: 'flex-start',
    borderLeftWidth: 1.5,
    paddingLeft: 8,
  },
  threadToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingVertical: 5,
    paddingRight: 4,
  },
  unread: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6, paddingHorizontal: 2 },
  unreadLine: { flex: 1, height: StyleSheet.hairlineWidth, opacity: 0.6 },
  unreadPill: { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 },
});
