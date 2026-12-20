/**
 * Одновременное подключение к нескольким модулям сети.
 *
 * Рабочий модуль один — им управляет ModuleProvider, через него уходят данные, поэтому пакеты не дублируются. Остальные
 * подключены и принимают ответы: если рабочий пропал или потерял шлюз, его сразу заменяет лучший из запасных.
 */
import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { kv } from '../crypto/storage';
import { KMeshV1Client } from '../kmesh/v1/client';
import { emitKmeshAudio, emitKmeshDataPayload, emitKmeshDataSegment } from '../kmesh/v1/events';
import { api } from '../data/api';
import { ANY_GATEWAY_ID } from '../kmesh/v1/protocol';
import { showMeshLocalNotification } from '../push/local';
import { useStore } from '../state/useStore';
import { grantedModules, refreshAccess } from './access';
import { meshFetchVia } from './meshHttp';
import { classifyModuleName, parseModuleBleName } from './identity';
import { createBleTransport, type ScannedModuleInfo } from './transport';
import { ModuleTransportError, type ModuleConnection, type ModuleInfo } from './types';
import { DEFAULT_SWITCH_HYSTERESIS, isBetterModule, scoreModule } from './meshScore';

export type PoolMode = 'auto' | 'selected' | 'manual';
export type ModuleKind = 'own' | 'granted' | 'public';

/* Оценка модуля живёт в чистом meshScore.ts (её можно проверить в node без RN),
 * но публично доступна отсюда: автовыбор и гистерезис используют одну функцию. */
export { DEFAULT_SWITCH_HYSTERESIS, isBetterModule, MODULE_SCORE_WEIGHTS, scoreModule } from './meshScore';
export type { ModuleScoreInput, ModuleScoreKind } from './meshScore';
/** limit 0 — сколько поддерживает телефон. */
export interface PoolSettings {
  mode: PoolMode;
  limit: number;
  selected: string[];
  reconnect: boolean;
  /** mod6 устройств, которые не подключаются автоматически: шлюз, ретранслятор, любой модуль. */
  disabled: string[];
}
export interface PoolLink { id: string; mod6: string; kind: ModuleKind; transport: ModuleConnection; info: ModuleInfo }
export interface NearbyModule extends ScannedModuleInfo { mod6: string; kind: ModuleKind | 'private' | 'free' }

const KEY = 'kl:mesh-pool';
/** Android и iOS стабильно держат до 7 соединений BLE; часть оставляем наушникам и часам. */
const PLATFORM_MAX = 5;
const WEIGHT: Record<ModuleKind, number> = { own: 3, granted: 2, public: 1 };

let settings: PoolSettings = { mode: 'auto', limit: 3, selected: [], reconnect: true, disabled: [] };
let links: PoolLink[] = [];
let nearby: NearbyModule[] = [];
let snapshot = { settings, links, nearby };
let busy = false;
const listeners = new Set<() => void>();
const retryAt = new Map<string, { at: number; fails: number }>();
const closers = new Map<string, () => void>();

function changed(): void {
  snapshot = { settings, links, nearby };
  // Хотя бы один подключённый модуль видит шлюз (сам шлюз или маршрут к нему):
  // по этому признаку чат подписывается «kMesh», а не «kMesh offline».
  const anyGateway = links.some((l) => l.transport.isOpen && linkSeesGateway(l.info));
  const st = useStore.getState();
  if (st.meshGateway !== anyGateway) st.setMeshGateway(anyGateway);
  listeners.forEach((l) => l());
}

/** Модуль даёт путь к Hub: роль шлюза или маршрут до него в INFO. */
function linkSeesGateway(info: ModuleInfo): boolean {
  return Boolean(info.gateway || info.role === 'gateway');
}

export const getPool = () => snapshot;
export function subscribePool(l: () => void): () => void {
  listeners.add(l);
  return () => { listeners.delete(l); };
}
export function useMeshPool() {
  return useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, getPool, getPool);
}

export const poolReady: Promise<void> = (async () => {
  try {
    const raw = JSON.parse(String((await kv.get(KEY)) ?? 'null')) as Partial<PoolSettings> | null;
    if (raw) {
      settings = { ...settings, ...raw };
      // Старые сохранённые настройки не знали об исключениях: пустой список.
      settings.disabled = Array.isArray(settings.disabled)
        ? settings.disabled.filter((x): x is string => typeof x === 'string').map((x) => x.toLowerCase())
        : [];
    }
  } catch {
    /* настройки по умолчанию */
  }
  changed();
})();

