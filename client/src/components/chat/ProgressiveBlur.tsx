/**
 * Плавное прогрессивное размытие у края экрана (как в Telegram).
 *
 * Сообщения уходят под шапку/поле ввода: у внутренней границы блока контент чёткий, к краю экрана размытие
 * нарастает без заметных ступеней. Блок ничего не закрашивает — только размывает то, что под ним.
 *  - Web: несколько слоёв backdrop-filter с маской-градиентом.
 *  - Native: один BlurView + градиент цвета фона (без стопки слоёв).
 */
import React from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { BlurView as ExpoBlurView } from 'expo-blur';
import { LinearGradient } from 'expo-linear-gradient';
import { useTheme } from '../../theme/useTheme';
import { NATIVE_BLUR_OK } from '../blurSupport';

const BLUR_STEPS_PX = [1, 2, 3.5, 5, 8, 12];

export function ProgressiveBlur({ edge, height }: { edge: 'top' | 'bottom'; height: number }) {
  const theme = useTheme();
  if (height <= 0 || !NATIVE_BLUR_OK) return null;
  const n = BLUR_STEPS_PX.length;
  // «к краю» = вверх для верхнего блока, вниз для нижнего.
  const toInner = edge === 'top' ? 'to bottom' : 'to top';
  const pos = edge === 'top' ? { top: 0 } : { bottom: 0 };

  if (Platform.OS === 'web') {
    return (
      <View pointerEvents="none" style={[styles.box, pos, { height }]}>
        {BLUR_STEPS_PX.map((px, k) => {
          const end = ((n - k) / n) * 100;
          const start = Math.max(0, end - 100 / n);
          const mask = `linear-gradient(${toInner}, #000 0%, #000 ${start}%, transparent ${end}%)`;
          return React.createElement('div', {
            key: k,
            style: {
              position: 'absolute',
              left: 0,
              right: 0,
              top: 0,
              bottom: 0,
              backdropFilter: `blur(${px}px)`,
              WebkitBackdropFilter: `blur(${px}px)`,
              maskImage: mask,
              WebkitMaskImage: mask,
              pointerEvents: 'none',
            },
          });
        })}
      </View>
    );
  }

  // Native: один BlurView (не стопка: каждый слой добавлял свой tint и давал серые ступени; на iOS 26 AppBlur
  // превращал каждый слой в «стекло») + плавный градиент цвета фона, скрывающий жёсткую границу размытия.
  const bg = theme.background;
  const solid = withAlpha(bg, 0.85);
  const clear = withAlpha(bg, 0);
  return (
    <View pointerEvents="none" style={[styles.box, pos, { height }]}>
      <ExpoBlurView
        pointerEvents="none"
        intensity={40}
        tint={theme.dark ? 'dark' : 'light'}
        experimentalBlurMethod="dimezisBlurView"
        style={StyleSheet.absoluteFill}
      />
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
  band: { position: 'absolute', left: 0, right: 0 },
});
