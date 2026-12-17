/**
 * Скелетон первой загрузки ленты: три карточки в той же геометрии, что и
 * настоящие посты (шапка канала, строки текста, медиа-блок, футер), чтобы
 * экран не «прыгал» при подмене данными. Пульсация SkeletonBlock сама уважает
 * reduced motion и облегчённый режим качества.
 */
import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useTheme } from '../../theme/useTheme';
import { SkeletonBlock, SkeletonCircle } from '../skeletons/Skeleton';

export function FeedSkeleton({ rows = 3 }: { rows?: number }) {
  const theme = useTheme();
  return (
    <View style={{ gap: 10, paddingTop: 4 }}>
      {Array.from({ length: rows }).map((_, i) => (
        <View key={i} style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.line }]}>
          <View style={styles.channelRow}>
            <SkeletonCircle size={38} />
            <View style={{ flex: 1, gap: 6 }}>
              <SkeletonBlock width="44%" height={13} radius={7} />
              <SkeletonBlock width="62%" height={10} radius={5} />
            </View>
            <SkeletonBlock width={86} height={30} radius={15} />
          </View>
          <SkeletonBlock width="92%" height={12} radius={6} />
          <SkeletonBlock width="76%" height={12} radius={6} />
          <SkeletonBlock height={150} radius={14} />
          <View style={styles.footer}>
            <SkeletonBlock width={52} height={26} radius={13} />
            <SkeletonBlock width={64} height={26} radius={13} />
            <View style={{ flex: 1 }} />
            <SkeletonBlock width={70} height={26} radius={13} />
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 14,
    gap: 10,
  },
  channelRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  footer: { flexDirection: 'row', alignItems: 'center', gap: 8 },
});
