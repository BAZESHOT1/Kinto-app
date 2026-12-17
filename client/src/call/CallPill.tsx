/**
 * Свёрнутый звонок: зелёная полоса во всю ширину вверху экрана (сразу под
 * safe-area), таймер и число участников. Тап открывает экран звонка.
 *
 * Долгое удержание открывает «каплю» быстрых действий (микрофон / завершить):
 * палец ведёт вниз, наведение на кнопку подсвечивает её, отпускание НА кнопке
 * выполняет действие, отпускание мимо — просто убирает каплю. Жест живёт на
 * UI-потоке (RNGH + Reanimated), вибрация — при смене выбранной кнопки.
 *
 * Web не умеет удержание с перетаскиванием пальца: там те же действия
 * показаны обычными кликабельными кнопками в полосе.
 */
import React from 'react';
import { Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Reanimated, {
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useHaptics } from '../components/useHaptics';
import { motion, springConfig } from '../theme/motion';
import { useEffectiveReduceMotion } from '../theme/perf';
import type { Theme } from '../theme/theme';
import { fmtCallDuration } from './CallVisuals';

/** Высота содержимого полосы (без safe-area). */
const BAR_H = 30;
/** Кнопка капли. */
const DROP_BTN = 58;
const DROP_GAP = 22;
const DROP_PAD = 12;
const DROP_W = DROP_BTN * 2 + DROP_GAP + DROP_PAD * 2;
/** Отступ капли от полосы. */
const DROP_OFFSET = 8;
/** Удержание до открытия капли. */
const HOLD_MS = 280;
/** Зелёный полосы: насыщенный в обеих темах, белый текст читается. */
const BAR_GREEN_DARK = '#0E7A37';
const BAR_GREEN_LIGHT = '#0F8F46';

type Props = {
  theme: Theme;
  /** Отступ safe-area сверху: полоса встаёт сразу под статус-бар/вырез. */
  top: number;
  label: string;
  seconds: number;
  connected: boolean;
  muted: boolean;
  /** Сколько человек в звонке: иконка участников. */
  participants?: number;
  onExpand: () => void;
  onToggleMute: () => void;
  onEnd: () => void;
};

export function CallPill({
  theme,
  top,
  label,
  seconds,
  connected,
  muted,
  participants = 0,
  onExpand,
  onToggleMute,
  onEnd,
}: Props) {
  const web = Platform.OS === 'web';
  const { width } = useWindowDimensions();
  const haptics = useHaptics();
  const reduced = useEffectiveReduceMotion();
  const barBg = theme.dark ? BAR_GREEN_DARK : BAR_GREEN_LIGHT;
  // Полоса живёт под safe-area: высота ровно 30, статус-бар остаётся читаемым.
  const barH = BAR_H;

  // --- Капля: shared values и стабильные JS-колбэки -------------------------
  const open = useSharedValue(0);
  const active = useSharedValue(-1);
  const startX = useSharedValue(0);
  const startY = useSharedValue(0);
  const spring = springConfig(motion.softSpring);

  // Колбэки жестов не должны пересоздаваться на каждый рендер: держим их в ref,
  // а worklet вызывает стабильные функции через runOnJS.
  const actionsRef = React.useRef({ onExpand, onToggleMute, onEnd });
  actionsRef.current = { onExpand, onToggleMute, onEnd };
  const dispatch = React.useCallback((index: number) => {
    if (index === 0) actionsRef.current.onToggleMute();
    else if (index === 1) actionsRef.current.onEnd();
  }, []);
  const expand = React.useCallback(() => actionsRef.current.onExpand(), []);
  const hapticsRef = React.useRef(haptics);
  hapticsRef.current = haptics;
  const tick = React.useCallback(() => hapticsRef.current.tap(), []);

  // Вибрация ровно при смене наведённой кнопки (не на каждый кадр движения).
  useAnimatedReaction(
    () => active.value,
    (cur, prev) => {
      if (cur !== prev && cur >= 0) runOnJS(tick)();
    },
  );

  const pan = Gesture.Pan()
    .activateAfterLongPress(HOLD_MS)
    .shouldCancelWhenOutside(false)
    .onStart((e) => {
      'worklet';
      // Координаты начала касания: onStart приходит уже после удержания, а translation
      // считается от касания — вычитаем уже накопленное смещение, чтобы не считать дважды.
      startX.value = e.x - e.translationX;
      startY.value = e.y - e.translationY;
      active.value = -1;
      open.value = reduced ? 1 : withSpring(1, spring);
    })
    .onUpdate((e) => {
      'worklet';
      const x = startX.value + e.translationX;
      const y = startY.value + e.translationY;
      const rowTop = barH + DROP_OFFSET + DROP_PAD;
      const cx = width / 2;
      const off = (DROP_BTN + DROP_GAP) / 2;
      let idx = -1;
      if (y >= rowTop - 12 && y <= rowTop + DROP_BTN + 12) {
        if (Math.abs(x - (cx - off)) <= DROP_BTN / 2 + 10) idx = 0;
        else if (Math.abs(x - (cx + off)) <= DROP_BTN / 2 + 10) idx = 1;
      }
      active.value = idx;
    })
    .onEnd(() => {
      'worklet';
      const idx = active.value;
      active.value = -1;
      open.value = withTiming(0, { duration: 120 });
      if (idx >= 0) runOnJS(dispatch)(idx);
    })
    .onFinalize(() => {
      'worklet';
      // Жест отменён системой (звонок, входящее уведомление) — капля просто убирается.
      if (open.value > 0) open.value = withTiming(0, { duration: 120 });
      active.value = -1;
    });

  const tap = Gesture.Tap()
    .maxDuration(HOLD_MS - 20)
    .onEnd((_e, success) => {
      'worklet';
      if (success) runOnJS(expand)();
    });

  const gesture = React.useMemo(() => Gesture.Race(pan, tap), [pan, tap]);

  const dropStyle = useAnimatedStyle(() => ({
    opacity: open.value,
    transform: [
      { translateY: interpolate(open.value, [0, 1], [-16, 0], Extrapolation.CLAMP) },
      { scale: interpolate(open.value, [0, 1], [0.9, 1], Extrapolation.CLAMP) },
    ],
  }));
  const btnMuteStyle = useAnimatedStyle(() => ({
    transform: [{ scale: active.value === 0 ? 1.1 : 1 }],
    opacity: active.value === 0 || active.value === -1 ? 1 : 0.72,
  }));
  const btnEndStyle = useAnimatedStyle(() => ({
    transform: [{ scale: active.value === 1 ? 1.1 : 1 }],
    opacity: active.value === 1 || active.value === -1 ? 1 : 0.72,
  }));

  const timer = connected ? fmtCallDuration(seconds) : 'Соединение…';
  const people = participants > 0 ? String(participants) : '';
  const a11y = `${label}. ${timer}. ${web ? 'Нажмите, чтобы открыть звонок' : 'Нажмите, чтобы открыть. Удерживайте для быстрых действий'}`;

  const strip = (
    <View
      accessibilityRole="button"
      accessibilityLabel={a11y}
      accessibilityActions={[
        { name: 'toggleMute', label: muted ? 'Включить микрофон' : 'Выключить микрофон' },
        { name: 'endCall', label: 'Завершить звонок' },
      ]}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === 'toggleMute') onToggleMute();
        else if (e.nativeEvent.actionName === 'endCall') onEnd();
      }}
      onAccessibilityTap={onExpand}
      style={[styles.bar, { backgroundColor: barBg, height: barH }]}
    >
      <View style={[styles.barRow, { paddingRight: web ? 72 : 30 }]} pointerEvents={web ? 'auto' : 'none'}>
        <Ionicons name="call" size={13} color="rgba(255,255,255,0.92)" />
        <Text style={styles.timer} numberOfLines={1}>
          {timer}
        </Text>
        {muted ? <Ionicons name="mic-off" size={12} color="rgba(255,255,255,0.85)" /> : null}
        <Text style={styles.label} numberOfLines={1}>
          {label}
        </Text>
        {people ? (
          <View style={styles.people}>
            <Ionicons name="people" size={13} color="rgba(255,255,255,0.92)" />
            <Text style={styles.peopleText}>{people}</Text>
          </View>
        ) : null}
      </View>
      {web ? (
        // Web: клик-эквивалент капли. Кнопки поверх полосы, тап мимо них открывает звонок.
        <View style={styles.webActions}>
          <Pressable
            onPress={(e) => {
              e.stopPropagation?.();
              onToggleMute();
            }}
            accessibilityRole="button"
            accessibilityLabel={muted ? 'Включить микрофон' : 'Выключить микрофон'}
            hitSlop={8}
            style={({ pressed }) => [styles.webBtn, { opacity: pressed ? 0.7 : 1 }]}
          >
            <Ionicons name={muted ? 'mic-off' : 'mic'} size={15} color="#FFFFFF" />
          </Pressable>
          <Pressable
            onPress={(e) => {
              e.stopPropagation?.();
              onEnd();
            }}
            accessibilityRole="button"
            accessibilityLabel="Завершить звонок"
            hitSlop={8}
            style={({ pressed }) => [styles.webBtn, styles.webEnd, { opacity: pressed ? 0.7 : 1 }]}
          >
            <Ionicons name="call" size={14} color="#FFFFFF" style={{ transform: [{ rotate: '135deg' }] }} />
          </Pressable>
        </View>
      ) : (
        <View style={styles.chevron} pointerEvents="none">
          <Ionicons name="chevron-up" size={14} color="rgba(255,255,255,0.85)" />
        </View>
      )}
    </View>
  );

  return (
    <View style={[styles.host, { top, zIndex: 9999, elevation: 9999 }]} pointerEvents="box-none">
      {web ? (
        <Pressable onPress={onExpand} accessibilityRole="button" accessibilityLabel={a11y}>
          {strip}
        </Pressable>
      ) : (
        <GestureDetector gesture={gesture}>{strip}</GestureDetector>
      )}
      {web ? null : (
        // Капля действий: рисуется под полосой, touches не перехватывает — наведение
        // считает сам жест по координатам пальца.
        <Reanimated.View
          pointerEvents="none"
          style={[
            styles.drop,
            {
              top: barH + DROP_OFFSET,
              left: Math.max(0, (width - DROP_W) / 2),
              backgroundColor: theme.surfaceElevated,
              borderColor: theme.line,
              padding: DROP_PAD,
            },
            dropStyle,
          ]}
        >
          <View style={[styles.dropTail, { backgroundColor: theme.surfaceElevated, borderColor: theme.line }]} />
          <View style={{ flexDirection: 'row', gap: DROP_GAP, alignItems: 'center' }}>
            <Reanimated.View style={btnMuteStyle}>
              <View style={[styles.dropBtn, { backgroundColor: muted ? theme.textPrimary : theme.dark ? 'rgba(255,255,255,0.14)' : 'rgba(16,24,40,0.08)' }]}>
                <Ionicons name={muted ? 'mic-off' : 'mic'} size={24} color={muted ? theme.surface : theme.textPrimary} />
              </View>
              <Text style={[styles.dropLabel, { color: theme.textSecondary }]}>{muted ? 'Включить' : 'Выключить'}</Text>
            </Reanimated.View>
            <Reanimated.View style={btnEndStyle}>
              <View style={[styles.dropBtn, { backgroundColor: theme.danger }]}>
                <Ionicons name="call" size={23} color="#FFFFFF" style={{ transform: [{ rotate: '135deg' }] }} />
              </View>
              <Text style={[styles.dropLabel, { color: theme.textSecondary }]}>Завершить</Text>
            </Reanimated.View>
          </View>
        </Reanimated.View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  host: { position: 'absolute', left: 0, right: 0 },
  bar: { width: '100%', justifyContent: 'center', paddingHorizontal: 14 },
  barRow: { height: BAR_H, flexDirection: 'row', alignItems: 'center', gap: 7 },
  timer: { color: '#FFFFFF', fontSize: 13, fontWeight: '800', fontVariant: ['tabular-nums'], letterSpacing: 0.2 },
  label: { flex: 1, minWidth: 0, color: 'rgba(255,255,255,0.82)', fontSize: 11.5, fontWeight: '600' },
  people: { flexDirection: 'row', alignItems: 'center', gap: 3, marginLeft: 2 },
  peopleText: { color: 'rgba(255,255,255,0.92)', fontSize: 12, fontWeight: '700', fontVariant: ['tabular-nums'] },
  chevron: { position: 'absolute', right: 14, top: 0, height: BAR_H, justifyContent: 'center' },
  webActions: { position: 'absolute', right: 10, top: 0, bottom: 0, flexDirection: 'row', alignItems: 'center', gap: 8 },
  webBtn: { width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.2)' },
  webEnd: { backgroundColor: 'rgba(0,0,0,0.28)' },
  drop: {
    position: 'absolute',
    width: DROP_W,
    borderRadius: 26,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000000',
    shadowOpacity: 0.3,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 12,
  },
  dropTail: {
    position: 'absolute',
    top: -6,
    left: (DROP_W - 14) / 2,
    width: 14,
    height: 14,
    borderRadius: 3,
    transform: [{ rotate: '45deg' }],
  },
  dropBtn: { width: DROP_BTN, height: DROP_BTN, borderRadius: DROP_BTN / 2, alignItems: 'center', justifyContent: 'center' },
  dropLabel: { marginTop: 5, fontSize: 10.5, fontWeight: '700', textAlign: 'center' },
});
