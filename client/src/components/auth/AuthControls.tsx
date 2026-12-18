/**
 * Мелкие примитивы auth-дизайн-системы: появление блока (stagger), ссылка,
 * сегментированный переключатель, точки шагов, чекбокс и inline-уведомление.
 *
 * Все анимации короткие и на UI-потоке; при reduced-motion/«Скорости» элементы
 * показываются сразу в конечном состоянии.
 */
import React from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Reanimated, {
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useTheme } from '../../theme/useTheme';
import { useEffectiveReduceMotion } from '../../theme/perf';
import { useHaptics } from '../useHaptics';
import { authMotion, authSpring } from './authMotion';
import { useAuthStatic } from './authContext';

/* ------------------------------------------------------------------ reveal -- */

/** Stagger-вход блока: лёгкий подъём + фейд с задержкой index * staggerStepMs. */
export function AuthReveal({
  index = 0,
  children,
  style,
}: {
  index?: number;
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const reducedMotion = useEffectiveReduceMotion();
  const staticFrame = useAuthStatic();
  const reduced = reducedMotion || staticFrame;
  const p = useSharedValue(reduced ? 1 : 0);

  React.useEffect(() => {
    if (reduced) {
      p.value = 1;
      return;
    }
    p.value = withDelay(
      index * authMotion.staggerStepMs,
      withSpring(1, authSpring(authMotion.springs.field)),
    );
  }, [index, p, reduced]);

  const anim = useAnimatedStyle(() => ({
    opacity: p.value,
    transform: [{ translateY: (1 - p.value) * 10 }],
  }));

  return <Reanimated.View style={[style, anim]}>{children}</Reanimated.View>;
}

/* -------------------------------------------------------------------- link -- */

export function AuthLink({
  text,
  onPress,
  centered = false,
  muted = false,
  disabled = false,
  icon,
  style,
  accessibilityLabel,
}: {
  text: string;
  onPress: () => void;
  centered?: boolean;
  muted?: boolean;
  disabled?: boolean;
  icon?: React.ComponentProps<typeof Ionicons>['name'];
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}) {
  const theme = useTheme();
  const haptics = useHaptics();
  const color = disabled ? theme.textDisabled : muted ? theme.textSecondary : theme.accent;
  return (
    <Pressable
      onPress={() => {
        if (disabled) return;
        haptics.tap();
        onPress();
      }}
      disabled={disabled}
      // Текст ссылки 13.5px: расширяем зону касания до ~44px без сдвига макета.
      hitSlop={12}
      accessibilityRole="link"
      accessibilityLabel={accessibilityLabel ?? text}
      accessibilityState={{ disabled }}
      style={({ pressed }) => [
        styles.link,
        { justifyContent: centered ? 'center' : 'flex-start', opacity: pressed ? 0.55 : 1 },
        style,
      ]}
    >
      {icon ? <Ionicons name={icon} size={14} color={color} /> : null}
      <Text style={{ color, fontSize: 13.5, fontWeight: '600' }}>{text}</Text>
    </Pressable>
  );
}

/* --------------------------------------------------------------- segmented -- */

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
}

