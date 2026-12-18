/**
 * Комната звонка на LiveKit. Единый код для web, Android, iOS и Windows (браузерная оболочка):
 * различия сведены к audioSession.* (маршрутизация вывода на телефонах) и globals.* (WebRTC-глобали).
 */
import { Platform } from 'react-native';
import type { LocalVideoTrack, Participant, RemoteTrack, RemoteVideoTrack, ConnectionState as LkConnectionState } from 'livekit-client';
import { createNoiseProcessor } from './noiseSuppression';
import { effectiveAgc, effectiveNoiseSuppression, getAudioPrefs, onAudioPrefsChanged } from './audioPrefs';
import { applyAudioRoute, getAudioRoute, listAudioRoutes, onAudioRouteChanged, setAudioRoute, setSpeakerphone, startCallAudioSession, stopCallAudioSession, type AudioRoute } from './audioSession';
import { startCallQualityMonitor, useCallQuality, type CallQualityLevel } from './callQuality';
import { getSavedVolume, saveVolume } from './callVolumes';
import { callFlag } from './callFlags';
import { ensureCallGlobals, guarded } from './globals';

export type CallChannel = 'internet' | 'e-kmesh' | 'l-kmesh';

export type CallPhase = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

export type CallParticipantView = {
  id: string;
  name: string;
  local: boolean;
  speaking: boolean;
  muted: boolean;
  /** Громкость 0..1 для индикатора. */
  level: number;
  /** Моя громкость этого собеседника, 0…2 (100 % = 1). */
  volume: number;
  /** Модератор запретил участнику микрофон (у всех). */
  modMuted: boolean;
};

/** Активный видеотрек демонстрации экрана: свой или удалённый. */
export type ScreenShareTrackInfo = {
  /** Видеотрек экрана (web: MediaStreamTrack). */
  track: MediaStreamTrack;
  /** URL MediaStream для нативного RTCView (на web пустой: трек рисует <video>). */
  streamUrl: string;
  /** true — показывает мой экран. */
  local: boolean;
  participantId: string;
  participantName: string;
};

/**
 * Захват своего экрана: web (getDisplayMedia браузера) и Android (MediaProjection в
 * @livekit/react-native-webrtc). На iOS нужен ReplayKit broadcast-extension + App Group:
 * библиотека умеет только приём кадров из расширения, поэтому честно недоступно.
 */
export const canShareScreen = Platform.OS === 'web' || Platform.OS === 'android';

/** Какая камера снимает: фронтальная (зеркалим превью) или тыловая. */
export type CameraFacing = 'user' | 'environment';

/** Видеотрек камеры: свой (превью) или удалённый собеседник (основная сцена). */
export type CallVideoTrackInfo = {
  /** LiveKit-трек: на web attach/detach к <video>, на телефонах рисуется RTCView. */
  track: LocalVideoTrack | RemoteVideoTrack;
  /** URL MediaStream для нативного RTCView (react-native-webrtc); на web пустой. */
  streamUrl: string;
  /** Меняется при перезапуске камеры (смена фронт/тыл) — ключ для перерисовки вью. */
  streamKey: string;
  local: boolean;
  participantId: string;
  participantName: string;
  facing: CameraFacing;
};

export type CallVideoState = { local: CallVideoTrackInfo | null; remote: CallVideoTrackInfo | null };

