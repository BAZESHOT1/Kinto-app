/**
 * API-запросы через kMesh — kMesh App Protocol поверх универсального DATA.
 *
 * Клиент упаковывает обычный REST-запрос в конверт KM2 (scheme 2, ключ — session.meshRelayKey, AES-256-GCM),
 * модули и шлюз переносят его как непрозрачные байты (длинные конверты режутся на сегменты «KS» по ≤192 байт),
 * Hub исполняет запрос от имени пользователя и возвращает ответ тем же путём. Прошивка ничего не знает о
 * содержимом: новый прикладной сценарий — это просто ещё один REST-эндпоинт на Hub.
 *
 * Ограничения (документированы в docs/kmesh-app-protocol.md): запрос ≤ 6 КБ, ответ ≤ 24 КБ (после deflate
 * меньше), около 190 байт на пакет и несколько пакетов в секунду на узел, задержка 2–10 с, только /v1/*
 * кроме auth/admin/firmware/kmesh/objects.
 */
import { deflateSync, inflateSync } from 'fflate';
import { gcm } from '@noble/ciphers/aes';
import { sha256 } from '@noble/hashes/sha2';
import { ApiError, getSession } from '../data/api';
import { getMeshLinkState } from '../call/meshLinkState';
import { fromB64, toB64, utf8Decode, utf8Encode } from '../crypto/core';
import { randomBytes } from '../crypto/random';
import { decodeEnvelope, encodeEnvelope, SCHEME_SESSION } from '../kmesh/v2/envelope';
import { onKmeshDataPayload, onKmeshDataSegment } from '../kmesh/v1/events';
import { sendKmeshDataPayloadAsync } from '../kmesh/v1/runtime';
import { useStore } from '../state/useStore';
import { canSendViaMesh, emitMeshEnvelope, getMeshCapabilities, getMeshRssi } from './meshLink';
import {
  average,
  backoffDelayMs,
  MESH_ADAPT_INTERVAL_MS,
  MESH_PRIORITY,
  MESH_SAMPLE_WINDOW,
  nextWindow,
  priorityForPath,
  shouldPauseBulk,
  successRate,
  type MeshPriority,
} from './meshAdaptive';

export interface MeshHttpResponse {
  status: number;
  body: unknown;
}

type Pending = {
  /** Завершение с учётом метрики (окно/backoff): единая точка и для ответа, и для таймаута. */
  finish: (v: MeshHttpResponse | null) => void;
  timer: ReturnType<typeof setTimeout>;
};
const pending = new Map<number, Pending>();
const assemblies = new Map<number, { total: number; parts: Map<number, Uint8Array>; at: number }>();
/** Неполная сборка живёт 60 с с ПОСЛЕДНЕГО сегмента (не с первого): длинное голосовое идёт минутами. */
const ASSEMBLY_TTL_MS = 60_000;
/** Потолок одновременных сборок: память телефона не резиновая, лишние сегменты вытесняют старые. */
const MAX_ASSEMBLIES = 16;
let wired = false;
let reqSeq = Math.floor(Math.random() * 60000);
let segSeq = Math.floor(Math.random() * 60000);

export const SEGMENT_MAX = 192;
/** Поле total в сегменте KS — один байт: сегментов может быть не больше 255. Никогда не оборачивать. */
export const MAX_SEGMENTS = 255;

/** Сколько сегментов понадобится конверту такой длины (1 — если влезает в один пакет DATA). */
export function segmentCount(envelopeBytes: number): number {
  return envelopeBytes + 2 <= 200 ? 1 : Math.ceil(envelopeBytes / SEGMENT_MAX);
}
/** Потолок одного запроса через mesh: короче прежних 45 с, чтобы потерянный
 *  сегмент не держал очередь отправки почти минуту до повтора. */
