/**
 * Готовое состояние загрузки с фирменной Lottie Kinto: по центру анимация и
 * необязательная подпись. Нужен страницам, которые раньше показывали голый
 * ActivityIndicator по центру экрана.
 *
 * Размер по умолчанию 96 - крупный индикатор для пустой области; в футере
 * списка и в строках используйте LottieLoader напрямую с size 28–44.
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../theme/useTheme';
import { LottieLoader } from './LottieLoader';

export function PageLoader({
  label,
  size = 96,
  play = true,
}: {
  /** Подпись под анимацией, например «Загружаем чаты…». */
  label?: string;
  /** Сторона квадрата анимации, px. */
  size?: number;
  /** false - статичный кадр: экран не виден или включён reduced motion. */
  play?: boolean;
}) {
  const theme = useTheme();
  return (
    <View style={styles.wrap}>
      <LottieLoader size={size} play={play} />
      {label ? (
        <Text style={[styles.label, { color: theme.textSecondary }]} numberOfLines={2}>
          {label}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', justifyContent: 'center', paddingVertical: 28, paddingHorizontal: 16, gap: 4 },
  label: { fontSize: 13, fontWeight: '600', textAlign: 'center' },
});
