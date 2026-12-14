/**
 * Справка по горячим клавишам (web): состояние держит GlobalHotkeys,
 * здесь только презентационная модалка. Открывается клавишей «?» или
 * событием `sg-open-shortcuts` (строка в настройках), закрывается —
 * Esc (слой 1 в GlobalHotkeys), кнопкой ✕ или тапом по фону.
 */
import React from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../theme/useTheme';

const SHORTCUTS: { keys: string; label: string }[] = [
  { keys: 'Ctrl / ⌘ + K', label: 'Поиск чатов: перейти к чатам и сфокусировать поиск' },
  { keys: 'Ctrl / ⌘ + 1', label: 'Чаты' },
  { keys: 'Ctrl / ⌘ + 2', label: 'Mini' },
  { keys: 'Ctrl / ⌘ + 3', label: 'Настройки' },
  { keys: 'Ctrl / ⌘ + N', label: 'Новый личный чат' },
  { keys: '?', label: 'Горячие клавиши — эта справка' },
  { keys: 'Esc', label: 'Закрыть справку, выйти из мини-приложения или свернуть поиск' },
];

export function ShortcutsHelpModal({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const theme = useTheme();

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Закрыть горячие клавиши"
        />
        <View
          style={[
            styles.card,
            { backgroundColor: theme.surfaceElevated, borderColor: theme.line },
            theme.shadow,
          ]}
        >
          <View style={styles.head}>
            <Text style={[styles.title, { color: theme.textPrimary }]}>Горячие клавиши</Text>
            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel="Закрыть"
              hitSlop={6}
              style={({ pressed }) => [styles.closeButton, { opacity: pressed ? 0.6 : 1 }]}
            >
              <Ionicons name="close" size={20} color={theme.textSecondary} />
            </Pressable>
          </View>

          <ScrollView style={styles.list} showsVerticalScrollIndicator={false}>
            {SHORTCUTS.map((row) => (
              <View key={row.keys} style={styles.row}>
                <View style={[styles.keysChip, { backgroundColor: theme.surfacePressed, borderColor: theme.line }]}>
                  <Text style={[styles.keysText, { color: theme.textPrimary }]}>{row.keys}</Text>
                </View>
                <Text style={[styles.label, { color: theme.textSecondary }]}>{row.label}</Text>
              </View>
            ))}
          </ScrollView>

          <Text style={[styles.note, { color: theme.textDisabled }]}>
            Работают на компьютере и с физической клавиатурой. В поле ввода «?» и комбинации с цифрами не
            перехватываются, Esc и Ctrl/⌘+K — перехватываются везде.
          </Text>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  card: {
    width: '100%',
    maxWidth: 440,
    maxHeight: '85%',
    borderRadius: 20,
    borderWidth: 1,
    padding: 20,
  },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
  title: { fontSize: 18, fontWeight: '800' },
  closeButton: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  list: { flexShrink: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 7 },
  keysChip: {
    minWidth: 104,
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 9,
    paddingVertical: 5,
    alignItems: 'center',
  },
  keysText: { fontSize: 12.5, fontWeight: '700' },
  label: { flex: 1, minWidth: 0, fontSize: 13.5, lineHeight: 18 },
  note: { fontSize: 12, lineHeight: 16, marginTop: 12 },
});
