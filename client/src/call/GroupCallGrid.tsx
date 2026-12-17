/**
 * Адаптивная сетка участников группового звонка:
 * 1 участник — крупная плитка, 2–4 — две колонки, 5+ — три колонки,
 * при активном говорящем в звонке на 3+ человека он выносится в «спотлайт»
 * сверху, остальные уезжают в горизонтальную ленту. Плитка показывает настоящее
 * фото участника (avatar по identity, иначе инициалы), имя, значок выключенного
 * микрофона и пульсирующее кольцо, когда участник говорит. Видео-плитка рисуется,
 * только если вызывающий передал готовый элемент в `video`.
 */
import React from 'react';
import { Pressable, ScrollView, Text, useWindowDimensions, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Avatar } from '../components/Avatar';
import type { AvatarInfo } from '../data/api';
import type { Theme } from '../theme/theme';
import type { CallParticipantView } from './room';
import { SpeakingPulse } from './CallVisuals';

/** Участник звонка + необязательный готовый видеоэлемент (будущий видеотрек). */
export type CallParticipantTile = CallParticipantView & { video?: React.ReactNode };

function Tile({
  p,
  theme,
  width,
  height,
  compact = false,
  avatar,
  onPress,
}: {
  p: CallParticipantTile;
  theme: Theme;
  width?: number;
  height?: number;
  compact?: boolean;
  /** Аватарка участника по identity; нет/ошибка загрузки — инициалы. */
  avatar?: AvatarInfo | null;
  onPress?: () => void;
}) {
  const speaking = p.speaking && !p.muted && !p.modMuted;
  const avatarSize = compact ? 42 : Math.max(56, Math.min(104, Math.round((width ?? 160) * 0.42)));
  const name = p.local ? 'Вы' : p.name;
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress || p.local}
      accessibilityRole={onPress && !p.local ? 'button' : undefined}
      accessibilityLabel={p.local ? 'Вы в звонке' : `Участник ${p.name}`}
      style={{
        width,
        height,
        borderRadius: compact ? 18 : 26,
        padding: compact ? 8 : 12,
        alignItems: 'center',
        justifyContent: 'center',
        gap: compact ? 4 : 8,
        backgroundColor: theme.surfaceElevated,
        borderWidth: speaking ? 2.5 : StyleSheetHairline,
        borderColor: speaking ? theme.accent : theme.line,
        overflow: 'hidden',
      }}
    >
      <View
        style={{
          borderRadius: 999,
          padding: 3,
          borderWidth: speaking ? 2.5 : 0,
          borderColor: theme.accent,
        }}
      >
        {/* Пульс вокруг аватарки: участник говорит (isSpeaking из LiveKit). */}
        <SpeakingPulse active={speaking} size={avatarSize + 6} radius={(avatarSize + 6) / 2} color={theme.accent} />
        {p.video ?? <Avatar name={p.name} avatar={avatar} size={avatarSize} />}
        {p.muted || p.modMuted ? (
          <View
            style={{
              position: 'absolute',
              right: -2,
              bottom: -2,
              width: compact ? 20 : 26,
              height: compact ? 20 : 26,
              borderRadius: 999,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: theme.surface,
              borderWidth: 1,
              borderColor: theme.line,
            }}
          >
            <Ionicons name="mic-off" size={compact ? 11 : 14} color={p.modMuted ? theme.danger : theme.textSecondary} />
          </View>
        ) : null}
      </View>
      <Text
        numberOfLines={1}
        style={{ color: speaking ? theme.accent : theme.textPrimary, fontSize: compact ? 11 : 14, fontWeight: '700', maxWidth: '100%' }}
      >
        {name}
      </Text>
      {!compact && p.local && speaking ? (
        <Text style={{ color: theme.accent, fontSize: 10.5, fontWeight: '800' }}>Вы говорите</Text>
      ) : !compact && !p.local && p.volume !== 1 ? (
        <Text style={{ color: theme.textSecondary, fontSize: 10.5, fontWeight: '700' }}>{Math.round(p.volume * 100)}%</Text>
      ) : null}
    </Pressable>
  );
}

const StyleSheetHairline = 1;

export function GroupCallGrid({
  participants,
  theme,
  avatars,
  onParticipantPress,
}: {
  participants: CallParticipantTile[];
  theme: Theme;
  /** Аватарки участников по identity (userId). */
  avatars?: Record<string, AvatarInfo | null>;
  onParticipantPress?: (id: string) => void;
}) {
  const { width: winWidth } = useWindowDimensions();
  const n = participants.length;
  const contentWidth = Math.min(winWidth, 720) - 32;
  const speaker = n >= 3 ? participants.find((p) => p.speaking && !p.muted && !p.modMuted && !p.local) ?? participants.find((p) => p.speaking && !p.muted && !p.modMuted) : undefined;
  const press = (p: CallParticipantTile) => (onParticipantPress && !p.local ? () => onParticipantPress(p.id) : undefined);

  if (n === 0) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, padding: 24 }}>
        <Ionicons name="people-outline" size={44} color={theme.textSecondary} />
        <Text style={{ color: theme.textSecondary, fontSize: 14, textAlign: 'center' }}>Ожидаем участников…</Text>
      </View>
    );
  }

  if (speaker) {
    const others = participants.filter((p) => p.id !== speaker.id);
    const mainHeight = Math.max(190, Math.min(340, Math.round(contentWidth * 0.56)));
    return (
      <View style={{ flex: 1, width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: 16, gap: 10 }}>
        <Tile p={speaker} theme={theme} width={contentWidth} height={mainHeight} avatar={avatars?.[speaker.id]} onPress={press(speaker)} />
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10, paddingBottom: 2 }}>
          {others.map((p) => (
            <Tile key={p.id} p={p} theme={theme} width={92} height={112} compact avatar={avatars?.[p.id]} onPress={press(p)} />
          ))}
        </ScrollView>
      </View>
    );
  }

  const cols = n === 1 ? 1 : n <= 4 ? 2 : 3;
  const gap = 10;
  const tileWidth = Math.min(n === 1 ? 260 : 220, (contentWidth - gap * (cols - 1)) / cols);
  const tileHeight = n === 1 ? Math.min(tileWidth, 280) : Math.round(tileWidth * 1.08);
  return (
    <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', paddingVertical: 8 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap }}>
        {participants.map((p) => (
          <Tile key={p.id} p={p} theme={theme} width={tileWidth} height={tileHeight} avatar={avatars?.[p.id]} onPress={press(p)} />
        ))}
      </View>
    </ScrollView>
  );
}
