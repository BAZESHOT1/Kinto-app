/**
 * Pull-to-refresh с фирменной Lottie Kinto вместо системного спиннера.
 *
 * Жест остаётся нативным: LottieRefreshControl - это обычный RefreshControl,
 * у которого индикатор сделан прозрачным (tintColor/colors/progressBackgroundColor).
 * Визуальный индикатор - RefreshLottieOverlay: экран кладёт его поверх верхнего
 * края списка, пока refreshing=true. Пара используется вместе:
 *
 *   <ScrollView
 *     refreshControl={<LottieRefreshControl refreshing={r} onRefresh={f} />}
 *   />
 *   <RefreshLottieOverlay visible={r} />
 *
 * На web RefreshControl - no-op (react-native-web рисует обычный View), поэтому
 * там индикатором остаётся только overlay; кнопки/жесты обновления работают как
 * раньше. Reduced motion и тема - внутри LottieLoader.
 */
import React from 'react';
import {
  RefreshControl,
  StyleSheet,
  View,
  type RefreshControlProps,
} from 'react-native';
import { LottieLoader } from './LottieLoader';

/**
 * RefreshControl без видимого системного индикатора. Принимает те же пропсы
 * (refreshing, onRefresh, progressViewOffset, enabled, style, children), что и
 * нативный контрол: children/style пробрасываются, потому что ScrollView
 * клонирует элемент контрола, подставляя в него сам скролл.
 */
export function LottieRefreshControl({
  children,
  style,
  ...props
}: RefreshControlProps) {
  return (
    <RefreshControl
      {...props}
      tintColor="transparent"
      titleColor="transparent"
      colors={['transparent']}
      progressBackgroundColor="transparent"
      style={style}
    >
      {children}
    </RefreshControl>
  );
}

/**
 * Lottie-индикатор обновления: небольшая анимация по центру сверху списка.
 * Абсолютный слой и pointerEvents="none" - он ничего не перекрывает для касаний.
 * top подбирает экран: обычно это высота шапки/отступ прогресс-вью.
 */
export function RefreshLottieOverlay({
  visible,
  top = 0,
  size = 44,
  accessibilityLabel = 'Обновление',
}: {
  /** Показывать ли индикатор (обычно то же refreshing, что у контрола). */
  visible: boolean;
  /** Отступ от верхнего края родителя, px. */
  top?: number;
  /** Сторона анимации, px. */
  size?: number;
  accessibilityLabel?: string;
}) {
  if (!visible) return null;
  return (
    <View pointerEvents="none" style={[styles.overlay, { top }]}>
      <LottieLoader size={size} accessibilityLabel={accessibilityLabel} />
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 30,
  },
});
