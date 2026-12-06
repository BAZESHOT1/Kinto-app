/**
 * Глобальный хост звонка: владеет жизненным циклом LiveKit/kMesh-звонка. Экран можно свернуть
 * (звонок продолжается), тогда сверху на всех экранах показывается зелёная полоса 10 px
 * с названием и таймером; нажатие разворачивает звонок на весь экран.
 */
import { playCallConnect, playCallLeave, playMic, startLoop, stopLoop } from './callSounds';
import React from 'react';
import { BackHandler, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../theme/useTheme';
import { api } from '../data/api';
import { Avatar } from '../components/Avatar';
import { useStore } from '../state/useStore';
import { useCallStore, type CallSession } from './callStore';
import { startMeshVoice, type MeshVoiceHandle } from './meshVoice';
import { supportsSpeakerToggle } from './audioSession';
import { startCallKeepAlive } from './callBackground';
import { ParticipantSheet } from './ParticipantSheet';
import { CallAudioSheet } from './CallAudioSheet';
import { callFlag } from './callFlags';
import { callBitrate } from './meshCodec';
import { chooseCallChannel, getMeshLinkState, type ChannelChoice } from './meshLinkState';
import {
  joinCallRoom,
  type CallParticipantView,
  type CallPhase,
  type CallRoomHandle,
} from './room';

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
  // Администрация группы (владелец / админ / модератор) может мутить участников у всех.
  const [canModerate, setCanModerate] = React.useState(false);
  React.useEffect(() => {
    if (chatType !== 'group' || !chatId) return undefined;
    let alive = true;
    void api.getChat(chatId).then((c) => {
      const role = (c as unknown as { myRole?: string }).myRole;
      if (alive) setCanModerate(role === 'owner' || role === 'admin' || role === 'moderator');
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [chatId, chatType]);
  const [error, setError] = React.useState('');
  const loraCallRef = React.useRef(false);
  const roomRef = React.useRef<CallRoomHandle | null>(null);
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
      await roomRef.current?.disconnect();
      roomRef.current = null;
      meshRef.current?.stop();
      meshRef.current = null;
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

  // Подключение к комнате LiveKit; при обрыве (свернули браузер/PWA, пропала сеть, система усыпила приложение)
  // звонок не завершается, а переподключается с новым токеном.
  const rejoinRef = React.useRef<() => void>(() => undefined);
  const rejoiningRef = React.useRef(false);
  const joinWith = React.useCallback(
    (url: string, token: string) =>
      joinCallRoom({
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
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [leave],
  );
  rejoinRef.current = () => {
    if (rejoiningRef.current || closedRef.current || meshMode) {
      if (meshMode && !closedRef.current) void leave(false);
      return;
    }
    rejoiningRef.current = true;
    setPhase('reconnecting');
    void (async () => {
      try {
        await roomRef.current?.disconnect().catch(() => undefined);
        roomRef.current = null;
        for (let i = 0; i < 40 && !closedRef.current; i += 1) {
          await new Promise((r) => setTimeout(r, i < 3 ? 1500 : 4000));
          if (closedRef.current) return;
          try {
            const res = (topicRef.current
              ? await api.topicVoiceJoin(topicRef.current, { sessionKey: session.key })
              : await api.callJoin(callIdRef.current, session.key)) as unknown as { server?: { url: string }; token?: string };
            if (!res.server || !res.token) throw new Error('no_token');
            const room = await joinWith(res.server.url, res.token);
            if (closedRef.current) { await room.disconnect(); return; }
            roomRef.current = room;
            void room.setSpeaker(speakerRef.current);
            setPhase('connected');
            return;
          } catch (e) {
            const code = e instanceof Error ? e.message : String(e);
            if (/call_ended|call_forbidden|not_found|call_full/.test(code)) { void leave(false); return; }
          }
        }
        void leave(false);
      } finally {
        rejoiningRef.current = false;
      }
    })();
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

  return (
    <>
      {minimized ? (
        <Pressable
          onPress={() => useCallStore.getState().setMinimized(false)}
          accessibilityRole="button"
          accessibilityLabel="Вернуться к звонку"
          style={[styles.bar, { top: insets.top }]}
        >
          <Text style={styles.barText} numberOfLines={1}>
            {barLabel}{phase === 'connected' ? `  ·  ${fmt(seconds)}` : phase === 'ended' ? '  ·  завершён' : '  ·  соединение…'}
          </Text>
        </Pressable>
      ) : null}
    <View style={[styles.root, { backgroundColor: theme.background, paddingTop: insets.top + 16, paddingBottom: insets.bottom + 16 }, minimized ? styles.hidden : null]} pointerEvents={minimized ? 'none' : 'auto'}>
      <Pressable
        onPress={() => useCallStore.getState().setMinimized(true)}
        accessibilityRole="button"
        accessibilityLabel="Свернуть звонок"
        style={[styles.minBtn, { top: insets.top + 12, backgroundColor: theme.surfaceElevated }]}
      >
        <Ionicons name="chevron-down" size={22} color={theme.textPrimary} />
      </Pressable>
      <Pressable
        onPress={() => setAudioOpen(true)}
        accessibilityRole="button"
        accessibilityLabel="Звук звонка: микрофон, громкость, подавление шума"
        style={[styles.audioBtn, { top: insets.top + 12, backgroundColor: theme.surfaceElevated }]}
      >
        <Ionicons name="options-outline" size={22} color={theme.textPrimary} />
      </Pressable>
      <CallAudioSheet visible={audioOpen} onClose={() => setAudioOpen(false)} />
      <View style={styles.header}>
        <Text style={{ color: theme.textPrimary, fontSize: 22, fontWeight: '800' }} numberOfLines={1}>{title}</Text>
        <Text style={{ color: phase === 'reconnecting' || error ? theme.warning : theme.accent, fontSize: 16, marginTop: 6 }}>{status}</Text>
      </View>

      <ScrollView contentContainerStyle={styles.grid} showsVerticalScrollIndicator={false}>
        {participants.map((p) => (
          <Pressable key={p.id} onPress={p.local ? undefined : () => setSelectedId(p.id)} disabled={p.local} accessibilityRole="button" accessibilityLabel={`Громкость: ${p.name}`} style={styles.cell}>
            <View
              style={[
                styles.ring,
                { borderColor: p.speaking ? theme.accent : 'transparent', transform: [{ scale: p.speaking ? 1.04 : 1 }] },
              ]}
            >
              <Avatar name={p.name} size={84} />
              {p.muted || p.modMuted ? (
                <View style={[styles.mutedBadge, { backgroundColor: theme.surfaceElevated }]}>
                  <Ionicons name="mic-off" size={14} color={p.modMuted ? theme.danger : theme.textSecondary} />
                </View>
              ) : null}
              {!p.local && p.volume !== 1 ? (
                <View style={[styles.volBadge, { backgroundColor: theme.surfaceElevated }]}>
                  <Text style={{ color: p.volume === 0 ? theme.danger : theme.textPrimary, fontSize: 10, fontWeight: '800' }}>{Math.round(p.volume * 100)}%</Text>
                </View>
              ) : null}
            </View>
            <Text style={{ color: theme.textPrimary, marginTop: 8, fontSize: 14 }} numberOfLines={1}>
              {p.local ? 'Вы' : p.name}
            </Text>
          </Pressable>
        ))}
      </ScrollView>
      <ParticipantSheet
        participant={participants.find((p) => p.id === selectedId) ?? null}
        canModerate={canModerate}
        onClose={() => setSelectedId(null)}
        onVolume={setVolume}
        onModMute={modMute}
      />

      <View style={styles.controls}>
        <Pressable
          onPress={() => void toggleMute()}
          accessibilityRole="button"
          accessibilityLabel={muted ? 'Включить микрофон' : 'Выключить микрофон'}
          style={[styles.btn, { backgroundColor: muted ? theme.textPrimary : theme.surfaceElevated }]}
        >
          <Ionicons name={muted ? 'mic-off' : 'mic'} size={26} color={muted ? theme.background : theme.textPrimary} />
        </Pressable>
        {supportsSpeakerToggle ? (
          <Pressable
            onPress={() => void toggleSpeaker()}
            accessibilityRole="button"
            accessibilityLabel={speaker ? "Выключить громкую связь (разговорный динамик)" : "Включить громкую связь"}
            style={[styles.btn, { backgroundColor: speaker ? theme.textPrimary : theme.surfaceElevated }]}
          >
            <Ionicons name="volume-high" size={26} color={speaker ? theme.background : theme.textPrimary} />
          </Pressable>
        ) : null}
        <Pressable
          onPress={() => void leave(true)}
          accessibilityRole="button"
          accessibilityLabel="Завершить звонок"
          style={[styles.btn, { backgroundColor: theme.danger }]}
        >
          <Ionicons name="call" size={26} color="#FFFFFF" style={{ transform: [{ rotate: '135deg' }] }} />
        </Pressable>
      </View>
    </View>
    </>
  );
}

const styles = StyleSheet.create({
  root: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 9990, elevation: 9990 },
  hidden: { display: 'none' },
  bar: { position: 'absolute', left: 0, right: 0, height: 10, backgroundColor: '#22C55E', zIndex: 9999, elevation: 9999, alignItems: 'center', justifyContent: 'center' },
  barText: { color: '#04210F', fontSize: 9, lineHeight: 10, fontWeight: '800', maxWidth: '90%' },
  audioBtn: { position: 'absolute', right: 16, width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', zIndex: 2 },
  minBtn: { position: 'absolute', left: 16, width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', zIndex: 2 },
  header: { alignItems: 'center', paddingHorizontal: 24, paddingTop: 12 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', padding: 24, gap: 18 },
  cell: { width: 112, alignItems: 'center' },
  ring: { borderWidth: 3, borderRadius: 999, padding: 3 },
  volBadge: { position: 'absolute', left: -2, bottom: 0, minWidth: 30, height: 20, paddingHorizontal: 4, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  mutedBadge: { position: 'absolute', right: 0, bottom: 0, width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  controls: { flexDirection: 'row', justifyContent: 'center', gap: 22, paddingHorizontal: 24 },
  btn: { width: 66, height: 66, borderRadius: 33, alignItems: 'center', justifyContent: 'center' },
});
