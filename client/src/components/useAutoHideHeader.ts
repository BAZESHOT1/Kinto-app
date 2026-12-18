/**
 * Умное автоскрытие шапки списка.
 *
 * Экран передаёт смещение прокрутки из onScroll, а хук решает, когда шапку
 * спрятать, а когда вернуть:
 *  - прокрутка ВНИЗ (offset растёт) на 300px от точки разворота — шапка уезжает;
 *  - прокрутка ВВЕРХ (offset падает) на 400px — шапка возвращается;
 *  - 5 секунд без событий прокрутки (пользователь «стоит на месте») — возвращается;
 *  - у самого верха списка (offset <= topZone) шапка видна всегда.
 *
 * Накопление идёт по направлению движения: смена направления обнуляет
 * счётчик противоположной стороны, поэтому «вниз 300» считается от последнего
 * разворота, а не от точки, где шапка последний раз переключилась.
 *
 * Анимация: spring по translateY (-headerHeight) и opacity. Высота шапки
 * приходит из внешнего onLayout; layout списка не меняется — шапка лежит
 * оверлеем, контент прокручивается под ней. При включённом reduce-motion
 * переход мгновенный. Смена маршрута (вкладки) сбрасывает состояние.
 */
import React from 'react';
import { Animated, Platform } from 'react-native';
import { usePathname } from 'expo-router';
import { useEffectiveReduceMotion } from '../theme/perf';

/** Прокрутка вниз, после которой шапка прячется. */
const HIDE_DISTANCE = 300;
/** Прокрутка вверх, после которой шапка показывается снова. */
const SHOW_DISTANCE = 400;
/** Покой без событий прокрутки, после которого шапка показывается. */
const IDLE_DELAY = 5000;
/** Зона у верхней кромки: здесь шапка не прячется никогда. */
const TOP_ZONE = 24;
/** На web нативного драйвера анимаций нет. */
const USE_NATIVE_DRIVER = Platform.OS !== 'web';

export interface AutoHideHeaderOptions {
  /** Текущая высота шапки (из onLayout): на неё шапка уезжает вверх. */
  headerHeight?: number;
  /** Порог скрытия при движении вниз, px. */
  hideDistance?: number;
  /** Порог показа при движении вверх, px. */
  showDistance?: number;
  /** Покой без скролла, мс. */
  idleDelay?: number;
  /** Верхняя зона, где шапка всегда видна, px. */
  topZone?: number;
  /** false — принудительно показать и не реагировать на скролл (поиск, мультивыбор). */
  enabled?: boolean;
}

export interface AutoHideHeaderController {
  /** Шапка сейчас скрыта (для pointerEvents/доступности). */
  hidden: boolean;
  /** Вызывать из onScroll списка с contentOffset.y. */
  onScroll: (offsetY: number) => void;
  /** Немедленно показать (например, по фокусу поиска). */
  show: () => void;
  /** Показать и забыть накопленные смещения (смена вкладки/списка). */
  reset: () => void;
  /** Готовый стиль для Animated.View шапки. */
  animatedStyle: {
    transform: [{ translateY: Animated.AnimatedInterpolation<number> }];
    opacity: Animated.AnimatedInterpolation<number>;
  };
}

