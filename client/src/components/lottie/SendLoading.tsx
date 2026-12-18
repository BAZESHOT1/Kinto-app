/**
 * Мини-Lottie «идёт отправка»: вращающаяся дуга-комета с орбитальной искрой.
 *
 * Заменяет только облачко со стрелкой (этап передачи) в слоте статуса
 * сообщения; часы/галочки/ошибка остаются статичными иконками. Размер тот же,
 * что у иконок (по умолчанию 14), поэтому строка меты не дёргается.
 *
 * Reduced motion и режим качества «Скорость» (useEffectiveReduceMotion) дают
 * статичный кадр: на native - середина цикла через progress, на web - первый
 * кадр (progress там не поддерживается). Сам компонент ничего не грузит по
 * сети: JSON в бандле.
 */
import React from 'react';
import { Platform, View } from 'react-native';
import LottieView from 'lottie-react-native';
import { useEffectiveReduceMotion } from '../../theme/perf';
import { tintSendLoading } from './sendLoadingSource';

export interface SendLoadingProps {
  /** Сторона квадрата, px: та же, что у статичных иконок статуса. */
  size?: number;
  /** Цвет дуги и трека: совпадает с цветом статичных иконок статуса. */
  color: string;
  /** Цвет искры: акцент темы. */
  accent: string;
  /** false - статичный кадр (reduced motion, режим «Скорость», невидимая строка). */
  play?: boolean;
}

/** Кадр покоя: дуга достаточно длинная, чтобы читаться как «передача». */
const STILL_PROGRESS = 0.25;

export function SendLoading({ size = 14, color, accent, play = true }: SendLoadingProps) {
  const reduced = useEffectiveReduceMotion();
  const animated = play && !reduced;
  const view = React.useRef<LottieView | null>(null);
  const source = React.useMemo(() => tintSendLoading({ arc: color, spark: accent }), [color, accent]);

  // autoPlay читается при монтировании; смена reduced/play после него
  // управляется императивно (на web методы работают после загрузки плеера).
  React.useEffect(() => {
    if (animated) view.current?.play();
    else view.current?.pause();
  }, [animated]);

  const box = { width: size, height: size };
  return (
    <View
      style={box}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <LottieView
        ref={view}
        source={source}
        autoPlay={animated}
        loop={animated}
        // progress есть только у native-реализации; на web при паузе
        // остаётся статичный первый кадр.
        progress={!animated && Platform.OS !== 'web' ? STILL_PROGRESS : undefined}
        style={box}
        webStyle={box}
      />
    </View>
  );
}
