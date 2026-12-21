/**
 * Экран запуска Kinto: оранжевая «диафрагма», словесный знак «KINTO»,
 * фирменная Lottie-загрузка, полоса реального прогресса запуска и круговое
 * раскрытие приложения.
 *
 * Сценарий (навык react-native-design: движение — пружиной, прогресс/прозрачность
 * — таймингом; всё на UI-потоке Reanimated, без новых зависимостей):
 *  1. фон темы (чёрный/белый) плавно заполняется акцентным кругом;
 *  2. по центру ранней мягкой пружиной собирается «KINTO», следом фейдом
 *     поднимаются Lottie-анимация загрузки и полоса прогресса;
 *  3. выход: контент гаснет, круг сжимается к центру пружиной и открывает уже
 *     смонтированное приложение под оверлеем (тот же трюк работает на web и
 *     native: масштаб огромного круга с borderRadius = половина стороны,
 *     без mask-image/clip-path и без MaskedView).
 *
 * Прогресс полосы — настоящий, из splashProgress: weighted этапы старта
 * (тема, сессия, профиль, первый кадр, лента) помечает RootLayout по мере
 * фактического завершения работ, фейкового таймера здесь нет. Ширина полосы
 * едет к новому значению таймингом на UI-потоке; стор монотонный, поэтому
 * полоса никогда не пятится назад.
 *
 * Диаметр круга больше диагонали экрана, поэтому при scale = 1 он закрывает
 * экран целиком, а при сжатии приложение открывается от краёв к центру.
 *
 * Reduced motion / режим «Скорость»: статичная композиция, выход коротким
 * фейдом. Тайминги экспортируются: по ним живущие в RootLayout гейт и failsafe.
 */
