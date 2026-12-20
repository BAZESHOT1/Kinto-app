/**
 * Контекст подключения к модулю.
 *
 * Задачи провайдера:
 *  - при запуске и возврате приложения в foreground самим восстановить
 *    последний модуль (web — уже разрешённый USB-порт, native — BLE scan 4 c);
 *  - после handshake мягко привязать модуль к аккаунту (pairModule),
 *    подключить wearable (attachModule) и обновить транспорт в store;
 *  - при разрыве — detachModule и честный статус;
 *  - не спамить: не чаще одной попытки в 30 секунд и никогда на экране логина.
 */
import { feedModuleInfo, initGeo } from '../geo/geoCollector';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { usePathname } from 'expo-router';
import { isNonceSeen, markNonce } from '../data/seenNonces';
import { onMeshQueue } from './meshLink';
import { bumpChatInList } from '../data/chatListPatch';
import { api, isPendingTransfer } from '../data/api';
import { kv } from '../crypto/storage';
import { useStore } from '../state/useStore';
import { getModuleTransport, releaseBleTransport, webBluetoothSupported, webSerialSupported } from './transport';
import { accessReasonText, refreshAccess } from './access';
import { addLink, askOwner, autoCandidates, noteFailure, setGrantedHandler, takeLink, classifyNearby, closePool, fillPool, getPool, poolReady, scoreModule, takeBest, type ModuleKind } from './meshPool';
import { useCallStore } from '../call/callStore';
import { prepareBle } from './ble';
import { rememberIdentity } from '../mesh/MeshIdentityService';
import { flushRelayQueue, queueRelay } from '../kmesh/v1/relay';
import { emitMeshEnvelope, onMeshTextGaveUp, setMeshCapabilities, setMeshSender, setMeshV1Sender } from './meshLink';
import { KMeshV1Client, messageRefForMsgUuid } from '../kmesh/v1/client';
import { getServerChatKey, peekServerChatKey, storeServerChatKey } from '../data/chatkit';
import { loadCachedMessages, saveMessages } from '../data/cache';
import { crc16 } from '../kmesh/v1/protocol';
import { emitKmeshFeed, emitKmeshHistory, emitKmeshSearch, emitKmeshAudio, emitKmeshDataPayload, emitKmeshDataSegment } from '../kmesh/v1/events';
import { setActiveKMeshV1 } from '../kmesh/v1/runtime';
import { startMobileGateway, type MobileGatewayHandle } from '../kmesh/v1/mobileGateway';
import { startMeshForegroundService, stopMeshForegroundService } from './background';
import { flushKoinTraffic, getTrafficReporter, rememberKoinModuleMacs } from './trafficReport';
import { watchModuleLinks } from './linkNotice';
import { classifyModuleName, decodeOwnerClaimToken, parseModuleBleName } from './identity';
import { loadCachedIdentity, refreshCachedIdentity, saveCachedIdentity } from '../kmesh/v1/identity';
import {
  addPendingBleClaim,
  listPendingBleClaims,
  kmeshV1Get,
  kmeshV1List,
  kmeshV1Update,
  removePendingBleClaim,
} from '../data/db';
import {
  readLastModule,
  writeLastModule,
  ModuleTransportError,
  type ConnectionKind,
  type LastModuleRecord,
  type ModuleConnection,
  type ModuleInfo,
} from './types';

const AUTO_RETRY_MS = 30_000;

/** Оба порядка байт MAC: прошивки разных версий могли форматировать eFuse
 *  в прямом и обратном порядке. Сравниваем по обоим, чтобы reconnect не
 *  зависел от версии прошивки. */
function macVariants(value: string): string[] {
  const hex = value.toLowerCase().replace(/^esp32-/, '').replace(/[^0-9a-f]/g, '');
  if (hex.length !== 12) return [value.toLowerCase()];
  const reversed = hex.match(/.{2}/g)?.reverse().join('') ?? hex;
  return [hex, reversed, `esp32-${hex}`, `esp32-${reversed}`];
}

export type AutoModulePhase = 'found' | 'connecting' | 'connected' | 'failed' | 'request' | 'asked';
export interface AutoModuleState {
  key: string;
  name: string;
  isMine: boolean;
  phase: AutoModulePhase;
  error?: string;
  /** BLE-имя чужого личного модуля, к которому можно попросить доступ. */
  ask?: string;
}

/** Этап применения настроек модуля: 1..3 из 3, текст для UI. */
export interface HardwareConfigProgress {
  step: number;
  total: number;
  text: string;
}

interface ModuleContextValue {
  connection: ModuleConnection | null;
  info: ModuleInfo | null;
  connected: boolean;
  /** Идёт подключение/восстановление. */
  busy: ConnectionKind | null;
  /** Идёт отправка Wi-Fi роутера шлюзу. */
  configuring: boolean;
  error: string | null;
  supportedUsb: boolean;
  supportedBle: boolean;
  connectUsb: () => Promise<ModuleInfo | null>;
  connectBle: () => Promise<ModuleInfo | null>;
  disconnect: () => Promise<void>;
  /** Отправить SSID/пароль Wi-Fi активному шлюзу (USB/BLE). Пароль не логируется. */
  configureGateway: (ssid: string, password: string) => Promise<boolean>;
  /**
   * Удалённая настройка железа модуля (тип, пины, мощность). Подпись выдаёт Hub только владельцу;
   * команда уходит в подключённый модуль (BLE/USB) или через него по mesh другому узлу.
   * `onProgress` вызывается на каждом этапе, чтобы UI показал прогресс, а не только тост.
   */
  applyHardware: (
    target: { mac: string; nodeId?: number },
    p: string,
    onProgress?: (progress: HardwareConfigProgress) => void,
  ) => Promise<boolean>;
  /** Передать подключённому модулю команду, подписанную Hub (доступ, профиль). */
  sendSigned: (config: { p: string; epoch: number; sig: string }, mod6: string) => Promise<boolean>;
  /** Прямое соединение с модулем по Bluetooth, рабочее или запасное. */
  linkFor: (mod6: string) => ModuleConnection | null;
  clearError: () => void;
  /** Последняя ошибка подключения синхронно (контекст может быть ещё не обновлён). */
  getLastError: () => string | null;
  /** Глобальное окно найденного/подключаемого модуля. */
  autoModule: AutoModuleState | null;
  acceptAutoModule: () => Promise<void>;
  dismissAutoModule: () => void;
  /** Ручной повтор автовосстановления (например, после включения модуля). */
  restore: () => Promise<void>;
}

const ModuleContext = createContext<ModuleContextValue | null>(null);

export function useModuleConnection(): ModuleContextValue {
  const value = useContext(ModuleContext);
  if (!value) throw new Error('useModuleConnection должен использоваться внутри ModuleProvider');
  return value;
}

/** Достаёт moduleId из ответа API/сохранённой записи. */
function moduleIdOf(row: { id?: string } | null | undefined): string | undefined {
  return row && typeof row.id === 'string' ? row.id : undefined;
}

/** Чужой модуль, на который этот телефон пустили: только связь, без привязки и управления. */
function isGuest(info: ModuleInfo): boolean {
  const bound = Boolean(info.ownerPrefix && info.ownerPrefix !== '00000000');
  return bound && (info.access === 'guest' || info.access === 'none');
}

const kindOf = (info: ModuleInfo): ModuleKind => (!isGuest(info) ? 'own' : info.isPublic ? 'public' : 'granted');

/** Идёт звонок (входящий или активный) — рабочий модуль в это время не меняем. */
function callActive(): boolean {
  const call = useCallStore.getState();
  return Boolean(call.session || call.activeCallId || call.incoming);
}

/** Сетевой вызов с жёстким пределом: без интернета HTTP висит десятки секунд и держит inFlight («Bluetooth занят»). */
function bounded<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error('net_timeout')), ms)),
  ]);
}

/** Android BLE иногда «зависает» в connectGatt: ограничиваем ожидание. */
function withConnectTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error('ble_connect_timeout')), ms)),
  ]);
}

/** Сколько служба ждёт замену потерянному модулю. */
const SEARCH_SERVICE_MS = 30 * 60_000;

