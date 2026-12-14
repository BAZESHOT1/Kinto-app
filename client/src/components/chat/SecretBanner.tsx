import React from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { MotiView } from 'moti';
import { useTheme } from '../../theme/useTheme';
import { useReducedMotion } from '../useReducedMotion';
import { motion } from '../../theme/motion';

/**
 * Тонкая строка-плашка секретного (E2E) чата под шапкой. Утверждения — только
 * то, что клиент реально делает (см. security/secretGuard.ts):
 * - Android: FLAG_SECURE (скриншоты/запись/миниатюра заблокированы ОС);
 * - iOS: запись экрана блокируется, скриншот возможен, но в ленту падает
 *   локальное уведомление, а при сворачивании — размытие;
 * - web: при скрытой вкладке содержимое скрывает размытие.
 * Тап по крестику скрывает плашку до следующего входа в чат.
 */
export function SecretBanner() {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const [dismissed, setDismissed] = React.useState(false);
  if (dismissed) return null;

  const hint =
    Platform.OS === 'web'
      ? 'Шифрование на устройствах · при скрытой вкладке экран скрывается'
      : Platform.OS === 'android'
        ? 'Шифрование на устройствах · скриншоты Android заблокированы'
        : 'Шифрование на устройствах · на iOS — размытие в переключателе, о скриншоте придёт уведомление в чат';

  return (
    <MotiView
      from={reduced ? { opacity: 1 } : { opacity: 0, translateY: -8 }}
      animate={{ opacity: 1, translateY: 0 }}
      transition={reduced ? { type: 'timing', duration: 0 } : motion.softSpring}
      style={[styles.wrap, { backgroundColor: theme.accentSoft, borderColor: theme.accent }]}
    >
      <View style={[styles.icon, { backgroundColor: theme.accent }]}>
        <Ionicons name="lock-closed" size={13} color={theme.onAccent} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={{ color: theme.accent, fontSize: 12.5, fontWeight: '800' }}>Секретный чат · E2E</Text>
        <Text style={{ color: theme.textSecondary, fontSize: 11.5 }} numberOfLines={2}>
          {hint}
        </Text>
      </View>
      <Pressable
        onPress={() => setDismissed(true)}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel="Скрыть подсказку о секретном чате"
      >
        <Ionicons name="close" size={16} color={theme.textSecondary} />
      </Pressable>
    </MotiView>
  );
}

const styles = StyleSheet.create({
  wrap: {
    marginHorizontal: 10,
    marginTop: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
  },
  icon: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
});