import React from 'react';
import { Platform, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Reanimated, {
  Easing,
  cancelAnimation,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useTheme } from '../../theme/useTheme';
import { useEffectiveReduceMotion } from '../../theme/perf';
import { tint } from '../auth/AuthBackground';
import { LottieLoader } from '../lottie/LottieLoader';
import { useSplashCurrentStep, useSplashProgress } from './splashProgress';

/** Сколько живёт анимация выхода (круг + запас на пружину). */
export const SPLASH_EXIT_MS = 700;
/** Минимальная длительность экрана запуска: даже мгновенная готовность не мигает. */
export const SPLASH_MIN_VISIBLE_MS = 1000;

/* Таймлайн входа: к минимальной секунде композиция уже собрана
 * (все входы укладываются примерно в 800 мс). Логотипа больше нет —
 * «KINTO» собирается ранней пружиной, индикатор и полоса следуют за ней. */
const FILL_MS = 680;
const WORD_DELAY_MS = 160;
const LOTTIE_DELAY_MS = 340;
const LOTTIE_MS = 320;
const BAR_DELAY_MS = 420;
const BAR_MS = 300;
/* Таймлайн выхода. */
const CONTENT_OUT_MS = 130;
const DISC_DELAY_MS = 80;
const EXIT_SPRING = { damping: 26, stiffness: 170, mass: 0.9 };
const WORD_SPRING = { damping: 19, stiffness: 150, mass: 0.9 };
/* Полоса прогресса: ширина трека и ход к новому реальному значению. */
const TRACK_WIDTH = 180;
const TRACK_HEIGHT = 4;
const PROGRESS_MS = 420;

/** #RRGGBB → тот же цвет с умноженной яркостью (для градиента на круге). */
function shade(color: string, factor: number): string {
  if (!color.startsWith('#')) return color;
  const raw = color.slice(1);
  const hex = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw;
  if (hex.length !== 6) return color;
  const channel = (offset: number) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16);
    if (!Number.isFinite(value)) return 0;
    return Math.max(0, Math.min(255, Math.round(value * factor)));
  };
  return `#${[0, 2, 4].map((offset) => channel(offset).toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Подпись долгого старта: появляется только если сессия грузится больше
 * секунды с запасом (detailed приходит на 600 мс, ещё 600 мс задержки).
 * Текст — текущий незавершённый этап из splashProgress (например,
 * «Загружаем ленту…»), а не общая фраза; сама анимация загрузки уже
 * играет выше, поэтому здесь только текст.
 */
function LoadingHint({
  detailed,
  color,
  label,
}: {
  detailed: boolean;
  color: string;
  label?: string | null;
}) {
  const reduced = useEffectiveReduceMotion();
  const p = useSharedValue(reduced ? 1 : 0);

  React.useEffect(() => {
    if (!detailed) return undefined;
    p.value = reduced
      ? 1
      : withDelay(600, withTiming(1, { duration: 260, easing: Easing.out(Easing.quad) }));
    return undefined;
  }, [detailed, p, reduced]);

  const wrapStyle = useAnimatedStyle(() => ({ opacity: p.value }));

  if (!detailed) return null;
  return (
    <Reanimated.View
      style={[styles.hintWrap, wrapStyle]}
      accessible={false}
      importantForAccessibility="no-hide-descendants"
    >
      <Text style={[styles.hintText, { color }]}>{label ?? 'Загружаем данные…'}</Text>
    </Reanimated.View>
  );
}

export function LaunchSplash({
  detailed = false,
  visible = true,
  onExited,
}: {
  /** Долгое ожидание сессии: под анимацией появляется подпись. */
  detailed?: boolean;
  /** false — запускаем анимацию выхода и зовём onExited после неё. */
  visible?: boolean;
  onExited?: () => void;
}) {
  const theme = useTheme();
  const reduced = useEffectiveReduceMotion();
  const { width, height } = useWindowDimensions();
  // Реальный прогресс старта (0..1) и текущий этап — из внешнего стора;
  // RootLayout помечает этапы по мере фактического завершения работ.
  const progress = useSplashProgress();
  const currentStep = useSplashCurrentStep();

  // Диаметр с запасом больше диагонали: scale = 1 гарантированно закрывает экран.
  const discSize = Math.hypot(width, height) + 48;

  const fill = useSharedValue(reduced ? 1 : 0);
  const backdrop = useSharedValue(reduced ? 0 : 1);
  const word = useSharedValue(reduced ? 1 : 0);
  const lottie = useSharedValue(reduced ? 1 : 0);
  const bar = useSharedValue(reduced ? 1 : 0);
  const barProgress = useSharedValue(reduced ? progress : 0);
  const contentOut = useSharedValue(0);
  const exit = useSharedValue(0);
  const fade = useSharedValue(0);

  const exitedRef = React.useRef(false);
  const onExitedRef = React.useRef(onExited);
  onExitedRef.current = onExited;
  // Lottie грузится не в первом кадре: индикатор всё равно появляется только
  // на LOTTIE_DELAY_MS. Монтирование в этот момент убирает из стартового кадра
  // разбор 147 КБ JSON + перекраску (tintLoadingKinto) и инициализацию плеера;
  // таймлайн входа при этом не меняется - фейд идёт по прежним значениям.
  // Начальное значение всегда false: первый клиентский рендер обязан совпасть
  // с SSR-разметкой (иначе hydration mismatch), reduced-motion монтирует
  // Lottie сразу в эффекте.
  const [lottieReady, setLottieReady] = React.useState(false);
  React.useEffect(() => {
    if (lottieReady) return undefined;
    if (reduced) {
      setLottieReady(true);
      return undefined;
    }
    const timer = setTimeout(() => setLottieReady(true), LOTTIE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [lottieReady, reduced]);
  // Web: пока экран запуска на экране, системные панели (theme-color)
  // окрашены в акцент, а не в фон темы, который выставил useBodyBackground
  // ещё до первого кадра. Иначе над оранжевым splash висела бы чёрная полоса.
  React.useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return undefined;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) return undefined;
    meta.setAttribute('content', theme.accent);
    return () => {
      // Возвращаем фон темы, только если там всё ещё наш акцент: иначе
      // затираем более свежее значение useBodyBackground.
      if (meta.getAttribute('content') === theme.accent) meta.setAttribute('content', theme.background);
    };
  }, [theme.accent, theme.background]);
  // Вызывается с JS-потока: мутации ref'ов внутри worklet не долетают до JS.
  const finishExit = React.useCallback(() => {
    if (exitedRef.current) return;
    exitedRef.current = true;
    onExitedRef.current?.();
  }, []);

  // Вход: заполнение фоном, «KINTO» пружиной, Lottie и полоса прогресса фейдом.
  React.useEffect(() => {
    if (reduced) {
      fill.value = 1;
      backdrop.value = 0;
      word.value = 1;
      lottie.value = 1;
      bar.value = 1;
      return;
    }
    fill.value = withTiming(1, { duration: FILL_MS, easing: Easing.bezier(0.33, 0, 0.15, 1) });
    backdrop.value = withTiming(0, { duration: FILL_MS, easing: Easing.out(Easing.quad) });
    word.value = withDelay(WORD_DELAY_MS, withSpring(1, WORD_SPRING));
    lottie.value = withDelay(
      LOTTIE_DELAY_MS,
      withTiming(1, { duration: LOTTIE_MS, easing: Easing.out(Easing.quad) }),
    );
    bar.value = withDelay(
      BAR_DELAY_MS,
      withTiming(1, { duration: BAR_MS, easing: Easing.out(Easing.quad) }),
    );
  }, [bar, backdrop, fill, lottie, reduced, word]);

  // Полоса прогресса: ширина плавно едет к новому реальному значению на
  // UI-потоке. Стор монотонный, поэтому откатов нет; в reduced-motion —
  // значение без анимации.
  React.useEffect(() => {
    if (reduced) {
      barProgress.value = progress;
      return;
    }
    barProgress.value = withTiming(progress, {
      duration: PROGRESS_MS,
      easing: Easing.out(Easing.cubic),
    });
  }, [barProgress, progress, reduced]);

  // Выход: контент гаснет, круг сжимается; onExited — после пружины.
  React.useEffect(() => {
    if (visible || exitedRef.current) return;
    if (reduced) {
      fade.value = withTiming(1, { duration: 160, easing: Easing.out(Easing.quad) }, (finished) => {
        if (finished) runOnJS(finishExit)();
      });
      return;
    }
    contentOut.value = withTiming(1, { duration: CONTENT_OUT_MS, easing: Easing.out(Easing.quad) });
    exit.value = withDelay(
      DISC_DELAY_MS,
      withSpring(1, EXIT_SPRING, (finished) => {
        if (finished) runOnJS(finishExit)();
      }),
    );
  }, [contentOut, exit, fade, finishExit, reduced, visible]);

  // Останавливаем UI-анимации при размонтировании (навык: cancel in cleanup).
  React.useEffect(
    () => () => {
      cancelAnimation(fill);
      cancelAnimation(backdrop);
      cancelAnimation(word);
      cancelAnimation(lottie);
      cancelAnimation(bar);
      cancelAnimation(barProgress);
      cancelAnimation(contentOut);
      cancelAnimation(exit);
      cancelAnimation(fade);
    },
    [bar, barProgress, backdrop, contentOut, exit, fade, fill, lottie, word],
  );

  const rootStyle = useAnimatedStyle(() => ({ opacity: 1 - fade.value }));
  const backdropStyle = useAnimatedStyle(() => ({ opacity: backdrop.value }));
  const discStyle = useAnimatedStyle(() => ({
    // clamp: пружина с лёгким перелётом не уводит масштаб в минус.
    transform: [{ scale: Math.max(0, fill.value * (1 - exit.value)) }],
  }));
  const wordStyle = useAnimatedStyle(() => ({
    opacity: word.value * (1 - contentOut.value),
    transform: [{ translateY: (1 - word.value) * 8 }],
  }));
  const lottieStyle = useAnimatedStyle(() => ({
    opacity: lottie.value * (1 - contentOut.value),
    transform: [{ translateY: (1 - lottie.value) * 4 }],
  }));
  const barStyle = useAnimatedStyle(() => ({
    opacity: bar.value * (1 - contentOut.value),
    transform: [{ translateY: (1 - bar.value) * 4 }],
  }));
  const barFillStyle = useAnimatedStyle(() => ({
    width: Math.max(0, Math.min(1, barProgress.value)) * TRACK_WIDTH,
  }));

  const percent = Math.round(progress * 100);

  return (
    <Reanimated.View
      style={[styles.root, rootStyle]}
      pointerEvents={visible ? 'auto' : 'none'}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel="Kinto загружается"
      accessibilityValue={{ min: 0, max: 100, now: percent, text: `${percent}%` }}
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
    >
      {/* Первый кадр - акцентный фон, тот же цвет, что у native splash и у
          пре-пейнт оболочки web: переход от системной заставки к Kinto-экрану
          без чёрной/кремовой вспышки. Затем фон растворяется под кругом. */}
      <Reanimated.View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: theme.accent },
          backdropStyle,
        ]}
      />

      {/* Акцентная «диафрагма»: при выходе сжимается и открывает приложение.
          В reduced-motion/«Скорости» — обычный полноэкранный слой (без огромного
          круга): выход там всё равно коротким фейдом, а памяти на слабых
          устройствах нужно меньше. */}
      {reduced ? (
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: theme.accent }]}>
          <LinearGradient
            colors={[shade(theme.accent, 1.06), theme.accent, shade(theme.accent, 0.86)]}
            locations={[0, 0.55, 1]}
            start={{ x: 0.5, y: 0 }}
            end={{ x: 0.5, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
        </View>
      ) : (
        <Reanimated.View
          pointerEvents="none"
          style={[
            styles.disc,
            {
              width: discSize,
              height: discSize,
              borderRadius: discSize / 2,
              left: (width - discSize) / 2,
              top: (height - discSize) / 2,
            },
            discStyle,
          ]}
        >
          <LinearGradient
            colors={[shade(theme.accent, 1.06), theme.accent, shade(theme.accent, 0.86)]}
            locations={[0, 0.55, 1]}
            start={{ x: 0.5, y: 0 }}
            end={{ x: 0.5, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
        </Reanimated.View>
      )}

      {/* «KINTO», Lottie, полоса реального прогресса и подсказка поверх круга. */}
      <View pointerEvents="none" style={styles.content}>
        <Reanimated.View style={wordStyle}>
          <Text style={[styles.wordmark, { color: theme.onAccent }]}>KINTO</Text>
        </Reanimated.View>

        {/* Та же анимация, что в ленте и на страницах: на сплэше - цвета
            onAccent, чтобы точки читались на оранжевом круге. До
            LOTTIE_DELAY_MS держим только распорку того же размера. */}
        <Reanimated.View style={[styles.lottieWrap, lottieStyle]}>
          {lottieReady ? (
            <LottieLoader
              size={64}
              play={visible}
              color={theme.onAccent}
              mutedColor={tint(theme.onAccent, 0.38)}
              accessibilityLabel="Kinto загружается"
            />
          ) : (
            <View style={styles.lottiePlaceholder} />
          )}
        </Reanimated.View>

        {/* Полоса реального прогресса: ширина — вес завершённых этапов
            старта (splashProgress), трек — приглушённый onAccent. */}
        <Reanimated.View style={[styles.barWrap, barStyle]}>
          <View
            style={[
              styles.barTrack,
              { backgroundColor: tint(theme.onAccent, 0.28) },
            ]}
          >
            <Reanimated.View
              style={[
                styles.barFill,
                { backgroundColor: theme.onAccent },
                barFillStyle,
              ]}
            />
          </View>
        </Reanimated.View>

        <LoadingHint
          detailed={detailed}
          color={tint(theme.onAccent, 0.72)}
          label={currentStep}
        />
      </View>
    </Reanimated.View>
  );
}

const styles = StyleSheet.create({
  root: { ...StyleSheet.absoluteFillObject, overflow: 'hidden' },
  disc: { position: 'absolute', overflow: 'hidden' },
  content: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  wordmark: {
    fontSize: 20,
    fontWeight: '800',
    letterSpacing: 7,
    // Компенсация трекинга после последней буквы: текст остаётся оптически по центру.
    paddingLeft: 7,
  },
  lottieWrap: { marginTop: 14 },
  lottiePlaceholder: { width: 64, height: 64 },
  barWrap: { alignItems: 'center', marginTop: 18 },
  barTrack: {
    width: TRACK_WIDTH,
    height: TRACK_HEIGHT,
    borderRadius: TRACK_HEIGHT / 2,
    overflow: 'hidden',
  },
  barFill: {
    position: 'absolute',
    left: 0,
    top: 0,
    height: TRACK_HEIGHT,
    borderRadius: TRACK_HEIGHT / 2,
  },
  hintWrap: { alignItems: 'center', marginTop: 10 },
  hintText: { fontSize: 11.5, fontWeight: '600', letterSpacing: 0.2 },
});
