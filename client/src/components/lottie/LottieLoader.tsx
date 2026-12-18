/**
 * Анимированный индикатор загрузки Kinto (Lottie).
 *
 * Одна и та же анимация assets/lottie/loading-kinto.json играет на всех
 * платформах через lottie-react-native: на native это lottie-ios/android, на
 * web - его же web-реализация поверх @lottiefiles/dotlottie-react (peer уже
 * стоит для стикеров). Новых зависимостей нет.
 *
 * Цвета подменяются под тему (tintLoadingKinto): по умолчанию акцент и
 * вторичный текст; сплэш на оранжевом фоне передаёт onAccent и его оттенок.
 *
 * Reduced motion / режим «Скорость» (play=false) - статичный кадр: на native
 * середина цикла через progress, на web честный первый кадр (progress там не
 * поддерживается). Сам по себе компонент ничего не грузит: вызывающая сторона
 * рендерит его только пока идёт загрузка (и передаёт play={focused} /
 * play={visible}), поэтому вне экрана анимация не играет.
 *
 * Бюджет: один Lottie на экранную область (центр страницы, футер списка,
 * сплэш). В плотных строках (статус сообщения, чипсы, иконки в 14–20 px)
 * дешевле ActivityIndicator или статичная иконка: десятки одновременных
 * Lottie-вью держат лишние canvas/слои без пользы для читаемости.
 */
import React from 'react';
import { Platform, View } from 'react-native';
import LottieView from 'lottie-react-native';
import { useEffectiveReduceMotion } from '../../theme/perf';
import { useTheme } from '../../theme/useTheme';
import { tintLoadingKinto } from './loadingKinto';

export interface LottieLoaderProps {
  /** Сторона квадрата анимации, px. */
  size?: number;
  /** false: статичный кадр (reduced motion, «Скорость» или экран не виден). */
  play?: boolean;
  /** «Горячий» цвет точек, по умолчанию акцент темы. */
  color?: string;
  /** Спокойный цвет точек, по умолчанию вторичный текст темы. */
  mutedColor?: string;
  /** Подпись для скринридера. */
  accessibilityLabel?: string;
}

/** Кадр покоя: середина цикла, точки в читаемом положении. */
const STILL_PROGRESS = 0.4;

export function LottieLoader({
  size = 72,
  play = true,
  color,
  mutedColor,
  accessibilityLabel = 'Загрузка',
}: LottieLoaderProps) {
  const theme = useTheme();
  const reduced = useEffectiveReduceMotion();
  const animated = play && !reduced;
  const view = React.useRef<LottieView | null>(null);
  const source = React.useMemo(
    () => tintLoadingKinto({ color: color ?? theme.accent, muted: mutedColor ?? theme.textSecondary }),
    [color, mutedColor, theme.accent, theme.textSecondary],
  );

  // autoPlay читается при монтировании; смена фокуса/настройки после него
  // управляется императивно (на web методы работают после загрузки плеера).
  React.useEffect(() => {
    if (animated) view.current?.play();
    else view.current?.pause();
  }, [animated]);

  const box = { width: size, height: size };
  return (
    <View style={box} accessibilityRole="progressbar" accessibilityLabel={accessibilityLabel}>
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
