/**
 * Глобальный хост звонка: владеет жизненным циклом LiveKit/kMesh-звонка. Экран можно свернуть
 * (звонок продолжается), тогда сверху на всех экранах показывается мини-плашка с таймером,
 * микрофоном и громкой связью; нажатие разворачивает звонок на весь экран.
 *
 * Сам экран звонка рисует CallStage (личный iOS-стиль / групповая адаптивная сетка),
 * плашку — CallPill. Здесь остаются только состояние и аудио/Lifecycle.
 */
import { playCallConnect, playCallLeave, playMic, startLoop, stopLoop } from './callSounds';
import React from 'react';
import { BackHandler, PermissionsAndroid, Platform, StyleSheet } from 'react-native';
// Пружинный переход «полноэкранная сцена ↔ зелёная полоса» на UI-потоке.
// Сцена и полоса живут в одном дереве (CallHost), поэтому маршрут не нужен.
import Animated, { Extrapolation, interpolate, runOnJS, useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { useEffectiveReduceMotion } from '../theme/perf';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../theme/useTheme';
import { api, type AvatarInfo, type ChatMember } from '../data/api';
import { useStore } from '../state/useStore';
import { useCallStore, type CallSession } from './callStore';
import { startMeshVoice, type MeshVoiceHandle } from './meshVoice';
import { supportsAudioRouteSwitch, supportsSpeakerToggle, type AudioRoute } from './audioSession';
import { startCallKeepAlive } from './callBackground';
import { ParticipantSheet } from './ParticipantSheet';
import { CallAudioSheet } from './CallAudioSheet';
import { callFlag } from './callFlags';
import { callBitrate } from './meshCodec';
import { chooseCallChannel, getMeshLinkState, type ChannelChoice } from './meshLinkState';
import { CallStage, type CameraState, type ScreenShareState } from './CallStage';
import { CallPill } from './CallPill';
import { AudioRouteSheet } from './CallVisuals';
import { useCallQuality } from './callQuality';
import {
  canShareScreen,
  joinCallRoom,
  type CallParticipantView,
  type CallPhase,
  type CallRoomHandle,
  type CallVideoState,
} from './room';
import { ScreenShareView } from './ScreenShareView';

const ERRORS: Record<string, string> = {
  calls_unavailable: 'Звонки временно недоступны',
  call_servers_unavailable: 'Нет доступных серверов звонков. Попробуйте позже',
  call_permission_required: 'Нет права создавать звонки в этой группе',
  calls_not_allowed_in_channels: 'Звонки в каналах недоступны',
  call_ended: 'Звонок уже завершён',
  call_full: 'В звонке нет свободных мест',
  lora_quota: 'Лимит звонков по LoRa — 20 минут в час — исчерпан',
  lora_busy: 'Канал занят: по LoRa через этот шлюз уже идут два разговора',
  call_forbidden: 'У вас нет доступа к этому звонку',
  call_not_allowed: 'Пользователю нельзя позвонить, лучше напишите сообщение',
};

/** Самый быстрый из доступных именно этому устройству серверов звонков (часть сетей режет часть адресов). */
async function pickReachableServer(): Promise<string | undefined> {
  try {
    const { servers } = await api.callServers();
    const live = servers.filter((x) => x.enabled && x.healthy);
    if (live.length < 2) return undefined;
    const probe = (x: { id: string; domain: string }) =>
      new Promise<string | null>((resolve) => {
        const ctl = new AbortController();
        const timer = setTimeout(() => { ctl.abort(); resolve(null); }, 3500);
        fetch(`https://${x.domain}/`, { mode: 'no-cors', signal: ctl.signal, cache: 'no-store' })
          .then(() => { clearTimeout(timer); resolve(x.id); })
          .catch(() => { clearTimeout(timer); resolve(null); });
      });
    // Первый ответивший сервер выигрывает.
    return await new Promise<string | undefined>((resolve) => {
      let left = live.length;
      live.forEach((x) => void probe(x).then((id) => { if (id) resolve(id); else if (--left === 0) resolve(undefined); }));
    });
  } catch {
    return undefined;
  }
}

const fmt = (sec: number) => `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;

/**
 * Пружина перехода «сцена ↔ полоса»: слегка недодемпфирована (ζ≈0.83) — инертное
 * движение с одним мягким доводом, без раскачки. Диапазон тот же, что у дока Mini
 * и встроенного браузера (damping 20–24, stiffness 180–220, mass 0.9–1).
 */
const CALL_SPRING = { damping: 23, stiffness: 190, mass: 1 };

/**
 * Пружинный переход между полноэкранной сценой звонка и зелёной полосой.
 * Сцена и полоса живут в одном дереве (CallHost), поэтому маршрут не нужен:
 * при сворачивании сцена уезжает вверх и гаснет, полоса пружиной выезжает
 * из-под статус-бара; при разворачивании — наоборот. Тяжёлая CallStage
 * размонтируется только после конца пружины (или сразу при reduced motion),
 * а состояние звонка живёт в CallHost и переход не замечает.
 */
function CallMorph({ minimized, pill, children }: {
  minimized: boolean;
  pill: React.ReactNode;
  children: React.ReactNode;
}) {
  const reduced = useEffectiveReduceMotion();
  const progress = useSharedValue(minimized ? 1 : 0);
  const [showStage, setShowStage] = React.useState(!minimized);
  const [showPill, setShowPill] = React.useState(minimized);
  const last = React.useRef(minimized);

  React.useEffect(() => {
    if (last.current === minimized) return;
    last.current = minimized;
    if (reduced) {
      progress.value = minimized ? 1 : 0;
      setShowStage(!minimized);
      setShowPill(minimized);
      return;
    }
    if (minimized) {
      setShowPill(true);
      progress.value = withSpring(1, CALL_SPRING, (finished) => {
        if (finished) runOnJS(setShowStage)(false);
      });
    } else {
      setShowStage(true);
      progress.value = withSpring(0, CALL_SPRING, (finished) => {
        if (finished) runOnJS(setShowPill)(false);
      });
    }
  }, [minimized, reduced, progress]);

  const stageStyle = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [0, 0.35, 0.8], [1, 0.5, 0], Extrapolation.CLAMP),
    transform: [
      { translateY: interpolate(progress.value, [0, 1], [0, -26], Extrapolation.CLAMP) },
      { scale: interpolate(progress.value, [0, 1], [1, 0.92], Extrapolation.CLAMP) },
    ],
  }));
  const pillStyle = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [0, 0.4, 1], [0, 0, 1], Extrapolation.CLAMP),
    transform: [
      { translateY: interpolate(progress.value, [0, 1], [-14, 0], Extrapolation.CLAMP) },
      { scaleX: interpolate(progress.value, [0, 1], [0.96, 1], Extrapolation.CLAMP) },
      { scaleY: interpolate(progress.value, [0, 1], [0.7, 1], Extrapolation.CLAMP) },
    ],
  }));

  return (
    <>
      {showPill ? (
        <Animated.View
          pointerEvents={minimized ? 'box-none' : 'none'}
          style={[StyleSheet.absoluteFill, { zIndex: 9999, elevation: 9999 }, pillStyle]}
        >
          {pill}
        </Animated.View>
      ) : null}
      {showStage ? (
        <Animated.View
          pointerEvents={minimized ? 'none' : 'auto'}
          style={[StyleSheet.absoluteFill, { zIndex: 9990, elevation: 9990 }, stageStyle]}
        >
          {children}
        </Animated.View>
      ) : null}
    </>
  );
}

/**
 * Android 14+ требует foreground service типа mediaProjection до захвата экрана:
 * без разрешения FOREGROUND_SERVICE_MEDIA_PROJECTION нативный слой бросит
 * SecurityException (не ловится из JS). Старые Android работают без сервиса.
 * Проверка разрешения = проверка сборки: оно появляется в манифесте только вместе
 * с включённым сервисом демонстрации экрана.
 */
async function androidProjectionReady(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  if (Number(Platform.Version) < 34) return true;
  try {
    return await PermissionsAndroid.check('android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION' as never);
  } catch {
    return false;
  }
}

export function CallHost() {
  const session = useCallStore((st) => st.session);
  if (!session) return null;
  // key: новый звонок = новое состояние; завершённый размонтируется целиком.
  return <ActiveCall key={session.key} session={session} />;
}

function ActiveCall({ session }: { session: CallSession }) {
  // Приоритет канала: Интернет → E-kMesh (путь до Hub по ESP-NOW) → L-kMesh (путь по LoRa и нагрузка LoRa < 60 %).
  const [choice] = React.useState<ChannelChoice>(() => chooseCallChannel(useStore.getState().transportOnline !== false, session.mesh));
  const meshChannel = choice.channel === 'e-kmesh' || choice.channel === 'l-kmesh' ? choice.channel : null;
  const meshMode = meshChannel !== null;
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const minimized = useCallStore((st) => st.minimized);
  const chatId = session.chatId;
  const chatType = session.chatType;
  const joinId = session.joinId;
  const title = session.title || 'Аудиозвонок';
  const barLabel = chatType === 'group' ? 'Групповой звонок' : title;
  // Кнопка «Назад» на Android сворачивает звонок, а не завершает.
  React.useEffect(() => {
    if (minimized) return undefined;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      useCallStore.getState().setMinimized(true);
      return true;
    });
    return () => sub.remove();
  }, [minimized]);

  const [phase, setPhase] = React.useState<CallPhase | 'starting' | 'ended'>('starting');
  const [participants, setParticipants] = React.useState<CallParticipantView[]>([]);
  const [muted, setMuted] = React.useState(false);
  const [speaker, setSpeaker] = React.useState(Platform.OS !== 'web'); // на смартфонах по умолчанию громкая связь; выключение — разговорный динамик
  const [seconds, setSeconds] = React.useState(0);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [audioOpen, setAudioOpen] = React.useState(false);
  const [chatAvatar, setChatAvatar] = React.useState<AvatarInfo | null>(null);
  // Аватарки участников чата: экран звонка сопоставляет их с identity участников комнаты.
  const [memberAvatars, setMemberAvatars] = React.useState<Record<string, AvatarInfo | null>>({});
  const [screenShare, setScreenShare] = React.useState<ScreenShareState>({ supported: false, active: false });
  // Камера 1:1: живые видеотреки, намерение пользователя и занятость захвата.
  const [camera, setCamera] = React.useState<CallVideoState>({ local: null, remote: null });
  const [cameraWanted, setCameraWanted] = React.useState(false);
  const [cameraBusy, setCameraBusy] = React.useState(false);
  // Резервный kMesh-канал, когда интернет пропал посреди звонка (и честная строка о сети).
  const [fallbackChannel, setFallbackChannel] = React.useState<'e-kmesh' | 'l-kmesh' | null>(null);
  const [netNote, setNetNote] = React.useState('');
  const link = useCallQuality((s) => s.link);
  // Маршрут вывода звука (динамик/разговорный/Bluetooth/гарнитура) — API комнаты от аудио-слоя.
  const [routeOpen, setRouteOpen] = React.useState(false);
  const [routes, setRoutes] = React.useState<AudioRoute[]>([]);
  const [routeId, setRouteId] = React.useState('');
  // Администрация группы (владелец / админ / модератор) может мутить участников у всех.
  const [canModerate, setCanModerate] = React.useState(false);
  React.useEffect(() => {
    if (!chatId) return undefined;
    let alive = true;
    void api.getChat(chatId).then((c) => {
      if (!alive) return;
      setChatAvatar(c.avatar ?? null);
      const members = (c as unknown as { members?: ChatMember[] }).members ?? [];
      const map: Record<string, AvatarInfo | null> = {};
      for (const m of members) map[m.userId] = m.avatar ?? null;
      setMemberAvatars(map);
      const role = (c as unknown as { myRole?: string }).myRole;
      setCanModerate(role === 'owner' || role === 'admin' || role === 'moderator');
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [chatId]);
  const [error, setError] = React.useState('');
  const loraCallRef = React.useRef(false);
  const roomRef = React.useRef<CallRoomHandle | null>(null);
  const unbindScreenRef = React.useRef<(() => void) | null>(null);
  const unbindCameraRef = React.useRef<(() => void) | null>(null);
  const cameraWantedRef = React.useRef(false);
  const cameraBusyRef = React.useRef(false);
  // Звонок ушёл на kMesh из-за потери интернета: не даём обработчику обрыва перезайти в LiveKit.
  const meshFallbackRef = React.useRef(false);
  const switchingRef = React.useRef(false);
  const meshRef = React.useRef<MeshVoiceHandle | null>(null);
  const callIdRef = React.useRef('');
  // Постоянный голосовой топик группы: звонок не создаётся, комната принадлежит топику.
  const topicRef = React.useRef('');
  const connectedAtRef = React.useRef(0);
  const closedRef = React.useRef(false);
  const speakerRef = React.useRef(Platform.OS !== 'web');
  const isDirect = chatType === 'direct';
  const isDirectRef = React.useRef(isDirect);
  const sawPeerRef = React.useRef(false);
  const setActiveCallId = useCallStore((s) => s.setActiveCallId);
  const activeCallId = useCallStore((s) => s.activeCallId);

  const leave = React.useCallback(
    async (endForAll: boolean, silent = false) => {
      if (closedRef.current) return;
      closedRef.current = true;
      stopLoop();
      if (connectedAtRef.current) playCallLeave();
      setPhase('ended');
      const id = callIdRef.current;
      unbindScreenRef.current?.();
      unbindScreenRef.current = null;
      unbindCameraRef.current?.();
      unbindCameraRef.current = null;
      cameraWantedRef.current = false;
      setCameraWanted(false);
      setCamera({ local: null, remote: null });
      await roomRef.current?.disconnect();
      roomRef.current = null;
      meshRef.current?.stop();
      meshRef.current = null;
      meshFallbackRef.current = false;
      useCallQuality.getState().reset();
      if (id && meshMode && !silent) void api.callMeshLeave(id).catch(() => undefined);
      setActiveCallId(null);
      if (topicRef.current && !silent) void api.topicVoiceLeave(topicRef.current).catch(() => undefined);
      else if (id && !silent) void api.callEnd(id).catch(() => undefined);
      void endForAll;
      if (silent) {
        // Звонок продолжается на другом устройстве аккаунта.
        useCallStore.getState().setMinimized(false);
        useCallStore.getState().closeCall();
      } else if (isDirectRef.current) {
        // Личный звонок: показываем экран «Звонок завершён» 2 секунды и закрываем.
        useCallStore.getState().setMinimized(false);
        setTimeout(() => useCallStore.getState().closeCall(), 2000);
      } else {
        useCallStore.getState().closeCall();
      }
    },
    [setActiveCallId],
  );

  // Выход из звонка, запрошенный из UI вне самого экрана (например, карточка голосового топика).
  const leaveRequested = useCallStore((s) => s.leaveRequested);
  React.useEffect(() => {
    if (leaveRequested) void leave(false);
  }, [leaveRequested, leave]);

  // Подключение к комнате LiveKit; при обрыве (свернули браузер/PWA, пропала сеть, система усыпила приложение)
  // звонок не завершается, а переподключается с новым токеном.
  const rejoinRef = React.useRef<() => void>(() => undefined);
  const rejoiningRef = React.useRef(false);

  // Демонстрация экрана: подписка на видеотрек комнаты (свой или удалённый).
  // CallStage получает готовый viewer, а Sharer остаётся подсвечен именем в панели.
  const bindScreenShare = React.useCallback((room: CallRoomHandle) => {
    unbindScreenRef.current?.();
    unbindScreenRef.current = null;
    setScreenShare({ supported: canShareScreen, active: false });
    unbindScreenRef.current = room.onScreenShareTrack((info) => {
      if (!info) {
        setScreenShare((s) => (s.active ? { supported: canShareScreen, active: false } : s));
        return;
      }
      setScreenShare({
        supported: canShareScreen,
        active: true,
        viewerName: info.local ? undefined : info.participantName,
        viewer: <ScreenShareView info={info} />,
      });
    });
  }, []);

  // Камера: подписка на видеотреки (своё превью и видео собеседника).
  const bindCamera = React.useCallback((room: CallRoomHandle) => {
    unbindCameraRef.current?.();
    unbindCameraRef.current = null;
    unbindCameraRef.current = room.onVideoTracks(setCamera);
  }, []);

  const joinWith = React.useCallback(
    async (url: string, token: string) => {
      const room = await joinCallRoom({
        url,
        token,
        onParticipants: (list) => !closedRef.current && setParticipants(list),
        onPhase: (p, reason) => {
          if (closedRef.current) return;
          if (p === 'connected' && !connectedAtRef.current) { connectedAtRef.current = Date.now(); useCallStore.getState().setConnectedAt(connectedAtRef.current); playCallConnect(); }
          if (p === 'disconnected') {
            if (reason) console.warn('[call] disconnected', reason);
            // Тот же аккаунт вошёл на другом устройстве — тихо выходим.
            if (reason === 'duplicate') void leave(false, true);
            else rejoinRef.current();
            return;
          }
          setPhase(p);
        },
      });
      bindScreenShare(room);
      bindCamera(room);
      return room;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [leave, bindScreenShare, bindCamera],
  );
  rejoinRef.current = () => {
    if (rejoiningRef.current || closedRef.current || meshMode || meshFallbackRef.current) {
      if (meshMode && !closedRef.current) void leave(false);
      return;
    }
    rejoiningRef.current = true;
    setPhase('reconnecting');
    void (async () => {
      // Долгий таймаут: кратковременный обрыв (смена Wi-Fi ↔ сотовая) не завершает звонок,
      // но 60 секунд без восстановления считаем потерей звонка.
      const deadline = Date.now() + 60_000;
      try {
        await roomRef.current?.disconnect().catch(() => undefined);
        roomRef.current = null;
        for (let i = 0; i < 40 && !closedRef.current; i += 1) {
          if (meshFallbackRef.current) return; // голос уже ушёл на kMesh
          if (Date.now() > deadline) break;
          await new Promise((r) => setTimeout(r, i < 3 ? 1500 : 4000));
          if (closedRef.current || meshFallbackRef.current) return;
          try {
            const res = (topicRef.current
              ? await api.topicVoiceJoin(topicRef.current, { sessionKey: session.key })
              : await api.callJoin(callIdRef.current, session.key)) as unknown as { server?: { url: string }; token?: string };
            if (!res.server || !res.token) throw new Error('no_token');
            const room = await joinWith(res.server.url, res.token);
            // Пока подключались, голос мог уйти на kMesh: вторую комнату не оставляем.
            if (closedRef.current || meshFallbackRef.current) { await room.disconnect(); return; }
            roomRef.current = room;
            void room.setSpeaker(speakerRef.current);
            setPhase('connected');
            return;
          } catch (e) {
            const code = e instanceof Error ? e.message : String(e);
            if (/call_ended|call_forbidden|not_found|call_full/.test(code)) { void leave(false); return; }
          }
        }
        if (!meshFallbackRef.current) void leave(false);
      } finally {
        rejoiningRef.current = false;
      }
    })();
  };

  // --- Устойчивость звонка к смене сети ---
  // NetInfo сообщает о смене Wi-Fi ↔ сотовая и о потере интернета. При смене типа сети LiveKit
  // переподключается сам (RoomEvent.Reconnecting/Reconnected → «переподключение…»), звонок не
  // завершается. Если интернет пропал совсем, а носимый модуль доступен, голос автоматически
  // уходит на kMesh; когда интернет вернётся — возвращаемся в интернет-комнату.
  const netRef = React.useRef<{ internet: boolean }>({ internet: true });
  const netLostRef = React.useRef<() => void>(() => undefined);
  const netBackRef = React.useRef<() => void>(() => undefined);
  const startMeshFallbackRef = React.useRef<(channel: 'e-kmesh' | 'l-kmesh') => Promise<void>>(async () => undefined);
  const switchBackRef = React.useRef<() => Promise<void>>(async () => undefined);

  React.useEffect(() => {
    let alive = true;
    let unsub: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    // Последнее состояние, о котором уже сообщили обработчику: серия событий об одном обрыве
    // не должна «съедать» переход (сравниваем с ним, а не с предыдущим сырым событием).
    let notifiedInternet = true;
    const apply = (s: { isConnected?: boolean | null; isInternetReachable?: boolean | null }) => {
      if (!alive) return;
      // Смена Wi-Fi ↔ сотовая при живом интернете сюда не попадает как «потеря»: LiveKit
      // переподключается сам, а запасной kMesh-путь включается только при реальном обрыве.
      const internet = s.isConnected !== false && s.isInternetReachable !== false;
      netRef.current = { internet };
      if (timer) clearTimeout(timer);
      // При переключении сети события приходят пачкой: даём 1.5 с устояться.
      timer = setTimeout(() => {
        if (!alive) return;
        const now = netRef.current;
        if (now.internet === notifiedInternet) return;
        notifiedInternet = now.internet;
        if (now.internet) netBackRef.current();
        else netLostRef.current();
      }, 1500);
    };
    // Динамический импорт: в старой нативной сборке без линка модуля звонок не должен падать.
    void import('@react-native-community/netinfo')
      .then((mod) => {
        if (!alive) return;
        const NetInfo = mod.default;
        unsub = NetInfo.addEventListener(apply);
        void NetInfo.fetch().then(apply).catch(() => undefined);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      unsub?.();
    };
  }, []);

  // --- Камера 1:1: включается только после ответа собеседника ---
  const peerHere = participants.some((p) => !p.local);
  const peerHereRef = React.useRef(false);
  peerHereRef.current = peerHere;
  const cameraSupported = isDirect && !meshMode && fallbackChannel === null && phase !== 'ended';
  const cameraSupportedRef = React.useRef(false);
  cameraSupportedRef.current = cameraSupported;

  const enableCameraRef = React.useRef<() => Promise<void>>(async () => undefined);
  enableCameraRef.current = async () => {
    if (cameraBusyRef.current || closedRef.current) return;
    const room = roomRef.current;
    if (!room) return;
    cameraBusyRef.current = true;
    setCameraBusy(true);
    try {
      await room.setCamera(true);
    } catch (e) {
      const code = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
      console.warn('[call] camera failed', code);
      cameraWantedRef.current = false;
      setCameraWanted(false);
      // Честно: звонок продолжается без видео.
      useStore.getState().pushToast({
        kind: 'info',
        message: /NotAllowed|Permission|denied/i.test(code) ? 'Нет доступа к камере. Продолжаем аудиозвонок' : 'Камера недоступна. Продолжаем аудиозвонок',
      });
    } finally {
      cameraBusyRef.current = false;
      setCameraBusy(false);
    }
  };
  const toggleCamera = () => {
    if (!cameraSupportedRef.current) {
      useStore.getState().pushToast({ kind: 'info', message: 'Видео доступно только в личном интернет-звонке' });
      return;
    }
    if (cameraWantedRef.current) {
      cameraWantedRef.current = false;
      setCameraWanted(false);
      void roomRef.current?.setCamera(false).catch(() => undefined);
      return;
    }
    cameraWantedRef.current = true;
    setCameraWanted(true);
    // Собеседник ещё не принял звонок: камеру включим после ответа (эффект ниже).
    if (peerHereRef.current) void enableCameraRef.current();
  };
  // Ответ собеседника пришёл, а камера была запрошена раньше — включаем сейчас.
  React.useEffect(() => {
    if (!cameraWanted || camera.local || cameraBusy || !peerHere) return;
    void enableCameraRef.current();
  }, [cameraWanted, camera.local, cameraBusy, peerHere]);
  const switchCamera = () => {
    void roomRef.current?.switchCamera().catch(() => {
      useStore.getState().pushToast({ kind: 'info', message: 'Не удалось переключить камеру' });
    });
  };

  // --- Автоматический переход на kMesh при потере интернета и обратно ---
  netLostRef.current = () => {
    if (closedRef.current || meshMode || meshFallbackRef.current || switchingRef.current) return;
    if (!callIdRef.current || topicRef.current) {
      setNetNote('Нет интернета');
      return;
    }
    const pick = chooseCallChannel(false, false);
    // Без интернета выбор не может быть «internet», но тип этого не знает.
    if (!pick.channel || pick.channel === 'internet') {
      setNetNote('Интернет пропал · шлюз недоступен');
      return;
    }
    void startMeshFallbackRef.current(pick.channel);
  };
  netBackRef.current = () => {
    if (closedRef.current) return;
    if (!meshFallbackRef.current) {
      setNetNote('');
      return;
    }
    if (switchingRef.current) return;
    void switchBackRef.current();
  };

  startMeshFallbackRef.current = async (channel) => {
    if (meshFallbackRef.current || switchingRef.current || closedRef.current) return;
    switchingRef.current = true;
    const roomBefore = roomRef.current;
    try {
      // Пока поднимаем mesh-голос, микрофон LiveKit молчит: иначе два захвата конкурируют.
      await roomBefore?.setMuted(true).catch(() => undefined);
      const res = await api.callMeshJoin(callIdRef.current, callBitrate(channel), channel, session.key);
      // Сначала помечаем переход: обработчик обрыва комнаты не должен начать переподключение.
      meshFallbackRef.current = true;
      await roomBefore?.disconnect().catch(() => undefined);
      roomRef.current = null;
      const handle = await startMeshVoice({ callId: callIdRef.current, ...res.mesh, channel }, () => showRemoteRef.current());
      if (closedRef.current) {
        handle.stop();
        return;
      }
      meshRef.current = handle;
      // Видео через kMesh не идёт: камеру выключаем и убираем превью.
      cameraWantedRef.current = false;
      setCameraWanted(false);
      unbindCameraRef.current?.();
      unbindCameraRef.current = null;
      setCamera({ local: null, remote: null });
      setFallbackChannel(channel);
      setPhase('connected');
      useCallQuality.getState().setLink('mesh');
      useStore.getState().pushToast({ kind: 'info', message: `Интернет пропал: звонок продолжается через kMesh (${channel === 'l-kmesh' ? 'LoRa' : 'ESP-NOW'})` });
      // Интернет мог вернуться, пока мы переключались (событие уже было проигнорировано) — догоняем.
      if (netRef.current.internet) setTimeout(() => netBackRef.current(), 800);
    } catch (e) {
      console.warn('[call] mesh fallback failed', e instanceof Error ? e.message : String(e));
      meshFallbackRef.current = false;
      setFallbackChannel(null);
      // Звонок завершён сервером, пока мы были в сети/без неё: дальше держаться не за что.
      const code = e instanceof Error ? e.message : String(e);
      if (/call_ended|call_forbidden|not_found|call_full/.test(code)) {
        void leave(false);
        return;
      }
      setNetNote('Интернет пропал · переподключение…');
      useCallQuality.getState().setLink('reconnecting');
      // Комната могла быть уже закрыта: возвращаемся в LiveKit, когда завершится текущая попытка.
      setTimeout(() => {
        if (!roomRef.current && !closedRef.current && !meshFallbackRef.current) rejoinRef.current();
      }, 1500);
    } finally {
      switchingRef.current = false;
    }
  };

  switchBackRef.current = async () => {
    if (!meshFallbackRef.current || switchingRef.current || closedRef.current) return;
    switchingRef.current = true;
    setNetNote('Интернет вернулся · подключаемся…');
    try {
      // Пока подключаемся, mesh-голос глушим: не два источника звука в наушниках.
      meshRef.current?.setMuted(true);
      const res = await api.callJoin(callIdRef.current, session.key);
      const room = await joinWith(res.server.url, res.token);
      if (closedRef.current) {
        await room.disconnect();
        return;
      }
      roomRef.current = room;
      void room.setSpeaker(speakerRef.current);
      meshRef.current?.stop();
      meshRef.current = null;
      void api.callMeshLeave(callIdRef.current).catch(() => undefined);
      meshFallbackRef.current = false;
      setFallbackChannel(null);
      setNetNote('');
      setPhase('connected');
      useCallQuality.getState().setLink('online');
      useStore.getState().pushToast({ kind: 'info', message: 'Интернет вернулся: снова в интернет-звонке' });
    } catch (e) {
      console.warn('[call] switch back failed', e instanceof Error ? e.message : String(e));
      const code = e instanceof Error ? e.message : String(e);
      if (/call_ended|call_forbidden|not_found|call_full/.test(code)) {
        void leave(false);
        return;
      }
      meshRef.current?.setMuted(false);
      setPhase('connected');
      setNetNote('kMesh · интернет вернулся, повторяем подключение…');
    } finally {
      switchingRef.current = false;
    }
  };

  // Запуск: исходящий звонок (start) или вход в чужой (join). Hub возвращает сервер и токен.
  React.useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (chatType === 'channel') {
        setError('Звонки в каналах недоступны');
        setPhase('ended');
        return;
      }
      if (!choice.channel) {
        setError(choice.reason);
        setPhase('ended');
        return;
      }
      try {
        type StartRes = Awaited<ReturnType<typeof api.callStart>>;
        let res: StartRes | null = null as StartRes | null;
        if (session.topicId) {
          // Голосовой топик группы: пустой канал, телефон никому не звонит, комната создаётся при первом входе.
          const t = await api.topicVoiceJoin(session.topicId, { sessionKey: session.key, serverId: meshMode || callFlag('nopick') ? undefined : await pickReachableServer() });
          if (t.callId) {
            // Автоматический топик группового звонка — обычный звонок.
            res = (meshMode ? { callId: t.callId } : await api.callJoin(t.callId, session.key)) as unknown as StartRes;
          } else if (t.server && t.token) {
            topicRef.current = session.topicId;
            res = { ok: true, callId: `topic:${session.topicId}`, server: t.server, roomName: t.roomName ?? '', token: t.token, members: [] } as unknown as StartRes;
          } else {
            throw new Error('topic_unavailable');
          }
        } else {
          // Без интернета вход в чужой звонок — один запрос по радио: callMeshJoin делает всё сразу.
          res = (joinId ? (meshMode ? { callId: joinId } : await api.callJoin(joinId, session.key)) : await api.callStart({ chatId: chatId || undefined, channel: meshChannel ?? 'internet', serverId: meshChannel || callFlag('nopick') ? undefined : await pickReachableServer(), sessionKey: session.key, mesh: meshChannel ? { bitrate: callBitrate(meshChannel), channel: meshChannel === 'l-kmesh' ? 'l-kmesh' : 'e-kmesh' } : undefined })) as unknown as StartRes;
        }

        if (cancelled || !res) return;
        callIdRef.current = res.callId;
        setActiveCallId(res.callId);
        useCallStore.getState().setIncoming(null);
        if (meshMode) {
          // E-kMesh: голос идёт Codec2 через модуль, комната LiveKit подключается шлюзом на сервере.
          const m = res.mesh
            ? { mesh: res.mesh, peers: res.peers }
            : await api.callMeshJoin(res.callId, callBitrate(meshChannel!), meshChannel === 'l-kmesh' ? 'l-kmesh' : 'e-kmesh', session.key);
          meshRef.current = await startMeshVoice({ callId: res.callId, ...m.mesh, channel: meshChannel === 'l-kmesh' ? 'l-kmesh' : 'e-kmesh' }, () => {
            // Через kMesh нет списка комнаты: услышали голос — значит собеседник в звонке.
            showRemoteRef.current();
          });
          loraCallRef.current = meshChannel === 'l-kmesh';
          connectedAtRef.current = Date.now();
          useCallStore.getState().setConnectedAt(connectedAtRef.current);
          playCallConnect();
          setPhase('connected');
          setParticipants((cur) => [{ id: 'me', name: 'Вы', local: true, speaking: false, muted: false, level: 0, volume: 1, modMuted: false }, ...cur.filter((x) => !x.local)]);
          // Отвечаем на личный звонок: звонящий уже в нём. Звоним сами — собеседник мог ответить раньше, чем мы вошли.
          if (isDirect && (joinId || (m.peers ?? 0) > 0)) showRemoteRef.current();
          return;
        }
        const room = await joinWith(res.server.url, res.token);
        if (cancelled) {
          await room.disconnect();
          return;
        }
        roomRef.current = room;
        // Применяем выбранный режим вывода сразу после подключения (по умолчанию — громкая связь).
        void room.setSpeaker(speakerRef.current);
      } catch (e) {
        if (cancelled) return;
        const code = e instanceof Error ? e.message : String(e);
        const known = Object.keys(ERRORS).find((k) => code.includes(k));
        console.warn('[call] start failed', code);
        const offline = /network|failed to fetch|timeout|abort|load failed/i.test(code);
        setError(known ? ERRORS[known] : /mesh_audio_native_unsupported/.test(code) ? 'Голос через E-kMesh на телефонах пока недоступен: используйте интернет или web-клиент' : /no_module_bound/.test(code) ? 'К аккаунту не привязан носимый модуль' : offline ? 'Нет связи с сервером. Без интернета звонок возможен через E-kMesh при подключённом носимом модуле' : Platform.OS === 'web' && /permission|NotAllowed/i.test(code) ? 'Разрешите доступ к микрофону в браузере' : `Не удалось начать звонок: ${code}`);
        setPhase('ended');
        if (topicRef.current) void api.topicVoiceLeave(topicRef.current).catch(() => undefined);
        else if (callIdRef.current) void api.callEnd(callIdRef.current).catch(() => undefined);
        setActiveCallId(null);
      }
    })();
    return () => {
      cancelled = true;
      if (!closedRef.current) {
        closedRef.current = true;
        void roomRef.current?.disconnect();
        meshRef.current?.stop();
        const id = callIdRef.current;
        setActiveCallId(null);
        if (topicRef.current) void api.topicVoiceLeave(topicRef.current).catch(() => undefined);
        else if (id) void api.callEnd(id).catch(() => undefined);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Звонок в фоне: на Android — foreground service с микрофоном, на web — wake lock и MediaSession, в Windows — блок сна.
  React.useEffect(() => {
    if (phase !== 'connected' && phase !== 'reconnecting') return undefined;
    if (callFlag('nokeep')) return undefined;
    return startCallKeepAlive({ title, onHangup: () => void leave(true), onMute: () => void toggleMuteRef.current() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase === 'connected' || phase === 'reconnecting']);

  // Звонок перехвачен другим устройством этого аккаунта — тихо выходим (сервер уже знает).
  const replacedCallId = useCallStore((st) => st.replacedCallId);
  React.useEffect(() => {
    if (replacedCallId && replacedCallId === callIdRef.current && !closedRef.current) {
      useCallStore.setState({ replacedCallId: null });
      void leave(false, true);
    }
  }, [replacedCallId, leave]);

  // Сервер завершил звонок (владелец или пустая комната) — выходим.
  React.useEffect(() => {
    if (callIdRef.current && activeCallId === null && !closedRef.current && phase !== 'starting') void leave(false);
  }, [activeCallId, leave, phase]);

  // LoRa — не больше 20 минут в час на человека. Считается только время, пока путь до шлюза действительно идёт через
  // LoRa: модули сами уводят голос на ESP-NOW, когда такой путь появляется.
  React.useEffect(() => {
    if (phase !== 'connected' || !meshMode) return undefined;
    let pending = 0;
    const timer = setInterval(() => {
      const link = getMeshLinkState();
      const iface = link?.loraPath ? 1 : link?.gwIface;
      if (iface === 1 || (iface !== 0 && loraCallRef.current)) pending += 5;
      if (pending < 15) return;
      const seconds = pending;
      pending = 0;
      void api
        .callMeshLora(callIdRef.current, seconds)
        .then((r) => {
          if (r.leftSec > 0) return;
          useStore.getState().pushToast({ kind: 'info', message: 'Лимит звонков по LoRa — 20 минут в час — исчерпан' });
          void leave(true);
        })
        .catch(() => {
          pending += seconds;
        });
    }, 5000);
    return () => clearInterval(timer);
  }, [phase, leave, meshMode]);

  React.useEffect(() => {
    if (phase !== 'connected') return undefined;
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - connectedAtRef.current) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [phase]);

  // Личный звонок: собеседник появился в комнате — запоминаем; если потом остались одни, считаем звонок сброшенным.
  React.useEffect(() => {
    if (!isDirect) return undefined;
    const others = participants.filter((p) => !p.local).length;
    if (others > 0) { sawPeerRef.current = true; return undefined; }
    if (!sawPeerRef.current || phase !== 'connected') return undefined;
    const t = setTimeout(() => { if (!closedRef.current) void leave(false); }, 1500);
    return () => clearTimeout(t);
  }, [participants, isDirect, phase, leave]);

  // Исходящий личный звонок: гудки ожидания, пока собеседник не вошёл.
  React.useEffect(() => {
    const waiting = isDirect && !joinId && phase === 'connected' && !sawPeerRef.current && !participants.some((p) => !p.local);
    if (waiting) startLoop('ringback');
    else stopLoop('ringback');
    return undefined;
  }, [isDirect, joinId, phase, participants]);
  React.useEffect(() => () => stopLoop('ringback'), []);

  const showRemoteRef = React.useRef<() => void>(() => undefined);
  showRemoteRef.current = () => {
    setParticipants((cur) => (cur.some((x) => x.id === 'remote') ? cur : [...cur, { id: 'remote', name: (isDirect && session.title) || 'Собеседник', local: false, speaking: false, muted: false, level: 0, volume: 1, modMuted: false }]));
  };
  const peerJoinedCallId = useCallStore((st) => st.peerJoinedCallId);
  React.useEffect(() => {
    if (meshMode && phase === 'connected' && peerJoinedCallId && peerJoinedCallId === callIdRef.current) showRemoteRef.current();
  }, [meshMode, phase, peerJoinedCallId]);

  const toggleMuteRef = React.useRef<() => Promise<void>>(async () => undefined);
  const toggleMute = async () => {
    const next = !muted;
    setMuted(next);
    playMic(!next);
    await roomRef.current?.setMuted(next);
    meshRef.current?.setMuted(next);
  };
  toggleMuteRef.current = toggleMute;
  const setVolume = (id: string, v: number) => roomRef.current?.setParticipantVolume(id, v);
  const modMute = (id: string, muted: boolean) => {
    const op = topicRef.current
      ? api.topicVoiceModerate(topicRef.current, id, muted)
      : api.callModerate(callIdRef.current, id, muted);
    void op.catch(() => undefined);
    // Состояние придёт от LiveKit (ParticipantPermissionsChanged); показываем сразу.
    setParticipants((list) => list.map((p) => (p.id === id ? { ...p, modMuted: muted } : p)));
  };
  const toggleSpeaker = async () => {
    const next = !speaker;
    setSpeaker(next);
    speakerRef.current = next;
    await roomRef.current?.setSpeaker(next);
  };
  const openRoute = async () => {
    setRouteOpen(true);
    setRouteId(roomRef.current?.getAudioRoute() ?? '');
    try {
      setRoutes(await (roomRef.current?.getAudioRoutes() ?? Promise.resolve([])));
    } catch {
      setRoutes([]);
    }
  };
  const pickRoute = async (id: string) => {
    setRouteId(id);
    setRouteOpen(false);
    await roomRef.current?.setAudioRoute(id).catch(() => undefined);
  };

  // Демонстрация экрана: web публикует видеотрек экрана через room.setScreenShare,
  // на iOS/Android захвата экрана нет — честно показываем «недоступно».
  const toggleScreenShare = async () => {
    if (screenShare.active) {
      const room = roomRef.current;
      try {
        await room?.setScreenShare(false);
      } catch { /* ниже вернём состояние */ }
      // Удалённую демонстрацию остановить нельзя — оставляем её на экране.
      setScreenShare((s) => (s.viewerName ? s : { supported: canShareScreen, active: false }));
      return;
    }
    if (!canShareScreen) {
      setScreenShare({
        supported: false,
        active: false,
        reason: Platform.OS === 'ios' ? 'На iPhone демонстрация экрана пока недоступна' : 'Демонстрация экрана недоступна на этом устройстве',
      });
      return;
    }
    const room = roomRef.current;
    if (!room) {
      setScreenShare({ supported: false, active: false, reason: 'Демонстрация экрана: звонок ещё не подключён' });
      return;
    }
    if (Platform.OS === 'android' && !(await androidProjectionReady())) {
      setScreenShare({ supported: false, active: false, reason: 'Демонстрация экрана станет доступна после обновления приложения' });
      return;
    }
    try {
      await room.setScreenShare(true);
      // viewer мог уже прийти из onScreenShareTrack — не затираем его.
      setScreenShare((s) => ({ ...s, supported: true, active: true, reason: undefined }));
    } catch (e) {
      const code = e instanceof Error ? e.message : String(e);
      setScreenShare({
        supported: true,
        active: false,
        reason: /native_unsupported/.test(code)
          ? 'На этом устройстве демонстрация экрана недоступна'
          : /NotAllowed|Permission/i.test(code)
            ? Platform.OS === 'android'
              ? 'Разрешите запись экрана в системном окне'
              : 'Разрешите доступ к экрану в браузере'
            : /screen_share_unsupported/.test(code)
              ? 'Устройство не поддерживает демонстрацию экрана'
              : 'Не удалось начать демонстрацию экрана',
      });
    }
  };

  const status =
    phase === 'starting' || phase === 'connecting'
      ? 'Соединение…'
      : phase === 'reconnecting'
        ? 'Переподключение…'
        : phase === 'connected'
          ? isDirect && !participants.some((p) => !p.local) && !sawPeerRef.current
          ? 'Ожидаем ответ собеседника'
          : fmt(seconds)
          : error || 'Звонок завершён';

  // Честная строка о сети: запасной kMesh-канал, переподключение после смены сети.
  const linkNote =
    netNote ||
    (fallbackChannel
      ? `kMesh · ${fallbackChannel === 'l-kmesh' ? 'LoRa' : 'ESP-NOW'}`
      : link === 'reconnecting' && phase !== 'reconnecting'
        ? 'Сеть переключается · переподключение…'
        : '');
  const cameraState: CameraState = {
    supported: cameraSupported,
    wanted: cameraWanted,
    busy: cameraBusy,
    local: camera.local,
    remote: camera.remote,
  };

  return (
    <>
      <CallMorph
        minimized={minimized}
        pill={
          <CallPill
            theme={theme}
            top={insets.top}
            label={barLabel}
            seconds={seconds}
            connected={phase === 'connected'}
            muted={muted}
            participants={participants.length}
            onExpand={() => useCallStore.getState().setMinimized(false)}
            onToggleMute={() => void toggleMute()}
            onEnd={() => void leave(true)}
          />
        }
      >
        <CallStage
          theme={theme}
          insets={insets}
          title={title}
          avatar={chatAvatar}
          avatars={memberAvatars}
          status={status}
          participants={participants}
          muted={muted}
          speaker={speaker}
          supportsSpeaker={supportsSpeakerToggle}
          supportsRoute={supportsAudioRouteSwitch}
          isDirect={isDirect}
          connected={phase === 'connected'}
          screenShare={screenShare}
          camera={cameraState}
          linkNote={linkNote}
          onMinimize={() => useCallStore.getState().setMinimized(true)}
          onOpenAudio={() => setAudioOpen(true)}
          onToggleMute={() => void toggleMute()}
          onToggleSpeaker={() => void toggleSpeaker()}
          onOpenRoute={() => void openRoute()}
          onEnd={() => void leave(true)}
          onSelectParticipant={setSelectedId}
          onToggleScreenShare={() => void toggleScreenShare()}
          onToggleCamera={toggleCamera}
          onSwitchCamera={switchCamera}
        />
      </CallMorph>
      <CallAudioSheet visible={audioOpen} onClose={() => setAudioOpen(false)} />
      <AudioRouteSheet
        visible={routeOpen}
        routes={routes}
        current={routeId}
        theme={theme}
        onPick={(id) => void pickRoute(id)}
        onClose={() => setRouteOpen(false)}
      />
      <ParticipantSheet
        participant={participants.find((p) => p.id === selectedId) ?? null}
        avatar={selectedId ? memberAvatars[selectedId] ?? null : null}
        canModerate={canModerate}
        onClose={() => setSelectedId(null)}
        onVolume={setVolume}
        onModMute={modMute}
      />
    </>
  );
}