export function ModuleProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  void pathname;
  const qc = useQueryClient();
  const session = useStore((s) => s.session);
  const setMeshPeer = useStore((s) => s.setMeshPeer);
  const setTransportModule = useStore((s) => s.setTransportModule);
  const setTransportGateway = useStore((s) => s.setTransportGateway);
  const setNearbyModules = useStore((s) => s.setNearbyModules);

  const [connection, setConnection] = useState<ModuleConnection | null>(null);
  const [info, setInfo] = useState<ModuleInfo | null>(null);
  const [busy, setBusy] = useState<ConnectionKind | null>(null);
  const [configuring, setConfiguring] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lastErrorRef = useRef<string | null>(null);
  const [autoModule, setAutoModule] = useState<AutoModuleState | null>(null);
  const autoRef = useRef<AutoModuleState | null>(null);
  autoRef.current = autoModule;
  const autoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /* Если транспорт уже подключён (restore успел раньше мастера), не держим
   * баннер «Устанавливаем связь…» бесконечно. */
  useEffect(() => {
    if (!connection) return;
    if (autoRef.current?.phase !== 'connecting') return;
    setAutoModule((prev) => (prev && prev.phase === 'connecting' ? { ...prev, phase: 'connected' } : prev));
    const timer = setTimeout(() => setAutoModule(null), 2200);
    return () => clearTimeout(timer);
  }, [connection]);
  const ignoredModulesRef = useRef<Set<string>>(new Set());
  const lastPairResendRef = useRef(0);
  /** Публичный канал: пост можно отправить в кластер открыто, если ключа канала нет. */
  const isPublicChannel = (chatId: string): boolean => {
    const lists = [qc.getQueryData<Array<{ id?: string; type?: string; isPublic?: boolean; visibility?: string }>>(['chats', useStore.getState().session?.username]),
      qc.getQueryData<Array<{ id?: string; type?: string; isPublic?: boolean; visibility?: string }>>(['chats'])];
    for (const list of lists) {
      const chat = Array.isArray(list) ? list.find((c) => c?.id === chatId) : undefined;
      if (chat) return chat.type === 'channel' && (chat.isPublic === true || chat.visibility === 'public');
    }
    return false;
  };
  const cancelAutoKeyRef = useRef<string | null>(null);

  const connectionRef = useRef<ModuleConnection | null>(null);
  const infoRef = useRef<ModuleInfo | null>(null);
  const lastTransportRef = useRef<ModuleConnection | null>(null);
  const lastRecordRef = useRef<LastModuleRecord | null>(null);
  const unsubEnvelopeRef = useRef<(() => void) | null>(null);
  const v1ClientRef = useRef<KMeshV1Client | null>(null);
  const mobileGatewayRef = useRef<MobileGatewayHandle | null>(null);
  const v1UnsubRef = useRef<(() => void) | null>(null);
  const unsubInfoRef = useRef<(() => void) | null>(null);
  useEffect(() => watchModuleLinks(), []);
  const presenceTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const outboxTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const deliveredUuidsRef = useRef<Set<string>>(new Set());
  const configAckRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const configWaitersRef = useRef<Map<string, (ok: boolean) => void>>(new Map());
  const unsubDisconnectRef = useRef<(() => void) | null>(null);
  const lastAttemptRef = useRef(0);
  const inFlightRef = useRef(false);
  const ownedRef = useRef<{ prefix: string | null; mod6: Set<string> }>({ prefix: null, mod6: new Set() });
  const noGatewaySince = useRef(0);
  /** Есть что передавать прямо сейчас: в этот момент рабочий модуль не меняем. */
  const meshBusyRef = useRef(false);
  const mountedRef = useRef(true);
  /** adopt объявлен раньше restore: через ref планируем переподключение после разрыва. */
  const restoreRef = useRef<(() => Promise<void>) | null>(null);
  const connectedToastRef = useRef('');
  const foundToastRef = useRef('');

  const clearError = useCallback(() => {
    lastErrorRef.current = null;
    setError(null);
  }, []);

  const detachCurrent = useCallback(async () => {
    // Koin: перед закрытием сессии пробуем унести накопленные BLE-дельты.
    void flushKoinTraffic().catch(() => undefined);
    mobileGatewayRef.current?.stop();
    mobileGatewayRef.current = null;
    unsubEnvelopeRef.current?.();
    unsubInfoRef.current?.();
    unsubDisconnectRef.current?.();
    v1UnsubRef.current?.();
    v1UnsubRef.current = null;
    v1ClientRef.current = null;
    setActiveKMeshV1(null);
    setMeshV1Sender(null);
    unsubEnvelopeRef.current = null;
    unsubInfoRef.current = null;
    unsubDisconnectRef.current = null;
    const current = connectionRef.current;
    connectionRef.current = null;
    infoRef.current = null;
    if (mountedRef.current) {
      setConnection(null);
      setInfo(null);
    }
    if (current) await current.close().catch(() => undefined);
    useStore.getState().setMeshIncomingActive(false);
  }, []);

  const refreshLists = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ['modules'] });
  }, [qc]);

  /** Принять уже открытое подключение: мягкая привязка, attach, store, сохранение. */
  const adopt = useCallback(
    async (transport: ModuleConnection, nextInfo: ModuleInfo) => {
      const kind = transport.kind;
      console.log('[module]', 'adopt start', kind, nextInfo.hardwareId);
      // Старое соединение закрываем только после успешного нового handshake.
      const previous = connectionRef.current;
      const previousInfo = infoRef.current;
      const guest = isGuest(nextInfo);
      /* То же соединение принимают и мастер подключения, и страховочный таймер. Второй раз оно не принимается: иначе
       * на нём оказывалось два обработчика, и каждый кадр разбирался и подтверждался дважды, вдвое занимая эфир. */
      if (previous === transport && v1ClientRef.current && previousInfo && previousInfo.hardwareId === nextInfo.hardwareId
        && isGuest(previousInfo) === guest) {
        return;
      }
      connectionRef.current = transport;
      infoRef.current = nextInfo;
      // Транспорт уже открыт — сразу разрешаем отправку, не дожидаясь
      // остальных шагов adopt (они могут подвиснуть на сети/сервисе).
      setMeshSender((chatId, envelope) => transport.sendEnvelope(chatId, envelope));
      // Сообщения без интернета идут универсальным DATA (kMesh App Protocol), а не пакетами прошивки.
      setMeshV1Sender(async (chatId, text, clientId) => {
        const m = await import('./meshPeer');
        return m.deliverMeshText(chatId, text, clientId);
      });
      console.log('[module]', 'senders ready', kind);
      if (mountedRef.current) {
        setConnection(transport);
        setInfo(nextInfo);
        setError(null);
      }
      if (previous && previous !== transport) {
        mobileGatewayRef.current?.stop();
        mobileGatewayRef.current = null;
        v1UnsubRef.current?.();
        v1UnsubRef.current = null;
        unsubDisconnectRef.current?.();
        unsubDisconnectRef.current = null;
        // Прежний рабочий модуль не отключаем: он остаётся запасным. Исключённый
        // пользователем из автоподключения закрываем, чтобы он не занимал соединение.
        const prevMod6 = previousInfo ? String(previousInfo.bleMod6 ?? previousInfo.hardwareId.slice(-6)).toLowerCase() : '';
        if (Platform.OS !== 'web' && previous.isOpen && previousInfo && getPool().settings.mode !== 'manual' && !getPool().settings.disabled.includes(prevMod6)) {
          addLink(previous, previousInfo, kindOf(previousInfo));
        } else {
          await previous.close().catch(() => undefined);
        }
      }
      releaseBleTransport(transport);

      // Android: пока модуль подключён, mesh живёт в foreground service.
      // Запускаем сразу после установления связи, пока приложение активно
      // (Android 12+ ограничивает старт сервиса из фона).
      // iOS: no-op (background BLE включён через UIBackgroundModes).
      void startMeshForegroundService({ publicId: nextInfo.publicId, role: nextInfo.role });

      unsubInfoRef.current?.();
      unsubInfoRef.current =
        transport.onInfo?.((next) => {
          if (connectionRef.current !== transport) return;
          infoRef.current = next;
          if (mountedRef.current) setInfo(next);
          setTransportModule({ gateway: Boolean(next.gateway), model: next.role });
          setTransportGateway(Boolean(next.gateway));
          setMeshCapabilities({
            connected: true,
            gateway: Boolean(next.gateway),
            queue: Number(next.queue ?? 0),
            neighbors: Number(next.neighbors ?? next.nb?.length ?? 0),
          });
        }) ?? null;

      unsubDisconnectRef.current?.();
      unsubDisconnectRef.current = transport.onDisconnect(() => {
        if (connectionRef.current !== transport) return;
        // Koin: разрыв модуля — удобный момент отправить накопленные дельты.
        void flushKoinTraffic().catch(() => undefined);
        mobileGatewayRef.current?.stop();
        mobileGatewayRef.current = null;
        // Службу не останавливаем: без неё Android замораживает приложение в фоне и замену модулю никто не найдёт.
        void startMeshForegroundService({ searching: true });
        setTimeout(() => {
          if (!connectionRef.current && !getPool().links.length) void stopMeshForegroundService();
        }, SEARCH_SERVICE_MS);
        const last = lastRecordRef.current;
        connectionRef.current = null;
        infoRef.current = null;
        unsubInfoRef.current?.();
        unsubInfoRef.current = null;
        setMeshSender(null);
        // Без активного канала KMesh-клиент не должен принимать тексты: они
        // встанут в очередь meshLink и уйдут после переподключения.
        v1UnsubRef.current?.();
        v1UnsubRef.current = null;
        v1ClientRef.current = null;
        setActiveKMeshV1(null);
        setMeshV1Sender(null);
        setMeshCapabilities({ connected: false, gateway: false, queue: 0, neighbors: 0 });
        useStore.getState().setMeshIncomingActive(false);
        if (mountedRef.current) {
          setConnection(null);
          setInfo(null);
          setTransportModule(null);
          setTransportGateway(false);
        }
        if (presenceTimerRef.current) {
          clearInterval(presenceTimerRef.current);
          presenceTimerRef.current = null;
        }
        if (outboxTimerRef.current) {
          clearInterval(outboxTimerRef.current);
          outboxTimerRef.current = null;
        }
        // Wearable больше не подключён к клиенту — честно сообщаем серверу.
        if (last?.moduleId && last.role === 'wearable') {
          void api.detachModule(last.moduleId).catch(() => undefined);
        }
        refreshLists();
        // Есть запасной модуль — продолжаем через него без паузы.
        const spare = takeBest(false);
        if (spare) {
          void adopt(spare.transport, spare.info).catch(() => undefined);
          return;
        }
        if (!getPool().settings.reconnect) return;
        // Разрыв (в т.ч. из-за сбоя записи) — сразу пробуем поднять связь
        // заново, не дожидаясь 30-секундного опроса.
        lastAttemptRef.current = 0; // без 30-секундной паузы автоповтора
        setTimeout(() => void restoreRef.current?.(), 2500);
      });

      // Web Bluetooth/Serial отдаёт входящие конверты сюда.
      unsubEnvelopeRef.current?.();
      unsubEnvelopeRef.current = transport.onEnvelope((message) => {
        if (!message || typeof message.chatId !== 'string' || !message.envelope) return;
        // Входящий mesh-трафик: отмечаем активность до любых веток обработки.
        useStore.getState().setMeshIncomingActive(true);
        const env = message.envelope as Record<string, any>;
        if (message.chatId === '__presence__' && env?.kind === 'presence') {
          setMeshPeer({
            userId: String(env.userId || ''),
            username: String(env.username || ''),
            publicId: env.publicId != null ? String(env.publicId) : undefined,
          });
          return;
        }
        // Отдаём конверт всем слушателям без фильтра по chatId. Через этот же
        // путь идут KMT http_resp (chatId '__http__'), поэтому guard здесь недопустим.
        emitMeshEnvelope(message.envelope as never);
      });
      // Пока модуль подключён, messaging может отправлять через mesh.
      setMeshSender((chatId, envelope) => transport.sendEnvelope(chatId, envelope));

      // KMesh_v1: тот же GATT, но бинарный протокол. Он приоритетнее
      // legacy-конвертов и уходит на шлюз флагом TO_INTERNET.
      if (transport.rawLink) {
        const raw = transport.rawLink;
        const refOf = (chatId: string): number => crc16(new TextEncoder().encode(chatId)) || 1;
        const resolveChat = (ref: number): string | undefined => {
          const lists = [
            qc.getQueryData<Array<{ id?: unknown }>>(['chats', session?.username]),
            qc.getQueryData<Array<{ id?: unknown }>>(['chats']),
          ];
          for (const list of lists) {
            if (!Array.isArray(list)) continue;
            const found = list.find(
              (row) => row && typeof row.id === 'string' && refOf(row.id) === ref,
            );
            if (found && typeof found.id === 'string') return found.id;
          }
          return undefined;
        };
        const v1 = new KMeshV1Client({
          link: {
            send: (frame) => raw.send(frame),
            ...(raw.sendProgress
              ? { sendProgress: (frame, onProgress) => raw.sendProgress!(frame, onProgress) }
              : {}),
          },
          onSendProgress: (event) => {
            qc.setQueryData<unknown[]>(['messages', event.chatId], (prev) => {
              if (!Array.isArray(prev)) return prev;
              return prev.map((row) => {
                const m = row as { clientId?: string; id?: string };
                const match =
                  (event.clientId && m.clientId === event.clientId) ||
                  m.id === `mesh-${event.msgUuid}`;
                if (!match) return row;
                // Уже принято шлюзом/доставлено — прогресс повторной отправки статус не перетирает.
                if ((row as { storedOnGateway?: boolean }).storedOnGateway || (row as { delivered?: boolean }).delivered) {
                  return row;
                }
                const label =
                  event.phase === 'nokey'
                    ? 'Нет ключа чата · отправится, когда будет связь с Hub'
                    : event.phase === 'preparing'
                    ? 'Подготовка KMesh…'
                    : event.phase === 'key'
                      ? 'Получаем постоянный ключ чата…'
                      : event.phase === 'sent'
                        ? 'Передано в модуль · ожидание подтверждения'
                        : event.phase === 'sending'
                          ? event.total > 1
                            ? `Отправка в модуль… ${event.sent}/${event.total} Б`
                            : 'Отправка в модуль…'
                          : event.sent >= event.total
                            ? 'Передано в модуль · ожидание подтверждения'
                            : 'Отправка в модуль…';
                return {
                  ...(row as object),
                  kmeshSent: event.sent,
                  kmeshTotal: event.total > 1 ? event.total : 0,
                  kmeshLabel: label,
                };
              });
            });
          },
          resolveChatByRef: resolveChat,
          onInfo: (info) => {
            setMeshCapabilities({ queue: info.queue });
            // Шлюз в кластере = доступ к Hub: переводим сообщения под ключом пары на серверный ключ.
            if (info.gateway && Date.now() - lastPairResendRef.current > 60_000) {
              lastPairResendRef.current = Date.now();
              setTimeout(() => void v1ClientRef.current?.resendPairViaGateway().catch(() => 0), 3000);
            }
            setTransportGateway(info.gateway);
            if (info.nodeId && !guest) void api.kmeshV1NodeBind(info.nodeId).catch(() => undefined);
          },
          onSearch: (reqId, results, more) => emitKmeshSearch({ reqId, results, more }),
          onLocalSearchRequest: (q) => {
            // Отвечаем соседям только публичным: свой профиль, публичные группы/каналы из своего списка.
            const needle = q.trim().replace(/^@+/, '').toLowerCase();
            if (needle.length < 2) return [];
            const out: Array<{ type: number; name: string }> = [];
            const me = useStore.getState().session?.username ?? '';
            if (me && me.toLowerCase().includes(needle)) out.push({ type: 1, name: '@' + me });
            const list = qc.getQueryData<Array<{ type?: string; title?: string; isPublic?: boolean; visibility?: string }>>(['chats', me]) ?? [];
            for (const chat of list) {
              const isPublic = chat.isPublic === true || chat.visibility === 'public';
              if (!isPublic || !chat.title || chat.type === 'direct') continue;
              if (chat.title.toLowerCase().includes(needle)) out.push({ type: chat.type === 'channel' ? 3 : 2, name: chat.title });
              if (out.length >= 6) break;
            }
            return out;
          },
          onChatKey: (chatId, version, key) => {
            console.log('[kmesh]', 'chat key received', { chatId, version, bytes: key.length });
            void storeServerChatKey(chatId, version, key).catch(() => undefined);
          },
          onFeed: (entries, more) => emitKmeshFeed({ entries, more }),
          onAudioFrame: (frame) => emitKmeshAudio(frame),
          onDataPayload: (envelope) => emitKmeshDataPayload(envelope),
          onDataSegment: (body) => emitKmeshDataSegment(body),
          onHistory: (chatRef, messages, more) => emitKmeshHistory({ chatRef, messages, more }),
          onReceipt: (chatRef, entries) => {
            const chatId = resolveChat(chatRef);
            if (!chatId) return;
            const now = Date.now();
            qc.setQueryData<unknown[]>(['messages', chatId], (prev) => {
              const rows = Array.isArray(prev) ? [...prev] : [];
              let changed = false;
              for (const entry of entries) {
                const index = rows.findIndex((row) => {
                  const m = row as { id?: string; msgUuid?: string };
                  return (
                    m.msgUuid === entry.msgUuid ||
                    m.id === entry.msgUuid ||
                    m.id === `mesh-${entry.msgUuid}`
                  );
                });
                if (index < 0) continue;
                const row = rows[index] as { delivered?: boolean; read?: boolean };
                if (row.read === true) continue;
                rows[index] = {
                  ...(rows[index] as object),
                  delivered: true,
                  ...(entry.read ? { read: true } : {}),
                };
                changed = true;
              }
              return changed ? rows : prev;
            });
            // Кэш: иначе после закрытия чата квитанция пропадёт.
            void (async () => {
              const cached = await loadCachedMessages(chatId).catch(() => null);
              if (!Array.isArray(cached)) return;
              let changed = false;
              const patched = cached.map((row) => {
                const m = row as { id?: string; msgUuid?: string; read?: boolean };
                const entry = entries.find(
                  (e) => m.msgUuid === e.msgUuid || m.id === e.msgUuid || m.id === `mesh-${e.msgUuid}`,
                );
                if (!entry || m.read === true) return row;
                changed = true;
                return { ...(row as object), delivered: true, ...(entry.read ? { read: true } : {}) };
              });
              if (changed) saveMessages(chatId, patched);
            })();
            console.log('[kmesh]', 'receipt', { chatId, count: entries.length, read: entries.some((e) => e.read), at: now });
          },
          onStatus: (event) => {
            void (async () => {
              const uuid = String(event.msgUuid).toLowerCase();
              const waiter = configWaitersRef.current.get(uuid);
              if (waiter) {
                configWaitersRef.current.delete(uuid);
                waiter(event.status >= 2 && event.status !== 5);
              }
              if (event.status === 4) {
                deliveredUuidsRef.current.add(uuid);
              } else if (deliveredUuidsRef.current.has(uuid)) {
                // Hub уже подтвердил: поздние ACK/повторы не откатывают статус.
                return;
              }
              const configTimer = configAckRef.current.get(uuid);
              if (configTimer && event.status >= 2) {
                clearTimeout(configTimer);
                configAckRef.current.delete(uuid);
                useStore.getState().pushToast({
                  kind: 'success',
                  message: 'Модуль получил настройки и перезагружается.',
                });
              }
              const item = await kmeshV1Get(event.msgUuid).catch(() => null);
              const ref = messageRefForMsgUuid(event.msgUuid);
              const clientId = item?.clientId ?? ref.clientId;
              const chatId = item?.chatId ?? ref.chatId;
              console.log('[kmesh]', 'status', { uuid: event.msgUuid, status: event.status, found: Boolean(item), client: clientId ?? '-' });
              if (!chatId) return;
              if (item) {
                const nextState =
                  event.status === 5
                    ? 'FAILED'
                    : event.status === 4
                      ? 'SYNCED_PERMANENT'
                      : event.status >= 2
                        ? 'SYNC_PENDING'
                        : item.state;
                // Подтверждение Hub окончательное: поздний ACK шлюза (3) не должен
                // возвращать сообщение в «ожидание подтверждения».
                if (nextState !== item.state && !(item.state === 'SYNCED_PERMANENT' && event.status !== 4)) {
                  await kmeshV1Update({ ...item, state: nextState, serverSeq: event.serverSeq }).catch(
                    () => undefined,
                  );
                }
              }
              // Оптимистичное сообщение в ленте: снимаем «часики» по ACK/доставке.
              // 2 — квитанция узла сети, а не получателя и не Hub: сообщение ещё в пути.
              const delivered = event.status === 4;
              const failed = event.status === 5;
              const label =
                event.status === 0
                  ? 'В очереди модуля…'
                  : event.status === 1
                    ? 'Передано в mesh…'
                    : event.status === 2
                      ? 'Передано в mesh · ждём подтверждения'
                      : event.status === 3
                        ? 'Шлюз принял · ждём подтверждения Hub…'
                        : event.status === 4
                          ? 'Сохранено в Hub'
                          : event.status === 5
                            ? 'Ошибка отправки'
                            : 'Отправка…';
              qc.setQueryData<unknown[]>(['messages', chatId], (prev) => {
                const rows = Array.isArray(prev) ? [...prev] : [];
                const index = rows.findIndex((row) => {
                  const m = row as { text?: string; clientId?: string; pending?: boolean };
                  if (clientId && m.clientId === clientId) return true;
                  return Boolean(item?.text) && m.text === item?.text && Boolean(m.pending);
                });
                if (index < 0) {
                  console.log('[kmesh]', 'status: bubble not found', { rows: rows.length });
                  return prev;
                }
                if ((rows[index] as { delivered?: boolean }).delivered && !delivered) {
                  // Поздний ACK шлюза после подтверждения Hub не откатывает пузырь.
                  return prev;
                }
                rows[index] = {
                  ...(rows[index] as object),
                  pending: !delivered && !failed,
                  delivered,
                  msgUuid: event.msgUuid,
                  failed,
                  storedOnGateway: event.status === 3,
                  kmeshLabel: label,
                };
                return rows;
              });
              // Тот же статус сохраняем в локальную ленту: иначе после закрытия чата
              // «ожидание подтверждения» возвращалось из кэша, хотя Hub уже сохранил.
              const cachedRows = await loadCachedMessages(chatId).catch(() => null);
              if (Array.isArray(cachedRows)) {
                let changed = false;
                const patched = cachedRows.map((row) => {
                  const m = row as { text?: string; clientId?: string; pending?: boolean };
                  const match = (clientId && m.clientId === clientId) || (Boolean(item?.text) && m.text === item?.text && Boolean(m.pending));
                  if (!match) return row;
                  if ((row as { delivered?: boolean }).delivered && !delivered) return row;
                  changed = true;
                  return {
                    ...(row as object),
                    pending: !delivered && !failed,
                    delivered,
                    msgUuid: event.msgUuid,
                    failed,
                    storedOnGateway: event.status === 3,
                    kmeshLabel: label,
                  };
                });
                if (changed) saveMessages(chatId, patched);
              }
            })();
          },
          onSecureMessage: (message) => {
            void (async () => {
              if (message.srcNodeId === v1.getNodeId()) return;
              // Повторная доставка той же копии (очередь Hub, ретрансляция) или уже показанное
              // по сети сообщение: nonce шифрования совпадает — не показываем второй раз.
              if (isNonceSeen(message.nonce)) return;
              markNonce(message.nonce);
              const text = await v1.decryptMessage(
                message.chatId,
                message.ciphertext,
                message.nonce,
              );
              if (text == null) return;
              // Квитанция «доставлено» — коротким пакетом, без ACK и без текста.
              v1.sendReceipt(message.chatId, message.chatRef, [{ msgUuid: message.msgUuid, read: false }]);
              console.log('[kmesh]', 'secure message', {
                chatId: message.chatId,
                src: message.srcNodeId,
                bytes: message.ciphertext.length,
              });
              // Серверные сообщения шифруют JSON-payload (text/kind/file),
              // KMesh-отправки — обычный текст. Поддерживаем оба вида.
              let bodyText = text;
              if (text.startsWith('{')) {
                try {
                  const parsed = JSON.parse(text) as { text?: unknown; ts?: unknown; sig?: unknown };
                  if (typeof parsed.text === 'string') bodyText = parsed.text;
                  // Сообщение под ключом пары с подписью автора: сохраняем для выгрузки на Hub,
                  // если автор сам туда не выйдет (сохранность личных сообщений).
                  if (message.kind.startsWith('text:pair') && typeof parsed.sig === 'string' && typeof parsed.ts === 'number') {
                    void queueRelay({ msgUuid: message.msgUuid, chatId: message.chatId, text: bodyText, ts: parsed.ts, sig: parsed.sig })
                      .then(() => (useStore.getState().transportOnline ? flushRelayQueue() : 0))
                      .catch(() => undefined);
                  }
                } catch {
                  /* это обычный текст */
                }
              }
              const createdAt = message.createdAt
                ? new Date(message.createdAt * 1000).toISOString()
                : new Date().toISOString();
              const entry = {
                id: `mesh-${message.msgUuid}`,
                msgUuid: message.msgUuid,
                chatId: message.chatId,
                seq: 0,
                kind: message.kind.startsWith('text') ? 'text' : message.kind,
                text: bodyText,
                createdAt,
                mine: false,
                senderNodeId: message.srcNodeId,
              };
              qc.setQueryData<unknown[]>(['messages', message.chatId], (prev) => {
                const list = Array.isArray(prev) ? prev : [];
                if (list.some((m) => (m as { id?: string })?.id === entry.id)) return list;
                return [...list, entry].sort(
                  (a, b) =>
                    new Date((a as { createdAt?: string })?.createdAt ?? 0).getTime() -
                    new Date((b as { createdAt?: string })?.createdAt ?? 0).getTime(),
                );
              });
              useStore.getState().setChatPreview(message.chatId, {
                id: entry.id,
                text: bodyText,
                kind: message.kind,
                mine: false,
                at: createdAt,
              });
              bumpChatInList(qc, message.chatId, createdAt, false);
              if (useStore.getState().transportOnline) void qc.invalidateQueries({ queryKey: ['chats'] });
            })();
          },
          onMessage: (message) => {
            if (!message.text || message.srcNodeId === v1.getNodeId()) return;
            const chatId = resolveChat(message.chatRef);
            if (!chatId) return;
            v1.sendReceipt(chatId, message.chatRef, [{ msgUuid: message.msgUuid, read: false }]);
            const createdAt = new Date(message.createdAt || Date.now()).toISOString();
            const entry = {
              id: message.msgUuid,
              msgUuid: message.msgUuid,
              chatId,
              seq: 0,
              kind: 'text',
              text: message.text,
              createdAt,
              mine: false,
              senderNodeId: message.srcNodeId,
            };
            qc.setQueryData<unknown[]>(['messages', chatId], (prev) => {
              const list = Array.isArray(prev) ? prev : [];
              if (list.some((m) => (m as { id?: string })?.id === entry.id)) return list;
              return [...list, entry].sort(
                (a, b) =>
                  new Date((a as { createdAt?: string })?.createdAt ?? 0).getTime() -
                  new Date((b as { createdAt?: string })?.createdAt ?? 0).getTime(),
              );
            });
            useStore.getState().setChatPreview(chatId, {
              id: entry.id,
              text: entry.text,
              kind: 'text',
              mine: false,
              at: createdAt,
            });
            bumpChatInList(qc, chatId, createdAt, false);
            if (useStore.getState().transportOnline) void qc.invalidateQueries({ queryKey: ['chats'] });
          },
        });
        v1ClientRef.current = v1;
        setActiveKMeshV1(v1);
        v1UnsubRef.current = raw.onData((chunk) => v1.handleData(chunk));
        // nodeId из legacy INFO: не зависим от доставки v1 INFO.
        if (nextInfo.nodeId) {
          v1.setNodeId(nextInfo.nodeId);
          // Биндим в фоне: adopt не должен ждать HTTP, иначе мастер
          // подключения «висит» на медленной сети.
          if (!guest) void api.kmeshV1NodeBind(nextInfo.nodeId).catch(() => undefined);
        }
        // Без интернета заранее просим у Hub (через шлюз kMesh) серверные ключи последних чатов, которых
        // нет на устройстве: иначе первая отправка ждёт ключ, а входящие нечем расшифровать.
        if (!useStore.getState().transportOnline) {
          void (async () => {
            await new Promise((resolve) => setTimeout(resolve, 4000));
            const cachedChats = qc.getQueryData<Array<{ id?: unknown; encryption?: unknown }>>(['chats', session?.username]) ?? [];
            for (const chat of cachedChats.slice(0, 4)) {
              if (typeof chat?.id !== 'string' || chat.encryption === 'e2e') continue;
              if (v1ClientRef.current !== v1) return;
              if (await peekServerChatKey(chat.id).catch(() => null)) continue;
              // Обычный запрос ключа: без интернета он сам идёт туннелем через kMesh. Старую служебную команду
              // модуль отбрасывает (прошивка переносит только универсальный DATA).
              await getServerChatKey(chat.id).catch(() => undefined);
            }
          })();
        }
        // Мобильный шлюз: модуль → приложение → Hub и обратно.
        mobileGatewayRef.current?.stop();
        // Раздавать интернет кластеру через чужой модуль нельзя: модуль принимает это только от владельца.
        mobileGatewayRef.current = guest ? null : startMobileGateway(v1);
        setMeshV1Sender(async (chatId, text, clientId) => {
          const m = await import('./meshPeer');
          return m.deliverMeshText(chatId, text, clientId);
        });
        void v1.hello();
        void v1.syncOutbox().catch(() => undefined);
        // Очередь отправки в модуль живёт в памяти: после перезапуска приложения неподтверждённые тексты берём из
        // сохранённой очереди досылки, иначе без интернета они так и остались бы неотправленными.
        void import('../data/db').then(async (db) => {
          const { sendTextViaMesh } = await import('./meshLink');
          const { MESH_VOICE_MIME, meshVoiceText } = await import('../data/voiceMesh');
          for (const item of await db.listOutbox()) {
            const { text, file } = item as { text?: unknown; file?: { mime?: string; data?: string; duration?: number; name?: string } };
            if (!item.clientId) continue;
            if (file?.mime === MESH_VOICE_MIME && file.data) {
              // Маркер в mesh-очередь — в обоих режимах: deliverMeshText ведёт серверное на Hub
              // через шлюз, а E2E — только пиру под ключом чата (открытое аудио Hub не видит никогда).
              await sendTextViaMesh(item.chatId, meshVoiceText(file.data, file.duration ?? 1, file.name), item.clientId);
            } else if (typeof text === 'string' && text) await sendTextViaMesh(item.chatId, text, item.clientId);
          }
        }).catch(() => undefined);
        // После переподключения модуля повторяем сообщения, чьё подтверждение Hub
        // потерялось (перезагрузка модуля/обрыв): тот же msg_uuid и nonce, без дублей.
        setTimeout(() => {
          if (v1ClientRef.current !== v1) return;
          // Интернет уже есть — повтор идёт через HTTP (syncOutbox), не по радио.
          if (useStore.getState().transportOnline) return;
          void v1.resendUnconfirmed().catch(() => 0);
        }, 3500);
        if (outboxTimerRef.current) clearInterval(outboxTimerRef.current);
        outboxTimerRef.current = setInterval(() => {
          if (v1ClientRef.current !== v1) return;
          if (useStore.getState().transportOnline) return;
          void v1.resendUnconfirmed(2).catch(() => 0);
        }, 20_000);
        // Первичная привязка на уровне прошивки: если модуль ещё свободен,
        // сразу пишем в него prefix/net из оффлайн-кэша пользователя.
        if ((nextInfo.ownerPrefix ?? '00000000').toLowerCase() === '00000000') {
          const cachedIdentity = (await loadCachedIdentity()) ?? (await bounded(refreshCachedIdentity(), 2500).catch(() => null));
          if (cachedIdentity) {
            await new Promise((resolve) => setTimeout(resolve, 250));
            await v1
              .assignOwnerLocal({
                prefix: cachedIdentity.blePrefix,
                netId: cachedIdentity.netId,
                epoch: 1,
              })
              .catch(() => undefined);
          }
        }
        const cachedChats =
          qc.getQueryData<Array<{ id?: unknown }>>(['chats', session?.username]) ?? [];
        for (const chat of useStore.getState().transportOnline ? cachedChats.slice(0, 50) : []) {
          if (typeof chat?.id === 'string') {
            void api.kmeshV1RegisterRef(chat.id).catch(() => undefined);
          }
        }
      }

      // Profile-presence: только username/publicId/userId, без списка чатов.
      if (session) {
        const presence = () => {
          void transport
            .sendEnvelope('__presence__', {
              kind: 'presence',
              userId: session.userId,
              username: session.username,
              publicId: nextInfo.publicId,
            })
            .catch(() => undefined);
        };
        if (presenceTimerRef.current) clearInterval(presenceTimerRef.current);
        presence();
        let beats = 0;
        presenceTimerRef.current = setInterval(() => {
          beats += 1;
          // «Я на связи» раз в минуту одним коротким запросом: по нему Hub знает, через какой модуль слать входящие.
          if (!useStore.getState().transportOnline) void import('./meshHttp').then((h) => h.meshHttpFetch('/v1/kmesh/v1/access/here')).catch(() => undefined);
          if (beats % 5 === 0) presence();
        }, 60_000);
      }

      // Без интернета сразу сообщаем Hub, через какой модуль теперь отвечать этому телефону.
      if (!useStore.getState().transportOnline) {
        setTimeout(() => void import('./meshHttp').then((h) => h.meshHttpFetch('/v1/kmesh/v1/access/here')).catch(() => undefined), 1500);
      }

      if (guest) {
        setTransportModule({ gateway: Boolean(nextInfo.gateway), model: nextInfo.role });
        setTransportGateway(Boolean(nextInfo.gateway));
        setMeshCapabilities({ connected: true, gateway: Boolean(nextInfo.gateway), queue: 0, neighbors: 0 });
        return;
      }

      let moduleId: string | undefined;
      let publicId = /^\d{8}$/.test(String(nextInfo.publicId ?? '')) ? nextInfo.publicId : undefined;
      try {
        const paired = await bounded(api.pairModule({
          hardwareId: nextInfo.hardwareId,
          bleMac: nextInfo.bleMac,
          publicId,
          role: nextInfo.role,
          transport: kind,
          firmware: nextInfo.firmware || undefined,
          battery: nextInfo.battery,
        }), 4000);
        if (isPendingTransfer(paired)) {
          const message = 'Модуль принадлежит другому пользователю. Заявка на перенос отправлена.';
          if (mountedRef.current) setError(message);
          useStore.getState().pushToast({ kind: 'error', message });
        } else {
          moduleId = moduleIdOf(paired);
          publicId = nextInfo.publicId ?? paired.publicId;
        }
      } catch (pairError) {
        // Связь есть, но сервер не принял привязку — показываем причину,
        // соединение не рвём: модуль может работать локально.
        if (mountedRef.current) {
          // net_timeout — просто нет интернета: связь с модулем есть, привязка дойдёт позже.
          if (!(pairError instanceof Error && pairError.message === 'net_timeout')) setError(
            pairError instanceof Error
              ? `Модуль подключён, но привязка не удалась: ${pairError.message}`
              : 'Модуль подключён, но привязка не удалась.',
          );
        }
      }

      // Свободный модуль: после ручного подключения сразу привязываем
      // к текущему пользователю и переименовываем BLE через SET_OWNER.
      if ((nextInfo.ownerPrefix ?? '').toLowerCase() === '00000000' && transport.setOwner) {
        try {
          const claim = await bounded(api.kmeshV1ClaimModule(nextInfo.hardwareId), 4000);
          const decoded = claim.claimToken ? decodeOwnerClaimToken(claim.claimToken) : null;
          if (decoded) {
            if (v1ClientRef.current) await v1ClientRef.current.setOwner(decoded);
            else await transport.setOwner(decoded);
            useStore.getState().pushToast({
              kind: 'success',
              message: `Модуль привязан: KL-${decoded.prefix}-${claim.mod6 ?? ''}`,
            });
            void refreshCachedIdentity();
          }
        } catch {
          /* привязка повторится при следующем подключении */
        }
      }

      // После полной перепрошивки модуль забывает профиль доступа: возвращаем ему настройки из аккаунта.
      if (nextInfo.access === 'owner') {
        void (async () => {
          const state = await bounded(api.kmeshAccess(), 8000);
          const mine = state.modules.find((x) => x.mod6 === nextInfo.bleMod6);
          const cur = connectionRef.current?.info;
          if (!mine || !cur || cur.bleMod6 !== mine.mod6 || cur.isPublic === undefined) return;
          if (cur.isPublic === mine.public && cur.guests === mine.guests && cur.requests === mine.requests && cur.relay === mine.relay) return;
          const { config } = await api.kmeshModuleAccess(mine.moduleMac, {});
          if (config) await v1ClientRef.current?.sendHwConfig(config.p, config.epoch, config.sig);
        })().catch(() => undefined);
      }

      const record: LastModuleRecord = {
        hardwareId: nextInfo.hardwareId,
        publicId,
        moduleId,
        role: nextInfo.role,
        kind,
      };
      void rememberIdentity(nextInfo);
      lastRecordRef.current = record;
      await writeLastModule(kv, record);

      setTransportModule({ gateway: Boolean(nextInfo.gateway), model: nextInfo.role });
      setTransportGateway(Boolean(nextInfo.gateway));
      setMeshCapabilities({
        connected: true,
        gateway: Boolean(nextInfo.gateway),
        queue: Number(nextInfo.queue ?? 0),
        neighbors: Number(nextInfo.neighbors ?? nextInfo.nb?.length ?? 0),
        // Живой RSSI из INFO: адаптивная очередь kMesh паузит объёмные передачи на слабом сигнале.
        rssi: Number(nextInfo.rssi ?? 0),
      });

      // Носимый модуль физически подключён к этому клиенту.
      if (nextInfo.role === 'wearable' && moduleId) {
        try {
          await bounded(api.attachModule(moduleId, kind), 4000);
        } catch {
          /* attach повторится при следующем восстановлении */
        }
      }
      refreshLists();
      // Уведомление о подключении (не чаще раза в 5 минут на устройство).
      const deviceKey = `${nextInfo.hardwareId}:${Math.floor(Date.now() / 300_000)}`;
      const notify = useStore.getState().moduleNotify;
      if ((notify === 'all' || notify === 'inapp') && connectedToastRef.current !== deviceKey) {
        connectedToastRef.current = deviceKey;
        useStore.getState().pushToast({
          kind: 'success',
          message: `Модуль подключён${nextInfo.publicId ? ` · ${nextInfo.publicId}` : ''}`,
        });
      }
    },
    [refreshLists, setTransportModule],
  );

  /** Ручное подключение: пользователь сам выбирает устройство. */
  const connect = useCallback(
    async (kind: ConnectionKind): Promise<ModuleInfo | null> => {
      // Автоскан restore() может держать inFlightRef до ~12 с (скан + HELLO).
      // Раньше ручное подключение молча возвращало null — теперь ждём.
      if (inFlightRef.current) {
        const deadline = Date.now() + 14_000;
        while (inFlightRef.current && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
        if (inFlightRef.current) {
          const busyMessage = 'Bluetooth занят поиском модуля. Подождите пару секунд и повторите.';
          lastErrorRef.current = busyMessage;
          if (mountedRef.current) setError(busyMessage);
          return null;
        }
      }
      inFlightRef.current = true;
      setBusy(kind);
      setError(null);
      const transport = getModuleTransport(kind);
      try {
        if (!transport.supported) {
          throw new ModuleTransportError(
            kind === 'usb'
              ? 'USB недоступен на этой платформе. На телефоне используйте BLE.'
              : 'Bluetooth недоступен в этом браузере. На iOS Safari Web Bluetooth нет — нужно нативное приложение.',
            'unsupported',
          );
        }
        const nextInfo = await transport.open();
        if (nextInfo.access === 'none') {
          // Личный модуль другого человека: просим у владельца доступ.
          const reason = (transport as { accessReason?: number }).accessReason ?? 0;
          let message = accessReasonText(reason);
          if ((reason === 2 || reason === 3 || reason === 4) && nextInfo.ownerPrefix && nextInfo.bleMod6 && useStore.getState().transportOnline) {
            const sent = await api.kmeshAccessRequest(nextInfo.ownerPrefix, nextInfo.bleMod6).then(() => true).catch(() => false);
            message += sent ? ' Запрос отправлен: подключимся, когда владелец разрешит.' : ' Запрос не отправился: владелец не принимает запросы или нет связи.';
          }
          throw new ModuleTransportError(message, 'handshake');
        }
        await adopt(transport, nextInfo);
        return nextInfo;
      } catch (connectError) {
        await transport.close().catch(() => undefined);
        const message =
          connectError instanceof Error ? connectError.message : 'Не удалось подключить модуль.';
        console.log('[ble] connect failed:', message);
        lastErrorRef.current = message;
        if (mountedRef.current) setError(message);
        return null;
      } finally {
        inFlightRef.current = false;
        if (mountedRef.current) setBusy(null);
      }
    },
    [adopt],
  );

  const connectUsb = useCallback(() => connect('usb'), [connect]);
  const connectBle = useCallback(() => connect('ble'), [connect]);

  /** Принять найденный модуль (кнопка «Подключить» в глобальном окне). */
  const acceptAutoModule = useCallback(async () => {
    const item = autoRef.current;
    if (!item || item.phase === 'connected') return;
    if (item.phase === 'request' || (item.phase === 'failed' && item.ask)) {
      ignoredModulesRef.current.add(item.key);
      setAutoModule({ ...item, phase: 'connecting', error: undefined });
      try {
        await askOwner({ id: item.key, name: item.ask ?? '' });
        setAutoModule({ ...item, phase: 'asked' });
        autoTimerRef.current = setTimeout(() => setAutoModule(null), 4000);
      } catch (e) {
        setAutoModule({ ...item, phase: 'failed', error: e instanceof Error ? e.message : String(e) });
      }
      return;
    }
    setAutoModule({ ...item, phase: 'connecting', error: undefined });
    const info = await connectBle();
    if (!mountedRef.current) return;
    if (info) {
      setAutoModule({ ...item, phase: 'connected' });
      if (autoTimerRef.current) clearTimeout(autoTimerRef.current);
      autoTimerRef.current = setTimeout(() => setAutoModule(null), 2600);
    } else {
      setAutoModule({
        ...item,
        phase: 'failed',
        error: lastErrorRef.current ?? 'Не удалось подключить модуль',
      });
    }
  }, [connectBle]);

  /** Игнорировать модуль до перезапуска приложения. */
  const dismissAutoModule = useCallback(() => {
    const item = autoRef.current;
    if (item) {
      ignoredModulesRef.current.add(item.key);
      cancelAutoKeyRef.current = item.key;
    }
    if (autoTimerRef.current) {
      clearTimeout(autoTimerRef.current);
      autoTimerRef.current = null;
    }
    setAutoModule(null);
  }, []);

  const disconnect = useCallback(async () => {
    const last = lastRecordRef.current;
    await detachCurrent();
    void stopMeshForegroundService();
    setTransportModule(null);
    if (last?.moduleId && last.role === 'wearable') {
      await api.detachModule(last.moduleId).catch(() => undefined);
    }
    refreshLists();
  }, [detachCurrent, refreshLists, setTransportModule]);

  /**
   * Смена Wi-Fi роутера у шлюза: уходит кадром SET_CONFIG через активное
   * USB/BLE-соединение. Пароль не пишем ни в ошибки, ни в консоль.
   */
  const configureGateway = useCallback(async (ssid: string, password: string): Promise<boolean> => {
    const transport = connectionRef.current;
    const current = infoRef.current;
    const fail = (message: string) => {
      if (mountedRef.current) setError(message);
      useStore.getState().pushToast({ kind: 'error', message });
      return false;
    };
    if (!transport?.isOpen || !current) {
      return fail('Шлюз не подключён. Подключите его по USB/BLE и повторите.');
    }
    if (current.role !== 'gateway') {
      return fail('Настройка Wi-Fi доступна только шлюзу.');
    }
    if (!transport.sendConfig && !v1ClientRef.current) {
      return fail('Эта прошивка не поддерживает смену Wi-Fi роутера. Обновите прошивку шлюза.');
    }
    const wifiSsid = ssid.trim();
    if (!wifiSsid) return fail('Укажите SSID Wi-Fi роутера.');
    if (password.length > 0 && password.length < 8) {
      return fail('Пароль Wi-Fi короче 8 символов. Для открытой сети оставьте поле пустым.');
    }

    if (mountedRef.current) {
      setConfiguring(true);
      setError(null);
    }
    try {
      const v1 = v1ClientRef.current;
      if (v1) {
        const ok = await v1.sendConfig(wifiSsid, password);
        if (!ok) throw new Error('kmesh_config_failed');
      } else if (transport.sendConfig) {
        await transport.sendConfig({ wifiSsid, wifiPassword: password });
      } else {
        throw new Error('config_unsupported');
      }
      useStore.getState().pushToast({
        kind: 'success',
        message: `Настройки Wi-Fi отправлены шлюзу · ${wifiSsid}`,
      });
      return true;
    } catch {
      return fail('Не удалось отправить Wi-Fi настройки шлюзу. Проверьте подключение и повторите.');
    } finally {
      if (mountedRef.current) setConfiguring(false);
    }
  }, []);

  const applyHardware = useCallback(
    async (
      target: { mac: string; nodeId?: number },
      p: string,
      onProgress?: (progress: HardwareConfigProgress) => void,
    ): Promise<boolean> => {
      let stage = 0;
      const report = (step: number, text: string) => {
        stage = step;
        onProgress?.({ step, total: 3, text });
        // Если экран не показывает прогресс сам — дублируем тостом.
        if (!onProgress) useStore.getState().pushToast({ kind: 'info', message: `Настройки ${step}/3: ${text}` });
      };
      const succeed = (message: string) => {
        useStore.getState().pushToast({ kind: 'success', message });
        onProgress?.({ step: 3, total: 3, text: message });
        return true;
      };
      const fail = (message: string) => {
        useStore.getState().pushToast({ kind: 'error', message });
        onProgress?.({ step: Math.max(1, stage), total: 3, text: message });
        return false;
      };
      // Модуль подключён по Bluetooth как запасной — настраиваем его напрямую, без радиосети.
      const spare = takeLink(target.mac.toLowerCase().replace(/[^0-9a-f]/g, '').slice(-6));
      if (spare) await adopt(spare.transport, spare.info).catch(() => undefined);
      const v1 = v1ClientRef.current;
      const current = infoRef.current;
      const mac12 = (value: string) => value.toLowerCase().replace(/^esp32-/, '').replace(/[^0-9a-f]/g, '');
      const hubDeliver = async (): Promise<boolean> => {
        report(1, 'Проверяем модуль в кластере и подписываем команду на Hub…');
        try {
          await api.kmeshV1ModuleConfigViaHub(target.mac, p);
          report(2, 'Hub подписал команду и передал её шлюзу кластера.');
          report(3, 'Шлюз повторяет доставку модулю до 15 минут. Модуль применит настройки и перезагрузится.');
          refreshLists();
          return succeed('Настройки отправлены: Hub → шлюз → модуль. Применятся, когда модуль будет в зоне связи.');
        } catch (error) {
          const code = error instanceof Error ? error.message : '';
          return fail(
            /module_not_reachable/.test(code)
              ? 'Модуль не выходил на связь со шлюзом последние 5 минут. Подойдите ближе к шлюзу или подключите модуль по USB/BLE.'
              : 'Hub не смог отправить настройки: нужен интернет и права владельца модуля.',
          );
        }
      };
      // Нет прямого подключения к модулям — доставляем через Hub → шлюз → kMesh.
      if (!v1 || !connectionRef.current?.isOpen || !current) return hubDeliver();
      report(1, 'Готовим подпись Hub…');
      let token: { epoch: number; sig: string };
      try {
        token = await api.kmeshV1ModuleConfigToken(target.mac, p);
      } catch {
        return fail('Hub не выдал подпись: нужен интернет и права владельца модуля.');
      }
      const direct = mac12(current.hardwareId) === mac12(target.mac);
      if (!direct && !target.nodeId) return hubDeliver();
      report(2, direct ? 'Пишем команду в подключённый модуль…' : 'Отправляем команду по mesh…');
      if (direct) {
        const ok = await v1.sendHwConfig(p, token.epoch, token.sig);
        if (!ok) return fail('Команда не ушла в модуль. Проверьте подключение.');
        refreshLists();
        setTimeout(() => void restoreRef.current?.(), 3000);
        return succeed('Команда доставлена. Модуль применит настройки и перезагрузится.');
      }
      const uuid = await v1.sendNodeConfig(target.nodeId as number, p, token.epoch, token.sig);
      if (!uuid) {
        // Прямой mesh-путь не сработал — пробуем через Hub, если есть интернет.
        return hubDeliver();
      }
      report(3, 'Ждём подтверждение модуля…');
      const acked = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
          configAckRef.current.delete(uuid);
          configWaitersRef.current.delete(uuid);
          resolve(false);
        }, 12_000);
        configAckRef.current.set(uuid, timer);
        configWaitersRef.current.set(uuid, (ok) => {
          clearTimeout(timer);
          configAckRef.current.delete(uuid);
          configWaitersRef.current.delete(uuid);
          resolve(ok);
        });
      });
      if (acked) {
        refreshLists();
        return succeed('Модуль получил настройки и перезагружается.');
      }
      onProgress?.({ step: 3, total: 3, text: 'Команда отправлена по mesh, но подтверждение не пришло — модуль применит её при следующей связи.' });
      return succeed('Настройки отправлены по mesh. Подтверждение не пришло — модуль применит их при следующей связи.');
    },
    [adopt],
  );

  const sendSigned = useCallback(
    async (config: { p: string; epoch: number; sig: string }, mod6: string): Promise<boolean> => {
      // Команду принимает и запасной модуль: подпись Hub проверяет он сам.
      const spare = getPool().links.find((l) => l.mod6 === mod6)?.transport.rawLink;
      const own = infoRef.current && String(infoRef.current.bleMod6 ?? infoRef.current.hardwareId.slice(-6)).toLowerCase() === mod6;
      const client = spare ? new KMeshV1Client({ link: { send: (frame) => spare.send(frame) } }) : own ? v1ClientRef.current : null;
      return (await client?.sendHwConfig(config.p, config.epoch, config.sig).catch(() => false)) ?? false;
    },
    [],
  );

  const linkFor = useCallback((mod6: string): ModuleConnection | null => {
    const i = infoRef.current;
    if (i && String(i.bleMod6 ?? i.hardwareId.slice(-6)).toLowerCase() === mod6) return connectionRef.current;
    return getPool().links.find((l) => l.mod6 === mod6)?.transport ?? null;
  }, []);

  // Соседи подключённого модуля → Hub (карта кластера), не чаще раза в 30 с.
  const linksSentRef = useRef(0);
  useEffect(() => {
    const nb = info?.nb;
    const nodeId = info?.nodeId;
    if (!nb || !nb.length || !nodeId || !useStore.getState().transportOnline) return;
    if (Date.now() - linksSentRef.current < 30_000) return;
    linksSentRef.current = Date.now();
    void api.kmeshV1Links(nodeId, nb, info?.lora).catch(() => undefined);
  }, [info]);

  // Личный ключ шифрования модуля: у каждого модуля свой, его выдаёт Hub. При подключении (BLE/USB) приложение
  // проверяет статус и, если ключа нет или он стареет (>7 дней), передаёт модулю новый (подписано Hub, только владельцу).
  const keyCheckedRef = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    const hw = info?.hardwareId;
    const v1 = v1ClientRef.current;
    if (!hw || !v1 || !connectionRef.current?.isOpen || !useStore.getState().transportOnline) return;
    const last = keyCheckedRef.current.get(hw) ?? 0;
    if (Date.now() - last < 30 * 60_000) return;
    keyCheckedRef.current.set(hw, Date.now());
    void (async () => {
      try {
        const st = await api.kmeshV1ModuleKeyStatus(hw);
        if (!st.needsRekey) return;
        const token = await api.kmeshV1ModuleRekeyToken(hw);
        const ok = await v1.sendHwConfig(token.p, token.epoch, token.sig);
        if (ok) useStore.getState().pushToast({ kind: 'info', message: 'Модуль получил личный ключ шифрования от Hub и перезагрузится.' });
      } catch {
        /* нет прав владельца или Hub недоступен — повторим при следующем подключении */
      }
    })();
  }, [info?.hardwareId]);

  // Коллективная карта: измерения RSSI из INFO + геопозиция телефона (только при согласии и открытом приложении).
  useEffect(() => {
    feedModuleInfo(info);
  }, [info]);
  useEffect(() => {
    void initGeo();
  }, []);

  // Место сообщения в очереди отправки в модуль: «Очередь: N» вместо безымянных часов.
  useEffect(
    () =>
      onMeshQueue((items) => {
        const byChat = new Map<string, Map<string, number>>();
        for (const it of items) {
          if (!it.clientId) continue;
          if (!byChat.has(it.chatId)) byChat.set(it.chatId, new Map());
          byChat.get(it.chatId)!.set(it.clientId, it.position);
        }
        for (const [chatId, positions] of byChat) {
          qc.setQueryData<unknown[]>(['messages', chatId], (prev) => {
            if (!Array.isArray(prev)) return prev;
            let changed = false;
            const next = prev.map((row) => {
              const m = row as { clientId?: string; pending?: boolean; kmeshLabel?: string };
              if (!m.clientId || !m.pending || !positions.has(m.clientId)) return row;
              const pos = positions.get(m.clientId)!;
              if (pos === 0) {
                // Отправляется сейчас. Прогресс по сегментам покажет onSendProgress (путь v1);
                // на peer-пути его нет — честно поднимаем «очередь» в «отправляется»,
                // но живую подпись прогресса v1 не затираем.
                if (!m.kmeshLabel || !/^(Очередь: |В очереди kMesh)/.test(m.kmeshLabel)) return row;
                if (m.kmeshLabel === 'Отправляется в kMesh…') return row;
                changed = true;
                return { ...(row as object), kmeshLabel: 'Отправляется в kMesh…', kmeshSent: 0, kmeshTotal: 0 };
              }
              const label = `Очередь: ${pos}`;
              if (m.kmeshLabel === label) return row;
              changed = true;
              return { ...(row as object), kmeshLabel: label, kmeshSent: 0, kmeshTotal: 0 };
            });
            return changed ? next : prev;
          });
        }
      }),
    [qc],
  );

  // Подтверждение Hub по kMesh-сообщению: meshPeer.saved() уже снял запись с очереди досылки,
  // но пузырь об этом не знал и оставался «В очереди», пока не придёт эхо по WS или рефетч.
  useEffect(() => {
    let off: (() => void) | undefined;
    void import('./meshPeer')
      .then((m) => {
        off = m.onPeerEvent((event) => {
          if (event.type !== 'saved') return;
          const { chatId, clientId } = event;
          qc.setQueryData<unknown[]>(['messages', chatId], (prev) => {
            if (!Array.isArray(prev)) return prev;
            let changed = false;
            const next = prev.map((row) => {
              const msg = row as { clientId?: string; kmeshLabel?: string };
              if (msg.clientId !== clientId) return row;
              changed = true;
              return { ...(row as object), delivered: true, pending: false, failed: false, kmeshLabel: 'Сохранено в Hub' };
            });
            return changed ? next : prev;
          });
          void kmeshV1List()
            .then((list) => {
              const item = list.find((row) => row.clientId === clientId);
              return item ? kmeshV1Update({ ...item, state: 'SYNCED_PERMANENT' }) : undefined;
            })
            .catch(() => undefined);
        });
      })
      .catch(() => undefined);
    return () => {
      off?.();
    };
  }, [qc]);

  /** Автовосстановление последнего модуля без запроса нового порта/устройства. */
  const restore = useCallback(async () => {
    if (!useStore.getState().session) return;
    if (inFlightRef.current || connectionRef.current?.isOpen) return;
    if (autoRef.current?.phase === 'found' || autoRef.current?.phase === 'connecting') return;
    const now = Date.now();
    if (now - lastAttemptRef.current < AUTO_RETRY_MS) return;
    lastAttemptRef.current = now;
    await poolReady;
    const spare = takeBest(false);
    if (spare) {
      await adopt(spare.transport, spare.info).catch(() => undefined);
      return;
    }
    if (Platform.OS !== 'web' && getPool().settings.mode === 'manual') return;
    inFlightRef.current = true;

    const last = await readLastModule(kv);
    lastRecordRef.current = last;

    try {
      // На смартфоне показываем глобальное окно найденного модуля.
      if (Platform.OS !== 'web') {
        // Префикс своего модуля читаем ДО сканирования: иначе первый скан
        // может принять чужой KL-модуль за свой.
        let identity = await loadCachedIdentity();
        if (!identity) identity = await bounded(refreshCachedIdentity(), 2500).catch(() => null);
        // Список модулей аккаунта: даже если имя модуля по какой-то причине
        // с другим префиксом, mod6 из user_modules доказывает владение.
        const ownedMod6 = new Set<string>();
        try {
          const remote = await bounded(api.kmeshV1Modules(), 2500);
          if (remote.identity?.blePrefix) {
            identity = await saveCachedIdentity({
              userId: remote.identity.userId,
              netId: remote.identity.netId,
              blePrefix: remote.identity.blePrefix,
            });
          }
          for (const item of remote.modules ?? []) {
            if (item.mod6) ownedMod6.add(String(item.mod6).toLowerCase());
          }
          // Koin-трафик: карта mod6→MAC сеет атрибуцию для INFO без hardwareId.
          rememberKoinModuleMacs(remote.modules ?? []);
          // Запоминаем список своих модулей: без интернета автоподключение работает по нему.
          void kv.set('kl:owned-mod6', JSON.stringify([...ownedMod6])).catch?.(() => undefined);
        } catch {
          /* оффлайн: доверяем кэшу идентичности и сохранённому списку своих модулей */
          try {
            const cached = JSON.parse(String((await kv.get('kl:owned-mod6')) ?? '[]')) as unknown;
            if (Array.isArray(cached)) {
              for (const mod6 of cached) if (typeof mod6 === 'string') ownedMod6.add(mod6.toLowerCase());
            }
          } catch {
            /* ignore */
          }
        }
        const myPrefix = identity?.blePrefix ?? null;
        const scanTransport = getModuleTransport('ble') as ModuleConnection & { scanAll?: (ms: number) => Promise<{ id: string; name: string; rssi: number }[]> };
        const nearby = scanTransport.scanAll ? await scanTransport.scanAll(2500).catch(() => []) : [];
        ownedRef.current = { prefix: myPrefix, mod6: ownedMod6 };
        setNearbyModules(nearby);
        console.log(
          '[ble] restore scan:',
          nearby.map((device) => `${device.name}/${device.id}`).join(', ') || 'empty',
          `my=${myPrefix ?? '-'} owned=${[...ownedMod6].join(',') || '-'}`,
        );
        const available = nearby.filter((device) => !ignoredModulesRef.current.has(device.id));
        let incomingClaims: Array<{ id: string; oldBleName: string; claimToken: string; moduleMac: string; mod6: string }> = [];
        const pendingClaims = await listPendingBleClaims();

        // После подтверждения передачи Hub: подключаемся к старому имени
        // KL-<OLD>-<MOD6> и отправляем подписанный claim.
        for (const pending of pendingClaims) {
          const device = available.find((d) => d.name.toLowerCase() === pending.bleName.toLowerCase());
          if (!device) continue;
          // Модуль уже носит наш префикс — claim о передаче устарел, не рвём
          // им текущее подключение (иначе приложение зацикливается на connect/close).
          if (classifyModuleName(device.name, myPrefix) === 'own') {
            await removePendingBleClaim(pending.bleName).catch(() => undefined);
            continue;
          }
          const claim = decodeOwnerClaimToken(pending.claimToken);
          const transport = getModuleTransport('ble');
          if (!claim || !transport.setOwner) continue;
          try {
            setAutoModule({ key: device.id, name: device.name, isMine: true, phase: 'connecting' });
            if (transport.openDevice) await transport.openDevice(device.id);
            else await transport.openKnown?.(undefined, 5000);
            if (transport.rawLink) {
              const temp = new KMeshV1Client({ link: { send: (frame) => transport.rawLink!.send(frame) } });
              const un = transport.rawLink.onData((chunk) => temp.handleData(chunk));
              try {
                await temp.hello();
                await temp.setOwner(claim);
              } finally {
                un();
              }
            } else {
              await transport.setOwner(claim);
            }
            await transport.close().catch(() => undefined);
            await removePendingBleClaim(pending.bleName);
            const consumed = incomingClaims.find((c) => c.oldBleName === pending.bleName);
            if (consumed) await api.kmeshV1ConsumeModuleClaim(consumed.id).catch(() => undefined);
            useStore.getState().pushToast({
              kind: 'success',
              message: `Модуль ${pending.mod6} передан вам. Имя обновится на KL-${claim.prefix}-${pending.mod6}.`,
            });
            await refreshCachedIdentity();
            refreshLists();
            setAutoModule(null);
            return;
          } catch {
            await transport.close().catch(() => undefined);
          }
        }

        // Жёсткие правила: свой — автоподключение; свободный и чужой — только вручную.
        const around = await classifyNearby(available, myPrefix, ownedMod6);
        const allowed = autoCandidates(around);
        const selected = getPool().settings;
        const ownDevices = available.filter((device) => {
          const id6 = parseModuleBleName(device.name)?.mod6 ?? '';
          if (selected.mode === 'selected' && !selected.selected.includes(id6)) return false;
          if (classifyModuleName(device.name, myPrefix) === 'own') return true;
          const mod6 = parseModuleBleName(device.name)?.mod6;
          return Boolean(mod6 && ownedMod6.has(mod6));
        });
        const lastMod6 = parseModuleBleName(String(last?.hardwareId ?? ''))?.mod6
          ?? String(last?.hardwareId ?? '').replace(/[^0-9a-f]/gi, '').slice(-6).toLowerCase();
        /* Очередь кандидатов уже учитывает неудачи: если один модуль не отвечает, пробуем следующий, а не его же. */
        const best = allowed.find((d) => d.mod6 === lastMod6) ?? allowed[0];
        const mine = (best ? available.find((d) => d.id === best.id) : undefined) ?? null;
        const candidate = available[0] ?? null;

        // Порядок: свои модули, затем личные с разрешением владельца, затем публичные. Свободные и закрытые — только вручную.
        void candidate;
        if (!mine) {
          // Подключиться не к чему. Предлагаем запросить доступ, только если рядом нет публичных модулей.
          const closed = around.some((d) => d.kind !== 'private' && d.kind !== 'free')
            ? undefined
            : around.find((d) => d.kind === 'private' && d.adv?.guests && d.adv.requests && d.adv.free > 0);
          setAutoModule((prev) => (closed ? { key: closed.id, name: `Модуль ${closed.mod6.toUpperCase()}`, isMine: false, phase: 'request', ask: closed.name } : prev && prev.isMine ? null : prev));
          return;
        }
        if (!last?.hardwareId) {
          // Свой модуль, но запись о последнем подключении потеряна (переустановка) — подключаемся.
        }



        if (!mine) {
          // Своего модуля нет в эфире — не пытаемся подключаться к выключенному
          // устройству и не показываем бесконечные уведомления.
          setAutoModule((prev) => (prev && prev.isMine ? null : prev));
          return;
        }

        // Чужие модули подключаются тихо: окно показываем только для своих.
        const showAuto: typeof setAutoModule = (next) => {
          if (ownDevices.includes(mine)) setAutoModule(next);
          else setAutoModule((prev) => (prev?.phase === 'request' ? null : prev));
        };
        const key = mine.id;
        const displayName = mine?.name ?? `Модуль ${last?.publicId ?? ''}`.trim();
        cancelAutoKeyRef.current = null;

        const transport = getModuleTransport('ble');
        // GATT уже открыт к этому же модулю — не открываем второй.
        if (transport.isOpen && transport.info) {
          console.log('[module]', 'already connected, adopt instead of reconnect');
          await adopt(transport, transport.info);
          showAuto(null);
          return;
        }
        showAuto({ key, name: displayName, isMine: true, phase: 'connecting' });

        if (!transport.openKnown) {
          showAuto(null);
          return;
        }
        try {
          lastTransportRef.current = transport;
          // Устройство уже найдено сканом выше — подключаемся к нему напрямую,
          // без повторного скана. Прежняя связка «скан 4 с + connect + HELLO»
          // под 6.5-секундный таймаут почти всегда давала «ble timeout», хотя
          // подключение продолжалось и потом «адоптилось» по watchdog.
          const nextInfo = await withConnectTimeout(
            transport.openDevice
              ? transport.openDevice(mine.id)
              : transport.openKnown(last?.hardwareId, 5000),
            30_000,
          );
          console.log('[ble]', 'restore open', Boolean(nextInfo));
          if (cancelAutoKeyRef.current === key) {
            await transport.close().catch(() => undefined);
            showAuto(null);
            return;
          }
          if (nextInfo?.access === 'none') {
            const login = transport as { accessReason?: number; loginProblem?: string };
            throw new Error(login.loginProblem || accessReasonText(login.accessReason ?? 0));
          }
          if (nextInfo) {
            await adopt(transport, nextInfo);
            showAuto((prev) => (prev && prev.key === key ? { ...prev, phase: 'connected' } : prev));
            if (autoTimerRef.current) clearTimeout(autoTimerRef.current);
            autoTimerRef.current = setTimeout(() => showAuto(null), 2600);
            return;
          }
          await transport.close().catch(() => undefined);
          if (cancelAutoKeyRef.current !== key) {
            showAuto((prev) =>
              prev && prev.key === key
                ? { ...prev, phase: 'failed', error: lastErrorRef.current ?? 'Модуль не отвечает' }
                : prev,
            );
          }
        } catch (e) {
          console.log('[ble] restore connect failed:', e instanceof Error ? e.message : String(e));
          // Таймаут обёртки не должен выбрасывать уже установленное соединение:
          // если GATT открыт и модуль прислал INFO — принимаем его.
          if (transport.isOpen && transport.info) {
            console.log('[ble] adopting after timeout', transport.info.hardwareId);
            await adopt(transport, transport.info).catch(() => undefined);
            return;
          }
          await transport.close().catch(() => undefined);
          /* Следующий проход возьмёт другой модуль. */
          noteFailure(parseModuleBleName(mine.name)?.mod6 ?? '');
          lastAttemptRef.current = 0;
          setTimeout(() => void restoreRef.current?.(), 2500);
          if (cancelAutoKeyRef.current !== key) {
            showAuto((prev) =>
              prev && prev.key === key
                ? { ...prev, phase: 'failed', error: e instanceof Error ? e.message : String(e) }
                : prev,
            );
          }
        }
        return;
      }

      if (!last?.hardwareId) return;

      // web: сначала USB (уже разрешённые порты), затем Web Bluetooth, если он есть.
      const order: ConnectionKind[] =
        last.kind === 'ble'
          ? webBluetoothSupported()
            ? ['ble', 'usb']
            : ['usb']
          : ['usb', ...(webBluetoothSupported() ? (['ble'] as const) : [])];

      if (order.length) setBusy(order[0]);
      for (const kind of order) {
        const transport = getModuleTransport(kind);
        if (!transport.supported || !transport.openKnown) continue;
        try {
          lastTransportRef.current = transport;
          const nextInfo = await withConnectTimeout(transport.openKnown(last.hardwareId, 3000), 4500);
          console.log('[ble]', 'restore openKnown', Boolean(nextInfo));
          if (nextInfo) {
            await adopt(transport, nextInfo);
            return;
          }
          await transport.close().catch(() => undefined);
        } catch {
          await transport.close().catch(() => undefined);
        }
      }
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setBusy(null);
    }
  }, [adopt, setNearbyModules]);

  restoreRef.current = restore;

  /* Если после нескольких попыток текст так и не ушёл в модуль, снимаем
   * «Подготовка KMesh…»: сообщение остаётся в outbox и уйдёт при появлении
   * связи (модуль или интернет). */
  useEffect(
    () =>
      onMeshTextGaveUp((item) => {
        qc.setQueryData<unknown[]>(['messages', item.chatId], (prev) => {
          if (!Array.isArray(prev)) return prev;
          return prev.map((row) => {
            const m = row as { clientId?: string; text?: string; pending?: boolean };
            const match = item.clientId ? m.clientId === item.clientId : m.text === item.text && m.pending;
            if (!match) return row;
            return {
              ...(row as object),
              kmeshSent: 0,
              kmeshTotal: 0,
              kmeshLabel: 'Не удалось передать в модуль · сохранено, отправится позже',
            };
          });
        });
      }),
    [qc],
  );

  // Разрешение Bluetooth запрашиваем сами после входа, не дожидаясь, пока
  // пользователь откроет раздел модулей. Небольшая задержка нужна, чтобы
  // системный диалог уведомлений успел закрыться (iOS не умеет показывать
  // два разрешения одновременно).
  useEffect(() => {
    if (!session || Platform.OS === 'web') return undefined;
    const timer = setTimeout(() => void prepareBle(), 2500);
    return () => clearTimeout(timer);
  }, [session?.userId, session]);

  // Первичное восстановление и возврат из фона. Соединение с последним
  // модулем восстанавливаем сразу при запуске приложения, не дожидаясь,
  // пока пользователь откроет раздел «Модули».
  useEffect(() => {
    if (!session || Platform.OS === 'web') return undefined;
    const timer = setTimeout(() => void prepareBle().then(() => restore()), 900);
    let activeTimer: ReturnType<typeof setTimeout> | null = null;
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      void v1ClientRef.current?.syncOutbox().catch(() => undefined);
      if (activeTimer) clearTimeout(activeTimer);
      activeTimer = setTimeout(() => void restore(), 1200);
    });
    return () => {
      clearTimeout(timer);
      if (activeTimer) clearTimeout(activeTimer);
      sub.remove();
    };
  }, [session?.userId, restore, session]);

  /* Офлайн-сообщения KMesh: как только у телефона появляется сеть, выгружаем
   * очередь на Hub (тот же текст шифруется постоянным ключом чата). */
  useEffect(() => {
    const timer = setInterval(() => {
      if (!useStore.getState().transportOnline) return;
      void v1ClientRef.current?.syncOutbox().catch(() => undefined);
      void flushRelayQueue().catch(() => undefined);
    }, 30_000);
    // Интернет появился во время отправки через kMesh — сразу выгружаем
    // очередь, не ждём 30-секундного тика.
    const unsub = useStore.subscribe((state, prev) => {
      if (!prev.transportOnline && state.transportOnline) {
        void v1ClientRef.current?.syncOutbox().catch(() => undefined);
        void flushRelayQueue().catch(() => undefined);
      }
    });
    return () => {
      clearInterval(timer);
      unsub();
    };
  }, []);

  /* Koin-трафик: пока приложение в foreground, раз в 15 минут уносим
   * накопленные BLE-дельты, если они есть (пустой flush запрос не шлёт). */
  useEffect(() => {
    const timer = setInterval(() => {
      if (AppState.currentState !== 'active') return;
      // Сначала грузим сохранённое состояние: pending мог остаться с прошлого
      // запуска (в том числе раздача телефоном), даже если новых байтов в
      // этом сеансе ещё не было.
      void getTrafficReporter()
        .load()
        .then(() => {
          if (!getTrafficReporter().pendingBytes()) return;
          return flushKoinTraffic();
        })
        .catch(() => undefined);
    }, 15 * 60_000);
    return () => clearInterval(timer);
  }, []);

  /* Страховка от «connect/close»-цикла: если GATT уже открыт и модуль прислал
   * INFO, но мастер подключения не дошёл до adopt — принимаем соединение. */
  useEffect(() => {
    const timer = setInterval(() => {
      const t = lastTransportRef.current;
      if (!t || !t.isOpen || !t.info || connectionRef.current) return;
      console.log('[module]', 'watchdog adopt', t.info.hardwareId);
      void adopt(t, t.info).catch(() => undefined);
    }, 1200);
    return () => clearInterval(timer);
  }, [adopt]);

  // Переход в фон не должен рвать BLE: соединение и активное сканирование
  // продолжают жить (iOS — bluetooth-central, Android — foreground service).
  // При возврате в active сверяем состояние и при необходимости восстанавливаем.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      const current = connectionRef.current;
      if (!current) return;
      if (current.isOpen) return;
      // Транспорт считает себя закрытым — честно снимаем состояние и
      // пробуем восстановить последний модуль.
      void detachCurrent();
      setTimeout(() => void restore(), 1200);
    });
    return () => sub.remove();
  }, [detachCurrent, restore]);

  // Пока приложение открыто на смартфоне — периодически ищем носимый модуль
  // и подключаемся к ранее привязанному. В фоне не сканируем (экономия батареи).
  useEffect(() => {
    if (!session || Platform.OS === 'web') return undefined;
    const timer = setInterval(() => {
      if (connectionRef.current || inFlightRef.current) return;
      void restore();
    }, 30_000);
    return () => clearInterval(timer);
  }, [session, restore]);

  // Владелец разрешил доступ: модуль становится рабочим, а если рабочий уже есть — запасным.
  useEffect(() => {
    setGrantedHandler((transport, next) => {
      if (connectionRef.current?.isOpen) addLink(transport, next, kindOf(next));
      else void adopt(transport, next).catch(() => undefined);
    });
    return () => setGrantedHandler(null);
  }, [adopt]);

  // Запасные модули: держим до выбранного лимита соединений и обновляем пропуск, пока есть интернет.
  useEffect(() => {
    /* Пропуск нужен и браузеру: без входа личный модуль отключает клиента. */
    if (!session) return undefined;
    void refreshAccess();
    let ticks = 0;
    const timer = setInterval(() => {
      if (inFlightRef.current) return;
      const active = AppState.currentState === 'active';
      // В фоне (идёт служба с подключённым модулем) ищем соседние реже: раз в 50 секунд.
      ticks += 1;
      if (!active && (Platform.OS === 'web' || ticks % 2)) return;
      if (useStore.getState().transportOnline) void refreshAccess();
      if (Platform.OS === 'web') return; /* несколько модулей сразу браузер не держит */
      const current = connectionRef.current?.isOpen ? connectionRef.current.info : null;
      if (current) void fillPool(String(current.bleMod6 ?? ''), ownedRef.current.prefix, ownedRef.current.mod6);
      else if (!active) {
        void fillPool('', ownedRef.current.prefix, ownedRef.current.mod6).then(() => restoreRef.current?.());
      }
    }, 25_000);
    return () => clearInterval(timer);
  }, [session?.userId, session]);

  // Активная передача в модуль: в этот момент рабочий канал не меняем.
  useEffect(
    () => onMeshQueue((items) => { meshBusyRef.current = items.length > 0; }),
    [],
  );

  // Периодически обновляем нагрузку mesh для политики трафика.
  useEffect(() => {
    let tick = 0;
    const timer = setInterval(() => {
      const current = connectionRef.current;
      const currentInfo = current?.info;
      if (!current || !currentInfo) return;
      tick += 1;
      // Рабочий модуль потерял шлюз, а запасной его видит — переключаемся.
      if (currentInfo.gateway) noGatewaySince.current = 0;
      else if (!noGatewaySince.current) noGatewaySince.current = Date.now();
      else if (Date.now() - noGatewaySince.current > 12_000) {
        noGatewaySince.current = Date.now();
        if (!inFlightRef.current && !meshBusyRef.current && !callActive()) {
          const better = takeBest(true);
          if (better) {
            void adopt(better.transport, better.info).catch(() => undefined);
            return;
          }
        }
      }
      // Лучший запасной заметно сильнее рабочего — мягко меняем канал.
      // Гистерезис 20% и запрет на время передачи/звонка не дают дёргаться.
      if (tick % 6 === 0 && !inFlightRef.current && !meshBusyRef.current && !callActive()) {
        const currentScore = scoreModule({
          kind: kindOf(currentInfo),
          rssi: currentInfo.rssi,
          battery: currentInfo.battery,
          queue: currentInfo.queue,
          gateway: Boolean(currentInfo.gateway || currentInfo.role === 'gateway'),
        });
        const better = takeBest(Boolean(currentInfo.gateway), { currentScore });
        if (better) {
          useStore.getState().pushToast({
            kind: 'info',
            message: `Подключено к модулю ${better.mod6.toUpperCase()} · лучший сигнал`,
          });
          void adopt(better.transport, better.info).catch(() => undefined);
          return;
        }
      }
      // HELLO раз в 15 секунд: модуль отвечает INFO, и gateway/queue остаются
      // свежими даже если периодический notify потерялся.
      setMeshCapabilities({
        connected: true,
        gateway: Boolean(currentInfo.gateway),
        queue: Number(currentInfo.queue ?? 0),
      });
      // Статус gateway может появиться/пропасть уже после adopt — обновляем
      // индикатор канала, чтобы UI не висел в «соединении».
      setTransportModule({ gateway: Boolean(currentInfo.gateway), model: String(currentInfo.role ?? '') });
      setTransportGateway(Boolean(currentInfo.gateway));
      // Контекст должен видеть свежие gateway/rssi/queue, иначе шапка
      // показывает «нет связи», хотя модуль уже нашёл шлюз.
      setInfo((prev) => ({
        ...currentInfo,
        ...(prev ? { attached: prev.attached || currentInfo.attached } : {}),
      }));
    }, 5_000);
    return () => clearInterval(timer);
  }, [adopt, setTransportGateway, setTransportModule]);

  // При выходе из аккаунта закрываем модуль, чтобы не висеть с чужой привязкой.
  useEffect(() => {
    if (session) return;
    const last = lastRecordRef.current;
    void closePool();
    void detachCurrent();
    void stopMeshForegroundService();
    setTransportModule(null);
    if (last?.moduleId && last.role === 'wearable') {
      void api.detachModule(last.moduleId).catch(() => undefined);
    }
  }, [session, detachCurrent, setTransportModule]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      unsubEnvelopeRef.current?.();
      unsubDisconnectRef.current?.();
      void stopMeshForegroundService();
      void connectionRef.current?.close().catch(() => undefined);
    };
  }, []);

  const value = useMemo<ModuleContextValue>(
    () => ({
      connection,
      info,
      connected: Boolean(connection?.isOpen && info),
      busy,
      configuring,
      error,
      supportedUsb: Platform.OS === 'web' && webSerialSupported(),
      supportedBle: Platform.OS === 'web' ? webBluetoothSupported() : true,
      connectUsb,
      connectBle,
      disconnect,
      configureGateway,
      applyHardware,
      sendSigned,
      linkFor,
      clearError,
      getLastError: () => lastErrorRef.current,
      autoModule,
      acceptAutoModule,
      dismissAutoModule,
      restore,
    }),
    [connection, info, busy, configuring, error, connectUsb, connectBle, disconnect, configureGateway, applyHardware, sendSigned, linkFor, clearError, autoModule, acceptAutoModule, dismissAutoModule, restore],
  );

  return <ModuleContext.Provider value={value}>{children}</ModuleContext.Provider>;
}
