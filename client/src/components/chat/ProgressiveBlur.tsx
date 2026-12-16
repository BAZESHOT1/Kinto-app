/**
 * Плавное прогрессивное размытие у края экрана (как в Telegram).
 *
 * Сообщения уходят под шапку/поле ввода: у внутренней границы блока контент чёткий, к краю экрана
 * размытие нарастает без заметных ступеней. Блок ничего не закрашивает целиком — только размывает
 * то, что под ним, и мягко растворяет в цвете фона.
 *  - Web: ОДИН слой backdrop-filter с маской-градиентом (плавность даёт рампа прозрачности маски,
 *    а не ступени радиуса).
 *  - iOS: нативная вью модуля klinto-glass с градиентной маской: обычный материал, а на iOS 26 в
 *    варианте «Жидкое стекло» — UIGlassEffect (тот же эффект смешивания, что у стеклянных панелей).
 *  - Android: один BlurView (dimezis) + градиент цвета фона (без стопки слоёв).
 * В облегчённом режиме качества (theme/perf) и там, где нативного размытия нет, остаётся только
 * дешёвый градиент цвета фона: контент у края плавно растворяется в фон.
 */
import React from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { BlurView as ExpoBlurView } from 'expo-blur';
import { LinearGradient } from 'expo-linear-gradient';
import { useTheme } from '../../theme/useTheme';
import { usePerfReduced } from '../../theme/perf';
import { NATIVE_BLUR_OK } from '../blurSupport';
import { LiquidGlass, NATIVE_GLASS_VIEW, useLiquidGlass } from '../liquidGlass';

/** Радиус единственного web-слоя. */
const BLUR_PX = 24;

export function ProgressiveBlur({ edge, height }: { edge: 'top' | 'bottom'; height: number }) {
  const theme = useTheme();
  const perfReduced = usePerfReduced();
  const liquid = useLiquidGlass();
  if (height <= 0) return null;
  // «к краю» = вверх для верхнего блока, вниз для нижнего.
  const toInner = edge === 'top' ? 'to bottom' : 'to top';
  const pos = edge === 'top' ? { top: 0 } : { bottom: 0 };
  const bg = theme.background;
  // У самого края экрана фон чуть плотнее (читаемость шапки/поля), к внутренней границе — прозрачно.
  const solid = withAlpha(bg, 0.55);
  const clear = withAlpha(bg, 0);
  const gradient = (
    <LinearGradient
      pointerEvents="none"
      colors={[solid, clear]}
      style={StyleSheet.absoluteFill}
    />
  );

  if (Platform.OS === 'web') {
    if (perfReduced) {
      // Без размытия: только градиент фона — контент у края плавно растворяется в фон.
      return (
        <View pointerEvents="none" style={[styles.box, pos, { height }]}>
          <LinearGradient pointerEvents="none" colors={[solid, clear]} style={StyleSheet.absoluteFill} />
        </View>
      );
    }
    // Один слой: постоянное размытие, проявленное маской-рампой (непрозрачно у края экрана,
    // прозрачно у внутренней границы). Safari: нужен и -webkit- префикс у маски, и у backdrop-filter.
    const mask =
      `linear-gradient(${toInner}, #000 0%, rgba(0,0,0,0.75) 35%, rgba(0,0,0,0.35) 70%, transparent 100%)`;
    return (
      <View pointerEvents="none" style={[styles.box, pos, { height }]}>
        {React.createElement('div', {
          style: {
            position: 'absolute',
            left: 0,
            right: 0,
            top: 0,
            bottom: 0,
            backdropFilter: `blur(${BLUR_PX}px) saturate(1.5)`,
            WebkitBackdropFilter: `blur(${BLUR_PX}px) saturate(1.5)`,
            maskImage: mask,
            WebkitMaskImage: mask,
            pointerEvents: 'none',
          },
        })}
      </View>
    );
  }

  // iOS: нативная маскированная вью — единственный способ получить настоящее
  // прогрессивное размытие (у expo-blur нет маски). В liquid-варианте на iOS 26
  // это UIGlassEffect: то же смешивание, что у стеклянных панелей интерфейса.
  if (Platform.OS === 'ios' && NATIVE_GLASS_VIEW && !perfReduced) {
    return (
      <View pointerEvents="none" style={[styles.box, pos, { height }]}>
        <LiquidGlass
          style={StyleSheet.absoluteFill}
          fade={edge}
          material={liquid ? 'glass' : 'blur'}
          scheme={theme.dark ? 'dark' : 'light'}
          pointerEvents="none"
        />
        {gradient}
      </View>
    );
  }

  // Android (и запасной путь): один BlurView + градиент цвета фона, скрывающий
  // жёсткую границу размытия. В облегчённом режиме BlurView не рендерится.
  return (
    <View pointerEvents="none" style={[styles.box, pos, { height }]}>
      {!perfReduced && NATIVE_BLUR_OK ? (
        <ExpoBlurView
          pointerEvents="none"
          intensity={60}
          tint={theme.dark ? 'dark' : 'light'}
          experimentalBlurMethod="dimezisBlurView"
          style={StyleSheet.absoluteFill}
        />
      ) : null}
      {gradient}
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