export function useAutoHideHeader(options: AutoHideHeaderOptions = {}): AutoHideHeaderController {
  const {
    headerHeight = 64,
    hideDistance = HIDE_DISTANCE,
    showDistance = SHOW_DISTANCE,
    idleDelay = IDLE_DELAY,
    topZone = TOP_ZONE,
    enabled = true,
  } = options;

  const reduced = useEffectiveReduceMotion();
  const pathname = usePathname();
  const progress = React.useRef(new Animated.Value(0)).current;
  const [hidden, setHidden] = React.useState(false);
  const hiddenRef = React.useRef(false);
  const lastYRef = React.useRef(0);
  const downRef = React.useRef(0);
  const upRef = React.useRef(0);
  /** Первое событие после сброса только синхронизирует позицию (restore скролла). */
  const syncRef = React.useRef(true);
  const idleRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearIdle = React.useCallback(() => {
    if (idleRef.current) {
      clearTimeout(idleRef.current);
      idleRef.current = null;
    }
  }, []);

  /** Единственная точка смены видимости: state + анимация + сброс счётчиков. */
  const setHiddenAnimated = React.useCallback(
    (next: boolean) => {
      if (hiddenRef.current === next) return;
      hiddenRef.current = next;
      setHidden(next);
      downRef.current = 0;
      upRef.current = 0;
      if (reduced) {
        progress.stopAnimation();
        progress.setValue(next ? 1 : 0);
        return;
      }
      Animated.spring(progress, {
        toValue: next ? 1 : 0,
        useNativeDriver: USE_NATIVE_DRIVER,
        stiffness: 320,
        damping: 34,
        mass: 0.9,
        overshootClamping: true,
      }).start();
    },
    [progress, reduced],
  );

  const show = React.useCallback(() => {
    clearIdle();
    setHiddenAnimated(false);
  }, [clearIdle, setHiddenAnimated]);

  const reset = React.useCallback(() => {
    clearIdle();
    downRef.current = 0;
    upRef.current = 0;
    syncRef.current = true;
    setHiddenAnimated(false);
  }, [clearIdle, setHiddenAnimated]);

  /** Таймер покоя: любой скролл перезапускает его, тишина возвращает шапку. */
  const scheduleIdle = React.useCallback(() => {
    clearIdle();
    idleRef.current = setTimeout(() => {
      idleRef.current = null;
      downRef.current = 0;
      upRef.current = 0;
      setHiddenAnimated(false);
    }, idleDelay);
  }, [clearIdle, idleDelay, setHiddenAnimated]);

  const onScroll = React.useCallback(
    (offsetY: number) => {
      const y = Math.max(0, offsetY);
      // После смены вкладки/восстановления прокрутки первое событие может быть
      // прыжком на тысячи px: запоминаем позицию, не считая это «скроллом вниз».
      if (syncRef.current) {
        lastYRef.current = y;
        if (!enabled) return;
        syncRef.current = false;
        return;
      }
      const delta = y - lastYRef.current;
      lastYRef.current = y;
      // Пока шапка закреплена (поиск/выбор), только запоминаем позицию:
      // после возврата к обычному режиму не должно быть «прыжка» на весь путь.
      if (!enabled) return;
      if (delta > 0) {
        downRef.current += delta;
        upRef.current = 0;
      } else if (delta < 0) {
        upRef.current -= delta;
        downRef.current = 0;
      }
      scheduleIdle();
      // У верхней кромки шапка всегда на месте.
      if (y <= topZone) {
        downRef.current = 0;
        if (hiddenRef.current) setHiddenAnimated(false);
        return;
      }
      if (!hiddenRef.current && downRef.current >= hideDistance) {
        setHiddenAnimated(true);
      } else if (hiddenRef.current && upRef.current >= showDistance) {
        setHiddenAnimated(false);
      }
    },
    [enabled, hideDistance, scheduleIdle, setHiddenAnimated, showDistance, topZone],
  );

  // Поиск/мультивыбор: шапка нужна целиком, скролл не прячет её.
  React.useEffect(() => {
    if (!enabled) show();
  }, [enabled, show]);

  // Смена вкладки/маршрута: новая страница начинается с видимой шапки.
  React.useEffect(() => {
    reset();
  }, [pathname, reset]);

  // Reduce-motion могли включить уже после скрытия: доводим без анимации.
  React.useEffect(() => {
    if (!reduced) return;
    progress.stopAnimation();
    progress.setValue(hiddenRef.current ? 1 : 0);
  }, [progress, reduced]);

  React.useEffect(
    () => () => {
      clearIdle();
      progress.stopAnimation();
    },
    [clearIdle, progress],
  );

  const translateY = React.useMemo(
    () =>
      progress.interpolate({
        inputRange: [0, 1],
        outputRange: [0, -Math.max(0, headerHeight)],
      }),
    [progress, headerHeight],
  );
  const opacity = React.useMemo(
    () => progress.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }),
    [progress],
  );

  return {
    hidden,
    onScroll,
    show,
    reset,
    animatedStyle: { transform: [{ translateY }], opacity },
  };
}