export type CallRoomHandle = {
  setMuted: (muted: boolean) => Promise<void>;
  setSpeaker: (on: boolean) => Promise<void>;
  /** Громкость собеседника у меня, 0…2 (0 — заглушить у себя). */
  setParticipantVolume: (id: string, volume: number) => void;
  /** Быстрое переключение вывода звука: список, текущий и выбор. */
  getAudioRoutes: () => Promise<AudioRoute[]>;
  getAudioRoute: () => string;
  setAudioRoute: (id: string) => Promise<boolean>;
  /**
   * Включить/выключить демонстрацию экрана. Web публикует видеотрек экрана в комнату;
   * на iOS/Android это не поддерживается и промис отклоняется с 'native_unsupported'.
   */
  setScreenShare: (on: boolean) => Promise<void>;
  /**
   * Подписка на видеотрек демонстрации экрана (свой или удалённый). Колбэк получает
   * null, когда показывать больше нечего. Возвращает функцию отписки.
   */
  onScreenShareTrack: (cb: (info: ScreenShareTrackInfo | null) => void) => () => void;
  /**
   * Включить/выключить камеру. Включение публикует видеотрек в комнату, выключение снимает
   * публикацию и останавливает захват. Ошибка захвата (нет разрешения, нет камеры) пробрасывается:
   * звонок при этом остаётся аудиозвонком.
   */
  setCamera: (on: boolean) => Promise<void>;
  /** Переключить фронтальную/тыловую камеру (на web/ПК может быть нечего переключать). */
  switchCamera: () => Promise<void>;
  /** Подписка на видеотреки камеры: своё превью и удалённый видеотрек собеседника. */
  onVideoTracks: (cb: (state: CallVideoState) => void) => () => void;
  disconnect: () => Promise<void>;
};

export type JoinOptions = {
  url: string;
  token: string;
  onParticipants: (list: CallParticipantView[]) => void;
  onPhase: (phase: CallPhase, reason?: string) => void;
};

const volumes = new Map<string, number>();

/**
 * Safari и PWA на iPhone/iPad: AudioContext, созданный после подключения к комнате, остаётся приостановленным —
 * обработанный микрофон отдаёт тишину, а звук через WebAudio не слышен. Поэтому там звонок идёт без WebAudio.
 */
const iosWeb = (): boolean =>
  Platform.OS === 'web' &&
  typeof navigator !== 'undefined' &&
  (/iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));

/** Без WebAudio громкость ставится самому элементу audio, а он не принимает больше 100 %. */
function applyVolume(p: unknown, v: number): void {
  (p as { setVolume: (x: number) => void }).setVolume(iosWeb() ? Math.min(1, v) : v);
}

const view = (p: Participant, local: boolean): CallParticipantView => ({
  id: p.identity,
  name: p.name || p.identity,
  local,
  speaking: p.isSpeaking,
  muted: !p.isMicrophoneEnabled,
  level: p.audioLevel ?? 0,
  volume: volumes.get(p.identity) ?? getSavedVolume(p.identity) ?? 1,
  modMuted: p.permissions ? p.permissions.canPublish === false : false,
});

