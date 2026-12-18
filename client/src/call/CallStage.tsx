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
import { BackHandler, Platform, Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { EdgeInsets } from 'react-native-safe-area-context';
import type { AvatarInfo } from '../data/api';
import type { Theme } from '../theme/theme';
import { Avatar } from '../components/Avatar';
import type { CallParticipantView, CallVideoTrackInfo } from './room';
import { GroupCallGrid } from './GroupCallGrid';
import { CallBackdrop, CallCaption, CallRoundButton, SpeakingPulse } from './CallVisuals';
import { CallVideoView } from './CallVideoView';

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

/** Камера в личном звонке: доступность, намерение пользователя и живые видеотреки. */
export type CameraState = {
  /** Есть ли техническая возможность: личный интернет-звонок. */
  supported: boolean;
  /** Пользователь включил камеру (трек включается сразу или после ответа собеседника). */
  wanted: boolean;
  /** Идёт захват/публикация или ждём ответа собеседника. */
  busy: boolean;
  /** Своё превью (маленькое окно поверх сцены). */
  local: CallVideoTrackInfo | null;
  /** Видео собеседника (занимает сцену вместо аватарки). */
  remote: CallVideoTrackInfo | null;
};

export function CallStage({
  theme,
  insets,
  title,
  avatar,
  avatars,
  status,
  participants,
  muted,
  speaker,
  supportsSpeaker,
  supportsRoute,
  isDirect,
  connected,
  screenShare,
  camera,
  linkNote,
  onMinimize,
  onOpenAudio,
  onToggleMute,
  onToggleSpeaker,
  onOpenRoute,
  onEnd,
  onSelectParticipant,
  onToggleScreenShare,
  onToggleCamera,
  onSwitchCamera,
}: {
  theme: Theme;
  insets: EdgeInsets;
  title: string;
  avatar?: AvatarInfo | null;
  /** Аватарки участников по identity (userId): в сетке и в личном звонке. */
  avatars?: Record<string, AvatarInfo | null>;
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
  camera: CameraState;
  /** Честная строка о сети/запасном канале: «kMesh · ESP-NOW», «Интернет пропал…». */
  linkNote?: string;
  onMinimize: () => void;
  onOpenAudio: () => void;
  onToggleMute: () => void;
  onToggleSpeaker: () => void;
  onOpenRoute: () => void;
  onEnd: () => void;
  onSelectParticipant: (id: string) => void;
  onToggleScreenShare: () => void;
  onToggleCamera: () => void;
  onSwitchCamera: () => void;
}) {
  const pad = { paddingTop: insets.top + 10, paddingBottom: insets.bottom + 14, paddingHorizontal: 20 };
  const remoteSpeaking = participants.some((p) => p.speaking && !p.local);
  const localSpeaking = participants.some((p) => p.speaking && p.local);
  // Личный звонок: собеседник (первый не-локальный участник) и его аватарка.
  const remote = participants.find((p) => !p.local) ?? null;
  const remoteAvatar = (remote && avatars?.[remote.id]) ?? avatar ?? null;
  const remoteMuted = Boolean(remote && (remote.muted || remote.modMuted));
  // Нажатие на видео собеседника увеличивает/уменьшает своё превью (как в iOS).
  const [pipLarge, setPipLarge] = React.useState(false);
  const pipW = pipLarge ? 168 : 104;
  const pipH = pipLarge ? 224 : 140;
  // Полноэкранный просмотр демонстрации экрана: работает и для своего, и для чужого трека,
  // в личном и групповом звонке. Сам видеотрек живёт в комнате, поэтому переключение вида
  // его не останавливает.
  const [screenFull, setScreenFull] = React.useState(false);
  const [screenChrome, setScreenChrome] = React.useState(true);
  const screenChromeTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const screenActive = screenShare.active;
  React.useEffect(() => {
    if (!screenActive) setScreenFull(false);
  }, [screenActive]);
  React.useEffect(() => {
    if (screenChromeTimer.current) clearTimeout(screenChromeTimer.current);
    screenChromeTimer.current = null;
    if (!screenFull) {
      setScreenChrome(true);
      return undefined;
    }
    const arm = () => {
      if (screenChromeTimer.current) clearTimeout(screenChromeTimer.current);
      screenChromeTimer.current = setTimeout(() => setScreenChrome(false), 3000);
    };
    arm();
    // Esc на web, «Назад» на Android: выходим из полноэкранного просмотра, а не из звонка.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setScreenFull(false);
    };
    if (Platform.OS === 'web' && typeof document !== 'undefined') document.addEventListener('keydown', onKey);
    let back: { remove: () => void } | null = null;
    if (Platform.OS !== 'web') {
      try {
        back = BackHandler.addEventListener('hardwareBackPress', () => {
          setScreenFull(false);
          return true;
        });
      } catch {
        back = null;
      }
    }
    return () => {
      if (screenChromeTimer.current) clearTimeout(screenChromeTimer.current);
      screenChromeTimer.current = null;
      if (Platform.OS === 'web' && typeof document !== 'undefined') document.removeEventListener('keydown', onKey);
      back?.remove();
    };
  }, [screenFull]);
  const revealScreenChrome = () => {
    setScreenChrome((v) => !v);
    if (screenChromeTimer.current) clearTimeout(screenChromeTimer.current);
    screenChromeTimer.current = setTimeout(() => setScreenChrome(false), 3000);
  };
  /** Кнопка «развернуть/свернуть» поверх области демонстрации. */
  const screenFullButton = (
    <Pressable
      onPress={() => setScreenFull((v) => !v)}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={screenFull ? 'Свернуть демонстрацию' : 'Развернуть демонстрацию на весь экран'}
      style={{
        position: 'absolute',
        right: 8,
        bottom: 8,
        width: 34,
        height: 34,
        borderRadius: 17,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: 'rgba(0,0,0,0.55)',
        borderWidth: 1,
        borderColor: 'rgba(255,255,255,0.25)',
      }}
    >
      <Ionicons name={screenFull ? 'contract-outline' : 'expand-outline'} size={18} color="#FFFFFF" />
    </Pressable>
  );
  const caption = linkNote
    ? linkNote
    : screenShare.active
      ? screenShare.viewerName
        ? `${screenShare.viewerName} показывает экран`
        : 'Вы показываете экран'
      : camera.wanted && !camera.local
        ? 'Камера включится после ответа собеседника'
        : camera.local
          ? 'Видеозвонок · защищён'
          : 'Аудиозвонок · защищён';

  return (
    <View style={{ flex: 1 }}>
      <CallBackdrop name={isDirect ? remote?.name || title : title} avatar={isDirect ? remoteAvatar : avatar} theme={theme} dim={isDirect ? 0.52 : 0.68} />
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
                  {screenFull
                    ? null
                    : screenShare.viewer ?? (
                        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                          <Ionicons name="desktop-outline" size={30} color="rgba(255,255,255,0.55)" />
                          <Text style={{ color: 'rgba(255,255,255,0.6)', fontSize: 11.5 }}>
                            {screenShare.viewerName ? `${screenShare.viewerName} показывает экран` : 'Область демонстрации'}
                          </Text>
                        </View>
                      )}
                  {screenFullButton}
                </View>
              ) : (
                // Видео собеседника занимает сцену вместо аватарки; поверх — своё превью.
                <View style={{ flex: 1, width: '100%', alignItems: 'center', justifyContent: 'center' }}>
                  {camera.remote ? (
                    <Pressable
                      onPress={() => setPipLarge((v) => !v)}
                      accessibilityRole="button"
                      accessibilityLabel={pipLarge ? 'Уменьшить своё превью' : 'Увеличить своё превью'}
                      style={{
                        flex: 1,
                        width: '100%',
                        borderRadius: 24,
                        overflow: 'hidden',
                        backgroundColor: '#07070C',
                        borderWidth: remoteSpeaking ? 2 : 0,
                        borderColor: theme.accent,
                      }}
                    >
                      <CallVideoView info={camera.remote} />
                    </Pressable>
                  ) : (
                    <View style={{ width: 172, height: 172, alignItems: 'center', justifyContent: 'center' }}>
                      {/* Пульсирующее кольцо: видно, что собеседник говорит (isSpeaking из LiveKit). */}
                      <SpeakingPulse active={remoteSpeaking} size={172} radius={86} color={theme.accent} />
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
                        <Avatar name={remote?.name || title} avatar={remoteAvatar} size={150} />
                        {remoteMuted ? (
                          <View
                            style={{
                              position: 'absolute',
                              right: 4,
                              bottom: 4,
                              width: 34,
                              height: 34,
                              borderRadius: 17,
                              alignItems: 'center',
                              justifyContent: 'center',
                              backgroundColor: theme.surface,
                              borderWidth: 1,
                              borderColor: theme.line,
                            }}
                          >
                            <Ionicons name="mic-off" size={17} color={remote?.modMuted ? theme.danger : theme.textSecondary} />
                          </View>
                        ) : null}
                      </View>
                    </View>
                  )}
                  {camera.local ? (
                    <View
                      style={{
                        position: 'absolute',
                        top: 10,
                        right: 10,
                        width: pipW,
                        height: pipH,
                        borderRadius: 18,
                        overflow: 'hidden',
                        borderWidth: 2,
                        borderColor: 'rgba(255,255,255,0.4)',
                        backgroundColor: '#07070C',
                        shadowColor: '#000000',
                        shadowOpacity: 0.35,
                        shadowRadius: 12,
                        shadowOffset: { width: 0, height: 4 },
                      }}
                    >
                      {/* Фронтальную камеру зеркалим, как в iOS. */}
                      <CallVideoView info={camera.local} mirror={camera.local.facing === 'user'} />
                      {camera.supported ? (
                        <Pressable
                          onPress={onSwitchCamera}
                          hitSlop={8}
                          accessibilityRole="button"
                          accessibilityLabel="Переключить камеру"
                          style={{
                            position: 'absolute',
                            right: 6,
                            bottom: 6,
                            width: 28,
                            height: 28,
                            borderRadius: 14,
                            alignItems: 'center',
                            justifyContent: 'center',
                            backgroundColor: 'rgba(0,0,0,0.55)',
                          }}
                        >
                          <Ionicons name="camera-reverse-outline" size={16} color="#FFFFFF" />
                        </Pressable>
                      ) : null}
                    </View>
                  ) : null}
                </View>
              )}
              <Text numberOfLines={2} style={{ color: theme.textPrimary, fontSize: 30, fontWeight: '800', textAlign: 'center', letterSpacing: -0.4 }}>
                {title}
              </Text>
              <Text style={{ color: connected ? theme.textSecondary : theme.warning, fontSize: 17, fontWeight: '700', fontVariant: ['tabular-nums'] }}>
                {status}
              </Text>
              <Text style={{ color: linkNote ? theme.warning : theme.textSecondary, fontSize: 12.5, opacity: 0.85 }} numberOfLines={2}>
                {caption}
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
                {camera.supported ? (
                  <CallRoundButton
                    icon={camera.wanted ? 'videocam' : 'videocam-off'}
                    label={camera.wanted ? 'Выключить камеру' : 'Включить камеру'}
                    onPress={onToggleCamera}
                    theme={theme}
                    active={camera.wanted}
                    disabled={camera.busy}
                  />
                ) : null}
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
              {linkNote ? (
                <Text numberOfLines={1} style={{ color: theme.warning, fontSize: 12, fontWeight: '700' }}>
                  {linkNote}
                </Text>
              ) : null}
              {localSpeaking ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 }}>
                  <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: theme.accent }} />
                  <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '800' }}>Вы говорите</Text>
                </View>
              ) : null}
            </View>

            <View style={{ flex: 1 }}>
              <GroupCallGrid participants={participants} theme={theme} avatars={avatars} onParticipantPress={onSelectParticipant} />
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
                  {screenFull
                    ? null
                    : screenShare.viewer ?? (
                        <View style={{ alignItems: 'center', gap: 6 }}>
                          <Ionicons name="desktop-outline" size={30} color="rgba(255,255,255,0.55)" />
                          <Text style={{ color: 'rgba(255,255,255,0.6)', fontSize: 11.5 }}>Область демонстрации</Text>
                        </View>
                      )}
                  {screenFullButton}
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

      {/* Полноэкранный просмотр демонстрации: поверх всей сцены, хром звонка скрыт.
          Кнопки гаснут через 3 секунды, тап по экрану возвращает их; Esc/«Назад» выходит. */}
      {screenFull && screenActive ? (
        <View style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 20, elevation: 20, backgroundColor: '#000000' }}>
          <Pressable onPress={revealScreenChrome} accessibilityRole="button" accessibilityLabel="Показать или скрыть управление" style={{ flex: 1 }}>
            {screenShare.viewer ?? (
              <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8 }}>
                <Ionicons name="desktop-outline" size={40} color="rgba(255,255,255,0.55)" />
                <Text style={{ color: 'rgba(255,255,255,0.65)', fontSize: 13 }}>Область демонстрации</Text>
              </View>
            )}
          </Pressable>
          {screenChrome ? (
            <>
              <View style={{ position: 'absolute', top: insets.top + 8, left: 12, right: 12, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <CallRoundButton icon="contract-outline" label="Свернуть демонстрацию" onPress={() => setScreenFull(false)} theme={theme} size={42} />
                <View style={{ flex: 1, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: 'rgba(10,10,16,0.62)' }}>
                  <Text numberOfLines={1} style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '800' }}>
                    {screenShare.viewerName ? `${screenShare.viewerName} показывает экран` : 'Вы показываете экран'}
                  </Text>
                  <Text style={{ color: 'rgba(255,255,255,0.7)', fontSize: 11 }}>Тап по экрану скрывает кнопки · Esc/«Назад» выходит</Text>
                </View>
              </View>
              <View style={{ position: 'absolute', bottom: insets.bottom + 14, left: 0, right: 0, flexDirection: 'row', justifyContent: 'center', gap: 26 }}>
                <CallRoundButton icon={muted ? 'mic-off' : 'mic'} label={muted ? 'Включить микрофон' : 'Выключить микрофон'} onPress={onToggleMute} theme={theme} active={muted} />
                {screenShare.viewerName ? null : (
                  <CallRoundButton icon="stop-circle" label="Остановить демонстрацию" onPress={onToggleScreenShare} theme={theme} />
                )}
                <CallRoundButton icon="call" iconRotate={135} label="Завершить звонок" onPress={onEnd} theme={theme} danger />
              </View>
            </>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
