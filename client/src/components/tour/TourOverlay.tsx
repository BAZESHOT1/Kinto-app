/**
 * Оверлей тура: затемнение с «дыркой»-подсветкой вокруг якоря, карточка
 * шага рядом с якорем (или по центру для шагов без якоря), точки прогресса
 * и кнопки «Пропустить»/«Далее». Тапы вне карточки заблокированы: слои
 * затемнения перехватывают их, выход — только кнопками (или Esc на web).
 *
 * Анимации: только fade. При reduced-motion или облегчённом perf-режиме
 * (useMotionScale() === 0) появление мгновенное, без пружин.
 */
import React from 'react';
import {
  Animated,
  Dimensions,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../theme/useTheme';
import { useLayoutInsets } from '../../theme/useLayoutInsets';
import { useMotionScale } from '../../theme/perf';
import { useReducedMotion } from '../useReducedMotion';
import { TOUR_STEPS } from './steps';
import { useTourStore } from './tourStore';
import { measureAllAnchors, measureAnchor } from './registry';

/** Грейс на появление якоря шага, после которого шаг пропускается. */
const ANCHOR_GRACE_MS = 700;
const ANCHOR_POLL_MS = 120;
/** Оценка высоты карточки до первого onLayout — для выбора «сверху/снизу». */
const EST_CARD_HEIGHT = 210;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

export function TourOverlay() {
  const theme = useTheme();
  const insets = useLayoutInsets();
  const { width: winW, height: winH } = useWindowDimensions();
  const reducedMotion = useReducedMotion();
  const motionScale = useMotionScale();

  const active = useTourStore((s) => s.active);
  const index = useTourStore((s) => s.index);
  const skipped = useTourStore((s) => s.skipped);
  const step = TOUR_STEPS[index];
  const anchorKey = step?.anchorKey;
  const anchorRect = useTourStore((s) => (anchorKey ? s.rects[anchorKey] ?? null : null));

  const [cardHeight, setCardHeight] = React.useState(0);
  const fade = React.useRef(new Animated.Value(0)).current;

  const resolved = Boolean(active && step && (!anchorKey || anchorRect));

  /* Сброс оценки высоты карточки при смене шага. */
  React.useEffect(() => {
    setCardHeight(0);
  }, [step?.id]);

  /* Fade только; при reduced-motion/perf — мгновенно. */
  React.useEffect(() => {
    if (!resolved) {
      fade.setValue(0);
      return undefined;
    }
    const duration = reducedMotion || motionScale === 0 ? 0 : 180;
    if (duration === 0) {
      fade.setValue(1);
      return undefined;
    }
    fade.setValue(0);
    const anim = Animated.timing(fade, { toValue: 1, duration, useNativeDriver: true });
    anim.start();
    return () => anim.stop();
  }, [resolved, step?.id, fade, reducedMotion, motionScale]);

  /* Якорный шаг: ждём rect короткими замерами; нет якоря — шаг пропускаем. */
  React.useEffect(() => {
    if (!active || !step || !anchorKey) return undefined;
    if (useTourStore.getState().rects[anchorKey]) {
      measureAnchor(anchorKey);
      return undefined;
    }
    let measured = false;
    const attempt = () =>
      measureAnchor(anchorKey, (rect) => {
        if (rect) measured = true;
      });
    attempt();
    const poll = setInterval(() => {
      if (measured || useTourStore.getState().rects[anchorKey]) {
        clearInterval(poll);
        return;
      }
      attempt();
    }, ANCHOR_POLL_MS);
    const grace = setTimeout(() => {
      clearInterval(poll);
      if (!measured && !useTourStore.getState().rects[anchorKey]) {
        useTourStore.getState().markSkipped(step.id);
      }
    }, ANCHOR_GRACE_MS);
    return () => {
      clearInterval(poll);
      clearTimeout(grace);
    };
  }, [active, step, anchorKey]);

  /* Поворот/смена размера окна: перезамер якорей (позиция карточки пересчитается рендером). */
  React.useEffect(() => {
    if (!active) return undefined;
    const sub = Dimensions.addEventListener('change', () => measureAllAnchors());
    return () => sub.remove();
  }, [active]);

  /* Esc на web — выход из тура (как «Пропустить»). */
  React.useEffect(() => {
    if (!active || Platform.OS !== 'web' || typeof window === 'undefined') return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') useTourStore.getState().finishTour();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active]);

  if (!active || !step || !resolved) return null;

  const visibleSteps = TOUR_STEPS.filter((s) => !skipped.includes(s.id));
  const ordinal = Math.max(1, visibleSteps.findIndex((s) => s.id === step.id) + 1);
  const total = Math.max(1, visibleSteps.length);
  const isLast = ordinal >= total;

  const next = useTourStore.getState().next;
  const skip = useTourStore.getState().finishTour;

  const dimColor = theme.dark ? 'rgba(0,0,0,0.62)' : 'rgba(16,24,40,0.45)';
  const marginX = 16;
  const cardW = clamp(winW - marginX * 2 - insets.left - insets.right, 200, 420);
  const estH = cardHeight > 0 ? cardHeight : EST_CARD_HEIGHT;

  let cardLeft = marginX;
  let cardTop = 0;
  let spot: { x0: number; y0: number; x1: number; y1: number } | null = null;
  if (anchorKey && anchorRect) {
    spot = {
      x0: clamp(anchorRect.x - 6, 0, winW),
      y0: clamp(anchorRect.y - 6, 0, winH),
      x1: clamp(anchorRect.x + anchorRect.width + 6, 0, winW),
      y1: clamp(anchorRect.y + anchorRect.height + 6, 0, winH),
    };
    cardLeft = clamp(anchorRect.x, insets.left + marginX, winW - insets.right - marginX - cardW);
    const belowTop = anchorRect.y + anchorRect.height + 14;
    const fitsBelow = belowTop + estH <= winH - insets.bottom - marginX;
    const wanted = fitsBelow ? belowTop : anchorRect.y - estH - 14;
    cardTop = clamp(wanted, insets.top + 12, winH - insets.bottom - marginX - estH);
  }

  const card = (
    <View
      onLayout={(e) => setCardHeight(e.nativeEvent.layout.height)}
      style={[
        styles.card,
        { backgroundColor: theme.surfaceElevated, borderColor: theme.line },
        theme.shadow,
      ]}
    >
      <View style={styles.cardHead}>
        <View style={[styles.iconChip, { backgroundColor: theme.accentSoft }]}>
          <Ionicons name={step.icon} size={20} color={theme.accent} />
        </View>
        <Text style={[styles.cardTitle, { color: theme.textPrimary }]}>{step.title}</Text>
      </View>
      <Text style={[styles.cardBody, { color: theme.textSecondary }]}>{step.body}</Text>
      <View style={styles.progressRow}>
        <View style={styles.dots}>
          {visibleSteps.map((s) => (
            <View
              key={s.id}
              style={[
                styles.dot,
                {
                  backgroundColor:
                    s.id === step.id ? theme.accent : theme.surfacePressed,
                  width: s.id === step.id ? 18 : 7,
                },
              ]}
            />
          ))}
        </View>
        <Text
          style={[styles.progressText, { color: theme.textDisabled }]}
          accessibilityLabel={`Шаг ${ordinal} из ${total}`}
        >
          {ordinal} из {total}
        </Text>
      </View>
      <View style={styles.actions}>
        <Pressable
          onPress={skip}
          accessibilityRole="button"
          accessibilityLabel="Пропустить обучение"
          style={({ pressed }) => [
            styles.skipBtn,
            { opacity: pressed ? 0.6 : 1 },
          ]}
        >
          <Text style={[styles.skipLabel, { color: theme.textSecondary }]}>Пропустить</Text>
        </Pressable>
        <Pressable
          onPress={next}
          accessibilityRole="button"
          accessibilityLabel={isLast ? 'Завершить обучение' : 'Далее'}
          style={({ pressed }) => [
            styles.nextBtn,
            { backgroundColor: theme.accent, opacity: pressed ? 0.85 : 1 },
          ]}
        >
          <Text style={[styles.nextLabel, { color: theme.onAccent }]}>
            {isLast ? 'Понятно' : 'Далее'}
          </Text>
        </Pressable>
      </View>
    </View>
  );

  return (
    <View
      style={[StyleSheet.absoluteFill, styles.root]}
      accessibilityViewIsModal
    >
      {spot ? (
        <>
          {spot.y0 > 0 ? (
            <View style={[styles.dim, { backgroundColor: dimColor, top: 0, left: 0, width: winW, height: spot.y0 }]} />
          ) : null}
          {winH - spot.y1 > 0 ? (
            <View style={[styles.dim, { backgroundColor: dimColor, top: spot.y1, left: 0, width: winW, height: winH - spot.y1 }]} />
          ) : null}
          {spot.x0 > 0 ? (
            <View style={[styles.dim, { backgroundColor: dimColor, top: spot.y0, left: 0, width: spot.x0, height: spot.y1 - spot.y0 }]} />
          ) : null}
          {winW - spot.x1 > 0 ? (
            <View style={[styles.dim, { backgroundColor: dimColor, top: spot.y0, left: spot.x1, width: winW - spot.x1, height: spot.y1 - spot.y0 }]} />
          ) : null}
          <View
            pointerEvents="none"
            style={[
              styles.spotRing,
              {
                borderColor: theme.accent,
                left: spot.x0,
                top: spot.y0,
                width: spot.x1 - spot.x0,
                height: spot.y1 - spot.y0,
              },
            ]}
          />
        </>
      ) : (
        <View style={[StyleSheet.absoluteFill, { backgroundColor: dimColor }]} />
      )}

      {spot ? (
        <Animated.View style={{ opacity: fade, position: 'absolute', left: cardLeft, top: cardTop, width: cardW }}>
          {card}
        </Animated.View>
      ) : (
        <View style={[StyleSheet.absoluteFill, styles.centerHost]}>
          <Animated.View style={{ opacity: fade, width: cardW, maxWidth: '100%' }}>{card}</Animated.View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { zIndex: 1000, elevation: 1000 },
  dim: { position: 'absolute' },
  spotRing: {
    position: 'absolute',
    borderWidth: 2,
    borderRadius: 18,
  },
  centerHost: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  card: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 16,
  },
  cardHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 8,
  },
  iconChip: {
    width: 36,
    height: 36,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: '800',
    flex: 1,
  },
  cardBody: {
    fontSize: 14,
    lineHeight: 20,
  },
  progressRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 14,
  },
  dots: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  dot: {
    height: 7,
    borderRadius: 999,
  },
  progressText: {
    fontSize: 12,
    fontWeight: '600',
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 12,
  },
  skipBtn: {
    minHeight: 48,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  skipLabel: {
    fontSize: 14,
    fontWeight: '600',
  },
  nextBtn: {
    minHeight: 48,
    paddingHorizontal: 22,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  nextLabel: {
    fontSize: 15,
    fontWeight: '800',
  },
});
