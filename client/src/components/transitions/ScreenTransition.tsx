/**
 * Анимации переходов между экранами (веб, Android, iOS, Windows).
 *
 *  slide  — телефон: диалог выезжает справа и уезжает вправо при выходе;
 *  pane   — ПК: диалог появляется в правой колонке (лёгкий сдвиг + проявление);
 *  origin — информация о чате и профиль «вырастают» из компонента, по которому нажали
 *           (шапка диалога, аватар): масштаб и сдвиг от его рамки до полного экрана, при закрытии — обратно.
 *
 * Выход проигрывается перед router.back() — safeBack() сам находит активный переход (playExit).
 */
import React from 'react';
import { Platform, StyleSheet, useWindowDimensions } from 'react-native';
import Animated, { Easing, runOnJS, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useTheme } from '../../theme/useTheme';
import { useReducedMotion } from '../useReducedMotion';
import { consumeOrigin, registerExit, type Rect } from './transitionState';

const EASE_OUT = Easing.bezier(0.2, 0.8, 0.2, 1);
const EASE_IN = Easing.bezier(0.4, 0, 1, 1);

export type TransitionKind = 'slide' | 'pane' | 'origin';

export function ScreenTransition({
  kind,
  children,
  /** Только веб: на нативных платформах уже есть системная анимация стека. */
  webOnly = false,
}: {
  kind: TransitionKind;
  children: React.ReactNode;
  webOnly?: boolean;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const { width: W, height: H } = useWindowDimensions();
  const active = !(webOnly && Platform.OS !== 'web') && !reduced;
  const p = useSharedValue(active ? 0 : 1);
  const origin = React.useRef<Rect | null>(kind === 'origin' ? consumeOrigin() : null);

  React.useEffect(() => {
    if (!active) return undefined;
    // Старт после двух кадров: тяжёлая первая отрисовка экрана не попадает внутрь анимации (иначе рывки).
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (cb: () => void) => setTimeout(cb, 16);
    raf(() => raf(() => {
      p.value = withTiming(1, { duration: kind === 'origin' ? 360 : 280, easing: EASE_OUT });
    }));
    return registerExit((done) => {
      p.value = withTiming(0, { duration: kind === 'origin' ? 280 : 220, easing: EASE_IN }, (finished) => {
        if (finished) runOnJS(done)();
      });
    });
  }, [active, kind, p]);

  const style = useAnimatedStyle(() => {
    const t = p.value;
    if (kind === 'slide') return { transform: [{ translateX: (1 - t) * W }] };
    if (kind === 'pane') return { opacity: t, transform: [{ translateX: (1 - t) * 28 }] };
    // Только свойства GPU (transform + opacity); радиус и неравномерный масштаб рвали кадры.
    const o = origin.current ?? { x: W / 2 - 24, y: H / 2 - 24, w: 48, h: 48 };
    const s0 = Math.min(0.9, Math.max(0.12, Math.max(o.w / W, o.h / H)));
    const dx = o.x + o.w / 2 - W / 2;
    const dy = o.y + o.h / 2 - H / 2;
    return {
      opacity: Math.min(1, t * 2.2),
      transform: [
        { translateX: (1 - t) * dx },
        { translateY: (1 - t) * dy },
        { scale: s0 + (1 - s0) * t },
      ],
    };
  });

  return (
    <Animated.View
      style={[
        styles.fill,
        // Фон нужен «выезжающим» экранам; правая колонка ПК прозрачна (под ней обои диалога).
        kind === 'pane' ? null : { backgroundColor: theme.background },
        style,
        Platform.OS === 'web' ? ({ willChange: 'transform, opacity' } as object) : null,
      ]}
    >
      {children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
