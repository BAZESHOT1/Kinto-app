/**
 * Мини-плашка звонка поверх приложения: таймер, микрофон и громкая связь,
 * нажатие возвращает на экран звонка. Живёт в CallHost (корневой layout),
 * поэтому сохраняется при переходах между экранами. Позиция фиксированная
 * сверху под safe-area: перетаскивание сознательно не делаем.
 */
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Glass } from '../components/Glass';
import { PressableScale } from '../components/chat/PressableScale';
import type { Theme } from '../theme/theme';
import { CallLiveDot, fmtCallDuration } from './CallVisuals';

export function CallPill({
  theme,
  top,
  label,
  seconds,
  connected,
  muted,
  speaker,
  showSpeaker,
  routeSupported = false,
  onExpand,
  onToggleMute,
  onToggleSpeaker,
  onOpenRoute,
}: {
  theme: Theme;
  /** Отступ safe-area сверху. */
  top: number;
  label: string;
  seconds: number;
  connected: boolean;
  muted: boolean;
  speaker: boolean;
  showSpeaker: boolean;
  /** Доступен выбор маршрута вывода: тогда в плашке есть кнопка «звук». */
  routeSupported?: boolean;
  onExpand: () => void;
  onToggleMute: () => void;
  onToggleSpeaker: () => void;
  onOpenRoute?: () => void;
}) {
  const iconBtn = (icon: keyof typeof Ionicons.glyphMap, accessibilityLabel: string, onPress: () => void, active = false) => (
    <Pressable
      onPress={(e) => {
        e.stopPropagation?.();
        onPress();
      }}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      hitSlop={8}
      style={{
        width: 34,
        height: 34,
        borderRadius: 17,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: active ? (theme.dark ? 'rgba(255,255,255,0.92)' : 'rgba(16,24,40,0.88)') : 'rgba(127,127,127,0.18)',
      }}
    >
      <Ionicons name={icon} size={17} color={active ? (theme.dark ? '#0B0B10' : '#FFFFFF') : theme.textPrimary} />
    </Pressable>
  );

  return (
    <PressableScale
      onPress={onExpand}
      pressedScale={0.98}
      containerStyle={{
        position: 'absolute',
        top: top + 6,
        left: 10,
        right: 10,
        zIndex: 9999,
        elevation: 9999,
        alignItems: 'center',
      }}
    >
      <Glass
        radius={24}
        priority="high"
        fill={theme.dark ? 'rgba(10,10,16,0.72)' : 'rgba(255,255,255,0.82)'}
        style={{ width: '100%', maxWidth: 560, flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 12, paddingVertical: 8 }}
      >
        <CallLiveDot theme={theme} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '800' }}>
            {label}
          </Text>
          <Text numberOfLines={1} style={{ color: connected ? theme.success : theme.warning, fontSize: 11.5, fontWeight: '700', marginTop: 1 }}>
            {connected ? fmtCallDuration(seconds) : 'Соединение…'}
          </Text>
        </View>
        {iconBtn(muted ? 'mic-off' : 'mic', muted ? 'Включить микрофон' : 'Выключить микрофон', onToggleMute, muted)}
        {showSpeaker
          ? iconBtn(speaker ? 'volume-high' : 'phone-portrait-outline', speaker ? 'Выключить громкую связь' : 'Включить громкую связь', onToggleSpeaker, speaker)
          : routeSupported && onOpenRoute
            ? iconBtn('volume-high', 'Выбрать вывод звука', onOpenRoute)
            : null}
        <Ionicons name="chevron-up" size={17} color={theme.textSecondary} />
      </Glass>
    </PressableScale>
  );
}
