/**
 * Kinto client root: query/provider, realtime, auth-редиректы,
 * персист темы и сессии.
 */
import 'react-native-get-random-values';
import * as SplashScreen from 'expo-splash-screen';
import { installAppLog } from '../src/debug/appLog';
import { installCrashLogHandlers } from '../src/diagnostics/crashLog';

installAppLog();
installCrashLogHandlers();
import React, { useEffect } from 'react';
import { QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { Stack, useLocalSearchParams, usePathname, useRouter, useSegments } from 'expo-router';
import { ThemeProvider, DefaultTheme, DarkTheme } from '@react-navigation/native';
import { AppState, Platform, View } from 'react-native';

// Native splash: удерживаем на module scope (не в компоненте — иначе уже поздно),
// отпускает hideSplashOnce после темы+сессии+первого кадра. Web — no-op.
try {
  if (Platform.OS !== 'web') void SplashScreen.preventAutoHideAsync().catch(() => undefined);
} catch {
  /* нативный модуль недоступен (Expo Go/старый бинарник) — запуск без удержания */
}
import Head from 'expo-router/head';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { RealtimeBatcher } from '../src/transport/realtimeQueue';
import { useTheme, useThemeHydrated, markThemeHydrated } from '../src/theme/useTheme';
import { ACCENTS, type AccentName } from '../src/theme/theme';
import { useBodyBackground } from '../src/theme/useBodyBackground';
import { NeonBackground } from '../src/components/NeonBackground';
import { ToastHost } from '../src/components/Toast';
import { InAppNotifications } from '../src/components/InAppNotifications';
import { ErrorBoundary } from '../src/components/ErrorBoundary';
import { ModuleAutoBanner } from '../src/components/ModuleAutoBanner';
import { GlobalHotkeys } from '../src/components/GlobalHotkeys';
import { useSounds } from '../src/components/useSounds';
import { useHaptics } from '../src/components/useHaptics';
import { onMeshEnvelope } from '../src/modules/meshLink';
import { decryptEnvelopeAuto, postReceiptsInBackground, sendMessage } from '../src/data/messaging';
import { flushOutboxBatched } from '../src/mesh/OutboxSyncService';
import { takeUnsentMeshTexts, queueMeshTextForServer } from '../src/modules/meshLink';
import { onLongMessage } from '../src/data/longText';
import { invalidateStickerInfo } from '../src/data/stickers';
import { flushPeerPending, onPeerEvent } from '../src/modules/meshPeer';
import { flushKoinTraffic } from '../src/modules/trafficReport';
import { MESH_VOICE_MIME, parseMeshVoiceText } from '../src/data/voiceMesh';
import { isNonceSeen } from '../src/data/seenNonces';
import { bumpChatInList } from '../src/data/chatListPatch';
import { noteFeedReaction, prefetchFeedFirstPage } from '../src/components/feed/feedQuery';
import { queryClient } from '../src/data/queryClient';
import { useStore } from '../src/state/useStore';
import { kv } from '../src/crypto/storage';
import { handleCallIncomingEvent, useCallStore } from '../src/call/callStore';
import { api, apiBase, ensureAccessToken, getSession, setSession, initSession, wsUrl, wsFallbackUrl, type Envelope } from '../src/data/api';
import { loadCaches, loadProfileCaches, preloadMessageCaches, loadCachedMessages, saveMessages, getCachedMe, getCachedChatPreviews, findCachedChat } from '../src/data/cache';
import { showMeshLocalNotification } from '../src/push/local';
import { flushSignedOfflineBatch } from '../src/mesh/OfflineSyncService';
import { takeHandoffSession } from '../src/utils/secureContext';
import { runAfterFirstFrame, useAfterFirstFrame } from '../src/utils/deferStartup';
import { ModuleProvider } from '../src/modules/ModuleProvider';
import { previewTextOf } from '../src/data/voiceLabel';
import { LaunchSplash, SPLASH_EXIT_MS, SPLASH_MIN_VISIBLE_MS } from '../src/components/splash/LaunchSplash';
import { markSplashStepDone, useSplashCoreDone } from '../src/components/splash/splashProgress';

/**
 * Звонковый UI грузится лениво: CallHost тянет LiveKit, CallStage, групповую
 * сетку и аудио-слой, а нужны они только когда звонок реально открыт.
 * React.lazy начинает загрузку в момент монтирования (callHostReady после
 * первого кадра), поэтому стартовый граф модулей звонки не включает.
 */
const LazyCallHost = React.lazy(() =>
  import('../src/call/CallHost').then((module) => ({ default: module.CallHost })),
);

/** Одноразовое скрытие native splash: повторные вызовы (обычный путь + failsafe) безопасны. */
let splashHideAttempted = false;
function hideSplashOnce(): void {
  if (splashHideAttempted) return;
  splashHideAttempted = true;
  if (Platform.OS === 'web') return;
  try {
    void SplashScreen.hideAsync().catch(() => undefined);
  } catch {
    /* модуль недоступен / splash уже скрыт — не падаем */
  }
}

/* -------------------------------------------------------------- realtime -- */

/** Тост о заявках включён по умолчанию; на web отключается через localStorage. */
function isRequestsNotifyEnabled(): boolean {
  try {
    if (typeof localStorage === 'undefined') return true;
    return localStorage.getItem('sg:notify-requests') !== '0';
  } catch {
    return true;
  }
}

function RealtimeBridge() {
  const session = useStore((s) => s.session);
  const qc = useQueryClient();
  const router = useRouter();
  const pathname = usePathname();
  // Web: expo-router дописывает служебный ?__EXPO_ROUTER_key=… — убираем его из адресной строки.
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has('__EXPO_ROUTER_key')) return;
    url.searchParams.delete('__EXPO_ROUTER_key');
    window.history.replaceState(window.history.state, '', url.pathname + (url.search ? url.search : '') + url.hash);
  }, [pathname]);
  const sounds = useSounds();
  const haptics = useHaptics();

  // Актуальные значения для долгоживущего WebSocket-эффекта.
  const pathnameRef = React.useRef(pathname);
  pathnameRef.current = pathname;
  const soundsRef = React.useRef(sounds);
  soundsRef.current = sounds;
  const hapticsRef = React.useRef(haptics);
  hapticsRef.current = haptics;

  // При возврате приложения в активное состояние пробуем доотправить очередь.
  useEffect(() => {
    const flush = () => {
      if (!useStore.getState().transportOnline) return;
      // Сначала фиксируем подписанный батч (ESK), затем отправляем очередь
      // обычным путём. Обе операции идемпотентны по clientId.
      void flushSignedOfflineBatch()
        .catch(() => undefined)
        .then(() => flushOutboxBatched(useStore.getState().me?.username ?? getSession()?.username ?? ''))
        .then((result) => {
          if (result.sent) {
            void queryClient.invalidateQueries({ queryKey: ['chats'] });
            void queryClient.invalidateQueries({ queryKey: ['messages'], type: 'active' });
          }
        })
        .catch(() => undefined);
    };
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') flush();
    });
    // Периодический ретрай: сообщение могло не уйти при нестабильной сети.
    const timer = setInterval(flush, 45_000);
    return () => {
      sub.remove();
      clearInterval(timer);
    };
  }, []);

  // Автопереключение интернет ↔ mesh: при появлении сети досылаем outbox и
  // обновляем данные, при потере — сразу переводим API на mesh-туннель.
  useEffect(() => {
    let prev = useStore.getState().transportOnline;
    const unsub = useStore.subscribe((state) => {
      const online = state.transportOnline;
      if (online === prev) return;
      prev = online;
      if (online) {
        void flushOutboxBatched(state.me?.username ?? getSession()?.username ?? '')
          .then(() => {
            void queryClient.invalidateQueries({ queryKey: ['chats'] });
            void queryClient.invalidateQueries({ queryKey: ['messages'], type: 'active' });
          })
          .catch(() => undefined);
      } else {
        // Офлайн: перечитываем кэш; новые запросы уйдут через KMT.
        void queryClient.invalidateQueries({ queryKey: ['chats'] });
      }
    });
    return () => unsub();
  }, []);

  React.useEffect(() => {
    if (!session) return;
    let socket: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let fallbackTimer: ReturnType<typeof setInterval> | null = null;
    let firstConnect = true;
    // Счётчик неудачных попыток для exponential backoff; сбрасывается на onopen.
    let reconnectAttempt = 0;
    let lastFallbackAt = 0;
    let lastInboundAt = Date.now();
    // Когда Hub последний раз ответил по HTTP. Нужен, чтобы «мёртвый» WebSocket
    // не сбрасывал интернет-режим обратно в kMesh.
    let hubReachableAt = 0;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    let disposed = false;
    // Батчер WS-событий: создаётся при connect, гасится в cleanup эффекта.
    let realtimeQueue: RealtimeBatcher | null = null;

    /** Аккуратно патчим кэш списка чатов (активные и архив). */
    const patchChatLists = (chatId: string, patch: (chat: any) => any) => {
      qc.setQueriesData<any[]>({ queryKey: ['chats'] }, (prev) =>
        Array.isArray(prev) ? prev.map((c) => (c?.id === chatId ? patch(c) : c)) : prev,
      );
    };

    /** Патч чата и в списках, и в точечном кэше ['chat', id]. */
    const patchChatEverywhere = (chatId: string, patch: (chat: any) => any) => {
      patchChatLists(chatId, patch);
      const cached = qc.getQueryData<any>(['chat', chatId]);
      if (cached) qc.setQueryData(['chat', chatId], patch(cached));
    };

    /** Патч одного сообщения в кэше; false — сообщения в кэше нет. */
    const patchMessage = (chatId: string, messageId: string, patch: (m: any) => any): boolean => {
      const list = qc.getQueryData<any[]>(['messages', chatId]);
      if (!Array.isArray(list)) return false;
      let found = false;
      const next = list.map((m) => {
        if (m?.id === messageId) {
          found = true;
          return patch(m);
        }
        return m;
      });
      if (found) qc.setQueryData(['messages', chatId], next);
      return found;
    };

    const activeChatId = (): string | undefined => useStore.getState().activeChat?.id;

    /**
     * �зменение состава/ролей участников: точечно правим members, myRole и
     * membersCount, не перезапрашивая весь список чатов.
     */
    const applyMemberEvent = (
      type: 'chat_member_added' | 'chat_member_removed' | 'chat_member_role',
      event: any,
    ) => {
      const chatId = typeof event.chatId === 'string' ? event.chatId : '';
      if (!chatId) return;
      const uid =
        typeof event.userId === 'string'
          ? event.userId
          : typeof event.member?.userId === 'string'
            ? event.member.userId
            : '';
      const meId = getSession()?.userId;
      const cachedBefore = qc.getQueryData<any>(['chat', chatId]);

      patchChatEverywhere(chatId, (c) => {
        const hadMembers = Array.isArray(c?.members);
        const members: any[] = hadMembers ? c.members : [];
        let nextMembers = members;
        if (type === 'chat_member_added' && uid) {
          const incoming = event.member && typeof event.member === 'object'
            ? event.member
            : { userId: uid, role: event.role ?? 'member' };
          nextMembers = members.some((m) => m?.userId === uid)
            ? members.map((m) => (m?.userId === uid ? { ...m, ...incoming } : m))
            : [...members, incoming];
        } else if (type === 'chat_member_removed' && uid) {
          nextMembers = members.filter((m) => m?.userId !== uid);
        } else if (type === 'chat_member_role' && uid) {
          nextMembers = members.map((m) => (m?.userId === uid ? { ...m, role: event.role ?? m.role } : m));
        }

        const next: any = { ...c };
        if (hadMembers) {
          next.members = nextMembers;
          next.membersCount = nextMembers.length;
        }
        if (typeof event.membersCount === 'number') next.membersCount = event.membersCount;
        if (uid && uid === meId) {
          if (type === 'chat_member_role' && typeof event.role === 'string') next.myRole = event.role;
          if (type === 'chat_member_added' && typeof event.role === 'string') next.myRole = event.role;
        }
        return next;
      });

      // Меня исключили — убираем чат из кэша, чтобы не висеть на 404.
      if (type === 'chat_member_removed' && uid && uid === meId) {
        qc.setQueriesData<any[]>({ queryKey: ['chats'] }, (prev) =>
          Array.isArray(prev) ? prev.filter((c) => c?.id !== chatId) : prev,
        );
        qc.removeQueries({ queryKey: ['chat', chatId] });
        qc.removeQueries({ queryKey: ['messages', chatId] });
      } else if (cachedBefore && !Array.isArray(cachedBefore.members)) {
        // В кэше чата не было списка участников — точечно перечитаем только его.
        void qc.invalidateQueries({ queryKey: ['chat', chatId] });
      }
    };

    /** presence/user_online: обновляем online у direct-чата и профиля. */
    const applyPresence = (event: any) => {
      const userId =
        typeof event.userId === 'string'
          ? event.userId
          : typeof event.user?.userId === 'string'
            ? event.user.userId
            : '';
      if (!userId) return;
      const online =
        event.online === true ||
        event.online === 1 ||
        event.presence === 'online' ||
        event.status === 'online';
      const patch = (c: any) => {
        if (c?.type !== 'direct') return c;
        const members: any[] = Array.isArray(c?.members) ? c.members : [];
        if (!members.some((m) => m?.userId === userId)) return c;
        return {
          ...c,
          online,
          members: members.map((m) => (m?.userId === userId ? { ...m, online } : m)),
        };
      };
      qc.setQueriesData<any[]>({ queryKey: ['chats'] }, (prev) =>
        Array.isArray(prev) ? prev.map(patch) : prev,
      );
      const openId = activeChatId();
      if (openId) {
        const cached = qc.getQueryData<any>(['chat', openId]);
        if (cached) qc.setQueryData(['chat', openId], patch(cached));
      }
      // Профиль пользователя, если открыт: обновляем только его.
      const username = typeof event.username === 'string' ? event.username : '';
      if (username) {
        const profile = qc.getQueryData<any>(['profile', username]);
        if (profile) qc.setQueryData(['profile', username], { ...profile, online });
      }
    };

    /** module_status: обновляем индикатор транспорта и карточки модулей. */
    const applyModuleStatus = (event: any) => {
      const src = event.module && typeof event.module === 'object' ? event.module : event;
      const current = useStore.getState().transportModule;
      const gateway = typeof src.gateway === 'boolean' ? src.gateway : current?.gateway;
      const model = typeof src.model === 'string' ? src.model : current?.model ?? '';
      if (typeof gateway === 'boolean') {
        useStore.getState().setTransportModule({ gateway, model });
      }
      // Модули обновляем точечно и только если они уже загружены.
      void qc.invalidateQueries({ queryKey: ['modules'], type: 'active' });
    };

    /** Просмотры сообщения: патчим viewsCount по id. */
    const applyViews = (event: any) => {
      const chatId = typeof event.chatId === 'string' ? event.chatId : '';
      const messageId =
        typeof event.messageId === 'string'
          ? event.messageId
          : typeof event.id === 'string'
            ? event.id
            : '';
      const views = Number(event.viewsCount ?? event.views ?? event.count ?? event.total);
      if (chatId && messageId && Number.isFinite(views)) {
        const patched = patchMessage(chatId, messageId, (m) => ({ ...m, viewsCount: views }));
        if (!patched) void qc.invalidateQueries({ queryKey: ['messages', chatId] });
      } else if (chatId) {
        void qc.invalidateQueries({ queryKey: ['messages', chatId] });
      }
    };

    /** Мягкий догон после reconnect: только то, что могло устареть. */
    const catchUp = () => {
      void qc.invalidateQueries({ queryKey: ['chats'] });
      void qc.invalidateQueries({ queryKey: ['messages'], type: 'active' });
      void qc.invalidateQueries({ queryKey: ['requests'], type: 'active' });
      const id = activeChatId();
      if (id) void qc.invalidateQueries({ queryKey: ['chat', id] });
    };

    /**
     * Появился интернет: тексты, которые так и не ушли в модуль kMesh, отправляем по HTTP
     * (Hub дедуплицирует по clientId) и обновляем их в ленте — без «вечной» отправки.
     */
    const deliverStrandedMeshTexts = async () => {
      // Доставленное напрямую без Hub: досылаем на сервер и снимаем пометку «не на сервере».
      const author = useStore.getState().me?.username ?? getSession()?.username ?? '';
      await flushPeerPending(async (item) => {
        // Голосовое из peer-списка досылки — медиа с инлайн-аудио, а не текст-маркер:
        // маркер как текст Hub сохранил бы буквальной строкой, а не голосовым сообщением.
        const voice = parseMeshVoiceText(item.text);
        const saved = voice
          ? await sendMessage(
              item.chatId,
              {
                text: '',
                file: { id: 'inline', key: '', name: voice.name, mime: MESH_VOICE_MIME, size: Math.floor((voice.data.length * 3) / 4), duration: voice.seconds, data: voice.data },
              } as never,
              'media',
              author,
              { clientId: item.clientId, httpOnly: true },
            )
          : await sendMessage(item.chatId, { text: item.text }, 'text', author, { clientId: item.clientId, httpOnly: true });
        qc.setQueryData<any[]>(['messages', item.chatId], (prev) =>
          Array.isArray(prev) ? prev.map((m) => (m?.clientId === item.clientId ? { ...m, ...saved, unsynced: false, viaMesh: false, kmeshLabel: undefined } : m)) : prev,
        );
        return saved.delivered;
      }).catch(() => undefined);
      const items = takeUnsentMeshTexts();
      if (!items.length) return;
      const me = useStore.getState().me?.username ?? getSession()?.username ?? '';
      for (const item of items) {
        try {
          const saved = await sendMessage(item.chatId, { text: item.text }, 'text', me, { clientId: item.clientId, httpOnly: true });
          qc.setQueryData<any[]>(['messages', item.chatId], (prev) =>
            Array.isArray(prev)
              ? prev.map((m) =>
                  m && item.clientId && m.clientId === item.clientId
                    ? { ...m, ...saved, pending: !saved.delivered, delivered: saved.delivered, kmeshLabel: undefined }
                    : m,
                )
              : prev,
          );
        } catch {
          /* не вышло сейчас — вернём в очередь: уйдёт при следующем подключении */
          queueMeshTextForServer({ chatId: item.chatId, text: item.text, clientId: item.clientId });
        }
      }
    };

    /** Exponential backoff 2s → 30s с джиттером ±20%. */
    const scheduleReconnect = () => {
      if (disposed) return;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      const base = Math.min(30_000, 2_000 * 2 ** Math.min(reconnectAttempt, 4));
      const delay = Math.round(base * (0.8 + Math.random() * 0.4));
      reconnectAttempt += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        void connect();
      }, delay);
    };

    /**
     * Режим HTTP-опроса: пока WebSocket не поднимается (сеть режет соединения, прокси без upgrade),
     * приложение остаётся рабочим — раз в 5 с проверяет Hub и подтягивает свежие данные.
     */
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    const stopPolling = () => {
      if (pollTimer) clearInterval(pollTimer);
      pollTimer = null;
    };

    /** Hub ответил по REST: интернет точно есть, переключаемся с kMesh на HTTP. */
    const markHubOnline = () => {
      const wasOffline = !useStore.getState().transportOnline;
      hubReachableAt = Date.now();
      useStore.getState().setTransportKnown(true);
      useStore.getState().setTransportOnline(true);
      if (!wasOffline) return;
      // Как только интернет появился — сразу досылаем всё, что не ушло через kMesh.
      void deliverStrandedMeshTexts();
      void flushOutboxBatched(useStore.getState().me?.username ?? getSession()?.username ?? '').catch(() => undefined);
      catchUp();
    };

    /** Короткий health-запрос: не ждём 12-секундный таймаут API. */
    const probeHub = async (): Promise<boolean> => {
      try {
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), 4000) : null;
        const res = await fetch(`${apiBase}/health`, {
          cache: 'no-store',
          ...(controller ? { signal: controller.signal } : null),
        });
        if (timer) clearTimeout(timer);
        if (!res.ok) return false;
        markHubOnline();
        return true;
      } catch {
        return false;
      }
    };

    const pollTick = async () => {
      const wasOffline = !useStore.getState().transportOnline;
      const online = await probeHub();
      if (online) {
        if (wasOffline) catchUp();
      } else if (!socket || socket.readyState !== WebSocket.OPEN) {
        // Сокет уже открыт и живой — не сбрасываем режим из-за одного health-сбоя.
        useStore.getState().setTransportKnown(true);
        useStore.getState().setTransportOnline(false);
      }
    };

    const startPolling = () => {
      if (pollTimer || disposed) return;
      void pollTick();
      pollTimer = setInterval(() => void pollTick(), 5000);
    };

    const connect = async (fallbackToken?: string) => {
      if (disposed) return;
      // Если access-token истёк — обновляем до открытия сокета, иначе 401.
      // Сбой обновления токена (Hub перезапускается, сеть моргнула) не должен навсегда
      // останавливать переподключение: пока сессия жива, пробуем снова с backoff.
      let token: string | null | undefined;
      try {
        token = (await ensureAccessToken()) || fallbackToken;
      } catch {
        token = fallbackToken;
      }
      if (!token) {
        if (getSession()) scheduleReconnect();
        return;
      }
      let ws: WebSocket;
      try {
        // Нечётные попытки после сбоя идут напрямую к серверу (web): так обходим блокировки Cloudflare.
        const alt = reconnectAttempt > 0 && reconnectAttempt % 2 === 1 ? wsFallbackUrl(token) : null;
        ws = new WebSocket(alt ?? wsUrl(token));
      } catch {
        scheduleReconnect();
        return;
      }
      socket = ws;
      ws.onopen = () => {
        reconnectAttempt = 0;
        hubReachableAt = Date.now();
        stopPolling();
        void deliverStrandedMeshTexts();
        useStore.getState().setTransportKnown(true);
        useStore.getState().setTransportOnline(true);
        // Догон после переподключения: пока связи не было, события могли потеряться.
        if (!firstConnect) catchUp();
        firstConnect = false;
        void flushOutboxBatched(useStore.getState().me?.username ?? getSession()?.username ?? '')
          .then((result) => {
            if (!result.sent) return;
            void qc.invalidateQueries({ queryKey: ['chats'] });
          })
          .catch(() => undefined);
      };
      ws.onerror = () => {
        // Если REST только что отвечал — интернет есть, не откатываемся в kMesh
        // из-за проблем именно с WebSocket.
        if (Date.now() - hubReachableAt > 15_000) {
          useStore.getState().setTransportKnown(true);
          useStore.getState().setTransportOnline(false);
        }
      };
      ws.onclose = () => {
        if (socket === ws) socket = null;
        if (Date.now() - hubReachableAt > 15_000) {
          useStore.getState().setTransportKnown(true);
          useStore.getState().setTransportOnline(false);
        }
        // Два сбоя подряд — включаем опрос, чтобы приложение работало без сокета.
        if (reconnectAttempt >= 1) startPolling();
        scheduleReconnect();
      };
      const handleEvent = (event: any): void => {
        try {
          if (event.type === 'notice' && typeof event.body === 'string') {
            // Служебное уведомление от администрации (например, блокировка стикера).
            useStore.getState().pushToast({ kind: 'info', message: event.body });
            invalidateStickerInfo();
          } else if (event.type === 'support_updated') {
            // Админка поддержки: список обращений изменился (новое сообщение, закрытие/открытие).
            void qc.invalidateQueries({ queryKey: ['admin', 'support'] });
          } else if (event.type === 'message') void onEnvelope(event.message as Envelope);
          else if (event.type === 'message_delivered') {
            qc.setQueriesData<any>({ queryKey: ['messages', event.chatId] }, (prev: any) =>
              Array.isArray(prev) ? prev.map((m: any) => (m.id === event.messageId ? { ...m, delivered: true, pending: false, failed: false } : m)) : prev,
            );
          } else if (event.type === 'message_read') {
            qc.setQueriesData<any>({ queryKey: ['messages', event.chatId] }, (prev: any) =>
              Array.isArray(prev) ? prev.map((m: any) => (m.seq <= event.seq && m.mine ? { ...m, delivered: true, read: true, pending: false } : m)) : prev,
            );
            // Собственное прочтение обнуляет счётчик в списке чатов.
            if (event.userId && event.userId === getSession()?.userId) {
              qc.setQueriesData<any[]>({ queryKey: ['chats'] }, (prev) =>
                Array.isArray(prev)
                  ? prev.map((c) => (c?.id === event.chatId ? { ...c, unread: 0 } : c))
                  : prev,
              );
            }
          } else if (event.type === 'typing') {
            if (typeof event.chatId === 'string' && typeof event.username === 'string' && event.username) {
              useStore.getState().setTyping(event.chatId, event.username);
            }
          } else if (
            event.type === 'message_view' ||
            event.type === 'message_views' ||
            event.type === 'views'
          ) {
            applyViews(event);
          } else if (
            event.type === 'chat_member_added' ||
            event.type === 'chat_member_removed' ||
            event.type === 'chat_member_role'
          ) {
            applyMemberEvent(event.type, event);
          } else if (event.type === 'presence' || event.type === 'user_online') {
            applyPresence(event);
          } else if (event.type === 'module_status') {
            applyModuleStatus(event);
          } else if (event.type === 'message_poll') {
            // Голос/закрытие опроса: результаты персональны (myChoices), перечитываем ленту.
            if (typeof event.chatId === 'string' && event.chatId) void qc.invalidateQueries({ queryKey: ['messages', event.chatId] });
          } else if (event.type === 'message_check') {
            // Koin-чек: Hub прислал новое состояние карточки (активация/истечение) —
            // патчим сообщение точечно, как реакции; нет в кэше — перечитываем ленту.
            const messageId = typeof event.messageId === 'string' ? event.messageId : '';
            const check = event.check;
            const patched = messageId && check
              ? patchMessage(event.chatId, messageId, (m: any) => ({ ...m, check }))
              : false;
            if (!patched && event.chatId) void qc.invalidateQueries({ queryKey: ['messages', event.chatId] });
          } else if (event.type === 'koin_balance') {
            // Баланс изменился (чек активирован/возвращён): кошелёк перечитает снимок.
            void qc.invalidateQueries({ queryKey: ['koin'] });
          } else if (event.type === 'role_changed') {
            // Админ сменил роль аккаунту: обновляем /me, чтобы права применились без перезахода.
            void qc.invalidateQueries({ queryKey: ['me'] });
          } else if (
            event.type === 'comment_added' ||
            event.type === 'comment_deleted' ||
            event.type === 'comment_reaction'
          ) {
            // Комментарии под постами каналов: страница комментариев открыта по
            // (chatId, postId) — перечитываем её точечно, без полной ленты чата.
            const postId = typeof (event as any).messageId === 'string' ? (event as any).messageId : '';
            if (postId) void qc.invalidateQueries({ queryKey: ['comments', postId] });
          } else if (event.type === 'message_reaction' || event.type === 'message_edited') {
            const messageId = typeof event.messageId === 'string' ? event.messageId : '';
            // «Лента»: тот же пост живёт в кэше feed отдельно от истории чата.
            // Готовые агрегаты из события патчат одну карточку; без них лента
            // перечитывается, но только если пост в ней есть (feedQuery).
            if (event.type === 'message_reaction' && messageId) {
              noteFeedReaction(qc, messageId, Array.isArray(event.reactions) ? event.reactions : undefined);
            }
            const patch = (m: any) => ({
              ...m,
              ...(event.message && typeof event.message === 'object' ? event.message : {}),
              ...(Array.isArray(event.reactions) ? { reactions: event.reactions } : {}),
              ...(event.edited ? { edited: true } : {}),
            });
            const patched = messageId
              ? patchMessage(event.chatId, messageId, patch)
              : false;
            // Формат события без messageId/текста — перечитываем историю.
            if (!patched) void qc.invalidateQueries({ queryKey: ['messages', event.chatId] });
          } else if (event.type === 'message_played') {
            const messageId = typeof event.messageId === 'string' ? event.messageId : '';
            const patched = messageId
              ? patchMessage(event.chatId, messageId, (m: any) => ({ ...m, played: true }))
              : false;
            if (!patched) void qc.invalidateQueries({ queryKey: ['messages', event.chatId] });
          } else if (event.type === 'message_transcript') {
            // Участник поделился локальной расшифровкой: патчим сообщение — получатель
            // увидит текст без собственной расшифровки (MediaMessage подхватит из item).
            const messageId = typeof event.messageId === 'string' ? event.messageId : '';
            const text = typeof event.text === 'string' ? event.text : '';
            const patched = messageId && text
              ? patchMessage(event.chatId, messageId, (m: any) => ({
                  ...m,
                  transcript: { text, lang: typeof event.lang === 'string' ? event.lang : undefined },
                }))
              : false;
            if (!patched && event.chatId) void qc.invalidateQueries({ queryKey: ['messages', event.chatId] });
          } else if (event.type === 'callback_answer' || event.type === 'message_callback_answer') {
            // Ответ бота на нажатие инлайн-кнопки: всплывающий текст (Telegram showAlert-аналог).
            const answerText =
              (typeof event.text === 'string' && event.text) ||
              (typeof event.answerText === 'string' && event.answerText) ||
              (typeof event.body === 'string' && event.body) ||
              '';
            if (answerText) useStore.getState().pushToast({ kind: 'info', message: answerText });
          } else if (event.type === 'message_unhidden') {
            void qc.invalidateQueries({ queryKey: ['messages', event.chatId] });
          } else if (event.type === 'message_deleted') {
            const messageId = typeof event.messageId === 'string' ? event.messageId : '';
            const list = qc.getQueryData<any[]>(['messages', event.chatId]);
            if (Array.isArray(list) && messageId) {
              qc.setQueryData(
                ['messages', event.chatId],
                list.filter((m) => m?.id !== messageId),
              );
            } else {
              void qc.invalidateQueries({ queryKey: ['messages', event.chatId] });
            }
            void qc.invalidateQueries({ queryKey: ['chats'] });
          } else if (event.type === 'join_request') {
            // Заявка на вступление: тост (можно отключить в localStorage) и патч списков.
            if (isRequestsNotifyEnabled()) {
              useStore.getState().pushToast({ kind: 'info', message: 'Новая заявка на вступление в чат' });
            }
            // Умеренный тактильный отклик на важное событие (уважает sg:haptics).
            hapticsRef.current.tap();
            const requests = qc.getQueryData<any[]>(['requests', event.chatId]);
            if (Array.isArray(requests)) {
              const request = event.request ?? event.data ?? null;
              const requestId = request?.id ?? event.requestId ?? event.userId;
              const exists = requestId != null && requests.some((r) => r?.id === requestId || r?.userId === request?.userId);
              if (request && !exists) qc.setQueryData(['requests', event.chatId], [request, ...requests]);
              else if (!request) void qc.invalidateQueries({ queryKey: ['requests', event.chatId] });
            } else {
              void qc.invalidateQueries({ queryKey: ['requests', event.chatId] });
            }
            patchChatLists(event.chatId, (c) => ({ ...c, pendingRequests: (c.pendingRequests ?? 0) + 1 }));
          } else if (event.type === 'chat_pin') {
            const patch = (c: any) => ({
              ...c,
              ...(event.chat && typeof event.chat === 'object' ? event.chat : {}),
              ...(event.pinnedMessageId !== undefined ? { pinnedMessageId: event.pinnedMessageId } : {}),
              ...(event.pinnedMessage !== undefined ? { pinnedMessage: event.pinnedMessage } : {}),
            });
            patchChatLists(event.chatId, patch);
            const cached = qc.getQueryData<any>(['chat', event.chatId]);
            if (cached) qc.setQueryData(['chat', event.chatId], patch(cached));
            else void qc.invalidateQueries({ queryKey: ['chat', event.chatId] });
          } else if (event.type === 'chat_added' || event.type === 'chat_key_added') {
            if (event.chat && typeof event.chat === 'object') {
              const added = event.chat as any;
              qc.setQueriesData<any[]>({ queryKey: ['chats'] }, (prev) => {
                if (!Array.isArray(prev)) return prev;
                return prev.some((c) => c?.id === added.id)
                  ? prev.map((c) => (c?.id === added.id ? { ...c, ...added } : c))
                  : [added, ...prev];
              });
            } else {
              void qc.invalidateQueries({ queryKey: ['chats'] });
            }
            void qc.invalidateQueries({ queryKey: ['channels'] });
          } else if (event.type === 'module_access') {
            void qc.invalidateQueries({ queryKey: ['kmesh-access'] });
            void import('../src/modules/meshPool').then((m) => m.onAccessEvent(String(event.event)));
          } else if (event.type === 'call_incoming') {
            handleCallIncomingEvent(event, getSession()?.userId);
          } else if (event.type === 'topics_updated' && typeof event.chatId === 'string') {
            void qc.invalidateQueries({ queryKey: ['topics', event.chatId] });
          } else if (event.type === 'call_replaced' && typeof event.callId === 'string') {
            useCallStore.getState().onCallReplaced(event.callId, String(event.exceptKey ?? ''));
          } else if (event.type === 'call_answered' && typeof event.callId === 'string') {
            useCallStore.getState().onCallAnswered(event.callId);
          } else if (event.type === 'call_ended' && typeof event.callId === 'string') {
            useCallStore.getState().onCallEnded(event.callId);
          } else if (event.type === 'account_suspended' || event.type === 'account_restored') {
            useStore.setState({ accountSuspended: event.type === 'account_suspended' } as never);
            void qc.invalidateQueries({ queryKey: ['me'] });
          } else if (event.type === 'session_revoked') {
            // Сеанс отозван (пользователем с другого устройства или админом).
            // Список сеансов устарел в любом случае; если отозвано именно это
            // устройство (deviceId = null - все), немедленно выходим.
            void qc.invalidateQueries({ queryKey: ['me-sessions'] });
            void qc.invalidateQueries({ queryKey: ['devices'] });
            const current = getSession();
            const target = typeof event.deviceId === 'string' ? event.deviceId : null;
            if (current && (!target || target === current.deviceId)) {
              useStore.getState().pushToast({ kind: 'info', message: 'Сеанс завершён. Войдите снова.' });
              void setSession(null);
              useStore.getState().setSession(null);
            }
          } else if (event.type === 'chat_updated') {
            const chatId = typeof event.chatId === 'string' ? event.chatId : '';
            if (event.chat && typeof event.chat === 'object' && chatId) {
              patchChatLists(chatId, (c) => ({ ...c, ...(event.chat as any) }));
              const cached = qc.getQueryData<any>(['chat', chatId]);
              if (cached) qc.setQueryData(['chat', chatId], { ...cached, ...(event.chat as any) });
            } else {
              void qc.invalidateQueries({ queryKey: ['chats'] });
              if (chatId) void qc.invalidateQueries({ queryKey: ['chat', chatId] });
            }
          } else if (event.type === 'chat_removed') {
            const removedId = typeof event.chatId === 'string' ? event.chatId : '';
            qc.setQueriesData<any[]>({ queryKey: ['chats'] }, (prev) =>
              Array.isArray(prev) ? prev.filter((c) => c?.id !== removedId) : prev,
            );
            if (removedId) {
              qc.removeQueries({ queryKey: ['messages', removedId] });
              qc.removeQueries({ queryKey: ['chat', removedId] });
            }
            void qc.invalidateQueries({ queryKey: ['channels'] });
            const current = pathnameRef.current;
            // Если удалили открытый чат — уходим из него, чтобы не висеть на 404.
            if (removedId && (current === `/chat/${removedId}` || current.startsWith(`/chat/${removedId}/`))) {
              router.replace('/chats' as never);
            }
          }
        } catch {
          /* некорректное событие не должно ломать остальной батч */
        }
      };
      // Входящие батчатся: critical (сообщения/звонки/прочтения) разбираются раз в кадр,
      // фон (статусы/typing/presence) — в idle, одинаковые статусы схлопываются. Это
      // даёт один рендер на пачку вместо прохода по O(n) массивам на каждое событие.
      realtimeQueue = new RealtimeBatcher({
        dispatch: (event) => handleEvent(event),
        invalidate: (filter) => void qc.invalidateQueries(filter as never),
        onError: () => undefined,
      });
      ws.onmessage = (raw) => {
        lastInboundAt = Date.now();
        try {
          const event = JSON.parse(String(raw.data));
          // Входящий звонок разбираем сразу, не дожидаясь кадра.
          realtimeQueue?.push(event, event.type === 'call_incoming');
        } catch {
          /* некорректные фреймы */
        }
      };
    };

    /** Немедленный reconnect по online/visibility — без ожидания backoff. */
    const reconnectNow = () => {
      if (disposed) return;
      if (!getSession()?.refreshToken) return;
      if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.CLOSING)) return;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      void connect();
    };

    const onBrowserOnline = () => {
      void probeHub();
      reconnectNow();
    };
    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void probeHub();
        reconnectNow();
      }
    };
    // Chrome ругается «Page entered Back-Forward Cache», если при уходе со
    // страницы остаётся открытый WebSocket. Закрываем его на pagehide и
    // поднимаем заново на pageshow.
    const onPageHide = () => {
      try {
        socket?.close();
      } catch {
        /* ignore */
      }
      socket = null;
      useStore.getState().setTransportKnown(true);
      useStore.getState().setTransportOnline(false);
    };
    const onPageShow = () => reconnectNow();

    // В React Native есть глобальный window, но без addEventListener.
    const hasDomEvents =
      typeof window !== 'undefined' &&
      typeof (window as unknown as { addEventListener?: unknown }).addEventListener === 'function' &&
      typeof document !== 'undefined' &&
      typeof (document as unknown as { addEventListener?: unknown }).addEventListener === 'function';

    if (hasDomEvents) {
      window.addEventListener('online', onBrowserOnline);
      document.addEventListener('visibilitychange', onVisibility);
      window.addEventListener('pagehide', onPageHide);
      window.addEventListener('pageshow', onPageShow);
    }

    // Лёгкий фолбэк: только при видимой вкладке, offline-сокете и не чаще раза в 30 с.
    // Страховка от «полуживого» сокета: клиентский ping раз в 25 с и watchdog.
    heartbeatTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      const ws = socket;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      try {
        ws.send(JSON.stringify({ type: 'ping' }));
      } catch {
        /* ignore */
      }
      if (Date.now() - lastInboundAt > 80_000) {
        // Сокет считается открытым, но данные не идут — принудительно рвём.
        try {
          ws.close();
        } catch {
          /* ignore */
        }
        socket = null;
        useStore.getState().setTransportKnown(true);
        useStore.getState().setTransportOnline(false);
        scheduleReconnect();
      }
    }, 25_000);

    /** Полный переподключение после блокировки/возврата: старый сокет мог «умереть» в OPEN. */
    const forceReconnect = () => {
      if (disposed) return;
      if (!getSession()?.refreshToken) return;
      try {
        socket?.close();
      } catch {
        /* ignore */
      }
      socket = null;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      reconnectAttempt = 0;
      lastInboundAt = Date.now();
      void connect();
    };

    // Возврат приложения из фона (в том числе после блокировки экрана):
    // принудительно переподнимаем сокет и сразу проверяем Hub по HTTP.
    const appStateSub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      void probeHub();
      forceReconnect();
      catchUp();
      // Koin: накопленные BLE-счётчики уходят дельтами (пусто — без запроса).
      void flushKoinTraffic().catch(() => undefined);
    });

    // Fallback, пока сокет недоступен: проверяем Hub по HTTP и возвращаем
    // интернет-режим, не дожидаясь восстановления WebSocket.
    fallbackTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastFallbackAt < 10_000) return;
      lastFallbackAt = now;
      void probeHub().then((online) => {
        if (online) return;
        reconnectNow();
        void qc.invalidateQueries({ queryKey: ['chats'] });
        void qc.invalidateQueries({ queryKey: ['messages'], type: 'active' });
      });
    }, 10_000);

    // Страховка: пока приложение открыто и связь есть, раз в 20 с досылаем
    // в Hub то, что ушло через mesh (и то, что не ушло вовсе).
    const strandedTimer = setInterval(() => {
      if (!useStore.getState().transportOnline) return;
      void deliverStrandedMeshTexts();
    }, 20_000);

    void connect(session.accessToken);
    // Не ждём исчерпания backoff: health-опрос сразу определяет, есть ли Hub
    // по HTTP (например, когда WebSocket режет провайдер), и работает каждые 5 с,
    // пока сокет не поднимется.
    startPolling();
    void probeHub();

    // Входящие через модуль: обрабатываем как WS-событие только когда
    // интернета нет, иначе сервер доставит их сам (и будет дубль).
    // Догрузилось длинное сообщение: подставляем текст вместо заглушки.
    const unsubLong = onLongMessage((ref, body) => {
      void (async () => {
        const cached = ((await loadCachedMessages(ref.chatId).catch(() => null)) ?? []) as any[];
        queryClient.setQueryData<any[]>(['messages', ref.chatId], (prev) => {
          const list = Array.isArray(prev) && prev.length ? prev : cached;
          const next = list.map((m) => (m?.id === ref.id ? { ...m, ...body, longRef: undefined } : m));
          saveMessages(ref.chatId, next);
          const shown = useStore.getState().chatPreviews[ref.chatId];
          const label = previewTextOf(body as never) || previewTextOf({ file: body.file });
          if (shown && shown.id === ref.id && label) useStore.getState().setChatPreview(ref.chatId, { ...shown, text: label });
          return next;
        });
      })();
    });

    /* Переписка напрямую между телефонами, без Hub. */
    const patchFeed = async (chatId: string, change: (list: any[]) => any[]) => {
      const cached = ((await loadCachedMessages(chatId).catch(() => null)) ?? []) as any[];
      queryClient.setQueryData<any[]>(['messages', chatId], (prev) => {
        const next = change(Array.isArray(prev) && prev.length ? prev : cached);
        saveMessages(chatId, next);
        return next;
      });
    };
    const unsubPeer = onPeerEvent((event) => {
      if (event.type === 'saved') {
        void patchFeed(event.chatId, (list) =>
          list.map((m) => (m?.clientId === event.clientId ? { ...m, unsynced: false, viaMesh: true, pending: false, delivered: true, failed: false, kmeshLabel: undefined } : m)),
        );
        return;
      }
      if (event.type === 'delivered') {
        // Peer-acked: устройство получателя приняло (пузырь: пунктир + «только kMesh»), Hub ещё не видел.
        void patchFeed(event.chatId, (list) =>
          list.map((m) => (m?.clientId === event.clientId ? { ...m, unsynced: true, viaMesh: true, pending: false, delivered: true, kmeshLabel: undefined } : m)),
        );
        return;
      }
      if (event.type === 'failed') {
        // Постоянный отказ mesh-пути (например, голосовое не влезает в сегменты без шлюза):
        // честный текст на пузыре вместо вечных часов; сообщение хранит outbox для HTTP.
        void patchFeed(event.chatId, (list) =>
          list.map((m) =>
            m?.clientId === event.clientId ? { ...m, pending: false, failed: true, kmeshSent: 0, kmeshTotal: 0, kmeshLabel: event.label } : m,
          ),
        );
        return;
      }
      const p = event.message;
      const message = {
        id: `peer-${p.clientId}`,
        clientId: p.clientId,
        seq: 0,
        senderUsername: p.senderUsername,
        mine: false,
        createdAt: p.createdAt,
        kind: p.payload.file ? 'media' : 'text',
        text: p.payload.text ?? '',
        file: p.payload.file,
        files: p.payload.files,
        replyTo: p.replyTo,
        scheme: p.scheme,
        reactions: [],
        delivered: true,
        failed: false,
        pending: false,
        viaMesh: true,
        unsynced: true,
      };
      void patchFeed(p.chatId, (list) =>
        list.some((m) => m?.clientId === p.clientId)
          ? list
          : [...list, message].sort((a, b) => new Date(a?.createdAt ?? 0).getTime() - new Date(b?.createdAt ?? 0).getTime()),
      );
      bumpChatInList(queryClient, p.chatId, p.createdAt, false);
      useStore.getState().setChatPreview(p.chatId, { id: message.id, text: previewTextOf(message), kind: message.kind as never, mine: false, at: p.createdAt });
      if (AppState.currentState !== 'active' && !useStore.getState().mutedChats.includes(p.chatId)) {
        void showMeshLocalNotification({ chatId: p.chatId, messageId: message.id, title: p.senderUsername, body: previewTextOf(message) || 'Вложение', kind: message.kind as never });
      }
    });

    const unsubMesh = onMeshEnvelope((raw) => {
      if (useStore.getState().transportOnline) return;
      const item = raw as unknown as Record<string, any>;
      const chatId = typeof item.chatId === 'string' ? item.chatId : '';
      const ciphertext = typeof item.envelopeB64 === 'string' ? item.envelopeB64 : '';
      if (!chatId || (!ciphertext && !item.long)) return;
      if (item.senderUserId && item.senderUserId === getSession()?.userId) return;
      // Это сообщение уже показано (пришло по сети или раньше через kMesh) — не дублируем.
      if (isNonceSeen(item.nonce)) return;
      void (async () => {
        const meName = useStore.getState().me?.username || '';
        const chat =
          queryClient.getQueryData<any>(['chat', chatId]) ??
          ({ id: chatId, type: 'direct', encryption: 'server', members: [] } as any);
        const message = await decryptEnvelopeAuto(
          {
            id: item.id || item.clientId || `mesh-${Date.now()}`,
            chatId,
            seq: Number(item.seq) || 0,
            clientId: item.clientId,
            senderUserId: item.senderUserId,
            senderUsername: item.senderUsername || 'Модуль',
            kind: item.kind || 'text',
            createdAt: item.createdAt || new Date().toISOString(),
            nonce: item.nonce,
            header: item.header,
            // Именно envelopeB64: конверт без него и без objectId читается как пустое системное сообщение.
            envelopeB64: ciphertext || undefined,
            long: item.long === true,
            scheme: item.scheme,
            keyVersion: item.keyVersion,
            replyTo: item.replyTo,
          } as any,
          chat,
          meName,
        ).catch(() => null);
        if (!message) return;
        // Сохраняем в ленту на устройстве: иначе без интернета перечитывание ленты стирало пришедшее по kMesh.
        const cached = ((await loadCachedMessages(chatId).catch(() => null)) ?? []) as any[];
        queryClient.setQueryData<any[]>(['messages', chatId], (prev) => {
          const list = Array.isArray(prev) && prev.length ? prev : cached;
          if (list.some((m) => m?.id === message.id || (m?.clientId && m.clientId === message.clientId))) return list;
          const next = [...list, { ...message, viaMesh: true }].sort(
            (a, b) => new Date(a?.createdAt ?? 0).getTime() - new Date(b?.createdAt ?? 0).getTime(),
          );
          saveMessages(chatId, next);
          return next;
        });
        // Список чатов обновляем сразу и локально (без интернета HTTP-перезагрузка падает).
        bumpChatInList(queryClient, chatId, message.createdAt, false);
        if (useStore.getState().transportOnline) void queryClient.invalidateQueries({ queryKey: ['chats'] });
        const meId = getSession()?.userId;
        if (!item.senderUserId || item.senderUserId !== meId) {
          const previewText = previewTextOf(message);
          if (previewText || message.kind !== 'text') {
            useStore.getState().setChatPreview(chatId, {
              id: typeof message.id === 'string' ? message.id : item.clientId || `mesh-${Date.now()}`,
              text: previewText,
              kind: message.kind,
              mine: false,
              at: message.createdAt,
            });
          }
        }

        // Mesh/BLE-конверт пришёл, пока приложение в фоне: показываем
        // локальное уведомление. В foreground оставляем прежнее поведение,
        // чтобы не дублировать in-app карточки.
        if (AppState.currentState !== 'active') {
          const mine = Boolean(getSession()?.userId && item.senderUserId === getSession()?.userId);
          const muted = useStore.getState().mutedChats.includes(chatId);
          const mutedUser = useStore
            .getState()
            .mutedUsers.includes(String(message.senderUsername ?? '').toLowerCase());
          if (!mine && !muted && !mutedUser) {
            const cached = findCachedChat(meName, chatId) ?? chat;
            const title =
              cached?.type === 'direct'
                ? String(message.senderUsername || cached?.title || 'Сообщение')
                : String(cached?.title || message.senderUsername || 'Сообщение');
            const body =
              previewTextOf(message) ||
              (message.kind === 'media' ? 'Медиа' : message.kind === 'text' ? 'Новое сообщение' : 'Вложение');
            await showMeshLocalNotification({
              chatId,
              messageId: typeof message.id === 'string' ? message.id : undefined,
              title,
              body,
              kind: message.kind,
            });
          }
        }
      })();
    });

    return () => {
      disposed = true;
      realtimeQueue?.dispose();
      realtimeQueue = null;
      stopPolling();
      unsubMesh();
      unsubPeer();
      unsubLong();
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (fallbackTimer) clearInterval(fallbackTimer);
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      clearInterval(strandedTimer);
      appStateSub.remove();
      if (hasDomEvents) {
        window.removeEventListener('online', onBrowserOnline);
        document.removeEventListener('visibilitychange', onVisibility);
        window.removeEventListener('pagehide', onPageHide);
        window.removeEventListener('pageshow', onPageShow);
      }
      socket?.close();
      useStore.getState().setTransportOnline(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.deviceId, session?.userId]);

  /** Расшифровать входящий конверт и вставить в открытую ленту по seq (без дублей). */
  async function insertIncoming(env: Envelope) {
    try {
      const meName = useStore.getState().me?.username ?? getSession()?.username ?? '';
      const chat =
        queryClient.getQueryData<any>(['chat', env.chatId]) ??
        findCachedChat(meName, env.chatId) ??
        ({ id: env.chatId, type: 'direct', encryption: 'server', title: '', members: [] } as any);
      const vm = await decryptEnvelopeAuto(env as never, chat as never, meName);
      queryClient.setQueryData<any[]>(['messages', env.chatId], (prev) => {
        if (!Array.isArray(prev)) return prev;
        if (prev.some((m) => m && (m.id === vm.id || (vm.msgUuid && m.msgUuid === vm.msgUuid) || (vm.clientId && m.clientId === vm.clientId)))) return prev;
        const next = [...prev, vm];
        next.sort((a, b) => {
          const sa = a?.seq || Number.MAX_SAFE_INTEGER;
          const sb = b?.seq || Number.MAX_SAFE_INTEGER;
          return sa !== sb ? sa - sb : new Date(a?.createdAt ?? 0).getTime() - new Date(b?.createdAt ?? 0).getTime();
        });
        return next;
      });
      const meId = getSession()?.userId ?? null;
      postReceiptsInBackground(env.chatId, [env], meId);
    } catch {
      // Не расшифровали (нет ключа и т. п.) — тогда уже перечитаем ленту целиком.
      void queryClient.invalidateQueries({ queryKey: ['messages', env.chatId] });
    }
  }

  async function onEnvelope(env: Envelope) {
    useStore.getState().setPushEvent({ kind: 'message', payload: env });
    const meId = getSession()?.userId;
    const mine = Boolean(meId && env.senderUserId === meId);
    // @упоминание меня: Hub видит его в pushText и кладёт username'ы в конверт.
    // Такое уведомление обходит заглушение чата (поведение Telegram).
    const myName = useStore.getState().me?.username ?? '';
    const mentioned =
      Boolean(myName) &&
      Array.isArray(env.mentions) &&
      env.mentions.some((u) => String(u).toLowerCase() === myName.toLowerCase());

    // �нкрементальный патч истории: оптимистичное сообщение заменяем по id/clientId.
    const messages = queryClient.getQueryData<any[]>(['messages', env.chatId]);
    if (Array.isArray(messages)) {
      const index = messages.findIndex(
        (m) => m && (m.id === env.id || (env.msgUuid && m.msgUuid === env.msgUuid) || (env.clientId && m.clientId === env.clientId)),
      );
      if (index >= 0) {
        const next = [...messages];
        next[index] = {
          ...next[index],
          id: env.id,
          seq: env.seq,
          kind: env.kind,
          createdAt: env.createdAt,
          ...(env.msgUuid ? { msgUuid: env.msgUuid } : {}),
          reactions: env.reactions ?? next[index].reactions,
          edited: env.edited ?? next[index].edited,
          delivered: true,
          pending: false,
          failed: false,
        };
        queryClient.setQueryData(['messages', env.chatId], next);
      } else {
        // Новое сообщение: расшифровываем один конверт и вставляем в ленту сразу —
        // как в Telegram/Discord, без перезагрузки всей истории.
        void insertIncoming(env);
      }
    }

    // Список чатов патчим без полного refetch: превью, время, непрочитанные.
    const activeId = useStore.getState().activeChat?.id;
    queryClient.setQueriesData<any[]>({ queryKey: ['chats'] }, (prev) =>
      Array.isArray(prev)
        ? prev.map((c) => {
            if (c?.id !== env.chatId) return c;
            // Событие может прийти повторно (несколько сокетов/устройств):
            // считаем новым только seq больше уже известного.
            const isNew = env.seq > (c.lastSeq ?? 0);
            const active = activeId === env.chatId;
            return {
              ...c,
              lastMessage: {
                id: env.id,
                seq: env.seq,
                kind: env.kind,
                createdAt: env.createdAt,
                senderUserId: env.senderUserId,
                senderUsername: env.senderUsername,
              },
              updatedAt: env.createdAt,
              lastSeq: Math.max(c.lastSeq ?? 0, env.seq),
              unread: active ? 0 : mine || !isNew ? c.unread ?? 0 : (c.unread ?? 0) + 1,
              unreadMentions: active
                ? 0
                : mine || !isNew
                  ? c.unreadMentions ?? 0
                  : mentioned
                    ? (c.unreadMentions ?? 0) + 1
                    : c.unreadMentions ?? 0,
            };
          })
        : prev,
    );

    // Превью для списка чатов + in-app уведомление, если чат не открыт.
    if (activeId !== env.chatId) {
      const meName = useStore.getState().me?.username ?? '';
      const chat =
        queryClient.getQueryData<any>(['chat', env.chatId]) ??
        findCachedChat(meName, env.chatId) ??
        ({ id: env.chatId, type: 'direct', encryption: 'server', title: '', members: [] } as any);
      let text = '';
      try {
        const vm = await decryptEnvelopeAuto(env as never, chat as never, meName);
        text = previewTextOf(vm);
      } catch {
        text = '';
      }
      if (text || env.kind !== 'text') {
        useStore.getState().setChatPreview(env.chatId, {
          id: env.id,
          text,
          kind: env.kind,
          mine,
          at: env.createdAt,
        });
      }
      const muted = useStore.getState().mutedChats.includes(env.chatId);
      const mutedUser = useStore
        .getState()
        .mutedUsers.includes(String(env.senderUsername ?? '').toLowerCase());
      // Упоминание нельзя заглушить: доставляем даже в мьюте.
      if (!mine && (!muted || mentioned) && !mutedUser) {
        const title =
          chat?.type === 'direct'
            ? String(env.senderUsername || chat?.title || 'Сообщение')
            : String(chat?.title || env.senderUsername || 'Сообщение');
        const body = text || (env.kind === 'text' ? 'Новое сообщение' : 'Вложение');
        // В фоне in-app карточку не видно: показываем локальное уведомление.
        // В foreground остаётся только in-app, поэтому дублей нет.
        const backgrounded = AppState.currentState !== 'active';
        const shownLocally = backgrounded
          ? await showMeshLocalNotification({
              chatId: env.chatId,
              messageId: env.id,
              title,
              body,
              kind: env.kind,
            })
          : false;
        if (!shownLocally) {
          useStore.getState().pushInApp({
            kind: 'message',
            chatId: env.chatId,
            messageId: env.id,
            title,
            body,
          });
        }
      }
    }

    // квитанция не требует ключа: серверные и E2E-чаты доставляются одинаково
    if (env.senderUserId && meId && env.senderUserId !== meId) {
      // Тихое «дин» и лёгкая вибрация для входящих, кроме приглушённых чатов
      // (упоминание звучит и в мьюте).
      if (!useStore.getState().mutedChats.includes(env.chatId) || mentioned) {
        const mutedUser = useStore
          .getState()
          .mutedUsers.includes(String(env.senderUsername ?? '').toLowerCase());
        if (!mutedUser) {
          soundsRef.current.receive();
          hapticsRef.current.receive();
        }
      }
      await api.postReceipt(env.chatId, env.id).catch(() => undefined);
    }
  }

  return null;
}