/** Подключиться к комнате: адрес сервера и токен выдаёт Hub (POST /v1/calls/start или /join). */
export async function joinCallRoom(opts: JoinOptions): Promise<CallRoomHandle> {
  // livekit-client грузится только в момент звонка (на телефонах — после регистрации WebRTC-глобалей).
  console.log('[call] step globals');
  ensureCallGlobals();
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { ConnectionQuality, ConnectionState, DisconnectReason, Room, RoomEvent, Track, createLocalVideoTrack } = guarded(() => require('livekit-client') as typeof import('livekit-client'));
  console.log('[call] step audio-session');
  if (!callFlag('nosess')) await startCallAudioSession();
  const prefs = getAudioPrefs();
  // Ограничения захвата микрофона: WebRTC NS/AEC/AGC. Режим «Авто» включает NS (режим выбирает обработчик),
  // «Выкл» выключает. AGC на телефонах дополнительно включается ползунком усиления > 125 %.
  // web/Windows: браузерный APM + voiceIsolation (Chromium; Safari/Firefox неизвестное ограничение игнорируют).
  // iOS/Android: Android отдаёт NS/AEC/AGC в WebRTC APM, iOS создаёт аудиотрек без ограничений,
  // но AVAudioSession mode=voiceChat включает системную обработку голоса.
  const micConstraints = (p: typeof prefs) => {
    // На web микрофон обрабатывает наша цепочка (RNNoise/DeepFilterNet3 + динамика), поэтому
    // встроенный шумодав браузера выключаем в «Шуме» и «Нейросети»: двойное подавление глушит голос.
    // В «Голосе» и «Авто» APM остаётся (в «Голосе» своя цепочка шумодав не включает).
    // На телефонах нейромодели нет - системный APM остаётся всегда.
    const ourDenoiser = Platform.OS === 'web' && p.noiseSuppression && (p.noiseMode === 'noise' || p.noiseMode === 'neural');
    const browserNs = effectiveNoiseSuppression(p) && !ourDenoiser;
    return {
      echoCancellation: p.echoCancellation,
      noiseSuppression: browserNs,
      autoGainControl: callFlag('agc1') || effectiveAgc(p, Platform.OS !== 'web'),
      // Расширенные ограничения (voiceIsolation, sampleRate, channelCount) — только web/Windows:
      // на телефонах WebRTC их не знает. ideal, а не exact: иначе моно-микрофон или 44.1 кГц дают OverconstrainedError.
      ...(Platform.OS === 'web' ? { voiceIsolation: browserNs, channelCount: { ideal: 1 }, sampleRate: { ideal: 48000 } } : null),
      ...(p.micDeviceId ? { deviceId: p.micDeviceId } : null),
    };
  };
  if (callFlag('lkdebug')) {
    try {
      const lk = require('livekit-client') as typeof import('livekit-client');
      lk.setLogLevel(lk.LogLevel.trace);
    } catch { /* диагностика */ }
  }
  const room = new Room({
    adaptiveStream: false,
    // Web: громкость собеседников через WebAudio (GainNode) — доступно усиление выше 100 %.
    webAudioMix: Platform.OS === 'web' && !iosWeb(),
    dynacast: true,
    stopLocalTrackOnUnpublish: true,
    // Эквивалент getUserMedia({ audio: { noiseSuppression: true } }): web/Windows — браузерный движок,
    // iOS/Android — react-native-webrtc (noiseSuppression) поверх AVAudioSession voiceChat / NoiseSuppressor.
    audioCaptureDefaults: micConstraints(prefs),
    // Голос по интернету: Opus fullband (48 кГц) 32 кбит/с (при плохой сети 24 или 16, см. applyBitrate), DTX, RED против потерь. AGC выключен — голос не «плоский».
    // На телефонах DTX/RED отключены: с ними JS-поток зависал на публикации микрофона (100 % CPU, кнопки не нажимались).
    publishDefaults: { audioPreset: { maxBitrate: callFlag('p64') ? 64_000 : 32_000 }, dtx: Platform.OS === 'web' || callFlag('dtx'), red: Platform.OS === 'web' || callFlag('red') },
  });

  const audioEls = new Map<string, HTMLMediaElement>();
  // Смена маршрута вывода (наушники/Bluetooth/динамик) применяется ко всем уже подключённым аудио.
  const stopRouteWatch = onAudioRouteChanged(() => audioEls.forEach((el) => applyAudioRoute(el)));
  const emit = () => {
    const list: CallParticipantView[] = [view(room.localParticipant, true)];
    room.remoteParticipants.forEach((p) => list.push(view(p, false)));
    opts.onParticipants(list);
  };

  // Демонстрация экрана: активные видеотреки экрана. Приоритет у своего (превью),
  // иначе показываем последнего удалённого участника, который начал демонстрацию.
  const screenTracks = new Map<string, ScreenShareTrackInfo>();
  const screenListeners = new Set<(info: ScreenShareTrackInfo | null) => void>();
  const localScreenKey = 'local';
  const currentScreen = (): ScreenShareTrackInfo | null =>
    screenTracks.get(localScreenKey) ?? Array.from(screenTracks.values()).pop() ?? null;
  const emitScreen = () => {
    const cur = currentScreen();
    screenListeners.forEach((cb) => cb(cur));
  };
  const setScreenTrack = (key: string, info: ScreenShareTrackInfo | null) => {
    const existed = screenTracks.delete(key);
    if (info) screenTracks.set(key, info);
    if (existed || info) emitScreen();
  };
  let localScreenTrack: MediaStreamTrack | null = null;
  let wantScreenShare = false;

  // Камера (видеозвонок 1:1): свой захваченный трек и подписки на камеры собеседников.
  // Захват и публикация одинаковы на web и на телефонах (LiveKit), различается только отрисовка.
  const videoListeners = new Set<(state: CallVideoState) => void>();
  const remoteCameras = new Map<string, { track: RemoteVideoTrack; name: string }>();
  let localCamera: LocalVideoTrack | null = null;
  let cameraFacing: CameraFacing = 'user';
  const cameraResolution = { width: 640, height: 480, frameRate: 24 };
  /** На телефонах RTCView рисует поток по URL; на web видео привязывается к <video> через track.attach. */
  const streamUrlOf = (track: LocalVideoTrack | RemoteVideoTrack): string => {
    if (Platform.OS === 'web') return '';
    const stream = (track as unknown as { mediaStream?: { toURL?: () => string } }).mediaStream;
    try {
      return stream?.toURL?.() ?? '';
    } catch {
      return '';
    }
  };
  const videoInfo = (track: LocalVideoTrack | RemoteVideoTrack, local: boolean, id: string, name: string): CallVideoTrackInfo => ({
    track,
    streamUrl: streamUrlOf(track),
    streamKey: `${track.mediaStreamTrack.id}:${local ? cameraFacing : ''}`,
    local,
    participantId: id,
    participantName: name,
    facing: local ? cameraFacing : 'user',
  });
  const currentVideoState = (): CallVideoState => {
    const remote = Array.from(remoteCameras.entries()).pop();
    return {
      local: localCamera
        ? videoInfo(localCamera, true, room.localParticipant.identity, room.localParticipant.name || room.localParticipant.identity)
        : null,
      remote: remote ? videoInfo(remote[1].track, false, remote[0], remote[1].name) : null,
    };
  };
  const emitVideo = () => {
    const state = currentVideoState();
    videoListeners.forEach((cb) => cb(state));
  };
  const stopCamera = async () => {
    const track = localCamera;
    localCamera = null;
    emitVideo();
    if (!track) return;
    await room.localParticipant.unpublishTrack(track, true).catch(() => undefined);
    try {
      track.stop();
    } catch {
      /* уже остановлен */
    }
  };
  const setCamera = async (on: boolean) => {
    if (!on) {
      await stopCamera();
      return;
    }
    if (localCamera) return;
    // Разрешение и facingMode отдаём WebRTC: на iOS/Android это фронтальная/тыловая камера.
    const track = await createLocalVideoTrack({ facingMode: cameraFacing, resolution: cameraResolution });
    localCamera = track;
    try {
      await room.localParticipant.publishTrack(track, {
        source: Track.Source.Camera,
        simulcast: false,
        videoEncoding: { maxBitrate: 350_000, maxFramerate: 24 },
      });
    } catch (e) {
      if (localCamera === track) localCamera = null;
      try {
        track.stop();
      } catch {
        /* уже остановлен */
      }
      emitVideo();
      throw e;
    }
    emitVideo();
  };
  const switchCamera = async () => {
    const next: CameraFacing = cameraFacing === 'user' ? 'environment' : 'user';
    const track = localCamera;
    if (!track) {
      cameraFacing = next;
      return;
    }
    await track.restartTrack({ facingMode: next, resolution: cameraResolution });
    cameraFacing = next;
    emitVideo();
  };

  // Адаптивный Opus под качество сети: плохо — ниже битрейт и DTX, хорошо — полный битрейт.
  const applyBitrate = (level: CallQualityLevel) => {
    if (callFlag('noq')) return;
    try {
      const pub = room.localParticipant.getTrackPublication(Track.Source.Microphone);
      const sender = (pub?.audioTrack as unknown as { sender?: RTCRtpSender } | undefined)?.sender;
      if (!sender) return;
      const params = sender.getParameters();
      if (!params.encodings?.length) return;
      const base = callFlag('p64') ? 64_000 : 32_000;
      const want = level === 'critical' ? 16_000 : level === 'poor' ? 24_000 : base;
      const enc = params.encodings[0] as RTCRtpEncodingParameters & { dtx?: boolean };
      let changed = false;
      if (enc.maxBitrate !== want) {
        enc.maxBitrate = want;
        changed = true;
      }
      // DTX отдаёт эфир паузам; при плохой сети экономим, при хорошей не режем тишину.
      const wantDtx = level === 'poor' || level === 'critical';
      if (typeof enc.dtx === 'boolean' && enc.dtx !== wantDtx) {
        enc.dtx = wantDtx;
        changed = true;
      }
      if (changed) void sender.setParameters(params).catch(() => undefined);
    } catch {
      /* не критично */
    }
  };

  // Web: удалённое аудио нужно подключить к <audio>; на iOS/Android им управляет нативный WebRTC.
  const attach = (track: RemoteTrack) => {
    if (Platform.OS !== 'web' || track.kind !== Track.Kind.Audio || typeof document === 'undefined') return;
    const el = track.attach() as HTMLMediaElement;
    el.style.display = 'none';
    document.body.appendChild(el);
    applyAudioRoute(el);
    audioEls.set(track.sid ?? '', el);
  };
  const detach = (track: RemoteTrack) => {
    const el = audioEls.get(track.sid ?? '');
    track.detach();
    el?.remove();
    audioEls.delete(track.sid ?? '');
  };

  room
    .on(RoomEvent.TrackSubscribed, (track, _pub, p) => {
      attach(track);
      // Удалённая демонстрация экрана: отдаём видеотрек на просмотр (web рисует <video>).
      if (track.source === Track.Source.ScreenShare && track.kind === Track.Kind.Video) {
        setScreenTrack(p.identity, {
          track: track.mediaStreamTrack,
          streamUrl: streamUrlOf(track as RemoteVideoTrack),
          local: false,
          participantId: p.identity,
          participantName: p.name || p.identity,
        });
      }
      emit();
    })
    .on(RoomEvent.TrackUnsubscribed, (track, _pub, p) => {
      detach(track);
      if (track.source === Track.Source.ScreenShare && track.kind === Track.Kind.Video) setScreenTrack(p.identity, null);
      emit();
    })
    .on(RoomEvent.ParticipantConnected, (p) => {
      // Громкость, выставленная ранее, действует и после переподключения собеседника.
      const v = volumes.get(p.identity) ?? getSavedVolume(p.identity);
      if (v !== undefined) applyVolume(p, v);
      emit();
    })
    .on(RoomEvent.TrackSubscribed, (track, _pub, p) => {
      const v = volumes.get(p.identity) ?? getSavedVolume(p.identity);
      if (v !== undefined && track.kind === Track.Kind.Audio) applyVolume(p, v);
    })
    .on(RoomEvent.ParticipantPermissionsChanged, (_prev, p) => {
      if (callFlag('nph')) return;
      // Модератор вернул право говорить — снова включаем микрофон (если я сам его не выключал).
      if (p === room.localParticipant && p.permissions?.canPublish !== false && !wantMuted && !room.localParticipant.isMicrophoneEnabled) {
        void room.localParticipant.setMicrophoneEnabled(true).then(emit).catch(() => undefined);
      }
      emit();
    })
    .on(RoomEvent.ParticipantDisconnected, (p) => {
      // Ушедший участник больше не показывает экран.
      setScreenTrack(p.identity, null);
      emit();
    })
    .on(RoomEvent.ActiveSpeakersChanged, emit)
    .on(RoomEvent.TrackMuted, emit)
    .on(RoomEvent.TrackUnmuted, emit)
    .on(RoomEvent.LocalTrackPublished, emit)
    .on(RoomEvent.ConnectionStateChanged, (state: LkConnectionState) => {
      if (state === ConnectionState.Connected) {
        // В том числе после переподключения/повторного входа: индикатор снова «в сети».
        useCallQuality.getState().setLink('online');
        opts.onPhase('connected');
      } else if (state === ConnectionState.Reconnecting) opts.onPhase('reconnecting');
      else if (state === ConnectionState.Connecting) opts.onPhase('connecting');
    })
    .on(RoomEvent.ConnectionQualityChanged, (quality, participant) => {
      if (callFlag('noq') || participant !== room.localParticipant) return;
      // Быстрая реакция на оценку LiveKit; точные потери/RTT уточняет монитор статистики ниже.
      const level: CallQualityLevel =
        quality === ConnectionQuality.Lost ? 'critical' : quality === ConnectionQuality.Poor ? 'poor' : quality === ConnectionQuality.Excellent ? 'excellent' : 'good';
      applyBitrate(level);
    })
    .on(RoomEvent.Disconnected, (reason) =>
      // DUPLICATE_IDENTITY: тот же аккаунт вошёл в звонок на другом устройстве.
      opts.onPhase('disconnected', reason === DisconnectReason.DUPLICATE_IDENTITY ? 'duplicate' : reason !== undefined ? String(reason) : undefined))
    .on(RoomEvent.AudioPlaybackStatusChanged, () => {
      // Автовоспроизведение в браузере требует жеста пользователя; он у нас был (нажатие «Позвонить»/«Принять»).
      // Только web: на iOS/Android startAudio() сам снова вызывает это событие — бесконечный цикл блокировал JS-поток
      // (кнопки звонка не нажимались, звонок рвался). Там воспроизведением управляет нативный WebRTC.
      if (Platform.OS === 'web' && !room.canPlaybackAudio) void room.startAudio().catch(() => undefined);
    });

  // Видеозвонок и устойчивость к смене сети: отдельные слушатели, чтобы не трогать аудио-обработчики выше.
  room
    .on(RoomEvent.TrackSubscribed, (track, _pub, p) => {
      if (track.kind !== Track.Kind.Video || track.source !== Track.Source.Camera) return;
      remoteCameras.set(p.identity, { track: track as RemoteVideoTrack, name: p.name || p.identity });
      emitVideo();
    })
    .on(RoomEvent.TrackUnsubscribed, (track, _pub, p) => {
      const cur = remoteCameras.get(p.identity);
      if (!cur || cur.track !== track) return;
      remoteCameras.delete(p.identity);
      emitVideo();
    })
    .on(RoomEvent.ParticipantDisconnected, (p) => {
      if (remoteCameras.delete(p.identity)) emitVideo();
    })
    .on(RoomEvent.LocalTrackPublished, (pub) => {
      if (pub.source !== Track.Source.Camera || !pub.videoTrack) return;
      localCamera = pub.videoTrack as LocalVideoTrack;
      emitVideo();
    })
    .on(RoomEvent.LocalTrackUnpublished, (pub) => {
      if (pub.source !== Track.Source.Camera) return;
      localCamera = null;
      emitVideo();
    })
    .on(RoomEvent.Reconnecting, () => {
      // Смена Wi-Fi ↔ сотовая или кратковременный обрыв: звонок не завершаем, показываем «переподключение».
      useCallQuality.getState().setLink('reconnecting');
    })
    .on(RoomEvent.Reconnected, () => {
      useCallQuality.getState().setLink('online');
      // После переподключения медиа-треки могли быть пересозданы: заново собираем камеры собеседников.
      remoteCameras.clear();
      room.remoteParticipants.forEach((p) =>
        p.trackPublications.forEach((pub) => {
          const video = pub.videoTrack;
          if (pub.source === Track.Source.Camera && video) remoteCameras.set(p.identity, { track: video as RemoteVideoTrack, name: p.name || p.identity });
        }),
      );
      emitVideo();
    });

  let wantMuted = false;
  let stopPrefsWatch: (() => void) | null = null;
  let stopQuality: (() => void) | null = null;
  opts.onPhase('connecting');
  try {
    console.log('[call] step connect', opts.url);
    await room.connect(opts.url, opts.token, { autoSubscribe: true, peerConnectionTimeout: 30_000, websocketTimeout: 20_000 });
    console.log('[call] step microphone');
    if (!callFlag('nomic')) await room.localParticipant.setMicrophoneEnabled(true);
    console.log('[call] step ready');
    // Настройки звука меняются во время звонка: перезапускаем захват микрофона с новыми ограничениями.
    if (!callFlag('nopw')) stopPrefsWatch = onAudioPrefsChanged(() => {
      const next = getAudioPrefs();
      const mic = room.localParticipant.getTrackPublication(Track.Source.Microphone)?.audioTrack;
      if (!mic) return;
      void mic
        .restartTrack(micConstraints(next))
        .catch((e) => console.warn('[call] restart mic failed', String(e)));
    });
    // iOS: микрофон мог остаться выключенным (сессия ещё не активна) — проверяем и включаем повторно, пока пользователь сам его не выключил.
    for (const delay of callFlag('nowd') ? [] : [1200, 3500, 8000]) {
      setTimeout(() => {
        if (wantMuted || room.state !== ConnectionState.Connected || room.localParticipant.isMicrophoneEnabled) return;
        console.warn('[call] mic was off, re-enabling');
        void room.localParticipant.setMicrophoneEnabled(true).then(emit).catch(() => undefined);
      }, delay);
    }
    if (Platform.OS === 'web') {
      await room.startAudio().catch(() => undefined);
      // Локальное шумоподавление RNNoise (web и Windows). Ошибка не должна ломать звонок.
      try {
        const proc = iosWeb() ? null : createNoiseProcessor();
        const pub = room.localParticipant.getTrackPublication(Track.Source.Microphone);
        const track = pub?.audioTrack;
        if (proc && track) await track.setProcessor(proc);
      } catch (e) {
        console.warn('[call] noise suppression unavailable', String(e));
      }
    }
    // Монитор качества: RTCStats треков → индикатор сети (useCallQuality) и адаптивный битрейт Opus.
    stopQuality = startCallQualityMonitor(
      () => {
        const list: Array<{ getRTCStatsReport(): Promise<RTCStatsReport | undefined> }> = [];
        const mic = room.localParticipant.getTrackPublication(Track.Source.Microphone)?.audioTrack;
        if (mic) list.push(mic);
        room.remoteParticipants.forEach((p) =>
          p.trackPublications.forEach((pub) => {
            if (pub.kind === Track.Kind.Audio && pub.audioTrack) list.push(pub.audioTrack);
          }),
        );
        return list;
      },
      { onSample: (q) => applyBitrate(q.level) },
    );
  } catch (e) {
    stopQuality?.();
    stopRouteWatch();
    await stopCallAudioSession().catch(() => undefined);
    room.disconnect();
    throw e;
  }
  emit();

  // Локальная демонстрация экрана: захват экрана (web / Android MediaProjection) и публикация видеотрека.
  // На iOS честно отклоняем: без ReplayKit broadcast-extension кадры не приходят, интерфейс покажет причину.
  const stopLocalScreenShare = async () => {
    wantScreenShare = false;
    const track = localScreenTrack;
    if (!track) {
      setScreenTrack(localScreenKey, null);
      return;
    }
    localScreenTrack = null;
    setScreenTrack(localScreenKey, null);
    try {
      await room.localParticipant.unpublishTrack(track, true);
    } catch {
      /* публикации могло ещё не быть */
    }
    try { track.stop(); } catch { /* уже остановлен */ }
  };
  const startLocalScreenShare = async () => {
    if (!canShareScreen) throw new Error('native_unsupported');
    if (localScreenTrack) return;
    const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    if (!md?.getDisplayMedia) throw new Error('screen_share_unsupported');
    wantScreenShare = true;
    // Android: системный диалог «Начать запись экрана?» открывает MediaProjection из react-native-webrtc.
    const stream = await md.getDisplayMedia({ video: true, audio: false });
    const track = stream.getVideoTracks()[0];
    // RTCView рисует поток по reactTag; на web видео привязывается к <video> через track.
    const streamUrl = Platform.OS === 'web' ? '' : ((stream as unknown as { toURL?: () => string }).toURL?.() ?? '');
    // Пока браузер выбирал экран, пользователь мог передумать.
    if (!wantScreenShare || !track) {
      stream.getTracks().forEach((t) => t.stop());
      if (!track) throw new Error('screen_share_no_track');
      return;
    }
    localScreenTrack = track;
    // Кнопка «остановить» самого браузера завершает трек — снимаем публикацию и состояние.
    track.addEventListener('ended', () => { void stopLocalScreenShare(); });
    try {
      // Экран — статичная картинка с редкими изменениями: 15 кадров/с и умеренный битрейт
      // хватает для текста и экономят канал; резкость важнее плавности.
      await room.localParticipant.publishTrack(track, {
        source: Track.Source.ScreenShare,
        name: 'screen',
        simulcast: false,
        videoEncoding: { maxBitrate: 900_000, maxFramerate: 15 },
        degradationPreference: 'maintain-resolution',
      });
    } catch (e) {
      if (localScreenTrack === track) localScreenTrack = null;
      setScreenTrack(localScreenKey, null);
      try { track.stop(); } catch { /* уже остановлен */ }
      throw e;
    }
    if (localScreenTrack !== track) {
      // Остановили во время публикации: не оставляем висящий видеотрек в комнате.
      await room.localParticipant.unpublishTrack(track, true).catch(() => undefined);
      return;
    }
    setScreenTrack(localScreenKey, {
      track,
      streamUrl,
      local: true,
      participantId: room.localParticipant.identity,
      participantName: room.localParticipant.name || room.localParticipant.identity,
    });
  };

  return {
    setMuted: async (muted) => {
      wantMuted = muted;
      await room.localParticipant.setMicrophoneEnabled(!muted);
      emit();
    },
    setParticipantVolume: (id, volume) => {
      const v = Math.max(0, Math.min(2, volume));
      volumes.set(id, v);
      saveVolume(id, v);
      const p = room.remoteParticipants.get(id);
      if (p) applyVolume(p, v);
      emit();
    },
    setSpeaker: async (on) => {
      await setSpeakerphone(on).catch(() => undefined);
    },
    getAudioRoutes: () => listAudioRoutes(),
    getAudioRoute: () => getAudioRoute(),
    setAudioRoute: (id) => setAudioRoute(id),
    setScreenShare: async (on) => {
      if (on) await startLocalScreenShare();
      else await stopLocalScreenShare();
    },
    onScreenShareTrack: (cb) => {
      // Просмотр работает везде: web рисует <video>, iOS/Android — RTCView по streamUrl.
      screenListeners.add(cb);
      const cur = currentScreen();
      if (cur) cb(cur);
      return () => {
        screenListeners.delete(cb);
      };
    },
    setCamera,
    switchCamera,
    onVideoTracks: (cb) => {
      videoListeners.add(cb);
      cb(currentVideoState());
      return () => {
        videoListeners.delete(cb);
      };
    },
    disconnect: async () => {
      volumes.clear();
      stopPrefsWatch?.();
      stopQuality?.();
      stopRouteWatch();
      await stopLocalScreenShare().catch(() => undefined);
      screenListeners.clear();
      screenTracks.clear();
      await stopCamera().catch(() => undefined);
      videoListeners.clear();
      remoteCameras.clear();
      audioEls.forEach((el) => el.remove());
      audioEls.clear();
      await room.disconnect().catch(() => undefined);
      useCallQuality.getState().reset();
      await stopCallAudioSession().catch(() => undefined);
    },
  };
}
