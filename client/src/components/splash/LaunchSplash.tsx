/**
 * Экран запуска Kinto: оранжевая «диафрагма», знак, словесный знак и круговое
 * раскрытие приложения.
 *
 * Сценарий (навык react-native-design: движение — пружиной, прогресс/прозрачность
 * — таймингом; всё на UI-потоке Reanimated, без новых зависимостей):
 *  1. фон темы (чёрный/белый) плавно заполняется акцентным кругом;
 *  2. по центру пружиной появляется знак, под ним проявляется «KINTO»;
 *  3. выход: контент гаснет, круг сжимается к центру пружиной и открывает уже
 *     смонтированное приложение под оверлеем (тот же трюк работает на web и
 *     native: масштаб огромного круга с borderRadius = половина стороны,
 *     без mask-image/clip-path и без MaskedView).
 *
 * Диаметр круга больше диагонали экрана, поэтому при scale = 1 он закрывает
 * экран целиком, а при сжатии приложение открывается от краёв к центру.
 *
 * Reduced motion / режим «Скорость»: статичная композиция, выход коротким
 * фейдом. Тайминги экспортируются: по ним живущие в RootLayout гейт и failsafe.
 */
import React from 'react';
import { Image, Platform, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Reanimated, {
  Easing,
  cancelAnimation,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useTheme } from '../../theme/useTheme';
import { useEffectiveReduceMotion } from '../../theme/perf';
import { tint } from '../auth/AuthBackground';

/** Сколько живёт анимация выхода (круг + запас на пружину). */
export const SPLASH_EXIT_MS = 760;
/** Минимальная длительность экрана запуска: даже мгновенная готовность не мигает. */
export const SPLASH_MIN_VISIBLE_MS = 800;

/* Таймлайн входа: к минимальным 800 мс композиция уже собрана. */
const FILL_MS = 700;
const LOGO_DELAY_MS = 300;
const WORD_DELAY_MS = 420;
const WORD_MS = 340;
/* Таймлайн выхода. */
const CONTENT_OUT_MS = 140;
const DISC_DELAY_MS = 110;
const EXIT_SPRING = { damping: 22, stiffness: 120, mass: 0.95 };
const LOGO_SPRING = { damping: 14, stiffness: 170, mass: 0.9 };

// Логотип — статичный ассет: один require на модуль, без пересоздания источника.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const LOGO = require('../../../assets/logo.png');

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

/** Ненавязчивый индикатор долгого старта: появляется только после 600 мс. */
function LoadingHint({ detailed, color, track }: { detailed: boolean; color: string; track: string }) {
  const reduced = useEffectiveReduceMotion();
  const p = useSharedValue(reduced ? 1 : 0);
  const shimmer = useSharedValue(0);

  React.useEffect(() => {
    if (!detailed) return undefined;
    // Небольшая задержка: на быстром старте подсказка не успевает мигнуть.
    p.value = reduced
      ? 1
      : withDelay(260, withTiming(1, { duration: 260, easing: Easing.out(Easing.quad) }));
    if (reduced) return undefined;
    shimmer.value = withRepeat(
      withTiming(1, { duration: 1300, easing: Easing.inOut(Easing.quad) }),
      -1,
      false,
    );
    return () => cancelAnimation(shimmer);
  }, [detailed, p, reduced, shimmer]);

  const wrapStyle = useAnimatedStyle(() => ({ opacity: p.value }));
  const shineStyle = useAnimatedStyle(() => ({
    opacity: interpolate(shimmer.value, [0, 0.2, 0.8, 1], [0, 0.9, 0.9, 0]),
    transform: [{ translateX: interpolate(shimmer.value, [0, 1], [-70, 190]) }],
  }));

  if (!detailed) return null;
  return (
    <Reanimated.View
      style={[styles.hintWrap, wrapStyle]}
      accessible={false}
      importantForAccessibility="no-hide-descendants"
    >
      <View style={[styles.hintTrack, { backgroundColor: track }]}>
        <Reanimated.View style={[styles.hintShine, { backgroundColor: color }, shineStyle]} />
      </View>
      <Text style={[styles.hintText, { color }]}>Загружаем данные…</Text>
    </Reanimated.View>
  );
}

export function LaunchSplash({
  detailed = false,
  visible = true,
  onExited,
}: {
  /** Долгое ожидание сессии: под словесным знаком появляется индикатор. */
  detailed?: boolean;
  /** false — запускаем анимацию выхода и зовём onExited после неё. */
  visible?: boolean;
  onExited?: () => void;
}) {
  const theme = useTheme();
  const reduced = useEffectiveReduceMotion();
  const { width, height } = useWindowDimensions();

  // Диаметр с запасом больше диагонали: scale = 1 гарантированно закрывает экран.
  const discSize = Math.hypot(width, height) + 48;

  const fill = useSharedValue(reduced ? 1 : 0);
  const backdrop = useSharedValue(reduced ? 0 : 1);
  const logo = useSharedValue(reduced ? 1 : 0);
  const word = useSharedValue(reduced ? 1 : 0);
  const contentOut = useSharedValue(0);
  const exit = useSharedValue(0);
  const fade = useSharedValue(0);

  const exitedRef = React.useRef(false);
  const onExitedRef = React.useRef(onExited);
  onExitedRef.current = onExited;
  // Вызывается с JS-потока: мутации ref'ов внутри worklet не долетают до JS.
  const finishExit = React.useCallback(() => {
    if (exitedRef.current) return;
    exitedRef.current = true;
    onExitedRef.current?.();
  }, []);

  // Вход: заполнение фоном, знак пружиной, словесный знак фейдом.
  React.useEffect(() => {
    if (reduced) {
      fill.value = 1;
      backdrop.value = 0;
      logo.value = 1;
      word.value = 1;
      return;
    }
    fill.value = withTiming(1, { duration: FILL_MS, easing: Easing.bezier(0.22, 1, 0.36, 1) });
    backdrop.value = withTiming(0, { duration: FILL_MS, easing: Easing.out(Easing.quad) });
    logo.value = withDelay(LOGO_DELAY_MS, withSpring(1, LOGO_SPRING));
    word.value = withDelay(
      WORD_DELAY_MS,
      withTiming(1, { duration: WORD_MS, easing: Easing.out(Easing.cubic) }),
    );
  }, [backdrop, fill, logo, reduced, word]);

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
      cancelAnimation(logo);
      cancelAnimation(word);
      cancelAnimation(contentOut);
      cancelAnimation(exit);
      cancelAnimation(fade);
    },
    [backdrop, contentOut, exit, fade, fill, logo, word],
  );

  const rootStyle = useAnimatedStyle(() => ({ opacity: 1 - fade.value }));
  const backdropStyle = useAnimatedStyle(() => ({ opacity: backdrop.value }));
  const discStyle = useAnimatedStyle(() => ({
    // clamp: пружина с лёгким перелётом не уводит масштаб в минус.
    transform: [{ scale: Math.max(0, fill.value * (1 - exit.value)) }],
  }));
  const logoStyle = useAnimatedStyle(() => ({
    opacity: logo.value * (1 - contentOut.value),
    transform: [
      { translateY: (1 - logo.value) * 10 },
      { scale: (0.72 + 0.28 * logo.value) * (1 - 0.04 * contentOut.value) },
    ],
  }));
  const wordStyle = useAnimatedStyle(() => ({
    opacity: word.value * (1 - contentOut.value),
    transform: [{ translateY: (1 - word.value) * 6 }],
  }));

  return (
    <Reanimated.View
      style={[styles.root, rootStyle]}
      pointerEvents={visible ? 'auto' : 'none'}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel="Kinto загружается"
      accessibilityValue={{ text: 'Загрузка' }}
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
    >
      {/* Фон темы: первый кадр совпадает с native splash, затем растворяется под кругом. */}
      <Reanimated.View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: theme.background },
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

      {/* Знак и словесный знак поверх круга. */}
      <View pointerEvents="none" style={styles.content}>
        <Reanimated.View
          style={[
            styles.logoPlate,
            {
              backgroundColor: theme.dark ? 'rgba(255,255,255,0.94)' : '#FFFFFF',
              ...Platform.select({
                ios: {
                  shadowColor: '#000',
                  shadowOpacity: 0.22,
                  shadowRadius: 18,
                  shadowOffset: { width: 0, height: 8 },
                },
                android: { elevation: 8 },
                default: {},
              }),
            },
            logoStyle,
          ]}
        >
          <Image source={LOGO} resizeMode="contain" style={styles.logoImage} />
        </Reanimated.View>

        <Reanimated.View style={wordStyle}>
          <Text style={[styles.wordmark, { color: theme.onAccent }]}>KINTO</Text>
        </Reanimated.View>

        <LoadingHint
          detailed={detailed}
          color={tint(theme.onAccent, 0.72)}
          track={tint(theme.onAccent, 0.18)}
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
  logoPlate: {
    width: 84,
    height: 84,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
  },
  logoImage: { width: 60, height: 60, borderRadius: 16 },
  wordmark: {
    marginTop: 16,
    fontSize: 20,
    fontWeight: '800',
    letterSpacing: 7,
    // Компенсация трекинга после последней буквы: текст остаётся оптически по центру.
    paddingLeft: 7,
  },
  hintWrap: { alignItems: 'center', marginTop: 28, gap: 10 },
  hintTrack: { width: 128, height: 2, borderRadius: 999, overflow: 'hidden' },
  hintShine: { position: 'absolute', top: 0, bottom: 0, width: 64, borderRadius: 999 },
  hintText: { fontSize: 11.5, fontWeight: '600', letterSpacing: 0.2 },
});