export function setPoolSettings(patch: Partial<PoolSettings>): void {
  settings = { ...settings, ...patch };
  void kv.set(KEY, JSON.stringify(settings));
  if (settings.mode === 'manual') void closePool();
  changed();
}

/** Исключить устройство из автоподключения или вернуть его обратно. */
export function setDeviceDisabled(mod6: string, disabled: boolean): void {
  const id = mod6.toLowerCase();
  const next = new Set(settings.disabled);
  if (disabled) next.add(id);
  else {
    next.delete(id);
    // Вернули в автоподключение - больше не ждём десятиминутную паузу после ручного отключения.
    retryAt.delete(id);
  }
  setPoolSettings({
    disabled: [...next],
    // Исключённое устройство не остаётся «выбранным»: два списка не должны противоречить друг другу.
    selected: disabled ? settings.selected.filter((x) => x !== id) : settings.selected,
  });
}

/** Чей модуль и можно ли к нему подключаться. */
export async function classifyNearby(found: ScannedModuleInfo[], myPrefix: string | null, owned: Set<string>): Promise<NearbyModule[]> {
  const granted = await grantedModules();
  nearby = found.flatMap((d): NearbyModule[] => {
    const mod6 = parseModuleBleName(d.name)?.mod6;
    if (!mod6) return [];
    const owner = classifyModuleName(d.name, myPrefix);
    const kind: NearbyModule['kind'] =
      owner === 'own' || owned.has(mod6) ? 'own'
      : granted.has(mod6) ? 'granted'
      : owner === 'free' ? 'free'
      : d.adv?.isPublic && d.adv.guests ? 'public' : 'private';
    return [{ ...d, mod6, kind }];
  });
  changed();
  void rememberKnown(nearby);
  void askOwners(nearby);
  return nearby;
}

/* ------------------------------------------- известные модули и запросы ---- */

type Known = Record<string, { id: string; name: string; kind: ModuleKind; at: number }>;
const KNOWN_KEY = 'kl:mesh-known';
const ASKED_KEY = 'kl:mesh-asked';
const KNOWN_MS = 7 * 24 * 3600_000;
const ASK_AGAIN_MS = 6 * 3600_000;

async function readJson<T>(key: string, empty: T): Promise<T> {
  try {
    return (JSON.parse(String((await kv.get(key)) ?? 'null')) as T | null) ?? empty;
  } catch {
    return empty;
  }
}

/** Адреса виденных модулей: в фоне часть телефонов не находит их сканированием, а напрямую подключается. */
async function rememberKnown(list: NearbyModule[]): Promise<void> {
  const usable = list.filter((d) => d.kind in WEIGHT);
  if (!usable.length) return;
  const known = await readJson<Known>(KNOWN_KEY, {});
  for (const d of usable) known[d.mod6] = { id: d.id, name: d.name, kind: d.kind as ModuleKind, at: Date.now() };
  await kv.set(KNOWN_KEY, JSON.stringify(known));
}

async function knownCandidates(exclude: Set<string>): Promise<Array<NearbyModule & { kind: ModuleKind }>> {
  const known = await readJson<Known>(KNOWN_KEY, {});
  return autoCandidates(
    Object.entries(known)
      .filter(([, k]) => Date.now() - k.at < KNOWN_MS)
      .map(([mod6, k]) => ({ id: k.id, name: k.name, rssi: -100, mod6, kind: k.kind })),
    exclude,
  );
}

/** Рядом личный модуль, владелец которого разрешил его находить и принимает запросы: просим доступ сами —
 * владелец получает уведомление. Повтор не чаще раза в шесть часов. */
async function askOwners(list: NearbyModule[]): Promise<void> {
  if (settings.mode !== 'auto') return;
  const closed = list.filter((d) => d.kind === 'private' && d.adv?.guests && d.adv.requests && d.adv.free > 0);
  if (!closed.length) return;
  const asked = await readJson<Record<string, number>>(ASKED_KEY, {});
  const state = useStore.getState();
  const reachable = state.transportOnline || (Boolean(state.transportModule) && state.transportGateway);
  for (const d of closed) {
    const parsed = parseModuleBleName(d.name);
    if (!parsed || Date.now() - (asked[d.mod6] ?? 0) < ASK_AGAIN_MS) continue;
    // Без Hub и без своего модуля запрос уходит через сам закрытый модуль; второй такой запрос подождёт.
    if (!reachable && (waiting || state.transportModule)) continue;
    asked[d.mod6] = Date.now();
    await kv.set(ASKED_KEY, JSON.stringify(asked));
    try {
      if (reachable) await api.kmeshAccessRequest(parsed.ownerPrefix, parsed.mod6);
      else await askOwner(d);
    } catch {
      /* владелец не принимает запросы или связь пропала */
    }
  }
}