/** Переключатель режимов с пружинной «пилюлей» под активной вкладкой. */
export function AuthSegmented<T extends string>({
  options,
  value,
  onChange,
}: {
  options: readonly SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
}) {
  const theme = useTheme();
  const reduced = useEffectiveReduceMotion();
  const [width, setWidth] = React.useState(0);
  const index = Math.max(0, options.findIndex((o) => o.value === value));
  const segWidth = width > 6 ? (width - 6) / options.length : 0;
  const x = useSharedValue(0);

  React.useEffect(() => {
    const target = index * segWidth;
    x.value = reduced ? target : withSpring(target, authSpring(authMotion.springs.step));
  }, [index, reduced, segWidth, x]);

  const pill = useAnimatedStyle(() => ({
    width: segWidth,
    transform: [{ translateX: x.value }],
  }));

  return (
    <View
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      accessibilityRole="tablist"
      style={[styles.segmented, { backgroundColor: theme.surfacePressed }]}
    >
      <Reanimated.View
        pointerEvents="none"
        style={[
          styles.segmentPill,
          {
            backgroundColor: theme.surfaceElevated,
            borderColor: theme.dark ? 'rgba(255,255,255,0.06)' : 'rgba(16,24,40,0.05)',
            borderWidth: 1,
          },
          theme.dark ? null : theme.shadow,
          pill,
        ]}
      />
      {options.map((option) => {
        const active = option.value === value;
        return (
          <Pressable
            key={option.value}
            onPress={() => onChange(option.value)}
            accessibilityRole="tab"
            accessibilityLabel={option.label}
            accessibilityState={{ selected: active }}
            style={styles.segmentItem}
          >
            <Text
              style={{
                color: active ? theme.textPrimary : theme.textSecondary,
                fontSize: 13,
                fontWeight: '700',
              }}
            >
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/* -------------------------------------------------------------- step dots -- */

function StepDot({ state }: { state: 'done' | 'active' | 'todo' }) {
  const theme = useTheme();
  const reduced = useEffectiveReduceMotion();
  const active = state === 'active';
  const p = useSharedValue(active ? 1 : 0);

  React.useEffect(() => {
    p.value = reduced ? (active ? 1 : 0) : withSpring(active ? 1 : 0, authSpring(authMotion.springs.step));
  }, [active, p, reduced]);

  const width = useAnimatedStyle(() => ({ width: 8 + 18 * p.value }));

  return (
    <Reanimated.View
      style={[
        styles.dot,
        { backgroundColor: theme.surfacePressed },
        width,
      ]}
    >
      <View
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: theme.accent, opacity: state === 'todo' ? 0 : 1 },
        ]}
      />
    </Reanimated.View>
  );
}

/** Точки прогресса многошагового восстановления пароля. */
export function AuthStepDots({
  count,
  active,
  accessibilityLabel,
}: {
  count: number;
  active: number;
  accessibilityLabel?: string;
}) {
  return (
    <View
      style={styles.dots}
      accessibilityRole="progressbar"
      accessibilityLabel={accessibilityLabel ?? `Шаг ${Math.min(active + 1, count)} из ${count}`}
    >
      {Array.from({ length: count }, (_, i) => (
        <StepDot key={i} state={i < active ? 'done' : i === active ? 'active' : 'todo'} />
      ))}
    </View>
  );
}

/* ---------------------------------------------------------------- checkbox -- */

export function AuthCheckbox({
  checked,
  onToggle,
  label,
  accessibilityLabel,
  style,
}: {
  checked: boolean;
  onToggle: () => void;
  label: React.ReactNode;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const theme = useTheme();
  const haptics = useHaptics();
  const reduced = useEffectiveReduceMotion();
  const p = useSharedValue(checked ? 1 : 0);

  React.useEffect(() => {
    p.value = reduced ? (checked ? 1 : 0) : withSpring(checked ? 1 : 0, authSpring(authMotion.springs.press));
  }, [checked, p, reduced]);

  const fill = useAnimatedStyle(() => ({ opacity: p.value }));
  const check = useAnimatedStyle(() => ({
    opacity: p.value,
    transform: [{ scale: 0.4 + 0.6 * p.value }],
  }));

  return (
    <Pressable
      onPress={() => {
        haptics.tap();
        onToggle();
      }}
      accessibilityRole="checkbox"
      accessibilityLabel={accessibilityLabel ?? (typeof label === 'string' ? label : undefined)}
      accessibilityState={{ checked }}
      hitSlop={10}
      style={[styles.checkboxRow, style]}
    >
      <View
        style={{
          width: 22,
          height: 22,
          borderRadius: 7,
          borderWidth: 1.5,
          borderColor: checked ? theme.accent : theme.dark ? theme.line : 'rgba(16,24,40,0.18)',
          alignItems: 'center',
          justifyContent: 'center',
          marginTop: 1,
        }}
      >
        <Reanimated.View
          style={[
            StyleSheet.absoluteFill,
            { backgroundColor: theme.accent, borderRadius: 5.5 },
            fill,
          ]}
        />
        <Reanimated.View style={check}>
          <Ionicons name="checkmark" size={15} color={theme.onAccent} />
        </Reanimated.View>
      </View>
      {typeof label === 'string' ? (
        <Text style={{ color: theme.textSecondary, fontSize: 12.5, lineHeight: 18, flex: 1 }}>{label}</Text>
      ) : (
        <View style={{ flex: 1 }}>{label}</View>
      )}
    </Pressable>
  );
}

/* ------------------------------------------------------------------- note -- */

export type AuthNoteTone = 'error' | 'success' | 'info' | 'warning';

function notePalette(theme: ReturnType<typeof useTheme>, tone: AuthNoteTone) {
  switch (tone) {
    case 'error':
      return { fg: theme.danger, bg: theme.dangerSoft, icon: 'alert-circle' as const };
    case 'success':
      return { fg: theme.success, bg: theme.successSoft, icon: 'checkmark-circle' as const };
    case 'warning':
      return { fg: theme.warning, bg: theme.warningSoft, icon: 'warning' as const };
    default:
      return { fg: theme.accent, bg: theme.accentSoft, icon: 'information-circle' as const };
  }
}

/** Inline-уведомление формы: ошибка, успех, подсказка. Анимируется при смене текста. */
export function AuthNote({
  tone = 'info',
  message,
  style,
}: {
  tone?: AuthNoteTone;
  message: string;
  style?: StyleProp<ViewStyle>;
}) {
  const theme = useTheme();
  const reducedMotion = useEffectiveReduceMotion();
  const staticFrame = useAuthStatic();
  const reduced = reducedMotion || staticFrame;
  const palette = notePalette(theme, tone);
  const p = useSharedValue(reduced ? 1 : 0);

  React.useEffect(() => {
    if (reduced) {
      p.value = 1;
      return;
    }
    p.value = 0;
    p.value = withTiming(1, { duration: 200 });
  }, [message, p, reduced]);

  const anim = useAnimatedStyle(() => ({
    opacity: p.value,
    transform: [{ translateY: (1 - p.value) * 6 }],
  }));

  return (
    <Reanimated.View
      accessibilityLiveRegion={tone === 'error' ? 'assertive' : 'polite'}
      accessibilityRole={tone === 'error' ? 'alert' : 'text'}
      style={[
        styles.note,
        { backgroundColor: palette.bg, borderLeftColor: palette.fg },
        anim,
        style,
      ]}
    >
      {/* Иконка дублирует тон сообщения для зрения: из дерева доступности убираем. */}
      <View accessible={false} importantForAccessibility="no">
        <Ionicons name={palette.icon} size={16} color={palette.fg} />
      </View>
      <Text style={{ color: palette.fg, fontSize: 12.5, lineHeight: 18, flex: 1 }}>{message}</Text>
    </Reanimated.View>
  );
}

const styles = StyleSheet.create({
  link: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  segmented: { flexDirection: 'row', borderRadius: 14, padding: 3 },
  segmentPill: { position: 'absolute', top: 3, bottom: 3, left: 3, borderRadius: 11 },
  segmentItem: { flex: 1, alignItems: 'center', paddingVertical: 9 },
  dots: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 10 },
  dot: { height: 8, borderRadius: 999, overflow: 'hidden' },
  checkboxRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 9 },
  note: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    paddingVertical: 10,
    paddingHorizontal: 11,
    borderRadius: 12,
    borderLeftWidth: 3,
    marginTop: 10,
  },
});

/** Общие текстовые стили auth-форм (заголовки/подзаголовки/описания шагов). */
export const authText = StyleSheet.create({
  title: { fontSize: 22, fontWeight: '800', letterSpacing: 0.1 },
  subtitle: { fontSize: 12.5, lineHeight: 18, marginTop: 4 },
  step: { fontSize: 13, lineHeight: 19 },
  tiny: { fontSize: 10.5, fontWeight: '700', letterSpacing: 0.4 },
});

export type AuthTextStyle = TextStyle;