/* ----------------------------------------------------------------- root --- */

export default function RootLayout() {
  const theme = useTheme();
  const segments = useSegments();
  const pendingVerify = useStore((s) => s.pendingVerifyEmail);
  const router = useRouter();
  const pathname = usePathname();
  const params = useLocalSearchParams<{ next?: string }>();
  const sessionState = useStore((s) => s.session);
  const me = useStore((s) => s.me);
  const emailVerifiedAt = useStore((s) => s.emailVerifiedAt);
  const lastNavRef = React.useRef<{ to: string; at: number }>({ to: '', at: 0 });
  useBodyBackground();
  const [ready, setReady] = React.useState(false);
  // На native гидратации нет: Stack монтируется сразу, без лишнего полного
  // рендера через эффект (на web mounted поднимается после гидратации).
  const [mounted, setMounted] = React.useState(Platform.OS !== 'web');
  // Тема из kv применена (native — async AsyncStorage; web — синхронный localStorage, флаг поднят сразу).
  const themeReady = useThemeHydrated();
  const [skeletonDetailed, setSkeletonDetailed] = React.useState(false);
  const [startupTimedOut, setStartupTimedOut] = React.useState(false);
  // Стартовый гейт: первый кадр отпускаем только когда тема и сессия готовы;
  // failsafe 4 с гарантирует, что зависший kv/сессия не запрут пользователя за splash.
  const startupReady = (ready && themeReady) || startupTimedOut;
  // Экран запуска живёт до конца своей анимации выхода: гейт отпускает его
  // (visible=false), а размонтирует только колбэк onExited (или failsafe).
  // Минимальная длительность: быстрый старт не должен «мигать» заставкой;
  // таймер ограничен теми же 4 с failsafe и ничего сверх него не ждёт.
  // Дополнительно уход ждёт ядерных этапов реального прогресса (тема,
  // сессия, первый кадр — splashProgress); startupTimedOut по-прежнему
  // отпускает экран принудительно, поэтому медленная сеть/сессия за splash
  // не запрут: сетевые этапы (/me, лента) в ядро не входят.
  const [splashMinElapsed, setSplashMinElapsed] = React.useState(false);
  const splashCoreDone = useSplashCoreDone();
  const splashExiting =
    startupReady && mounted && splashMinElapsed && (splashCoreDone || startupTimedOut);
  const [splashDone, setSplashDone] = React.useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setSplashMinElapsed(true), SPLASH_MIN_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, []);

  // Реальный прогресс запуска для полосы на splash: тема гидратирована,
  // профиль уже в сторе (кэш или сеть), первый кадр смонтирован.
  // Отметки идемпотентны; остальные этапы помечает сессионный эффект ниже.
  useEffect(() => {
    if (themeReady) markSplashStepDone('theme');
  }, [themeReady]);
  useEffect(() => {
    if (me) markSplashStepDone('me');
  }, [me]);
  useEffect(() => {
    if (mounted) markSplashStepDone('firstFrame');
  }, [mounted]);

  // Навигационная тема прозрачна: ЕДИНСТВЕННЫЙ фон приложения — корневой
  // View ниже (плоский theme.background) + NeonBackground поверх него, первый
  // ребёнок корня. Контейнер навигации краской не рисует, иначе он перекрывал
  // бы градиент сплошным блоком в границах контентной колонки. Вспышки светлой
  // подложки в первом кадре нет: под контейнером уже лежат корневой View с
  // инлайн-фоном темы (SSR) и <body> с тем же токеном (useBodyBackground).
  const navTheme = React.useMemo(() => {
    const base = theme.dark ? DarkTheme : DefaultTheme;
    return {
      ...base,
      colors: {
        ...base.colors,
        background: 'transparent',
        card: 'transparent',
        border: 'transparent',
      },
    };
  }, [theme.dark]);

  useEffect(() => {
    setMounted(true);
  }, []);

  // Стартовые таймеры: >600 мс ожидания сессии — минимальный экран сменяет скелетон
  // списка чатов (на web это SSR-разметка, быстрый логин скелетона не видит);
  // 4 с — failsafe: тема помечается готовой и splash/гейт отпускаются принудительно.
  useEffect(() => {
    const detailedTimer = setTimeout(() => setSkeletonDetailed(true), 600);
    const failsafeTimer = setTimeout(() => {
      setStartupTimedOut(true);
      markThemeHydrated();
      hideSplashOnce();
    }, 4000);
    return () => {
      clearTimeout(detailedTimer);
      clearTimeout(failsafeTimer);
    };
  }, []);

  // Native splash: скрываем после двойного rAF поверх первого кадра с
  // LaunchSplash. Ждать сессию/тему больше не нужно: первый кадр Kinto-экрана
  // того же акцентного цвета, что и native splash, поэтому передача
  // непрерывна, а экран загрузки появляется на ~2 кадра раньше, чем при
  // ожидании startupReady (медленное чтение сессии больше не держит
  // системную заставку). Startup-гейт и его failsafe остаются как были.
  useEffect(() => {
    if (!mounted) return undefined;
    let cancelled = false;
    let inner = 0;
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => {
        if (!cancelled) hideSplashOnce();
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(outer);
      if (inner) cancelAnimationFrame(inner);
    };
  }, [mounted]);

  // Failsafe размонтирования экрана запуска: onExited может не прийти (прерванный
  // кадр, уход в фон), а оверлей не должен остаться поверх приложения.
  useEffect(() => {
    if (!splashExiting) return undefined;
    const timer = setTimeout(() => setSplashDone(true), SPLASH_EXIT_MS + 400);
    return () => clearTimeout(timer);
  }, [splashExiting]);

  // Веб PWA: offline app-shell — регистрируем единый SW (app-sw.js, он же
  // обслуживает push) после первого кадра; ошибки глотаем, приложение без SW
  // работает как раньше. Сама регистрация и тост обновления — в src/web/appSw.ts.
  // Динамический импорт: модуль нужен только web и только после первого кадра.
  useAfterFirstFrame(Platform.OS === 'web' && ready, () => {
    void import('../src/web/appSw').then((m) => m.registerAppServiceWorker()).catch(() => undefined);
  });

  // Веб: название вкладки всегда «Kinto». Часть экранов ставит title:'' —
  // react-navigation очищал заголовок, и браузер показывал URL вместо имени.
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    document.title = 'Kinto';
  }, [pathname]);

  // Веб: просим разрешение на уведомления при первом посещении. Некоторые
  // браузеры игнорируют запрос без жеста — повторяем по первому тапу/клавише.
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return undefined;
    let done = false;
    const attempt = () => {
      if (done) return;
      if (typeof Notification === 'undefined' || Notification.permission !== 'default') {
        done = true;
        cleanup();
        return;
      }
      // Push-модуль тянет firebase/notifee: грузим его только когда реально
      // спрашиваем разрешение, а не в стартовом графе.
      void import('../src/push')
        .then((push) => {
          void push
            .requestWebPushPermission()
            .then((permission) => {
              if (permission === 'unsupported' || permission === 'denied') {
                done = true;
                cleanup();
              } else if (permission === 'granted') {
                done = true;
                void push.ensureWebPushPermission().catch(() => undefined);
                cleanup();
              }
            })
            .catch(() => undefined);
          void push.ensureWebPushPermission().catch(() => undefined);
        })
        .catch(() => undefined);
    };
    const cleanup = () => {
      window.removeEventListener('pointerdown', attempt, true);
      window.removeEventListener('keydown', attempt, true);
    };
    const timer = setTimeout(attempt, 1500);
    window.addEventListener('pointerdown', attempt, true);
    window.addEventListener('keydown', attempt, true);
    return () => {
      clearTimeout(timer);
      cleanup();
    };
  }, []);

  useEffect(() => {
    void (async () => {
      // Переход http → https: забираем сессию, переданную через window.name.
      // Делаем это до чтения сессии (как и раньше по смыслу), чтобы можно было
      // параллелить чтение сессии и настроек темы.
      const handoff = takeHandoffSession();
      if (handoff && typeof handoff === 'object' && (handoff as { accessToken?: string }).accessToken) {
        try {
          setSession(handoff as never);
        } catch {
          /* ignore */
        }
      }
      // Сессия и настройки темы не зависят друг от друга: на native это два
      // независимых набора чтений AsyncStorage, и последовательный await
      // складывал их в один критический путь до первого кадра. Запускаем
      // чтение сессии сразу и ждём его после гидратации темы.
      const sessionPromise = initSession();
      try {
        // Четыре независимых ключа читаем параллельно: последовательные await
        // давали четыре round-trip'а до markThemeHydrated (стартовый гейт).
        const [savedTheme, savedVariant, savedAccent, savedLocale] = await Promise.all([
          kv.get('sg:theme'),
          kv.get('sg:ui-variant'),
          kv.get('sg:accent'),
          kv.get('sg:locale'),
        ]);
        // На web стор уже инициализирован этим же ключом синхронно (readStoredTheme)
        // — повторный setThemeName только переписывал бы оба хранилища; применяем
        // лишь когда kv расходится со стором (native: AsyncStorage vs MMKV-зеркало).
        if ((savedTheme === 'dark' || savedTheme === 'light' || savedTheme === 'system') && savedTheme !== useStore.getState().themeName) useStore.getState().setThemeName(savedTheme);
        // Акцентная палитра хранится отдельно от темы; неизвестное значение игнорируем.
        if (savedVariant === 'liquid' || savedVariant === 'brand') useStore.setState({ uiVariant: savedVariant });
        if (savedAccent && savedAccent in ACCENTS) useStore.getState().setAccent(savedAccent as AccentName);
        // Язык по умолчанию берём локальный; серверные настройки применятся ниже.
        if (savedLocale) useStore.getState().setLocale(savedLocale);
      } catch {
        /* хранилище недоступно — остаёмся на дефолтной теме, запуск не прерываем */
      } finally {
        // Стартовый гейт и native splash отпускаются только после этого флага.
        markThemeHydrated();
      }
      const s = await sessionPromise;
      // Сначала поднимаем локальный кэш: интерфейс должен рисоваться сразу,
      // без ожидания сети. Затем уже догружаем серверные данные в фоне.
      await loadCaches(s?.username ?? null).catch(() => undefined);
      useStore.getState().setSession(s);
      const cachedPreviews = s ? getCachedChatPreviews(s.username) : null;
      if (cachedPreviews) useStore.getState().hydrateChatPreviews(cachedPreviews);      // Профиль из кэша доступен сразу: без него списки чатов и настройки
      // оставались бы пустыми до ответа сервера.
      const cachedMe = getCachedMe();
      if (s && cachedMe) useStore.getState().setMe(cachedMe);
      // Приглушённые чаты живут локально и не зависят от сервера.
      void useStore.getState().hydrateMuted();
      void useStore.getState().hydrateMutedUsers();
      // ВАЖНО: приложение готово к работе сразу после чтения локальной сессии.
      // Сеть (api.me, refresh) догружается в фоне — без интернета запуск не блокируется.
      useStore.getState().setReady(true);
      setReady(true);
      markSplashStepDone('session');
      if (!s) markSplashStepDone('me');

      // Лента начинает грузиться уже во время экрана загрузки: первая страница
      // уходит в сеть сразу после восстановления сессии, а после запуска
      // дозагружается (новые посты встанут в начало кэша). Splash ждёт её не
      // дольше 3 с: без интернета просто идём дальше, этап не ядерный.
      if (s) {
        void Promise.race([
          prefetchFeedFirstPage(queryClient, { transportOnline: useStore.getState().transportOnline }),
          new Promise<void>((resolve) => setTimeout(resolve, 3000)),
        ]).then(
          () => markSplashStepDone('feed'),
          () => markSplashStepDone('feed'),
        );
      } else {
        // Без сессии лента не грузится: этап неприменим, сразу отмечаем.
        markSplashStepDone('feed');
      }

      if (s) {
        void (async () => {
          try {
            const u = await api.me();
            useStore.getState().setMe(u);
            // Настройки с сервера применяем без отправки обратно. Модуль
            // настроек грузится лениво: первому кадру он не нужен.
            void import('../src/data/preferences')
              .then((m) => m.applyServerPreferences(u))
              .catch(() => undefined);
          } catch (meError) {
            // протухший access — пробуем refresh
            try {
              const s2 = getSession();
              if (!s2) throw new Error('no-session');
              const r = await api.refresh(s2.refreshToken);
              await setSession({ ...s2, accessToken: r.accessToken, refreshToken: r.refreshToken, accessExp: Date.now() + r.expiresIn * 1000 });
              const u2 = await api.me();
              useStore.getState().setMe(u2);
              void import('../src/data/preferences')
                .then((m) => m.applyServerPreferences(u2))
                .catch(() => undefined);
            } catch (refreshError) {
              // Н�КОГДА не сбрасываем сессию автоматически: без интернета
              // пользователь продолжает общаться через подключённый модуль.
              // Выход из аккаунта — только вручную в настройках.
              void refreshError;
            }
          }
        })();
      }
    })();
  }, []);

  /* ---- Отложенный старт: всё, что не нужно первому кадру ---------------- */
  // Гейт: сессия/тема готовы (startupReady) и первый кадр уже смонтирован.
  // Всё ниже выполняется после interactions, а не в стартовом пути.
  const deferredReady = mounted && ready && startupReady;
  const [callHostReady, setCallHostReady] = React.useState(false);

  useAfterFirstFrame(deferredReady, () => {
    // Вторичные кэши: профили и ленты чатов нужны не списку чатов, а экранам,
    // которые откроются позже (на web чтение localStorage синхронное).
    void loadProfileCaches();
    void preloadMessageCaches();
    // Список недавних nonce нужен mesh-приёму, а не первому кадру.
    void import('../src/data/seenNonces').then((m) => m.loadSeenNonces()).catch(() => undefined);
    // Синхронизация настроек включается после первого кадра: серверные
    // значения применяются в applyServerPreferences и без неё.
    void import('../src/data/preferences').then((m) => m.initPreferenceSync()).catch(() => undefined);
    // Возрастная очистка файлового кэша медиа: скан каталога не нужен первому кадру.
    void import('../src/components/chat/mediaCache')
      .then((m) => m.scheduleMediaCacheAgeCleanup())
      .catch(() => undefined);
    // Push-модуль прогреваем после кадра: запрос разрешения по первому тапу
    // должен идти из уже загруженного модуля, иначе браузер может не зачесть жест.
    void import('../src/push').catch(() => undefined);
    // Хост звонка монтируем после кадра: вход в звонок тяжёлый, а входящий
    // рингтон показывает IncomingCallOverlay в (app)-лейауте.
    setCallHostReady(true);
  });

  useEffect(() => {
    // Регистрация push нужна сессии, но не первому кадру: разрешение и токен
    // (нативный диалог ОС, сеть) не должны конкурировать со стартом.
    // Фоновые обработчики FCM/notifee регистрируются ещё при импорте push-модуля,
    // так что data-сообщения и холодный старт по уведомлению не теряются.
    if (!sessionState || !ready) return undefined;
    let cancelled = false;
    let cleanup: (() => void) | undefined;
    const cancel = runAfterFirstFrame(() => {
      void import('../src/push')
        .then((push) =>
          push.initPush({
            deviceId: sessionState.deviceId,
            userId: sessionState.userId,
            accessToken: sessionState.accessToken,
          } as never),
        )
        .then((stop) => {
          if (cancelled) stop?.();
          else cleanup = stop;
        })
        .catch(() => undefined);
    });
    return () => {
      cancelled = true;
      cancel();
      cleanup?.();
    };
  }, [sessionState?.userId, sessionState?.deviceId, ready]);

  useAfterFirstFrame(Boolean(sessionState) && ready, () => {
    // События Hub по kMesh (входящие звонки без интернета) принимаем всегда, пока есть сессия.
    void import('../src/modules/meshHttp').then((m) => m.ensureMeshEvents()).catch(() => undefined);
  });

  useEffect(() => {
    // Presence-опрос не влияет на список чатов: первый тик и так через 8 с.
    if (!sessionState || !ready) return undefined;
    let stop: (() => void) | undefined;
    let cancelled = false;
    const cancel = runAfterFirstFrame(() => {
      if (cancelled) return;
      void import('../src/data/presence').then((m) => {
        if (cancelled) return;
        stop = m.startPresencePolling(queryClient);
      }).catch(() => undefined);
    });
    return () => {
      cancelled = true;
      cancel();
      stop?.();
    };
  }, [sessionState?.userId, ready]);

  useEffect(() => {
    // Монитор сети нужен для outbox/presence, а не для первого кадра.
    if (!ready) return undefined;
    let stop: (() => void) | undefined;
    let cancelled = false;
    const cancel = runAfterFirstFrame(() => {
      if (cancelled) return;
      void import('../src/mesh/NetworkStateMonitor').then((m) => {
        if (cancelled) return;
        stop = m.startNetworkStateMonitor();
      }).catch(() => undefined);
    });
    return () => {
      cancelled = true;
      cancel();
      stop?.();
    };
  }, [ready]);

  useEffect(() => {
    // Нехватка памяти: подрезка кэшей по memoryWarning (iOS)/фону в «Скорости»
    // (Android). Дёшево и не нужно первому кадру: модуль (и его кэши) грузится
    // после первого кадра.
    let stop: (() => void) | undefined;
    let cancelled = false;
    const cancel = runAfterFirstFrame(() => {
      void import('../src/utils/memory').then((m) => {
        if (cancelled) return;
        stop = m.installMemoryPressureWatcher();
      }).catch(() => undefined);
    });
    return () => {
      cancelled = true;
      cancel();
      stop?.();
    };
  }, []);

  // Живой /me на экране подтверждения. В (auth)-группе (app)-layout не
  // смонтирован, поэтому useMe там профиль не обновляет, а store мог держать
  // давний emailVerified:false (почту подтвердили в письме с другого
  // устройства). Перечитываем при входе на /verify и при возврате в фокус;
  // гард ниже пересчитается по обновлённому me и уведёт в чаты.
  const verifyCheckId = React.useRef(0);
  useEffect(() => {
    if (!ready || !sessionState) return undefined;
    if (pathname.split('/').filter(Boolean).pop() !== 'verify') return undefined;
    let disposed = false;
    const check = () => {
      const id = ++verifyCheckId.current;
      void queryClient
        .fetchQuery({ queryKey: ['me'], queryFn: () => api.api.me(), staleTime: 0 })
        .then((fresh) => {
          if (disposed || id !== verifyCheckId.current) return;
          const current = useStore.getState().me;
          // Не откатываем только что принятый код: /me мог ответить старой репликой.
          if (!fresh.emailVerified && current?.emailVerified === true) return;
          useStore.getState().setMe(fresh);
          if (fresh.emailVerified) useStore.getState().setPendingVerifyEmail(null);
        })
        .catch(() => undefined);
    };
    check();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') check();
    });
    // Web: возврат фокуса в окно без смены visibility (переключились с письма).
    const onFocus = () => check();
    const hasWindow = Platform.OS === 'web' && typeof window !== 'undefined';
    if (hasWindow) window.addEventListener('focus', onFocus);
    return () => {
      disposed = true;
      sub.remove();
      if (hasWindow) window.removeEventListener('focus', onFocus);
    };
  }, [pathname, ready, sessionState]);

  useEffect(() => {
    if (!ready) return;
    const inAuth = segments.length === 0 || segments[0] === 'auth' || segments[0] === '(auth)';
    const isJoin = segments[0] === 'join';
    // Публичная База знаний: открыта всем, включая незарегистрированных.
    const isPublicDocs = segments[0] === 'kb';
    const hasSession = Boolean(sessionState) || getSession() !== null;
    // Открытый редирект: `//evil.com` тоже начинается с '/'. Пускаем только
    // внутренние пути без двойного слеша/бэкслэша и без схемы.
    const rawNext = typeof params.next === 'string' ? params.next : '';
    const nextPath =
      rawNext.startsWith('/') && !rawNext.startsWith('//') && !rawNext.includes('\\') &&
      !rawNext.includes('://') && !rawNext.includes('%5c')
        ? rawNext
        : '/chats';

    // Один переход за раз: повторный replace во время анимации нативного
    // стека мог привести к зависанию интерфейса после входа/регистрации.
    const go = (to: string) => {
      if (pathname === to) return;
      const now = Date.now();
      if (lastNavRef.current.to === to && now - lastNavRef.current.at < 1200) return;
      lastNavRef.current = { to, at: now };
      router.replace(to as never);
    };

    // Почта не подтверждена: после входа (или холодного старта с кэшем /me)
    // держим пользователя на экране ввода кода, пока emailVerified !== true.
    // me может быть null (сеть ещё не ответила) — тогда запуск не блокируем:
    // /me догрузится, стор обновится и гард пересчитается.
    // justVerified: код только что принят сервером; не разворачиваем обратно на
    // /verify, пока /me не подтвердит флаг (реплика могла ещё не обновиться).
    const justVerified = emailVerifiedAt != null && Date.now() - emailVerifiedAt < 60_000;
    const unverified = hasSession && me?.emailVerified === false && !justVerified;
    const onVerify = segments[segments.length - 1] === 'verify';
    const verifyEmail = String(me?.email ?? useStore.getState().pendingVerifyEmail ?? '');
    // После регистрации остаёмся на экране ввода кода из письма, пока почта не подтверждена.
    const verifying = !justVerified && (Boolean(useStore.getState().pendingVerifyEmail) || unverified);
    if (hasSession && verifying && !isPublicDocs) {
      if (!onVerify) go(`/verify${verifyEmail ? `?email=${encodeURIComponent(verifyEmail)}` : ''}`);
    } else if (!hasSession && onVerify) {
      // Вышли из аккаунта прямо с экрана подтверждения — возвращаемся на вход.
      go('/login');
    } else if (hasSession && inAuth) {
      // С /verify уходим только когда почта действительно подтверждена:
      // иначе холодный старт без /me успел бы мигнуть в приложение и обратно.
      if (!onVerify || me?.emailVerified === true || justVerified) go(nextPath);
    } else if (!hasSession && !inAuth && !isJoin && !isPublicDocs) go('/login');
  }, [ready, segments, router, params.next, pathname, sessionState, pendingVerify, me?.emailVerified, me?.email, emailVerifiedAt]);

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: theme.background }}>
    <Head>
      <title>Kinto</title>
    </Head>
    <KeyboardProvider>
    <View style={{ flex: 1, backgroundColor: theme.background }} suppressHydrationWarning>
      {/* Единственный фон приложения: плоский токен корневого View + NEON-градиент
          поверх него (null в perf-reduced). Над ним — прозрачные навигация и
          экраны; сплошных подложек уровня страницы нигде не осталось. */}
      <NeonBackground />
      <QueryClientProvider client={queryClient} suppressHydrationWarning>
        <ThemeProvider value={navTheme}>
        {/* Модуль восстанавливается сам при запуске; на экране логина не сканирует. */}
        <ErrorBoundary zone="global">
        <ModuleProvider>
          {mounted ? (
            <>
              <RealtimeBridge />
              <GlobalHotkeys />
              <Stack screenOptions={{ headerShown: false, presentation: 'card', contentStyle: { backgroundColor: 'transparent' } }}>
                <Stack.Screen name="index" />
                <Stack.Screen name="(auth)" />
                <Stack.Screen name="(app)" />
                <Stack.Screen name="join/[token]" options={{ animation: 'slide_from_bottom', gestureEnabled: true, fullScreenGestureEnabled: false, customAnimationOnGesture: false }} />
              </Stack>
              <ModuleAutoBanner />
              {callHostReady ? (
                <ErrorBoundary zone="calls" compact>
                  <React.Suspense fallback={null}>
                    <LazyCallHost />
                  </React.Suspense>
                </ErrorBoundary>
              ) : null}
              <InAppNotifications />
              <ToastHost />
            </>
          ) : null}
          {/* Экран запуска поверх всего: гейт (тема+сессия) только запускает
              анимацию выхода, размонтирует оверлей onExited. */}
          {!splashDone ? (
            <LaunchSplash
              detailed={skeletonDetailed}
              visible={!splashExiting}
              onExited={() => setSplashDone(true)}
            />
          ) : null}
        </ModuleProvider>
        </ErrorBoundary>
        </ThemeProvider>
      </QueryClientProvider>
    </View>
    </KeyboardProvider>
    </GestureHandlerRootView>
  );
}
