/**
 * Вкладка «Список»: компактный список выбранного.
 * Отдельного вида сообщения «контакт» в клиенте нет, поэтому список показывает
 * медиа и документы из очереди вложения: иконка, имя, mime и размер, удаление.
 */
import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { MotiView } from 'moti';
import { useTheme } from '../../../theme/useTheme';
import { useReducedMotion } from '../../useReducedMotion';
import { motion } from '../../../theme/motion';
import type { PickedFile } from '../../file';
import { formatFileSize, mimeGroup, mimeIcon, mimeLabel } from './helpers';

export function ListTab({
  queue,
  onRemove,
}: {
  queue: PickedFile[];
  onRemove: (index: number) => void;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();

  if (!queue.length) {
    return (
      <View style={styles.empty}>
        <Ionicons name="list-outline" size={42} color={theme.textDisabled} />
        <Text style={[styles.emptyTitle, { color: theme.textPrimary }]}>Список пуст</Text>
        <Text style={[styles.emptyHint, { color: theme.textSecondary }]}>
          Выберите фото, файл или звук на других вкладках — они появятся здесь перед отправкой.
        </Text>
      </View>
    );
  }

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingVertical: 4, gap: 6 }}>
      {queue.map((file, index) => {
        const group = mimeGroup(file.mime, file.name);
        const color =
          group === 'image'
            ? theme.accent
            : group === 'audio'
              ? theme.warning
              : group === 'video'
                ? theme.ringNode
                : theme.success;
        return (
          <MotiView
            key={`${file.name}-${index}`}
            from={reduced ? { opacity: 1 } : { opacity: 0, translateX: -8 }}
            animate={{ opacity: 1, translateX: 0 }}
            transition={reduced ? { type: 'timing', duration: 0 } : { ...motion.quick, delay: Math.min(index, 8) * motion.staggerStepMs }}
            style={[styles.row, { backgroundColor: theme.surface, borderColor: theme.line }]}
          >
            <View style={[styles.iconWrap, { backgroundColor: `${color}22` }]}>
              <Ionicons name={mimeIcon(file.mime, file.name) as keyof typeof Ionicons.glyphMap} size={19} color={color} />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={[styles.name, { color: theme.textPrimary }]} numberOfLines={1}>
                {file.name}
              </Text>
              <Text style={[styles.meta, { color: theme.textSecondary }]} numberOfLines={1}>
                {mimeLabel(file.mime, file.name)} · {formatFileSize(file.bytes.length) || file.mime}
              </Text>
            </View>
            <Pressable
              onPress={() => onRemove(index)}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={`Убрать ${file.name}`}
              style={({ pressed }) => [styles.removeBtn, { backgroundColor: pressed ? theme.dangerSoft : 'transparent' }]}
            >
              <Ionicons name="trash-outline" size={17} color={theme.danger} />
            </Pressable>
          </MotiView>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 26 },
  emptyTitle: { fontSize: 15, fontWeight: '700' },
  emptyHint: { fontSize: 12, lineHeight: 17, textAlign: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 8, borderRadius: 12, borderWidth: 1 },
  iconWrap: { width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  name: { fontSize: 13.5, fontWeight: '600' },
  meta: { fontSize: 11, marginTop: 1 },
  removeBtn: { width: 32, height: 32, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
});
