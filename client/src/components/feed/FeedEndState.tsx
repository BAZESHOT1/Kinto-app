/**
 * Финал ленты: постов больше нет.
 *
 * Показывается двумя размерами:
 *  - compact — в футере списка, когда последняя страница уже отрисована;
 *  - full — вместо пустого состояния, если все посты отфильтрованы
 *    (например, всё уже просмотрено в прошлых сессиях).
 *
 * Текст: «Ого, вы просмотрели все посты! Возвращайтесь позже».
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../theme/useTheme';

export function FeedEndState({ compact = false }: { compact?: boolean }) {
  const theme = useTheme();
  const iconSize = compact ? 30 : 52;
  return (
    <View style={[styles.wrap, compact ? styles.compact : styles.full]}>
      <View
        style={[
          styles.icon,
          { width: iconSize, height: iconSize, borderRadius: iconSize / 2, backgroundColor: theme.accentSoft },
        ]}
      >
        <Ionicons name="checkmark-done-outline" size={compact ? 17 : 26} color={theme.accent} />
      </View>
      <Text
        style={{
          color: theme.textPrimary,
          fontSize: compact ? 13 : 15.5,
          fontWeight: '700',
          textAlign: 'center',
        }}
      >
        Ого, вы просмотрели все посты!
      </Text>
      <Text style={{ color: theme.textSecondary, fontSize: compact ? 12 : 13, textAlign: 'center' }}>
        Возвращайтесь позже
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', justifyContent: 'center', gap: 6 },
  // В футере списка: короткая пауза после последней карточки, без пустого экрана.
  compact: { paddingVertical: 22, paddingHorizontal: 16 },
  // Вместо пустого состояния: тот же воздух, что у EmptyState на экране.
  full: { minHeight: 300, paddingHorizontal: 24 },
  icon: { alignItems: 'center', justifyContent: 'center', marginBottom: 2 },
});