const REQUEST_TIMEOUT_MS = 30_000;
/** Команды звонка: через столько без ответа уходит ещё один запрос, а прежние продолжают ждать. */
const JOIN_HEDGE_MS = 7_000;
const JOIN_WAIT_MS = 30_000;
/** Чтение повторяется один раз: потеря любого пакета ответа губит ответ целиком. */
const GET_ATTEMPT_MS = 25_000;
/** Канал узкий (несколько пакетов в секунду): окно 1–4 подстраивается под успехи/задержки. */
/** Сколько ответ чтения считается свежим: фоновые опросы приложения не должны забивать эфир. */
const FRESH_MS: Array<[RegExp, number]> = [
  // Файловый transfer: статус/куски всегда свежие (resume-сверка биткарты не терпит кэша).
  [/mesh-file(\/|$)/, 0],
  [/^\/v1\/objects\/[^/]+\/mesh-part\?/, 0],
  [/^\/v1\/calls\/(active|can-start)/, 60_000],
  [/^\/v1\/presence\//, 170_000],
  [/^\/v1\/chats(\?|$)/, 60_000],
  [/^\/v1\/(me|users\/[^/]+\/profile|kmesh\/v1\/(modules|geo\/map))(\?|$)/, 60_000],
  [/^\/v1\/chats\/[^/?]+(\?|$)/, 30_000],
  [/^\/v1\/chats\/[^/?]+\/messages/, 15_000],
  [/.*/, 6_000],
];
const freshFor = (path: string): number => FRESH_MS.find(([re]) => re.test(path))?.[1] ?? 0;

/**
 * Эфир общий, а в LoRa его считанные секунды в минуту: по kMesh идут сообщения, звонки и то, что пользователь открыл сам.
 * Остальные чтения приложение повторяет не чаще указанного — между повторами берёт сохранённое на телефоне.
 */
const READ_EVERY_MS: Array<[RegExp, number]> = [
  [/^\/v1\/kmesh\/v1\/access\/here/, 0],
  // Файловый transfer каждые 300 c по умолчанию — недопустимо: статус опрашивается часто.
  [/mesh-file(\/|$)/, 0],
  [/^\/v1\/calls\/(?!active)/, 0],
  [/^\/v1\/calls\/active/, 120_000],
  [/\/mesh-part\?/, 0],
  // Ключ чата нужен сразу: без него не прочитать и не отправить сообщение в чате, которого ещё нет на телефоне.
  [/^\/v1\/chats\/[^/?]+\/(key|keys|account-keys)(\?|$)/, 0],
  [/^\/v1\/users\//, 15_000],
  [/^\/v1\/presence\//, 175_000],
  [/^\/v1\/chats\/[^/?]+\/messages/, 180_000],
  [/^\/v1\/chats(\?|$)/, 300_000],
  [/.*/, 300_000],
];
/** Отметки, без которых переписка не меняется, по радио не отправляются. */
const SILENT_WRITES = /\/(typing|view|receipt)$/;
const READ_MARK_EVERY_MS = 60_000;
const askedAt = new Map<string, number>();

function dueNow(key: string, every: number): boolean {
  const now = Date.now();
  if (now - (askedAt.get(key) ?? 0) < every) return false;
  askedAt.set(key, now);
  return true;
}

const cache = new Map<string, { at: number; res: MeshHttpResponse }>();
const sharing = new Map<string, Promise<MeshHttpResponse | null>>();
let active = 0;
interface Waiter {
  priority: MeshPriority;
  run: () => void;
}
const waiting: Waiter[] = [];

/**
 * Адаптивное состояние канала. Обновляется НЕ на каждый кадр, а по запросам
 * и не чаще MESH_ADAPT_INTERVAL_MS: окно 1–4 по доле успехов и среднему RTT.
 */
const adaptive = {
  window: 2,
  samples: [] as boolean[],
  rtts: [] as number[],
  writes: [] as number[],
  consecutiveFailures: 0,
  lastAdaptAt: Date.now(),
};
let weakRetryTimer: ReturnType<typeof setTimeout> | null = null;

/** RSSI из INFO (capabilities) или оценка по последнему скану, если провайдер ещё не передал его. */
function meshRssiDbm(): number {
  const direct = getMeshRssi();
  if (Number.isFinite(direct) && direct < 0) return direct;
  try {
    let best = 0;
    for (const module of useStore.getState().nearbyModules ?? []) {
      const value = Number(module.rssi);
      if (Number.isFinite(value) && value < 0 && (!best || value > best)) best = value;
    }
    return best;
  } catch {
    return 0;
  }
}

function recordWriteLatency(ms: number): void {
  adaptive.writes.push(ms);
  if (adaptive.writes.length > MESH_SAMPLE_WINDOW) adaptive.writes.shift();
}

/** Исход одного запроса: окно пересчитывается максимум раз в 5 с, не на каждый пакет. */
function recordOutcome(ok: boolean, rttMs: number): void {
  adaptive.samples.push(ok);
  if (adaptive.samples.length > MESH_SAMPLE_WINDOW) adaptive.samples.shift();
  adaptive.rtts.push(rttMs);
  if (adaptive.rtts.length > MESH_SAMPLE_WINDOW) adaptive.rtts.shift();
  if (ok) adaptive.consecutiveFailures = 0;
  else adaptive.consecutiveFailures += 1;
  const now = Date.now();
  if (now - adaptive.lastAdaptAt < MESH_ADAPT_INTERVAL_MS || adaptive.samples.length < 4) return;
  adaptive.lastAdaptAt = now;
  const rate = successRate(adaptive.samples);
  const avgRtt = average(adaptive.rtts);
  const next = nextWindow(adaptive.window, rate, avgRtt);
  if (next !== adaptive.window) {
    adaptive.window = next;
    console.log('[kmesh]', 'adaptive window', {
      window: next,
      rate: Math.round(rate * 100),
      rttMs: Math.round(avgRtt),
      writeMs: Math.round(average(adaptive.writes)),
    });
  }
  pumpWaiting();
}

/**
 * Снимок адаптивного состояния для логов/диагностики на устройстве:
 * окно, доля успехов, средний RTT запроса и средняя латентность BLE-записи.
 */
export function meshAdaptiveSnapshot(): {
  window: number;
  successRate: number;
  avgRttMs: number;
  avgWriteMs: number;
  consecutiveFailures: number;
} {
  return {
    window: adaptive.window,
    successRate: successRate(adaptive.samples),
    avgRttMs: Math.round(average(adaptive.rtts)),
    avgWriteMs: Math.round(average(adaptive.writes)),
    consecutiveFailures: adaptive.consecutiveFailures,
  };
}

function insertWaiter(item: Waiter): void {  // Высокий приоритет впереди, внутри класса — FIFO.
  let at = waiting.length;
  for (let i = 0; i < waiting.length; i += 1) {
    if (waiting[i]!.priority < item.priority) {
      at = i;
      break;
    }
  }
  waiting.splice(at, 0, item);
}

/** Запустить ожидающие, пока есть слоты; bulk при слабом сигнале ждут восстановления. */
function pumpWaiting(): void {
  while (waiting.length && active < adaptive.window) {
    const rssi = meshRssiDbm();
    const at = waiting.findIndex((item) => !shouldPauseBulk(rssi, item.priority));
    if (at < 0) {
      scheduleWeakRetry();
      return;
    }
    const [item] = waiting.splice(at, 1);
    item!.run();
  }
}

function scheduleWeakRetry(): void {
  if (weakRetryTimer) return;
  // Слабый сигнал — не крутим цикл: проверяем раз в секунду, пока не восстановится.
  weakRetryTimer = setTimeout(() => {
    weakRetryTimer = null;
    pumpWaiting();
  }, 1_000);
}

/**
 * Занять слот туннеля. Приоритет решает порядок в очереди, серия неудач даёт
 * короткую экспоненциальную паузу, слабый сигнал придерживает только bulk.
 */
function acquire(priority: MeshPriority): Promise<void> {
  const delay = backoffDelayMs(adaptive.consecutiveFailures, priority);
  const ready = delay > 0 ? new Promise<void>((resolve) => setTimeout(resolve, delay)) : Promise.resolve();
  return ready.then(
    () =>
      new Promise<void>((resolve) => {
        insertWaiter({
          priority,
          run: () => {
            active += 1;
            resolve();
          },
        });
        pumpWaiting();
      }),
  );
}

function release(): void {
  active = Math.max(0, active - 1);
  pumpWaiting();
}

/** Пришло событие (новое сообщение и т.п.): следующие чтения должны идти за свежими данными. */
export function invalidateMeshCache(): void {
  cache.clear();
  askedAt.clear();
}

function keyIdFor(deviceId: string): number {
  const h = sha256(utf8Encode(deviceId));
  return (h[0] | (h[1] << 8) | (h[2] << 16) | (h[3] << 24)) >>> 0;
}

/**
 * Целый конверт → тела DATA: один пакет или сегменты «KS».
 * Конверт, которому нужно больше 255 сегментов, НЕ режется: байт total оборачивался бы
 * (471 сегмент у минутного Opus12-голосового превращался в total=215) и получатель
 * собирал бы мусор. Бросаем RangeError — вызывающий обязан отказать честно (fail-fast).
 */
export function splitSegments(envelope: Uint8Array, msgId: number): Uint8Array[] {
  if (envelope.length + 2 <= 200) return [envelope];
  const total = Math.ceil(envelope.length / SEGMENT_MAX);
  if (total > MAX_SEGMENTS) throw new RangeError(`segments_overflow:${total}`);
  const out: Uint8Array[] = [];
  for (let i = 0; i < total; i += 1) {
    const chunk = envelope.subarray(i * SEGMENT_MAX, (i + 1) * SEGMENT_MAX);
    const part = new Uint8Array(6 + chunk.length);
    part.set([0x4b, 0x53, msgId & 0xff, (msgId >> 8) & 0xff, i, total], 0);
    part.set(chunk, 6);
    out.push(part);
  }
  return out;
}

/** Один конверт приходит по нескольким подключениям сразу: второй раз он не обрабатывается. */
const seenEnvelopes = new Set<string>();
function seenBefore(nonce: Uint8Array): boolean {
  const key = Array.from(nonce).join('.');
  if (seenEnvelopes.has(key)) return true;
  seenEnvelopes.add(key);
  if (seenEnvelopes.size > 256) seenEnvelopes.delete(seenEnvelopes.values().next().value as string);
  return false;
}

function handleEnvelope(bytes: Uint8Array): void {
  const session = getSession();
  const env = decodeEnvelope(bytes);
  // Кадры от других телефонов (переписка без Hub) разбирает отдельный модуль.
  if (env && (env.scheme === 4 || env.scheme === 5)) {
    void import('./meshPeer').then((m) => m.handlePeerEnvelope(env));
    return;
  }
  if (!session?.meshRelayKey || !env || env.scheme !== SCHEME_SESSION) return;
  try {
    const plain = gcm(fromB64(session.meshRelayKey), env.nonce).decrypt(env.ciphertext);
    if (seenBefore(env.nonce)) return;
    const body = plain[0] & 1 ? inflateSync(plain.subarray(1)) : plain.subarray(1);
    const res = JSON.parse(utf8Decode(body)) as { i?: number; s?: number; b?: unknown; e?: string };
    // Событие от Hub без запроса (например входящий звонок по kMesh).
    if (res.e) {
      if (res.e === 'msg') {
        // Само сообщение уже в событии: перечитывать ленту и список по радио незачем.
        // Новое сообщение от Hub по DATA: тот же формат, что раньше приходил через модуль.
        emitMeshEnvelope(res as never);
        return;
      }
      if (res.e === 'access') {
        invalidateMeshCache();
        void import('./meshPool').then((p) => p.onAccessEvent(String((res as { event?: string }).event ?? '')));
        return;
      }
      if (res.e === 'call_in') {
        const ev = res as unknown as Record<string, unknown>;
        void import('../call/callStore').then((m) => m.handleCallIncomingEvent({ ...ev, type: 'call_incoming' }, session.userId));
      }
      if (res.e === 'call_end' || res.e === 'call_peer') {
        const ev = res as unknown as { e: string; callId?: unknown };
        if (typeof ev.callId !== 'string') return;
        const callId = ev.callId;
        void import('../call/callStore').then((m) => {
          const calls = m.useCallStore.getState();
          if (ev.e === 'call_end') calls.onCallEnded(callId);
          else calls.onPeerJoined(callId);
        });
      }
      return;
    }
    const item = pending.get(Number(res.i));
    if (!item) return;
    pending.delete(Number(res.i));
    clearTimeout(item.timer);
    item.finish({ status: Number(res.s) || 0, body: res.b });
  } catch {
    /* чужой/повреждённый ответ */
  }
}

export function ensureMeshEvents(): void {
  wire();
}

function wire(): void {
  if (wired) return;
  wired = true;
  onKmeshDataPayload((env) => handleEnvelope(encodeEnvelope(env)));
  onKmeshDataSegment((body) => {
    const msgId = body[2] | (body[3] << 8);
    const idx = body[4];
    const total = body[5];
    if (total < 2 || idx >= total) return;
    let a = assemblies.get(msgId);
    if (!a || a.total !== total) {
      // Новая сборка сверх потолка: вытесняем самую старую по последнему сегменту.
      while (assemblies.size >= MAX_ASSEMBLIES) {
        let oldestId: number | undefined;
        let oldestAt = Infinity;
        for (const [id, entry] of assemblies) {
          if (entry.at < oldestAt) { oldestAt = entry.at; oldestId = id; }
        }
        if (oldestId === undefined) break;
        assemblies.delete(oldestId);
      }
      a = { total, parts: new Map(), at: Date.now() };
      assemblies.set(msgId, a);
    }
    // Каждый новый сегмент продлевает жизнь сборки: время считается от последнего, не от первого.
    a.at = Date.now();
    a.parts.set(idx, body.slice(6));
    if (a.parts.size < total) return;
    assemblies.delete(msgId);
    const chunks: Uint8Array[] = [];
    for (let i = 0; i < total; i += 1) {
      const c = a.parts.get(i);
      if (!c) return;
      chunks.push(c);
    }
    const whole = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let off = 0;
    for (const c of chunks) { whole.set(c, off); off += c.length; }
    handleEnvelope(whole);
  });
  // Неполные сегменты без нового поступления дольше минуты с последнего сегмента удаляем.
  setInterval(() => {
    const now = Date.now();
    for (const [id, a] of assemblies) if (now - a.at > ASSEMBLY_TTL_MS) assemblies.delete(id);
  }, 30_000);
}

/** Доступен ли туннель: есть ключ и подключённый модуль, у которого (или у соседа в пуле) есть шлюз. */
export function meshHttpAvailable(): boolean {
  const st = useStore.getState();
  return Boolean(
    getSession()?.meshRelayKey &&
      canSendViaMesh() &&
      (getMeshCapabilities().gateway || st.transportGateway || st.meshGateway),
  );
}

/**
 * Идёт ли текущий путь до шлюза через LoRa-хоп: тот же разбор gi/lp из INFO
 * модуля, что у voiceMesh.meshVoicePath. 0 без LoRa или 254 (модуль сам шлюз) —
 * ESP-NOW; первый хоп LoRa (1) или LoRa где-то на пути — LoRa. Нет свежих
 * данных — считаем, что LoRa нет (обычный путь).
 */
export function meshPathUsesLora(): boolean {
  const state = getMeshLinkState();
  if (!state) return false;
  if ((state.gwIface === 0 && !state.loraPath) || state.gwIface === 254) return false;
  return state.gwIface === 1 || Boolean(state.loraPath);
}

/**
 * Нагрузка LoRa-канала (проценты, ld/kl из INFO модуля), до которой страница
 * ленты ещё отправляется: эфир общий, а страница - это десятки пакетов.
 */
const FEED_LORA_LOAD_LIMIT = 40;

/**
 * Можно ли сейчас отправить страницу ленты по kMesh.
 *
 * ESP-NOW - быстрый путь: разрешаем всегда. LoRa узкая: «медленная загрузка»
 * допустима только при короткой очереди (нагрузка канала ниже лимита), иначе
 * честный отказ - экран покажет сохранённые посты и сообщение (feed.tsx).
 * Нагрузку даёт сам модуль в служебном INFO, отдельной телеметрии не заводим.
 */
function meshFeedAllowed(): boolean {
  if (!meshPathUsesLora()) return true;
  const state = getMeshLinkState();
  // Нагрузка неизвестна - не блокируем: пусть решат таймаут и туннель.
  return !state || state.loraLoad < FEED_LORA_LOAD_LIMIT;
}

/**
 * Выполнить API-запрос через mesh. Возвращает null, если туннель недоступен, запрос слишком велик
 * или истёк таймаут — вызывающий покажет обычную сетевую ошибку.
 */
export async function meshHttpFetch(path: string, init: RequestInit = {}, opts: { voice?: boolean } = {}): Promise<MeshHttpResponse | null> {
  const method = String(init.method || 'GET').toUpperCase();
  // Лента по kMesh: медленная загрузка разрешена, когда эфир не загружен
  // (LoRa - только при короткой очереди, ESP-NOW - всегда). Отказ - null:
  // экран покажет сохранённые посты и честное состояние (feed.tsx).
  if (method === 'GET' && /^\/v1\/feed(\?|$)/.test(path) && !meshFeedAllowed()) return null;
  // Класс срочности: сообщения/чат HIGH, файловые куски LOW, фоновые опросы LOWEST.
  // Голосовые части не должны стоять за bulk-очередью (mesh-part иначе LOW).
  const priority = opts.voice ? MESH_PRIORITY.high : priorityForPath(path, method);
  // Фоновые опросы ждут, действия пользователя (в том числе «можно ли позвонить») идут вперёд.
  const urgent = !/^\/v1\/(calls\/active|chats(\?|$))/.test(path);
  // Звонки не ждут очереди: за большим ответом команда звонка могла стоять десятки секунд.
  const bypass = /^\/v1\/calls\/(?!active)/.test(path);
  if (bypass) {
    // Вход в голосовой канал повторять безопасно: потерянный пакет не должен превращаться в минуту «Соединение…».
    // Начало звонка тоже: повторный запрос того же чата Hub превращает во вход в уже созданный звонок.
    if (!/\/calls\/(start|[^/]+\/(mesh\/)?join)$/.test(path)) return sendOnce(path, init, REQUEST_TIMEOUT_MS);
    return hedged(() => sendOnce(path, init, JOIN_WAIT_MS), 4, JOIN_HEDGE_MS);
  }
  if (method !== 'GET') {
    if (SILENT_WRITES.test(path) || (/\/read$/.test(path) && !dueNow(`read ${path}`, READ_MARK_EVERY_MS))) {
      return { status: 200, body: { ok: true } };
    }
    // Запись идёт один раз (без повтора, чтобы не выполнить дважды) и сбрасывает кэш чтения.
    await acquire(priority);
    try {
      // Voice-части уходят с флагом KL_QOS_VOICE в прошивке (приоритет в радио-очередях).
      return await sendOnce(path, init, REQUEST_TIMEOUT_MS, opts.voice === true);
    } finally {
      // Служебные отметки (прочитано/просмотрено/печатает) данные не меняют и кэш не сбрасывают.
      if (!/\/(read|mesh-text|mesh-envelope|mesh-part|mesh-file(-part)?)$/.test(path)) invalidateMeshCache();
      release();
    }
  }
  const key = `${getSession()?.deviceId ?? ''} ${path}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < freshFor(path)) return hit.res;
  const pendingSame = sharing.get(key);
  if (pendingSame) return pendingSame;
  const every = READ_EVERY_MS.find(([re]) => re.test(path))?.[1] ?? 0;
  // Ленте и списку чатов старый ответ не отдаём: в сохранённых на телефоне уже есть пришедшее после него.
  if (every && !dueNow(key, every)) return /^\/v1\/chats(\/[^/?]+\/messages|\?|$)/.test(path) ? null : (hit?.res ?? null);
  const job = (async () => {
    await acquire(priority);
    try {
      let res = await sendOnce(path, init, GET_ATTEMPT_MS);
      if (!res && urgent) res = await sendOnce(path, init, GET_ATTEMPT_MS);
      if (res && res.status >= 200 && res.status < 300) cache.set(key, { at: Date.now(), res });
      // Не дошедший запрос ключа, поиска или профиля можно повторить сразу.
      if (!res && /\/(key|keys|account-keys|users)\b/.test(path)) askedAt.delete(key);
      // Опрос не удался — лучше прежние данные, чем пустой экран.
      return res ?? hit?.res ?? null;
    } finally {
      release();
      sharing.delete(key);
    }
  })();
  sharing.set(key, job);
  return job;
}

/** Первый пришедший ответ из нескольких запросов, отправляемых с паузой; поздний ответ прежнего запроса тоже годится. */
function hedged(send: () => Promise<MeshHttpResponse | null>, attempts: number, everyMs: number): Promise<MeshHttpResponse | null> {
  return new Promise((resolve) => {
    let started = 0;
    let failed = 0;
    let done = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (res: MeshHttpResponse | null) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      resolve(res);
    };
    const next = () => {
      if (done || started >= attempts) return;
      started += 1;
      if (timer) clearTimeout(timer);
      timer = setTimeout(next, everyMs);
      void send().catch(() => null).then((res) => {
        if (res) return finish(res);
        failed += 1;
        if (failed >= attempts) finish(null);
        else if (failed >= started) next();
      });
    };
    next();
  });
}

/** Запрос через указанное соединение, а не через рабочий модуль: пока владелец не разрешил доступ, рабочего модуля нет. */
export function meshFetchVia(send: (part: Uint8Array) => boolean, path: string, init: RequestInit = {}): Promise<MeshHttpResponse | null> {
  return sendOnce(path, init, REQUEST_TIMEOUT_MS, false, send);
}

/**
 * Общая очередь сегментов всех летящих запросов: один сегмент на запрос за круг.
 * Длинное голосовое или большой ответ больше не монополизирует канал записи:
 * сегмент короткого запроса (сообщение, команда звонка) встаёт между сегментами
 * длинного. Порядок сегментов внутри каждого запроса сохраняется.
 */
interface SegmentJob {
  parts: Uint8Array[];
  at: number;
  send: (part: Uint8Array) => boolean | Promise<boolean>;
  /** Запрос ещё ждёт ответа и не истёк: иначе остаток его сегментов не нужен. */
  canSend: () => boolean;
  /** true — все сегменты ушли; false — обрыв/дедлайн (ожидание уже снимает вызывающий). */
  onDone: (ok: boolean) => void;
}
const segmentJobs: SegmentJob[] = [];
let segmentPumpRunning = false;

function enqueueSegments(job: SegmentJob): void {
  segmentJobs.push(job);
  if (!segmentPumpRunning) void pumpSegments();
}

async function pumpSegments(): Promise<void> {
  segmentPumpRunning = true;
  try {
    while (segmentJobs.length) {
      const job = segmentJobs.shift()!;
      if (!job.canSend()) {
        job.onDone(false);
        continue;
      }
      const part = job.parts[job.at];
      if (!part) {
        job.onDone(true);
        continue;
      }
      job.at += 1;
      const writeStartedAt = Date.now();
      let ok = false;
      try {
        ok = await job.send(part);
      } catch {
        ok = false;
      }
      // Латентность BLE-записи: по ней видно деградацию канала раньше, чем по таймаутам.
      recordWriteLatency(Date.now() - writeStartedAt);
      if (!ok) {
        job.onDone(false);
        continue;
      }
      // Ещё есть сегменты — в конец круга, чтобы следующий запрос получил свой ход.
      if (job.at < job.parts.length) segmentJobs.push(job);
      else job.onDone(true);
    }
  } finally {
    segmentPumpRunning = false;
  }
}

async function sendOnce(
  path: string,
  init: RequestInit,
  timeoutMs: number,
  voice = false,
  send: (part: Uint8Array) => boolean | Promise<boolean> = (part) => sendKmeshDataPayloadAsync(part, voice),
): Promise<MeshHttpResponse | null> {
  const session = getSession();
  if (!session?.meshRelayKey) return null;
  // Исключение: GET куска объекта (mesh-file докачка офлайн-получателем) — сам объект
  // через туннель не ходит, только маленький JSON с куском шифртекста.
  const isMeshObjectPart = String(init.method || 'GET').toUpperCase() === 'GET' && /^\/v1\/objects\/[^/]+\/mesh-part(\?|$)/.test(path);
  // Эти разделы через mesh не проксируются (Hub ответил бы 403): не тратим время.
  if (!isMeshObjectPart && /^\/v1\/(admin|auth|objects|uploads|firmware|api-keys)\b/.test(path)) return null;
  // Из раздела kMesh через туннель ходят только «Модули» и «Карта».
  if (/^\/v1\/kmesh\//.test(path) && !/^\/v1\/kmesh\/v1\/(access(\/|\?|$)|modules(\?|$|\/[^/?]+(\/key-status|\/access)?(\?|$))|geo\/(map|consent)(\?|$))/.test(path)) return null;
  wire();

  const method = String(init.method || 'GET').toUpperCase();
  let body: unknown;
  if (typeof init.body === 'string' && init.body) {
    try { body = JSON.parse(init.body); } catch { body = init.body; }
  }
  const reqId = (reqSeq = (reqSeq + 1) & 0xffff);
  const json = utf8Encode(JSON.stringify({ i: reqId, m: method, p: path, ...(body === undefined ? {} : { b: body }) }));
  const packed = deflateSync(json);
  const useDeflate = packed.length < json.length;
  const payload = new Uint8Array(1 + (useDeflate ? packed.length : json.length));
  payload[0] = useDeflate ? 1 : 0;
  payload.set(useDeflate ? packed : json, 1);
  if (payload.length > 6 * 1024) return null;

  const nonce = randomBytes(12);
  const cipher = gcm(fromB64(session.meshRelayKey), nonce).encrypt(payload);
  const envelope = encodeEnvelope({
    scheme: SCHEME_SESSION, flags: 0, keyId: keyIdFor(session.deviceId), nonce, ciphertext: cipher,
  });
  const msgId = (segSeq = (segSeq + 1) & 0xffff);
  const parts = splitSegments(envelope, msgId);

  return new Promise<MeshHttpResponse | null>((resolve) => {
    const deadline = Date.now() + timeoutMs;
    const startedAt = Date.now();
    let recorded = false;
    // Единая точка завершения: ответ, таймаут и обрыв записи одинаково попадают в метрику окна.
    const finish = (value: MeshHttpResponse | null): void => {
      if (!recorded) {
        recorded = true;
        recordOutcome(value !== null, Date.now() - startedAt);
      }
      resolve(value);
    };
    const timer = setTimeout(() => {
      pending.delete(reqId);
      finish(null);
    }, timeoutMs);
    pending.set(reqId, { finish, timer });
    // Сегменты уходят по одному, с ожиданием фактической записи в BLE:
    // iOS пишет с подтверждением, и «пачка» из десятков сегментов иначе
    // переполняет очередь модуля (устаревшие кадры отбрасываются).
    // Между запросами — честный круг (pumpSegments): короткий не ждёт конца длинного.
    enqueueSegments({
      parts,
      at: 0,
      send,
      canSend: () => pending.has(reqId) && Date.now() <= deadline,
      onDone: (ok) => {
        // Всё ушло — ждём ответ до таймера. Что-то не ушло (обрыв/дедлайн) — снимаем
        // ожидание сразу, не занимая слот туннеля до конца таймаута.
        if (ok || !pending.has(reqId)) return;
        clearTimeout(timer);
        pending.delete(reqId);
        finish(null);
      },
    });
  });
}

/** Превратить ответ туннеля в ApiError при не-2xx. */
export function throwIfMeshError(response: MeshHttpResponse): void {
  if (response.status >= 200 && response.status < 300) return;
  const b = (response.body ?? {}) as { error?: string; message?: string };
  throw new ApiError(response.status, b.error ?? 'mesh_http_error', b.message ?? 'mesh_http_error');
}

/** Строка очереди kMesh с меткой голосового: «\u0001c2v<rate>:<сек>:<base64url>» (формат ведёт voiceMesh.ts). */
const isVoiceMarker = (text: string): boolean => /^\u0001c2v[12345]:/.test(text);

/**
 * Текст без интернета: Hub сохраняет сообщение (шифрует серверным ключом чата) и рассылает его участникам.
 * true — Hub подтвердил сохранение.
 */
export async function sendTextViaData(chatId: string, text: string, clientId?: string): Promise<boolean> {
  const voice = isVoiceMarker(text);
  if (text.length > LONG_TEXT_CHARS) return sendLongText(chatId, text, clientId ?? `long-${Date.now().toString(36)}`, voice);
  const res = await meshHttpFetch(`/v1/chats/${encodeURIComponent(chatId)}/mesh-text`, {
    method: 'POST',
    body: JSON.stringify({ text, clientId }),
  }, { voice }).catch(() => null);
  if (!res) return false;
  if (res.status >= 200 && res.status < 300) return true;
  // E2E-чат: Hub не шифрует за клиента — шифротекст собирает messaging.ts и отправляет sendEnvelopeViaData.
  return false;
}

/** Тексты длиннее идут сжатыми и по частям. */
export const LONG_TEXT_CHARS = 500;
/**
 * Размер части длинного тела. 3600 Б: data 4800 симв. base64 + JSON остаётся в лимите
 * запроса туннеля (6 КБ), а голосовое Codec2 1300 на минуту едет 4 частями вместо 12.
 * Каждая часть — отдельный круг «модуль → шлюз → Hub → ответ», поэтому число кругов
 * важнее размера пакета. Держать согласованным с MESH_PART_BYTES Hub (services/hub/src/meshLong.ts).
 */
const PART_BYTES = 3600;
/** Какие части Hub уже подтвердил: повторная попытка продолжает с места обрыва. */
const sentParts = new Map<string, Set<number>>();

async function sendLongText(chatId: string, text: string, clientId: string, voice = false): Promise<boolean> {
  const packed = deflateSync(utf8Encode(text), { level: 9 });
  const total = Math.ceil(packed.length / PART_BYTES);
  if (total > 160 || text.length > 125_000) return false;
  const acked = sentParts.get(clientId) ?? new Set<number>();
  sentParts.set(clientId, acked);
  for (let i = 0; i < total; i += 1) {
    // Последнюю часть отправляем всегда: в ответ на неё Hub сообщает, что сообщение собрано.
    if (acked.has(i) && i !== total - 1) continue;
    const body = JSON.stringify({ clientId, i, total, data: toB64(packed.subarray(i * PART_BYTES, (i + 1) * PART_BYTES)) });
    let res: MeshHttpResponse | null = null;
    for (let attempt = 0; attempt < 4 && !res; attempt += 1) {
      res = await meshHttpFetch(`/v1/chats/${encodeURIComponent(chatId)}/mesh-part`, { method: 'POST', body }, { voice }).catch(() => null);
    }
    if (!res || res.status < 200 || res.status >= 300) return false;
    if ((res.body as { done?: boolean } | null)?.done) {
      sentParts.delete(clientId);
      return true;
    }
    acked.add(i);
    console.log('[kmesh]', 'long text part', `${i + 1}/${total}`);
  }
  // Все части отправлены, а Hub сообщение не собрал (части устарели): следующая попытка — заново.
  sentParts.delete(clientId);
  return false;
}

/** Готовый шифротекст сообщения (E2E или серверная схема) через DATA. */
export async function sendEnvelopeViaData(
  chatId: string,
  input: { kind: string; nonce: string; ciphertext: string; scheme?: string; keyVersion?: number; clientId?: string; replyTo?: string },
): Promise<boolean> {
  const res = await meshHttpFetch(`/v1/chats/${encodeURIComponent(chatId)}/mesh-envelope`, {
    method: 'POST',
    body: JSON.stringify(input),
  }).catch(() => null);
  return Boolean(res && res.status >= 200 && res.status < 300);
}
