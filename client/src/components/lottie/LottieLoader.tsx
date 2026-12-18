/**
 * Анимированный индикатор загрузки (Lottie) для «Ленты».
 *
 * Одна и та же анимация assets/lottie/feed-loading.json играет на всех
 * платформах через lottie-react-native: на native это lottie-ios/android, на
 * web - его же web-реализация поверх @lottiefiles/dotlottie-react (peer уже
 * стоит для стикеров). Новых зависимостей нет.
 *
 * Reduced motion (или play=false) - статичный кадр: на native середина цикла
 * через progress, на web честный первый кадр (progress там не поддерживается).
 * Сам по себе компонент ничего не грузит: вызывающая сторона рендерит его
 * только пока идёт загрузка, поэтому вне экрана анимация не играет.
 */
import React from 'react';
import { Platform, View } from 'react-native';
import LottieView from 'lottie-react-native';
import { useReducedMotion } from '../useReducedMotion';
import { FEED_LOADING } from './feedLoading';

export interface LottieLoaderProps {
  /** Сторона квадрата анимации, px. */
  size?: number;
  /** false: статичный кадр (reduced motion или список не виден). */
  play?: boolean;
}

/** Кадр покоя: середина цикла, кольцо и точки в читаемом положении. */
const STILL_PROGRESS = 0.4;

export function LottieLoader({ size = 72, play = true }: LottieLoaderProps) {
  const reduced = useReducedMotion();
  const animated = play && !reduced;
  const view = React.useRef<LottieView | null>(null);

  // autoPlay читается при монтировании; смена фокуса/настройки после него
  // управляется императивно (на web методы работают после загрузки плеера).
  React.useEffect(() => {
    if (animated) view.current?.play();
    else view.current?.pause();
  }, [animated]);

  const box = { width: size, height: size };
  return (
    <View style={box} accessibilityRole="progressbar" accessibilityLabel="Загрузка">
      <LottieView
        ref={view}
        source={FEED_LOADING}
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
