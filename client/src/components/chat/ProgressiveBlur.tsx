/**
 * Плавное прогрессивное размытие у края экрана (как в Telegram).
 *
 * Сообщения уходят под шапку/поле ввода: у внутренней границы блока контент чёткий, к краю экрана размытие
 * нарастает без заметных ступеней. Блок ничего не закрашивает — только размывает то, что под ним.
 *  - Web: ОДИН слой backdrop-filter с маской-градиентом (раньше стопка из 6 слоёв с разным радиусом:
 *    каждый слой — отдельная операция размытия фона на каждый кадр скролла). Плавность теперь даёт
 *    рампа прозрачности маски, а не ступени радиуса.
 *  - Native: один BlurView + градиент цвета фона (без стопки слоёв).
 * В облегчённом режиме качества (theme/perf) размытие отключается полностью: остаётся только дешёвый
 * градиент цвета фона, скрывающий контент у края экрана.
 */
import React from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { BlurView as ExpoBlurView } from 'expo-blur';
import { LinearGradient } from 'expo-linear-gradient';
import { useTheme } from '../../theme/useTheme';
import { usePerfReduced } from '../../theme/perf';
import { NATIVE_BLUR_OK } from '../blurSupport';

/** Радиус единственного web-слоя — максимум прежней стопки [1,2,3.5,5,8,12]. */
const BLUR_PX = 12;

export function ProgressiveBlur({ edge, height }: { edge: 'top' | 'bottom'; height: number }) {
  const theme = useTheme();
  const perfReduced = usePerfReduced();
  if (height <= 0 || !NATIVE_BLUR_OK) return null;
  // «к краю» = вверх для верхнего блока, вниз для нижнего.
  const toInner = edge === 'top' ? 'to bottom' : 'to top';
  const pos = edge === 'top' ? { top: 0 } : { bottom: 0 };
  const bg = theme.background;
  const solid = withAlpha(bg, 0.85);
  const clear = withAlpha(bg, 0);

  if (Platform.OS === 'web') {
    if (perfReduced) {
      // Без размытия: только градиент фона — контент у края плавно растворяется в фон.
      return (
        <View pointerEvents="none" style={[styles.box, pos, { height }]}>
          <LinearGradient
            pointerEvents="none"
            colors={edge === 'top' ? [solid, clear] : [clear, solid]}
            style={StyleSheet.absoluteFill}
          />
        </View>
      );
    }
    // Один слой: постоянное размытие, проявленное маской-рампой (непрозрачно у края экрана,
    // прозрачно у внутренней границы). Safari: нужен и -webkit- префикс у маски, и у backdrop-filter.
    const mask = `linear-gradient(${toInner}, #000 0%, transparent 100%)`;
    return (
      <View pointerEvents="none" style={[styles.box, pos, { height }]}>
        {React.createElement('div', {
          style: {
            position: 'absolute',
            left: 0,
            right: 0,
            top: 0,
            bottom: 0,
            backdropFilter: `blur(${BLUR_PX}px)`,
            WebkitBackdropFilter: `blur(${BLUR_PX}px)`,
            maskImage: mask,
            WebkitMaskImage: mask,
            pointerEvents: 'none',
          },
        })}
      </View>
    );
  }

  // Native: один BlurView (не стопка: каждый слой добавлял свой tint и давал серые ступени; на iOS 26 AppBlur
  // превращал каждый слой в «стекло») + плавный градиент цвета фона, скрывающий жёсткую границу размытия.
  // В облегчённом режиме BlurView не рендерится — остаётся только градиент.
  return (
    <View pointerEvents="none" style={[styles.box, pos, { height }]}>
      {!perfReduced ? (
        <ExpoBlurView
          pointerEvents="none"
          intensity={40}
          tint={theme.dark ? 'dark' : 'light'}
          experimentalBlurMethod="dimezisBlurView"
          style={StyleSheet.absoluteFill}
        />
      ) : null}
      <LinearGradient
        pointerEvents="none"
        colors={edge === 'top' ? [solid, clear] : [clear, solid]}
        style={StyleSheet.absoluteFill}
      />
    </View>
  );
}

function withAlpha(color: string, a: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(color);
  if (m) {
    const n = parseInt(m[1], 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
  }
  return a === 0 ? 'rgba(0,0,0,0)' : color;
}

const styles = StyleSheet.create({
  box: { position: 'absolute', left: 0, right: 0 },
});
