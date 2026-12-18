/**
 * «Тест связи» модуля: живой PING/PONG к напрямую подключённому модулю и
 * свежий серверный снимок для удалённого модуля.
 *
 * Прямой тест использует тот же путь, что и KMeshV1Client.ping(): кадр
 * ClientFrameType.PING (kMesh v1, protocol.ts) в rawLink транспорта.
 * Прошивка отвечает KL_CF_PONG (klinto_bridge_frames.cpp: KL_CF_PING →
 * KL_CF_PONG с uptime). Сам KMeshV1Client PONG в handleData не разбирает и
 * наружу RTT не отдаёт, а его экземпляр живёт внутри ModuleProvider — сюда
 * он не проброшен. Поэтому, как moduleOta.ts, подписываемся на rawLink сами
 * и декодируем кадры своим ClientFrameDecoder. Пинги строго по одному:
 * PONG прошивки не эхоит seq клиента, корреляция — «следующий PONG после
 * отправки» (других отправителей PING в клиенте нет).
 *
 * rawLink есть у native BLE и Web Bluetooth. У Web Serial (USB в браузере)
 * rawLink нет — прямой тест там недоступен, панель честно показывает
 * серверный снимок (режим B).
 *
 * Удалённый тест в mesh НЕвозможен одним PING: прошивка переносит только
 * непрозрачный DATA_PAYLOAD (klinto_bridge.cpp: «unsupported op (only
 * DATA_PAYLOAD)»), а firmware-ответа на прикладной конверт нет — отвечать
 * мог бы только второй телефон с таким обработчиком, которого в природе
 * нет. Поэтому режим B — только реальные данные Hub.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ClientFrameDecoder, ClientFrameType, encodeClientFrame } from '../../kmesh/v1/protocol';
import { api } from '../../data/api';
import { nodeIdFromMac } from './ClusterMap';
import {
  bestRssi,
  hopsFromTopology,
  LIVE_PING_COUNT,
  LIVE_PING_TIMEOUT_MS,
  summarizePings,
  verdictForLivePings,
  type ConnectionVerdict,
  type PingAttempt,
  type PingSummary,
  type RemoteModuleSnapshot,
} from './connectionTest';

/** Сырой канал транспорта — структурно тот же, что ModuleConnection.rawLink. */
export interface RawLinkLike {
  send(bytes: Uint8Array): Promise<boolean>;
  onData(callback: (chunk: Uint8Array) => void): () => void;
}

export interface LivePingState {
  phase: 'idle' | 'running' | 'done';
  attempts: PingAttempt[];
  summary: PingSummary | null;
  verdict: ConnectionVerdict | null;
  cancelled: boolean;
}

const IDLE_STATE: LivePingState = {
  phase: 'idle',
  attempts: [],
  summary: null,
  verdict: null,
  cancelled: false,
};

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Серия из LIVE_PING_COUNT пингов к напрямую подключённому модулю. */
export function useLivePingTest() {
  const [state, setState] = useState<LivePingState>(IDLE_STATE);
  const cancelRef = useRef(false);
  const runRef = useRef(0);

  useEffect(() => () => {
    cancelRef.current = true;
    runRef.current += 1;
  }, []);

  const cancel = useCallback(() => {
    cancelRef.current = true;
  }, []);

  const run = useCallback(async (rawLink: RawLinkLike) => {
    const runId = (runRef.current += 1);
    cancelRef.current = false;
    const attempts: PingAttempt[] = [];
    setState({ phase: 'running', attempts: [], summary: null, verdict: null, cancelled: false });

    const decoder = new ClientFrameDecoder();
    const waiterRef: {
      current: { resolve: (v: 'pong' | 'timeout') => void; timer: ReturnType<typeof setTimeout> } | null;
    } = { current: null };
    const off = rawLink.onData((chunk) => {
      for (const frame of decoder.push(chunk)) {
        if (frame.type === ClientFrameType.PONG && waiterRef.current) {
          clearTimeout(waiterRef.current.timer);
          const resolve = waiterRef.current.resolve;
          waiterRef.current = null;
          resolve('pong');
        }
      }
    });

    let seq = 0;
    try {
      for (let i = 0; i < LIVE_PING_COUNT; i += 1) {
        if (cancelRef.current || runRef.current !== runId) break;

        const waitPong = new Promise<'pong' | 'timeout'>((resolve) => {
          const timer = setTimeout(() => {
            waiterRef.current = null;
            resolve('timeout');
          }, LIVE_PING_TIMEOUT_MS);
          waiterRef.current = { resolve, timer };
        });

        const t0 = Date.now();
        let sent = false;
        try {
          sent = await rawLink.send(
            encodeClientFrame(ClientFrameType.PING, new Uint8Array(0), seq++ & 0xffff),
          );
        } catch {
          sent = false;
        }

        let attempt: PingAttempt;
        if (!sent) {
          if (waiterRef.current) {
            clearTimeout(waiterRef.current.timer);
            waiterRef.current = null;
          }
          attempt = { index: i, rttMs: null, outcome: 'send-failed' };
        } else {
          const res = await waitPong;
          attempt = res === 'pong'
            ? { index: i, rttMs: Date.now() - t0, outcome: 'pong' }
            : { index: i, rttMs: null, outcome: 'timeout' };
        }

        attempts.push(attempt);
        if (runRef.current === runId) {
          setState({
            phase: 'running',
            attempts: [...attempts],
            summary: summarizePings(attempts),
            verdict: null,
            cancelled: false,
          });
        }
        if (i < LIVE_PING_COUNT - 1 && !cancelRef.current) await delay(120);
      }
    } finally {
      if (waiterRef.current) clearTimeout(waiterRef.current.timer);
      waiterRef.current = null;
      off();
    }

    if (runRef.current !== runId) return;
    const cancelled = cancelRef.current;
    const summary = summarizePings(attempts);
    setState({
      phase: 'done',
      attempts: [...attempts],
      summary,
      verdict: cancelled || attempts.length === 0 ? null : verdictForLivePings(summary),
      cancelled,
    });
  }, []);

  return { state, run, cancel };
}

