/**
 * Базовые скелетоны: крупные полупрозрачные блоки с мягкой пульсацией.
 * Пульс — Reanimated-ворклет на UI-потоке (на web тоже, в отличие от
 * RN Animated, который там уходит на JS). Уважает reduced motion и
 * облегчённый режим: пульсация отключается, блок остаётся статичным.
 */
import React from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Reanimated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { useTheme } from '../../theme/useTheme';
import { useEffectiveReduceMotion } from '../../theme/perf';

/** Пульс скелетона: те же 750 мс и диапазон 0.32–0.72, что были у RN Animated-цикла. */
const PULSE_MS = 750;
const PULSE_MIN = 0.32;
const PULSE_MAX = 0.72;

export function SkeletonBlock({
  width,
  height,
  radius = 14,
  fill = false,
  style,
}: {
  width?: number | `${number}%` | 'auto';
  height?: number;
  radius?: number;
  /** Занять всю доступную площадь родителя (плитки медиа-сеток, обложки). */
  fill?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const theme = useTheme();
  const reduced = useEffectiveReduceMotion();
  const opacity = useSharedValue(reduced ? 0.5 : PULSE_MIN);

  React.useEffect(() => {
    if (reduced) {
      cancelAnimation(opacity);
      opacity.value = 0.5;
      return;
    }
    opacity.value = PULSE_MIN;
    opacity.value = withRepeat(
      withTiming(PULSE_MAX, { duration: PULSE_MS, easing: Easing.inOut(Easing.quad) }),
      -1,
      true,
    );
    return () => cancelAnimation(opacity);
  }, [opacity, reduced]);

  const pulseStyle = useAnimatedStyle(() => ({ opacity: opacity.value }));

  return (
    <Reanimated.View
      style={[
        {
          ...(fill ? { width: '100%', height: '100%' } : { width, height }),
          borderRadius: radius,
          backgroundColor: theme.dark ? 'rgba(255,255,255,0.10)' : 'rgba(16,24,40,0.08)',
        },
        pulseStyle,
        style,
      ]}
    />
  );
}

/** Круглый скелетон — для аватаров. */
export function SkeletonCircle({ size, style }: { size: number; style?: StyleProp<ViewStyle> }) {
  return <SkeletonBlock width={size} height={size} radius={size / 2} style={style} />;
}

/** Контейнер строки скелетона: аватар + две линии. */
export function SkeletonChatRow() {
  return (
    <View style={styles.row}>
      <SkeletonCircle size={48} />
      <View style={{ flex: 1, gap: 8 }}>
        <SkeletonBlock width="52%" height={13} radius={7} />
        <SkeletonBlock width="78%" height={11} radius={6} />
      </View>
      <SkeletonBlock width={34} height={11} radius={6} />
    </View>
  );
}

/** Пузырь сообщения-скелетон. */
export function SkeletonBubble({ mine = false, width = '62%' }: { mine?: boolean; width?: `${number}%` }) {
  return (
    <View style={[styles.bubbleRow, mine && { justifyContent: 'flex-end' }]}>
      <SkeletonBlock width={width} height={44} radius={18} />
    </View>
  );
}

/**
 * Скелетон списка чатов: заголовки секций + 8 строк в стеклянных карточках.
 * Заголовки — отдельные блоки, чтобы экран не «прыгал» при загрузке.
 */
export function SkeletonChatList({ rows = 8 }: { rows?: number }) {
  const theme = useTheme();
  const firstSection = Math.max(1, Math.min(rows - 3, 5));
  const secondSection = Math.max(0, rows - firstSection);

  const renderRows = (count: number, keyPrefix: string) =>
    Array.from({ length: count }).map((_, i) => (
      <View
        key={`${keyPrefix}-${i}`}
        style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.line }]}
      >
        <SkeletonChatRow />
      </View>
    ));

  return (
    <View style={styles.listWrap}>
      <SkeletonBlock width="24%" height={10} radius={5} style={styles.sectionHead} />
      {renderRows(firstSection, 'a')}
      {secondSection > 0 ? (
        <>
          <SkeletonBlock width="18%" height={10} radius={5} style={styles.sectionHead} />
          {renderRows(secondSection, 'b')}
        </>
      ) : null}
    </View>
  );
}

/** Ширины пузырей-скелетонов: чередуем 55–78%, как у реальных сообщений. */
const BUBBLE_WIDTHS = ['78%', '62%', '70%', '55%', '74%', '66%', '58%', '72%'] as const;

/**
 * Скелетон диалога: 8 пузырей, чередование «мои/чужие» и разные ширины.
 * Шапка и композер остаются настоящими.
 */
export function SkeletonMessages({ count = 8 }: { count?: number }) {
  return (
    <View style={styles.messagesWrap}>
      {Array.from({ length: count }).map((_, i) => (
        <SkeletonBubble
          key={i}
          mine={i % 2 === 1}
          width={BUBBLE_WIDTHS[i % BUBBLE_WIDTHS.length]}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 12, paddingHorizontal: 8 },
  bubbleRow: { flexDirection: 'row', paddingHorizontal: 6, marginTop: 10 },
  listWrap: { paddingHorizontal: 2, paddingTop: 2 },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    marginBottom: 6,
    paddingHorizontal: 2,
    overflow: 'hidden',
  },
  sectionHead: { marginTop: 14, marginBottom: 8, marginLeft: 6 },
  messagesWrap: { flex: 1, paddingHorizontal: 10, paddingTop: 12 },
});
