/**
 * Плавное прогрессивное размытие у края экрана (как в Telegram).
 *
 * Сообщения уходят под шапку/поле ввода: у внутренней границы блока контент чёткий, к краю экрана
 * размытие нарастает без заметных ступеней и без жёсткой полосы. Блок ничего не закрашивает
 * целиком — только размывает то, что под ним, и мягко растворяет в цвете фона.
 *
 * Точная интерпретация «прогрессивности»:
 *  - Рабочая высота режется на ступени по ~15px (STEP_PX; число слоёв = ceil(height/15),
 *    с потолком MAX_WEB_LAYERS). Ступень i (0 — у края экрана) получает СВОЙ радиус
 *    размытия r(i) = MAX_BLUR_PX · (1 − (i+½)/n)^1.5: сильнее всего у края, к внутренней
 *    границе радиус спадает до нуля.
 *  - Слои перекрываются: маска каждого слоя — треугольник шириной две ступени с пиком
 *    в центре своей ступени. В любой точке сумма масок соседних слоёв = 1, поэтому
 *    эффективный радиус линейно интерполируется между r(i) и r(i+1) без ступенек.
 *  - Web: настоящие вложенные backdrop-filter (по одному на ступень, маска-градиент).
 *  - iOS с нативной вью klinto-glass: один материал с градиентной маской (истинное
 *    прогрессивное затухание, см. fade в liquidGlass.ios.tsx).
 *  - iOS без нативной вью / Android: несколько BlurView (expo-blur) с нарастающей к краю
 *    интенсивностью + градиент цвета фона; радиального размытия там нет, поэтому
 *    ступени крупнее (MAX_NATIVE_LAYERS), а градиент скрывает границы.
 * В облегчённом режиме качества (theme/perf) и там, где нативного размытия нет, остаётся
 * только дешёвый градиент цвета фона: контент у края плавно растворяется в фон.
 */
import React from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { BlurView as ExpoBlurView } from 'expo-blur';
import { LinearGradient } from 'expo-linear-gradient';
import { useTheme } from '../../theme/useTheme';
import { usePerfReduced } from '../../theme/perf';
import { NATIVE_BLUR_OK } from '../blurSupport';
import { LiquidGlass, NATIVE_GLASS_VIEW, useLiquidGlass } from '../liquidGlass';

/** Шаг ступени рампы на web, px: каждые ~15px сила размытия падает на одну ступень. */
const STEP_PX = 15;
/** Радиус самой сильной (прикраевой) ступени на web, px. */
const MAX_BLUR_PX = 26;
/** Потолок числа backdrop-слоёв: стоимость линейна числу элементов. */
const MAX_WEB_LAYERS = 12;
/** Потолок слоёв expo-blur на native (каждый BlurView — отдельный эффект). */
const MAX_NATIVE_LAYERS = 4;

interface BlurBand {
  /** Отступ от края экрана до начала слоя, px. */
  offset: number;
  /** Высота слоя, px. */
  length: number;
  /** Радиус размытия, px. */
  radius: number;
  /** Градиент-маска вдоль направления «к внутренней границе». */
  mask: string;
}

/**
 * Ступени web-рампы: треугольные маски шириной две ступени, пик — центр ступени.
 * Сумма масок соседних слоёв в любой точке равна 1 (линейная интерполяция радиуса).
 */
export function blurBands(height: number, direction = 'to bottom'): BlurBand[] {
  const count = Math.max(1, Math.min(MAX_WEB_LAYERS, Math.ceil(height / STEP_PX)));
  const step = height / count;
  const bands: BlurBand[] = [];
  for (let i = 0; i < count; i += 1) {
    const start = Math.max(0, (i - 0.5) * step);
    const end = Math.min(height, (i + 1.5) * step);
    const length = end - start;
    if (length <= 0) continue;
    const peak = ((i + 0.5) * step - start) / length;
    const t = (i + 0.5) / count; // 0 у края экрана, ~1 у внутренней границы
    const radius = Math.max(0.75, MAX_BLUR_PX * Math.pow(1 - t, 1.5));
    // У прикраевого слоя маска непрозрачна с 0%: перед ним уже нет контента.
    const head = i === 0 ? '#000 0%' : 'transparent 0%';
    bands.push({
      offset: start,
      length,
      radius,
      mask: `linear-gradient(${direction}, ${head}, #000 ${(peak * 100).toFixed(2)}%, transparent 100%)`,
    });
  }
  return bands;
}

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
  const solid = withAlpha(bg, 0.45);
  const clear = withAlpha(bg, 0);
  // Тонировка тоже направлена «к краю»: у нижнего блока плотная у нижней кромки,
  // а не наоборот (раньше нижний градиент был перевёрнут).
  const gradient = (
    <LinearGradient
      pointerEvents="none"
      colors={[solid, clear]}
      start={edge === 'top' ? { x: 0.5, y: 0 } : { x: 0.5, y: 1 }}
      end={edge === 'top' ? { x: 0.5, y: 1 } : { x: 0.5, y: 0 }}
      style={StyleSheet.absoluteFill}
    />
  );

  if (Platform.OS === 'web') {
    if (perfReduced) {
      // Без размытия: только градиент фона — контент у края плавно растворяется в фон.
      return (
        <View pointerEvents="none" style={[styles.box, pos, { height }]}>
          {gradient}
        </View>
      );
    }
    // Ступени backdrop-filter: у края самый большой радиус, к внутренней границе
    // меньше. Маски-треугольники перекрываются, поэтому переход между радиусами
    // линейный, без видимой полосы. Safari: -webkit- префиксы и у маски, и у фильтра.
    return (
      <View pointerEvents="none" style={[styles.box, pos, { height }]}>
        {blurBands(height, toInner).map((band, i) =>
          React.createElement('div', {
            key: i,
            style: {
              position: 'absolute',
              left: 0,
              right: 0,
              ...(edge === 'top' ? { top: band.offset } : { bottom: band.offset }),
              height: band.length,
              backdropFilter: `blur(${band.radius.toFixed(1)}px) saturate(1.25)`,
              WebkitBackdropFilter: `blur(${band.radius.toFixed(1)}px) saturate(1.25)`,
              maskImage: band.mask,
              WebkitMaskImage: band.mask,
              pointerEvents: 'none',
            },
          }),
        )}
        {gradient}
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

  // Android (и запасной путь iOS без нативной вью): стопка BlurView с нарастающей
  // к краю интенсивностью. Каждый следующий слой короче, поэтому у края
  // складываются все, а к внутренней границе остаётся один слабый.
  // В облегчённом режиме BlurView не рендерится вовсе.
  const nativeLayers = Math.max(2, Math.min(MAX_NATIVE_LAYERS, Math.ceil(height / 30)));
  const nativeStep = height / nativeLayers;
  const nativeIntensity = Math.round(80 / nativeLayers);
  return (
    <View pointerEvents="none" style={[styles.box, pos, { height }]}>
      {!perfReduced && NATIVE_BLUR_OK
        ? Array.from({ length: nativeLayers }, (_, i) => (
            <ExpoBlurView
              key={i}
              pointerEvents="none"
              intensity={nativeIntensity}
              tint={theme.dark ? 'dark' : 'light'}
              experimentalBlurMethod="dimezisBlurView"
              style={[styles.nativeLayer, edge === 'top' ? { top: 0 } : { bottom: 0 }, { height: height - i * nativeStep }]}
            />
          ))
        : null}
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
  nativeLayer: { position: 'absolute', left: 0, right: 0 },
});