/* ------------------------------------------------ серверный снимок (B) --- */

const ROLE_NAME_RU: Record<string, string> = {
  client: 'Модуль сети',
  hybrid: 'Модуль сети',
  router: 'Ретранслятор',
  gateway: 'Шлюз',
};

function macKeyOf(v: string): string {
  return v.toLowerCase().replace(/^esp32-/, '').replace(/[^0-9a-f]/g, '');
}

/**
 * Свежий снимок удалённого модуля из пользовательских (requireAuth)
 * эндпоинтов Hub — без новых маршрутов:
 *  - GET /v1/kmesh/v1/modules: lastSeenAt, RSSI (espnow/lora/rssi), прошивка,
 *    роль, online. Заряда и hops этот эндпоинт не отдаёт.
 *  - GET /v1/kmesh/v1/presence/:nodeId: online (<30 мин), rssi, hops до шлюза.
 *  - GET /v1/kmesh/v1/topology?node_id=<корень>: battery узла и граф связей
 *    (BFS-хопы от корня). Корень — подключённый модуль, если есть.
 * Возвращает null, если Hub по этому модулю ничего не сообщил.
 */
export async function fetchRemoteSnapshot(args: {
  mac: string;
  nodeId?: number | null;
  topoRootNodeId?: number | null;
}): Promise<RemoteModuleSnapshot | null> {
  const mods = await api.kmeshV1Modules().catch(() => null);
  const wanted = macKeyOf(args.mac);
  const found = mods?.modules.find((m) => wanted !== '' && macKeyOf(m.moduleMac) === wanted) ?? null;
  const nodeId = args.nodeId ?? found?.nodeId ?? nodeIdFromMac(args.mac);

  const [presence, topo] = await Promise.all([
    nodeId > 1 ? api.kmeshV1Presence(nodeId).catch(() => null) : Promise.resolve(null),
    args.topoRootNodeId
      ? api.kmeshV1Topology(args.topoRootNodeId).catch(() => null)
      : Promise.resolve(null),
  ]);
  const topoNode = topo?.nodes.find((n) => n.nodeId === nodeId) ?? null;

  if (!found && !topoNode && !presence) return null;

  // Тип presence в клиенте уже lastSeenAt, хотя Hub его отдаёт — читаем через cast.
  const presenceLastSeen = (presence as unknown as Record<string, unknown> | null)?.lastSeenAt;
  const lastSeenAt = [found?.lastSeenAt, topoNode?.lastSeenAt, presenceLastSeen]
    .filter((v): v is string => typeof v === 'string' && v !== '')
    .sort()
    .pop() ?? null;

  // presence 0 у не-корня ничего не доказывает (поле могли не заполнить): берём только > 0,
  // иначе считаем расстояние по карте связей. Нет данных — честный null, а не «0 хопов».
  const presenceHops = typeof presence?.hops === 'number' && Number.isFinite(presence.hops) && presence.hops > 0
    ? Math.trunc(presence.hops)
    : null;
  const hops = presenceHops ?? (topo && args.topoRootNodeId
    ? hopsFromTopology(args.topoRootNodeId, nodeId, topo.links)
    : null);

  const firmware = (found?.fwVersion ?? '')
    || (found?.fwBuild ? `сборка ${found.fwBuild}` : '');

  return {
    lastSeenAt,
    online: found?.online ?? presence?.online ?? topoNode?.online ?? null,
    rssiDbm: bestRssi(found?.espnowRssi, found?.loraRssi, found?.rssi, topoNode?.rssi, presence?.rssi),
    batteryPct: topoNode?.battery ?? null,
    firmware: firmware || null,
    hops,
    roleLabel: found?.roleName ? (ROLE_NAME_RU[found.roleName] ?? found.roleName) : null,
  };
}
