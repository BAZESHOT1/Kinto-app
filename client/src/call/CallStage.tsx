/**
 * Полноэкранная сцена звонка. Личный звонок повторяет спокойный iOS-экран:
 * размытая аватарка на фоне, крупное имя, таймер/статус и минимальные
 * стеклянные кнопки. Групповой звонок показывает адаптивную сетку участников,
 * состояние «вы говорите» и область демонстрации экрана.
 *
 * Сцена чисто презентационная: состояние, аудио и Lifecycle звонка остаются
 * в CallHost/room.ts.
 */
import React from 'react';
import { Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { EdgeInsets } from 'react-native-safe-area-context';
import type { AvatarInfo } from '../data/api';
import type { Theme } from '../theme/theme';
import { Avatar } from '../components/Avatar';
import type { CallParticipantView } from './room';
import { GroupCallGrid } from './GroupCallGrid';
import { CallBackdrop, CallCaption, CallRoundButton } from './CallVisuals';

export type ScreenShareState = {
  /** Есть ли техническая возможность: web + API комнаты. */
  supported: boolean;
  active: boolean;
  /** Почему недоступно/что произошло — показываем честно после попытки. */
  reason?: string;
  /** Кто показывает экран (если это не я). */
  viewerName?: string;
  /** Готовый элемент с видеотреком удалённого экрана (если API комнаты его отдал). */
  viewer?: React.ReactNode;
};

export function CallStage({
  theme,
  insets,
  title,
  avatar,
  status,
  participants,
  muted,
  speaker,
  supportsSpeaker,
  supportsRoute,
  isDirect,
  connected,
  screenShare,
  onMinimize,
  onOpenAudio,
  onToggleMute,
  onToggleSpeaker,
  onOpenRoute,
  onEnd,
  onSelectParticipant,
  onToggleScreenShare,
}: {
  theme: Theme;
  insets: EdgeInsets;
  title: string;
  avatar?: AvatarInfo | null;
  status: string;
  participants: CallParticipantView[];
  muted: boolean;
  speaker: boolean;
  supportsSpeaker: boolean;
  /** Доступен выбор маршрута вывода (динамик/Bluetooth/гарнитура). */
  supportsRoute: boolean;
  isDirect: boolean;
  connected: boolean;
  screenShare: ScreenShareState;
  onMinimize: () => void;
  onOpenAudio: () => void;
  onToggleMute: () => void;
  onToggleSpeaker: () => void;
  onOpenRoute: () => void;
  onEnd: () => void;
  onSelectParticipant: (id: string) => void;
  onToggleScreenShare: () => void;
}) {
  const pad = { paddingTop: insets.top + 10, paddingBottom: insets.bottom + 14, paddingHorizontal: 20 };
  const remoteSpeaking = participants.some((p) => p.speaking && !p.local);
  const localSpeaking = participants.some((p) => p.speaking && p.local);

  return (
    <View style={{ flex: 1 }}>
      <CallBackdrop name={title} avatar={avatar} theme={theme} dim={isDirect ? 0.52 : 0.68} />
      <View style={[{ flex: 1 }, pad]}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <CallRoundButton icon="chevron-down" label="Свернуть звонок" onPress={onMinimize} theme={theme} size={42} />
          <CallRoundButton icon="options-outline" label="Звук звонка" onPress={onOpenAudio} theme={theme} size={42} />
        </View>

        {isDirect ? (
          <>
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 }}>
              {screenShare.active ? (
                // Личный звонок: демонстрация экрана заменяет область видео/аватара.
                <View
                  style={{
                    width: '100%',
                    maxWidth: 720,
                    flex: 1,
                    borderRadius: 24,
                    overflow: 'hidden',
                    borderWidth: 1,
                    borderColor: theme.accent,
                    backgroundColor: '#07070C',
                  }}
                >
                  {screenShare.viewer ?? (
                    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                      <Ionicons name="desktop-outline" size={30} color="rgba(255,255,255,0.55)" />
                      <Text style={{ color: 'rgba(255,255,255,0.6)', fontSize: 11.5 }}>
                        {screenShare.viewerName ? `${screenShare.viewerName} показывает экран` : 'Область демонстрации'}
                      </Text>
                    </View>
                  )}
                </View>
              ) : (
                <View
                  style={{
                    borderRadius: 999,
                    padding: 5,
                    borderWidth: remoteSpeaking ? 3 : 0,
                    borderColor: theme.accent,
                    shadowColor: theme.accent,
                    shadowOpacity: remoteSpeaking ? 0.45 : 0,
                    shadowRadius: 18,
                    shadowOffset: { width: 0, height: 0 },
                  }}
                >
                  <Avatar name={title} avatar={avatar} size={150} />
                </View>
              )}
              <Text numberOfLines={2} style={{ color: theme.textPrimary, fontSize: 30, fontWeight: '800', textAlign: 'center', letterSpacing: -0.4 }}>
                {title}
              </Text>
              <Text style={{ color: connected ? theme.textSecondary : theme.warning, fontSize: 17, fontWeight: '700', fontVariant: ['tabular-nums'] }}>
                {status}
              </Text>
              <Text style={{ color: theme.textSecondary, fontSize: 12.5, opacity: 0.8 }}>
                {screenShare.active ? (screenShare.viewerName ? `${screenShare.viewerName} показывает экран` : 'Вы показываете экран') : 'Аудиозвонок · защищён'}
              </Text>
            </View>
            <View style={{ gap: 18 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 26 }}>
                <CallRoundButton
                  icon={muted ? 'mic-off' : 'mic'}
                  label={muted ? 'Включить микрофон' : 'Выключить микрофон'}
                  onPress={onToggleMute}
                  theme={theme}
                  active={muted}
                />
                {supportsRoute ? (
                  <CallRoundButton icon="volume-high" label="Выбрать вывод звука" onPress={onOpenRoute} theme={theme} />
                ) : supportsSpeaker ? (
                  <CallRoundButton
                    icon={speaker ? 'volume-high' : 'phone-portrait-outline'}
                    label={speaker ? 'Выключить громкую связь' : 'Включить громкую связь'}
                    onPress={onToggleSpeaker}
                    theme={theme}
                    active={speaker}
                  />
                ) : null}
              </View>
              <View style={{ alignItems: 'center' }}>
                <CallRoundButton icon="call" iconRotate={135} label="Завершить звонок" onPress={onEnd} theme={theme} danger size={72} />
              </View>
            </View>
          </>
        ) : (
          <>
            <View style={{ alignItems: 'center', gap: 3, paddingTop: 8, paddingBottom: 10 }}>
              <Text numberOfLines={1} style={{ color: theme.textPrimary, fontSize: 22, fontWeight: '800' }}>
                {title}
              </Text>
              <Text style={{ color: connected ? theme.textSecondary : theme.warning, fontSize: 14, fontWeight: '600', fontVariant: ['tabular-nums'] }}>
                {status} · {participants.length} {participants.length === 1 ? 'участник' : 'участн.'}
              </Text>
              {localSpeaking ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 }}>
                  <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: theme.accent }} />
                  <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '800' }}>Вы говорите</Text>
                </View>
              ) : null}
            </View>

            <View style={{ flex: 1 }}>
              <GroupCallGrid participants={participants} theme={theme} onParticipantPress={onSelectParticipant} />
            </View>

            {screenShare.active ? (
              <View
                style={{
                  borderRadius: 18,
                  borderWidth: 1,
                  borderColor: theme.accent,
                  backgroundColor: theme.dark ? 'rgba(10,10,16,0.8)' : 'rgba(255,255,255,0.9)',
                  padding: 10,
                  gap: 8,
                  marginBottom: 10,
                }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Ionicons name="desktop" size={17} color={theme.accent} />
                  <Text style={{ flex: 1, color: theme.textPrimary, fontSize: 13.5, fontWeight: '800' }} numberOfLines={1}>
                    {screenShare.viewerName ? `${screenShare.viewerName} показывает экран` : 'Вы показываете экран'}
                  </Text>
                  {screenShare.viewerName ? null : (
                    <CallRoundButton icon="stop-circle" label="Остановить демонстрацию" onPress={onToggleScreenShare} theme={theme} size={34} />
                  )}
                </View>
                <View
                  style={{
                    height: 132,
                    borderRadius: 12,
                    backgroundColor: theme.dark ? '#07070C' : '#0B0B10',
                    alignItems: 'center',
                    justifyContent: 'center',
                    overflow: 'hidden',
                  }}
                >
                  {screenShare.viewer ?? (
                    <View style={{ alignItems: 'center', gap: 6 }}>
                      <Ionicons name="desktop-outline" size={30} color="rgba(255,255,255,0.55)" />
                      <Text style={{ color: 'rgba(255,255,255,0.6)', fontSize: 11.5 }}>Область демонстрации</Text>
                    </View>
                  )}
                </View>
              </View>
            ) : screenShare.reason ? (
              <View style={{ marginBottom: 8 }}>
                <CallCaption theme={theme} tone={theme.warning}>
                  {screenShare.reason}
                </CallCaption>
              </View>
            ) : null}

            <View style={{ flexDirection: 'row', justifyContent: 'space-evenly', alignItems: 'center', paddingTop: 8 }}>
              <CallRoundButton
                icon={muted ? 'mic-off' : 'mic'}
                label={muted ? 'Включить микрофон' : 'Выключить микрофон'}
                onPress={onToggleMute}
                theme={theme}
                active={muted}
                size={56}
              />
              {supportsRoute ? (
                <CallRoundButton icon="volume-high" label="Выбрать вывод звука" onPress={onOpenRoute} theme={theme} size={56} />
              ) : supportsSpeaker ? (
                <CallRoundButton
                  icon={speaker ? 'volume-high' : 'phone-portrait-outline'}
                  label={speaker ? 'Выключить громкую связь' : 'Включить громкую связь'}
                  onPress={onToggleSpeaker}
                  theme={theme}
                  active={speaker}
                  size={56}
                />
              ) : null}
              <CallRoundButton
                icon={screenShare.active ? 'stop-circle' : 'desktop-outline'}
                label="Демонстрация экрана"
                onPress={onToggleScreenShare}
                theme={theme}
                active={screenShare.active}
                size={56}
              />
              <CallRoundButton icon="call" iconRotate={135} label="Выйти из звонка" onPress={onEnd} theme={theme} danger size={62} />
            </View>
          </>
        )}
      </View>
    </View>
  );
}