/** Осмотреться: все модули рядом (для страницы подключения). Уже подключённые в результат не входят. */
export async function refreshNearby(myPrefix: string | null, owned: Set<string>): Promise<void> {
  const scanner = createBleTransport();
  if (!scanner?.scanAll) return;
  await classifyNearby(await scanner.scanAll(3000), myPrefix, owned);
}

/** Подключить выбранный модуль: рабочим, если рабочего нет, иначе запасным. */
export async function connectNearby(device: { id: string; mod6: string }): Promise<void> {
  const transport = createBleTransport();
  if (!transport?.openDevice) throw new Error('Подключение по Bluetooth недоступно.');
  retryAt.delete(device.mod6);
  try {
    const info = await transport.openDevice(device.id);
    if (info.access === 'none') {
      throw new ModuleTransportError((transport as { loginProblem?: string }).loginProblem || 'Модуль не дал доступ.', 'handshake');
    }
    if (!onGranted) throw new Error('Приложение ещё запускается, повторите.');
    onGranted(transport, info);
  } catch (error) {
    await transport.close().catch(() => undefined);
    throw error;
  }
}

/**
 * Модули, к которым можно подключиться автоматически, лучшие первыми.
 * Оценка та же, что у takeBest, но из скана известны только сигнал и тариф
 * владения; при равной оценке выше тот, у кого сильнее RSSI.
 */
export function autoCandidates(list: NearbyModule[], exclude: Set<string> = new Set()): Array<NearbyModule & { kind: ModuleKind }> {
  return list
    .filter((d): d is NearbyModule & { kind: ModuleKind } => d.kind in WEIGHT)
    .filter((d) => settings.mode === 'auto' || (settings.mode === 'selected' && settings.selected.includes(d.mod6)))
    // Исключённое пользователем устройство не подключаем автоматически ни в одном режиме.
    .filter((d) => !settings.disabled.includes(d.mod6))
    .filter((d) => !exclude.has(d.mod6) && (d.kind === 'own' || !d.adv || d.adv.free > 0))
    .filter((d) => (retryAt.get(d.mod6)?.at ?? 0) <= Date.now())
    .map((d) => ({ d, score: scoreModule({ kind: d.kind, rssi: d.rssi }) }))
    .sort((a, b) => b.score - a.score || b.d.rssi - a.d.rssi)
    .map(({ d }) => d);
}

/** Подсказка тарифа для оценки: цена 1 МБ через чужой модуль (милии KOIN). */
export interface ModulePriceHint {
  pricePerMbMilli?: number | null;
}

/** Оценка живого соединения из пула по INFO (RSSI, батарея, очередь, шлюз, тариф). */
export function scoreLink(link: Pick<PoolLink, 'kind' | 'info'>, opts: ModulePriceHint = {}): number {
  return scoreModule({
    kind: link.kind,
    rssi: link.info.rssi,
    battery: link.info.battery,
    queue: link.info.queue,
    gateway: linkSeesGateway(link.info),
    pricePerMbMilli: opts.pricePerMbMilli,
  });
}

export interface TakeBestOptions extends ModulePriceHint {
  /** Оценка текущего рабочего модуля: переключаемся только при выигрыше по гистерезису. */
  currentScore?: number | null;
  /** Порог выигрыша; по умолчанию DEFAULT_SWITCH_HYSTERESIS (20%). */
  hysteresis?: number;
}

/** Неудача: следующая попытка позже — 30 с, 1, 2, 4 … до 10 минут. Остальным модулям это не мешает. */
export function noteFailure(mod6: string): void {
  const fails = (retryAt.get(mod6)?.fails ?? 0) + 1;
  /* Свой модуль чаще всего просто перезагружается (обновление, питание): десять минут без попыток выглядели как
   * «приложение его не видит». Для него пауза не больше минуты. */
  const limit = nearby.find((d) => d.mod6 === mod6)?.kind === 'own' ? 60_000 : 600_000;
  retryAt.set(mod6, { fails, at: Date.now() + Math.min(limit, 15_000 * 2 ** fails) });
}

/** Права изменились — пробуем модули сразу, не дожидаясь паузы. */
export function retryNow(): void {
  retryAt.clear();
}

