/**
 * Общие визуальные примитивы экранов звонка: размытый фон из аватарки,
 * стеклянные круглые кнопки с пружинным нажатием и форматирование таймера.
 * Только UI: никакой работы с аудио-пайплайном здесь нет.
 */
import React from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Reanimated, {
  Easing,
  Extrapolation,
  cancelAnimation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import type { AudioRoute } from './audioSession';
import { BlurView } from '../components/AppBlur';
import { Avatar } from '../components/Avatar';
import { PressableScale } from '../components/chat/PressableScale';
import type { AvatarInfo } from '../data/api';
import { useEffectiveReduceMotion } from '../theme/perf';
import type { Theme } from '../theme/theme';

/** 00:07 · 01:32 · 1:02:03 */
export function fmtCallDuration(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
    : `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

/** Полупрозрачная заливка «стекла» под тему. */
export function callGlassFill(theme: Theme, strong = false): string {
  if (theme.dark) return strong ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.12)';
  return strong ? 'rgba(16,24,40,0.14)' : 'rgba(16,24,40,0.07)';
}

/** Цвет иконки на стеклянной кнопке. */
export function callGlassIcon(theme: Theme, active = false): string {
  if (active) return theme.dark ? '#0B0B10' : '#FFFFFF';
  return theme.textPrimary;
}

/** Заливка активной (включённой) стеклянной кнопки. */
export function callGlassActiveFill(theme: Theme): string {
  return theme.dark ? 'rgba(255,255,255,0.92)' : 'rgba(16,24,40,0.88)';
}

/**
 * Фон звонка: огромная аватарка, размытая поверхностью и приглушённая
 * градиентной подложкой под текущую тему. Ничего не нажимает.
 */
export function CallBackdrop({
  name,
  avatar,
  theme,
  dim = 0.55,
}: {
  name: string;
  avatar?: AvatarInfo | null;
  theme: Theme;
  /** 0…1: насколько сильно приглушить размытую аватарку. */
  dim?: number;
}) {
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', transform: [{ scale: 1.55 }] }}>
        <Avatar name={name || 'Звонок'} avatar={avatar} size={380} />
      </View>
      <BlurView intensity={90} tint={theme.dark ? 'dark' : 'light'} style={StyleSheet.absoluteFill} />
      <View
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: theme.dark ? `rgba(4,4,10,${dim})` : `rgba(250,248,246,${Math.min(0.8, dim + 0.08)})` },
        ]}
      />
    </View>
  );
}

/**
 * Круглая кнопка управления звонком. Пружинное сжатие даёт PressableScale,
 * активное состояние инвертирует цвета, «опасная» (сброс) всегда красная.
 */
export function CallRoundButton({
  icon,
  label,
  onPress,
  theme,
  active = false,
  danger = false,
  success = false,
  disabled = false,
  size = 64,
  iconRotate,
  badge,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  onPress: () => void;
  theme: Theme;
  active?: boolean;
  danger?: boolean;
  success?: boolean;
  disabled?: boolean;
  size?: number;
  /** Поворот иконки, градусы (кнопка «положить трубку»). */
  iconRotate?: number;
  /** Небольшая точка/значок поверх кнопки (например, «идёт демонстрация»). */
  badge?: React.ReactNode;
}) {
  const bg = danger ? theme.danger : success ? theme.success : active ? callGlassActiveFill(theme) : callGlassFill(theme, true);
  const fg = danger || success ? '#FFFFFF' : callGlassIcon(theme, active);
  return (
    <PressableScale
      onPress={onPress}
      disabled={disabled}
      pressedScale={0.88}
      haptic={!disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, selected: active }}
      containerStyle={{ alignItems: 'center', opacity: disabled ? 0.45 : 1 }}
    >
      <View
        style={{
          width: size,
          height: size,
          borderRadius: size / 2,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: bg,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: danger || success ? 'rgba(255,255,255,0.25)' : theme.line,
        }}
      >
        <Ionicons name={icon} size={Math.round(size * 0.42)} color={fg} style={iconRotate ? { transform: [{ rotate: `${iconRotate}deg` }] } : undefined} />
        {badge}
      </View>
    </PressableScale>
  );
}

/**
 * Пульсирующее кольцо говорящего: круглый контур расширяется и тает.
 * Живёт на UI-потоке (Reanimated); при «уменьшить движение» просто не рисуется.
 */
export function SpeakingPulse({
  active,
  size,
  radius,
  color,
}: {
  active: boolean;
  /** Диаметр кольца. */
  size: number;
  /** Радиус скругления (по умолчанию круг). */
  radius?: number;
  color: string;
}) {
  const reduced = useEffectiveReduceMotion();
  const t = useSharedValue(0);
  React.useEffect(() => {
    if (active && !reduced) {
      t.value = 0;
      t.value = withRepeat(withTiming(1, { duration: 1300, easing: Easing.out(Easing.quad) }), -1, false);
    } else {
      cancelAnimation(t);
      t.value = 0;
    }
    return () => cancelAnimation(t);
  }, [active, reduced, t]);
  const style = useAnimatedStyle(() => ({
    opacity: interpolate(t.value, [0, 1], [0.55, 0], Extrapolation.CLAMP),
    transform: [{ scale: interpolate(t.value, [0, 1], [1, 1.22], Extrapolation.CLAMP) }],
  }));
  if (!active || reduced) return null;
  return (
    <Reanimated.View
      pointerEvents="none"
      style={[
        { position: 'absolute', top: 0, left: 0, width: size, height: size, borderRadius: radius ?? size / 2, borderWidth: 2.5, borderColor: color },
        style,
      ]}
    />
  );
}

/** Точка «в звонке» с мягкой пульсацией (статичная в reduced-motion режиме). */
export function CallLiveDot({ theme, size = 9 }: { theme: Theme; size?: number }) {
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: theme.success,
        shadowColor: theme.success,
        shadowOpacity: 0.7,
        shadowRadius: 6,
        shadowOffset: { width: 0, height: 0 },
      }}
    />
  );
}

/** Мелкая подпись под элементами звонка. */
export function CallCaption({ children, theme, tone }: { children: React.ReactNode; theme: Theme; tone?: string }) {
  return (
    <Text style={{ color: tone ?? theme.textSecondary, fontSize: 12.5, fontWeight: '600', textAlign: 'center' }} numberOfLines={2}>
      {children}
    </Text>
  );
}

const ROUTE_ICON: Record<AudioRoute['kind'], keyof typeof Ionicons.glyphMap> = {
  speaker: 'volume-high',
  earpiece: 'phone-portrait-outline',
  bluetooth: 'bluetooth',
  headset: 'headset',
  output: 'musical-notes-outline',
};

/** Выбор вывода звука звонка (динамик/разговорный/Bluetooth/гарнитура). */
export function AudioRouteSheet({
  visible,
  routes,
  current,
  theme,
  onPick,
  onClose,
}: {
  visible: boolean;
  routes: AudioRoute[];
  current: string;
  theme: Theme;
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end', padding: 14 }} onPress={onClose}>
        <Pressable
          onPress={() => undefined}
          style={{ alignSelf: 'center', width: '100%', maxWidth: 460, borderRadius: 26, overflow: 'hidden', backgroundColor: theme.surfaceElevated, borderWidth: 1, borderColor: theme.line }}
        >
          <Text style={{ color: theme.textPrimary, fontSize: 18, fontWeight: '800', padding: 18, paddingBottom: 8 }}>Звук звонка</Text>
          {!routes.length ? (
            <Text style={{ color: theme.textSecondary, fontSize: 13.5, paddingHorizontal: 18, paddingBottom: 14 }}>
              Нет доступных устройств вывода.
            </Text>
          ) : null}
          {routes.map((r) => {
            const sel = r.id === current;
            return (
              <Pressable
                key={r.id || 'default'}
                onPress={() => onPick(r.id)}
                accessibilityRole="button"
                accessibilityState={{ selected: sel }}
                style={({ pressed }) => ({
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 12,
                  paddingHorizontal: 18,
                  paddingVertical: 14,
                  backgroundColor: pressed ? theme.surfacePressed : sel ? theme.accentSoft : 'transparent',
                })}
              >
                <Ionicons name={ROUTE_ICON[r.kind]} size={20} color={sel ? theme.accent : theme.textSecondary} />
                <Text style={{ flex: 1, color: sel ? theme.accent : theme.textPrimary, fontSize: 15.5, fontWeight: sel ? '800' : '600' }} numberOfLines={1}>
                  {r.label}
                </Text>
                {sel ? <Ionicons name="checkmark" size={19} color={theme.accent} /> : null}
              </Pressable>
            );
          })}
          <Pressable onPress={onClose} accessibilityRole="button" style={{ alignItems: 'center', paddingVertical: 15 }}>
            <Text style={{ color: theme.textSecondary, fontWeight: '700', fontSize: 14 }}>Закрыть</Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
