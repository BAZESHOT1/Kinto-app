/**
 * Мелкие элементы обсуждения: пилюля даты, подпись «Начало обсуждения»,
 * бейдж роли автора и разделитель непрочитанных. Стекло и токены темы
 * берём те же, что у шапки чата.
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Glass, GLASS_FILL_BUTTON } from '../../Glass';
import { useTheme } from '../../../theme/useTheme';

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
  unread: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6, paddingHorizontal: 2 },
  unreadLine: { flex: 1, height: StyleSheet.hairlineWidth, opacity: 0.6 },
  unreadPill: { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 },
});