/** Взять открытое соединение в запас. */
export function addLink(transport: ModuleConnection, info: ModuleInfo, kind: ModuleKind): void {
  const mod6 = String(info.bleMod6 ?? info.hardwareId.slice(-6)).toLowerCase();
  const raw = transport.rawLink;
  if (!raw || links.some((l) => l.mod6 === mod6)) return;
  const id = `${mod6}:${Date.now()}`;
  const client = new KMeshV1Client({
    link: { send: (frame) => raw.send(frame) },
    onDataPayload: emitKmeshDataPayload,
    onDataSegment: emitKmeshDataSegment,
    onAudioFrame: emitKmeshAudio,
  });
  const offData = raw.onData((chunk) => client.handleData(chunk));
  const offInfo = transport.onInfo?.((next) => {
    if (!links.some((l) => l.id === id)) return;
    links = links.map((l) => (l.id === id ? { ...l, info: next } : l));
    changed();
  });
  const offClose = transport.onDisconnect(() => {
    drop(id);
    if (!settings.reconnect) noteFailure(mod6);
  });
  closers.set(id, () => { offData(); offInfo?.(); offClose(); });
  retryAt.delete(mod6);
  links = [...links, { id, mod6, kind, transport, info }];
  changed();
}

function drop(id: string): PoolLink | null {
  const link = links.find((l) => l.id === id) ?? null;
  closers.get(id)?.();
  closers.delete(id);
  links = links.filter((l) => l.id !== id);
  changed();
  return link;
}

/**
 * Забрать лучший запасной модуль в работу. needGateway — только тот, что видит шлюз.
 *
 * С currentScore включается плавность: запасной должен быть лучше текущего
 * минимум на гистерезис (20%), иначе оставляем как есть. Так модуль не
 * «дёргается» между почти равными кандидатами.
 */
export function takeBest(needGateway: boolean, opts: TakeBestOptions = {}): PoolLink | null {
  const best = links
    .filter((l) => l.transport.isOpen && !settings.disabled.includes(l.mod6) && (!needGateway || linkSeesGateway(l.info)))
    .map((link) => ({ link, score: scoreLink(link, opts) }))
    .sort((a, b) => b.score - a.score)[0];
  if (!best) return null;
  if (
    typeof opts.currentScore === 'number' &&
    !isBetterModule(best.score, opts.currentScore, opts.hysteresis ?? DEFAULT_SWITCH_HYSTERESIS)
  ) {
    return null;
  }
  return drop(best.link.id);
}

export async function disconnectLink(mod6: string): Promise<void> {
  const link = links.find((l) => l.mod6 === mod6);
  if (!link) return;
  drop(link.id);
  retryAt.set(mod6, { fails: 0, at: Date.now() + 600_000 });
  await link.transport.close().catch(() => undefined);
}

export async function closePool(): Promise<void> {
  stopWaiting();
  const all = links;
  for (const l of all) drop(l.id);
  await Promise.all(all.map((l) => l.transport.close().catch(() => undefined)));
}

/** Добрать запасные модули до лимита. primary — рабочий модуль, он тоже занимает место. */
export async function fillPool(primary: string, myPrefix: string | null, owned: Set<string>): Promise<void> {
  const limit = settings.limit || PLATFORM_MAX;
  if (busy || settings.mode === 'manual' || links.length + 1 >= limit) return;
  const scanner = createBleTransport();
  if (!scanner?.scanAll) return;
  busy = true;
  try {
    const found = await classifyNearby(await scanner.scanAll(3000), myPrefix, owned);
    const taken = new Set([primary, ...links.map((l) => l.mod6)]);
    let candidates = autoCandidates(found, taken);
    if (!candidates.length && AppState.currentState !== 'active') candidates = (await knownCandidates(taken)).slice(0, 2);
    for (const d of candidates) {
      if (links.length + 1 >= limit || (settings.mode as PoolMode) === 'manual') break;
      const transport = createBleTransport();
      if (!transport?.openDevice) break;
      try {
        const info = await transport.openDevice(d.id);
        if (info.access === 'none') throw new Error('access_denied');
        addLink(transport, info, d.kind);
      } catch {
        noteFailure(d.mod6);
        await transport.close().catch(() => undefined);
      }
    }
  } catch {
    /* Bluetooth занят или выключен — следующий проход */
  } finally {
    busy = false;
  }
}

/* ------------------------------------------------ ожидание разрешения ---- */

type BleLink = NonNullable<ReturnType<typeof createBleTransport>>;
interface Waiting { mod6: string; name: string; transport: BleLink; request: typeof api.kmeshAccessRequest; pass: typeof api.kmeshAccessPass; stop: () => void }
let waiting: Waiting | null = null;
let onGranted: ((transport: ModuleConnection, info: ModuleInfo) => void) | null = null;

/** Кто подключает модуль, когда владелец разрешил доступ (ModuleProvider). */
export function setGrantedHandler(fn: typeof onGranted): void {
  onGranted = fn;
}

/**
 * Попросить доступ к личному модулю. Интернет не нужен: запрос уходит через сам модуль. Соединение остаётся открытым в фоне,
 * и как только владелец разрешит, модуль начинает работать.
 */
export async function askOwner(device: { id: string; name: string }): Promise<void> {
  stopWaiting();
  const parsed = parseModuleBleName(device.name);
  const transport = createBleTransport();
  if (!parsed || !transport?.openDevice) throw new Error('Этот модуль не принимает запросы.');
  const info = await transport.openDevice(device.id);
  if (info.access !== 'none') {
    onGranted?.(transport, info);
    return;
  }
  const raw = transport.rawLink!;
  const client = new KMeshV1Client({ link: { send: (f) => raw.send(f) }, onDataPayload: emitKmeshDataPayload, onDataSegment: emitKmeshDataSegment });
  const offData = raw.onData((chunk) => client.handleData(chunk));
  const post = async <T,>(path: string, body: unknown): Promise<T> => {
    const res = await meshFetchVia((part) => {
      void client.sendDataPayload(part, ANY_GATEWAY_ID, { toInternet: true });
      return true;
    }, path, { method: 'POST', body: JSON.stringify(body) });
    if (!res) throw new Error('Модуль не смог передать запрос: рядом нет шлюза.');
    if (res.status >= 300) {
      const code = (res.body as { error?: string } | null)?.error ?? '';
      throw new Error(code === 'requests_disabled' ? 'Владелец не принимает запросы.' : code === 'request_denied_recently' ? 'Владелец недавно отказал. Повторите через час.' : 'Запрос не принят.');
    }
    return res.body as T;
  };
  const timer = setInterval(() => void checkGranted(), 120_000);
  const offClose = transport.onDisconnect(() => { if (waiting?.transport === transport) stopWaiting(); });
  waiting = {
    mod6: parsed.mod6, name: `Модуль ${parsed.mod6.toUpperCase()}`, transport,
    request: (ownerPrefix, mod6) => post('/v1/kmesh/v1/access/request', { ownerPrefix, mod6 }),
    pass: (pub) => post('/v1/kmesh/v1/access/pass', { pub }),
    stop: () => { clearInterval(timer); offData(); offClose(); },
  };
  try {
    const online = useStore.getState().transportOnline;
    await (online ? api.kmeshAccessRequest : waiting.request)(parsed.ownerPrefix, parsed.mod6);
  } catch (e) {
    stopWaiting();
    throw e;
  }
}

export function stopWaiting(): void {
  const w = waiting;
  waiting = null;
  w?.stop();
  void w?.transport.close().catch(() => undefined);
}

async function checkGranted(): Promise<void> {
  const w = waiting;
  await refreshAccess(true, !useStore.getState().transportOnline && w ? w.pass : undefined);
  retryNow();
  if (!w || !(await grantedModules()).has(w.mod6)) return;
  const info = await w.transport.reauthenticate?.();
  if (waiting !== w || !info || info.access !== 'guest') return;
  waiting = null;
  w.stop();
  onGranted?.(w.transport, info);
  const body = `${w.name} подключён.`;
  useStore.getState().pushToast({ kind: 'success', message: `Владелец разрешил доступ. ${body}` });
  const mode = useStore.getState().moduleNotify;
  if (mode === 'requests' || mode === 'inapp') useStore.getState().pushToast({ kind: 'success', message: `Владелец разрешил доступ. ${body}` });
  if (mode === 'all') void showMeshLocalNotification({ chatId: '', title: 'Владелец разрешил доступ', body, kind: 'module' }).catch(() => undefined);
}

/** Событие доступа от Hub — через интернет или kMesh. */
export async function onAccessEvent(event: string): Promise<void> {
  const text: Record<string, string> = { request: 'Запрос получен: пользователь просит доступ к вашему модулю', denied: 'Запрос отклонён: владелец не разрешил доступ к модулю', revoked: 'Доступ к модулю отозван' };
  if (text[event]) useStore.getState().pushToast({ kind: 'info', message: text[event] });
  if (event === 'denied') stopWaiting();
  else await checkGranted();
}

/** Модуль подключён напрямую, но работает как запасной: забрать его в работу (настройка, обновление). */
export function takeLink(mod6: string): PoolLink | null {
  const link = links.find((l) => l.mod6 === mod6 && l.transport.isOpen);
  return link ? drop(link.id) : null;
}
