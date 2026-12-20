/**
 * Единый API-клиент Kinto.
 * Прямой путь к данным: клиент сам кладёт шифротекст на 3 реплики узлов,
 * Hub только выдаёт подписанные маршруты.
 */
import { Platform } from 'react-native';
import { storage, toB64u, type Session } from '../crypto/core';
import { beginRequest, endRequest } from './loading';
import { useStore } from '../state/useStore';
import type { ChatFoldersConfig } from '../state/chatFolders';

export type { Session } from '../crypto/core';

/**
 * Запасные адреса — только домены за Cloudflare (адреса серверов в клиент не вшиваются). Если Cloudflare раздал запрос
 * на упавший сервер, повтор по другому имени уходит на другую запись пула; пул живых серверов ведёт
 * scripts/dns-failover.mjs (проверка здоровья раз в минуту, мёртвый сервер убирается из DNS).
 */
const NATIVE_API_CANDIDATES = [
  'https://hub.kintoapp.xyz/api',
  'https://kintoapp.xyz/api',
  'https://hub.kintoapp.xyz/api',
];
const DEFAULT_NATIVE_API = NATIVE_API_CANDIDATES[0];
/** Web: сначала тот же origin (/api), затем прямые адреса серверов. */
const WEB_API_CANDIDATES = ['/api', 'https://hub.kintoapp.xyz/api', 'https://kintoapp.xyz/api'];
const API_CANDIDATES = Platform.OS === 'web' ? WEB_API_CANDIDATES : NATIVE_API_CANDIDATES;
const BASE = (process.env.EXPO_PUBLIC_API_URL ?? (Platform.OS === 'web' ? '/api' : DEFAULT_NATIVE_API)).replace(/\/+$/, '');

/**
 * Живой base: если очередной домен ещё не настроен (DNS/сертификат),
 * автоматически пробуем следующий (запасной домен).
 * Это не даёт нативному клиенту застрять на чёрном экране.
 */
export let apiBase = BASE;

/**
 * URL отдельного админ-SPA (admin/). Живёт на том же origin, что и Hub/web:
 * nginx проксирует /admin в Hub, который отдаёт HTML только администратору.
 * На web - текущий origin (в т.ч. localhost при разработке), на native - origin
 * API (apiBase без /api).
 */
export function adminWebUrl(): string {
  if (typeof location !== 'undefined' && location.origin) return `${location.origin}/admin`;
  return `${apiBase.replace(/\/api$/, '')}/admin`;
}
const usingCustomBase = Boolean(process.env.EXPO_PUBLIC_API_URL);
let candidateIndex = Math.max(0, API_CANDIDATES.indexOf(BASE));
/** Когда переключились на запасной домен: через минуту снова пробуем основной. */
let failoverAt = 0;
function primaryIfDue(): void {
  if (usingCustomBase || candidateIndex === 0) return;
  if (Date.now() - failoverAt < 60_000) return;
  candidateIndex = 0;
  apiBase = API_CANDIDATES[0]!;
}

function nextApiBase(): string | null {
  if (usingCustomBase) return null;
  if (candidateIndex + 1 >= API_CANDIDATES.length) return null;
  candidateIndex += 1;
  failoverAt = Date.now();
  return API_CANDIDATES[candidateIndex];
}

/** Ошибки прокси/шлюза перед Hub: сервер перезапускается или не ответил вовремя. */
const GATEWAY_ERRORS = new Set([500, 502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 530]);

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

let session: Session | null = null;

/* ---- сессия в куки (web): переживает перезагрузку страницы ---- */
const SESSION_COOKIE = 'sg_session';
const SESSION_COOKIE_MAX_AGE = 30 * 24 * 3600;

function readSessionCookie(): Session | null {
  if (typeof document === 'undefined') return null;
  const parts = document.cookie ? document.cookie.split(';') : [];
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== SESSION_COOKIE) continue;
    try {
      return JSON.parse(decodeURIComponent(part.slice(eq + 1))) as Session;
    } catch {
      return null;
    }
  }
  return null;
}

function writeSessionCookie(value: Session | null): void {
  if (typeof document === 'undefined') return;
  if (!value) {
    document.cookie = `${SESSION_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`;
    return;
  }
  const secure = typeof location !== 'undefined' && location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${SESSION_COOKIE}=${encodeURIComponent(JSON.stringify(value))}; Path=/; Max-Age=${SESSION_COOKIE_MAX_AGE}; SameSite=Lax${secure}`;
}

export async function initSession(): Promise<Session | null> {
  const stored = await storage.loadSession();
  if (stored) {
    writeSessionCookie(stored);
    session = stored;
    return session;
  }
  const fromCookie = readSessionCookie();
  if (fromCookie?.accessToken) {
    session = fromCookie;
    await storage.saveSession(fromCookie).catch(() => undefined);
    return session;
  }
  session = null;
  return session;
}

export function getSession(): Session | null {
  return session;
}

/**
 * Токен, переданный извне (WebView админки во фрагменте URL): только память.
 * Хранилище и cookie не трогаем - админка не должна перезаписывать сессию
 * основного приложения. Refresh подхватится из хранилища, если он там есть
 * (ensureAccessToken сравнивает refreshToken с сохранённым).
 */
export function adoptAccessToken(token: string): void {
  session = {
    userId: '',
    username: '',
    deviceId: 'admin-webview',
    accessToken: token,
    refreshToken: '',
    // Не 0: иначе ensureAccessToken() перед каждым запросом пытался бы
    // refresh с пустым refreshToken. Точный срок неизвестен - 10 минут
    // с запасом до 15-минутного access-token Hub.
    accessExp: Date.now() + 10 * 60_000,
  };
}

export async function setSession(s: Session | null): Promise<void> {
  session = s;
  writeSessionCookie(s);
  if (s) await storage.saveSession(s);
  else await storage.clearSession();
}

/**
 * Обновление access-token. Один общий запрос на всех: параллельные 401 не
 * должны запускать несколько refresh (сервер ротирует refreshToken).
 */
let refreshPromise: Promise<boolean> | null = null;

export async function ensureAccessToken(force = false): Promise<string | null> {
  const current = session;
  if (!current) return null;
  // accessExp в клиенте хранится в миллисекундах; поддержим и секунды из старых сессий.
  const rawExp = Number(current.accessExp || 0);
  const expMs = rawExp > 1e12 ? rawExp : rawExp * 1000;
  if (!force && expMs && expMs > Date.now() + 60_000) return current.accessToken;
  if (refreshPromise) {
    await refreshPromise;
    return session?.accessToken ?? null;
  }

  const task = (async () => {
    // Другая вкладка/окно могло уже обновить токены — берём свежую сессию из хранилища.
    let base = current;
    try {
      const stored = await storage.loadSession();
      if (stored && stored.refreshToken !== current.refreshToken && Number(stored.accessExp || 0) > Number(current.accessExp || 0)) {
        base = stored;
        session = stored;
        if (!force && Number(stored.accessExp) > Date.now() + 60_000) return true;
      }
    } catch {
      /* хранилище недоступно — используем память */
    }
    // Сетевые сбои и 5xx не считаются отказом: повторяем с паузой, сессию не трогаем.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const res = await fetch(`${apiBase}/v1/auth/refresh`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ refreshToken: base.refreshToken }),
        });
        if (res.status >= 500 || res.status === 429) throw new Error(`refresh ${res.status}`);
        if (!res.ok) return false;
        const data = (await res.json()) as { accessToken?: string; refreshToken?: string; expiresIn?: number; meshRelayKey?: string };
        if (!data?.accessToken) return false;
        const next: Session = {
          ...base,
          accessToken: data.accessToken,
          refreshToken: data.refreshToken || base.refreshToken,
          accessExp: Date.now() + Number(data.expiresIn || 900) * 1000,
          meshRelayKey: data.meshRelayKey || base.meshRelayKey,
        };
        await setSession(next);
        return true;
      } catch {
        const alt = nextApiBase();
        if (alt) apiBase = alt;
        await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
      }
    }
    return false;
  })();

  refreshPromise = task;
  try {
    await task;
  } finally {
    refreshPromise = null;
  }
  return session?.accessToken ?? null;
}

/**
 * Узлы отдают фрагменты по абсолютным http://IP:909x. На HTTPS-странице
 * браузер блокирует такие запросы (mixed content), поэтому проксируем их
 * через same-origin nginx. IP узла кодируем в пути (/node/185-231-244-213-9090/...):
 * узлы есть на каждом сервере кластера, и прокси должен знать, на каком именно
 * сервере лежит фрагмент.
 */
export function nodeUrl(url: string): string {
  if (typeof location === 'undefined' || location.protocol !== 'https:') return url;
  const match = /^http:\/\/([^/]+):(\d+)(\/.*)?$/i.exec(url);
  if (!match) return url;
  const [, host, port, path] = match;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    return `${location.origin}/node/${host.replace(/\./g, '-')}-${port}${path || '/'}`;
  }
  // Хостнейм: прежний формат (прокси по порту на этом же сервере).
  return `${location.origin}/node/${port}${path || '/'}`;
}

/**
 * Запасной адрес WebSocket в обход Cloudflare (если сеть пользователя сбрасывает соединения до него):
 * тот же Hub напрямую по HTTPS с валидным сертификатом. Только для web-клиента на домене проекта.
 */
const WS_ALT_HOSTS = ['hub.kintoapp.xyz', 'kintoapp.xyz'];
let wsAltIndex = 0;
/** Запасной адрес WebSocket: другое имя из пула Cloudflare (попадает на другой сервер). */
export function wsFallbackUrl(token: string): string | null {
  const host = WS_ALT_HOSTS[wsAltIndex % WS_ALT_HOSTS.length]!;
  wsAltIndex += 1;
  return `wss://${host}/ws?token=${encodeURIComponent(token)}`;
}

export function wsUrl(token: string): string {
  const q = `token=${encodeURIComponent(token)}`;
  const base = apiBase;
  if (base.startsWith('/')) {
    if (typeof location === 'undefined') return `ws:///ws?${q}`;
    return `${location.protocol.startsWith('https') ? 'wss' : 'ws'}://${location.host}/ws?${q}`;
  }
  const proto = base.startsWith('https') ? 'wss' : 'ws';
  const host = base.replace(/^https?:\/\//, '').replace(/\/api$/, '');
  return `${proto}://${host}/ws?${q}`;
}

export type TopicMember = { userId: string; username: string; displayName: string };
export type ChatTopic = {
  id: string;
  kind: 'text' | 'voice';
  title: string;
  position: number;
  /** Автоматический голосовой топик группового звонка. */
  auto: boolean;
  callId: string | null;
  members: TopicMember[];
};
export type GeoMeasurement = {
  /** id услышанного узла */
  node: number;
  /** 0 — ESP-NOW, 1 — LoRa */
  iface: 0 | 1;
  rssi: number;
  lat: number;
  lon: number;
  /** точность GPS, м */
  acc: number;
  /** время измерения (мс), по часам телефона */
  t: number;
  /** качество/доверие 0..1 */
  q: number;
  /** id модуля-измерителя */
  own?: number;
};
export interface ApiKeyItem {
  id: string; name: string; prefix: string; scopes: string[]; chatIds: string[] | null;
  allowedIps: string[] | null; allowedOrigins: string[] | null; ratePerMin: number; enabled: boolean;
  expiresAt: string | null; createdAt: string; lastUsedAt: string | null; useCount: number;
}

export type GeoNode = {
  nodeId: number;
  name: string;
  type: string;
  stationary: boolean;
  /** gateway — шлюз, module — модуль сети. Старые ответы поля не содержат. */
  kind?: 'gateway' | 'module';
  profile?: 'public' | 'personal' | null;
  mine: boolean;
  lastHeartbeatAt: string;
  lastMeasuredAt: string;
  source: string;
  lat: number;
  lon: number;
  accuracyM: number;
  confidence: number;
  measurements: number;
  /** Место указал владелец модуля, это не оценка по сигналу. */
  placed?: boolean;
  observers: number;
  /** Зоны слышимости по уровням сигнала (3 зелёный … 0 коричневый), для каждого радио. */
  coverage: Record<'espnow' | 'lora', Array<{ level: 0 | 1 | 2 | 3; polygon: Array<[number, number]>; samples: number }>>;
  /** Радиус покрытия по радио, м (90-й перцентиль удаления замеров от узла); null — данных мало. */
  coverageRadiusM?: Record<'espnow' | 'lora', number | null>;
  battery: number | null;
  externalPower: boolean;
  hasLora: boolean;
  hasEspnow: boolean;
  /** Реальные возможности радио из NODE_PRESENCE: биты LoRa/SX1262/SX127x/BLE/Wi-Fi mesh. */
  radioCaps?: number | null;
  /** Состояние LoRa: 0 нет, 1 работает, 2 ошибка инициализации. */
  loraState?: number | null;
  /** Шлюз, через который узел слышен, и число хопов до него (presence). */
  gatewayId?: number;
  hops?: number;
  /** Штатный узел покрытия Kinto. */
  official: boolean;
  /** Продажа модуля за KOIN: цена в милии KOIN (>0 — выставлен на продажу). Hub может
   *  отдавать поле как salePriceMilli, sale_price_milli или priceMilli. */
  salePriceMilli?: number | null;
  sale_price_milli?: number | null;
  priceMilli?: number | null;
  /** Hub geo-карта: модуль выставлен на продажу (salePriceMilli > 0). */
  saleEnabled?: boolean;
  /** Продавец модуля (username), когда он выставлен на продажу. */
  sellerUsername?: string | null;
  /** MAC модуля на карте (нужен для покупки из карточки узла). */
  moduleMac?: string | null;
  mac?: string | null;
};
export type GeoMapResponse = { ok: true; consent: boolean; nodes: GeoNode[]; window?: { maxPerNode: number; maxObservers: number; ttlDays: number } };

/* ---- Koin-кошелёк: типы и формат денег (милии KOIN; 1 KOIN = 1000 милии) ---- */
export interface KoinMe {
  ok?: true;
  balanceMilli: number;
  /** Баланс в KOIN (десятичное число) — Hub getKoinMe отдаёт рядом с balanceMilli. */
  balance?: number;
  /** Лимит трафик-кредита в милии KOIN (Hub getKoinMe, creditLimitMilli): баланс может уходить ниже нуля только на трафик, до −creditLimitMilli. */
  creditLimitMilli?: number;
  /**
   * Цена 1 МБ трафика через чужой модуль, милии KOIN. Hub пока НЕ кладёт это
   * поле в GET /v1/koin/me (цена есть только в админском конфиге) — читаем
   * опционально и честно скрываем число, если его нет. См. koinPerMbPriceMilli.
   */
  pricePerMbMilli?: number;
  /** Деньги, замороженные в активных эскроу покупателя (Hub getKoinMe). */
  pendingEscrowMilli?: number;
  pendingMilli?: number;
  escrowMilli?: number;
  username?: string;
  /** Id seeded wallet mini-app и username бота-кошелька (для кнопки из настроек). */
  walletMiniAppId?: string | null;
  walletBotUsername?: string | null;
}
export interface KoinLedgerEntry {
  /** Id записи ledger: Hub отдаёт числом (id bigint → number), для beforeId-пагинации приводится к строке. */
  id: string | number;
  kind: string;
  /** Знаковая сумма в милии KOIN (+ приход, − расход); Hub отдаёт как deltaMilli. */
  deltaMilli?: number;
  amountMilli?: number;
  balanceAfterMilli?: number | null;
  balanceAfter?: number | null;
  refType?: string | null;
  refId?: string | null;
  counterpartyUsername?: string | null;
  username?: string | null;
  note?: string | null;
  createdAt?: string;
  date?: string;
}
export type KoinEscrowStatus = 'held' | 'handed_over' | 'appealed' | 'released' | 'refunded' | (string & {});
export interface KoinEscrow {
  id: string;
  status: KoinEscrowStatus;
  amountMilli: number;
  priceMilli?: number;
  moduleMac?: string | null;
  mac?: string | null;
  /** Последние 6 hex MAC модуля (Hub escrowView.mod6). */
  mod6?: string | null;
  moduleName?: string | null;
  name?: string | null;
  buyerId?: string | null;
  sellerId?: string | null;
  buyerUsername?: string | null;
  sellerUsername?: string | null;
  counterpartyUsername?: string | null;
  role?: 'buyer' | 'seller' | string;
  chatId?: string | null;
  dealChatId?: string | null;
  appealReason?: string | null;
  createdAt?: string;
  /** Когда продавец подтвердил передачу (Hub escrowView.handoverAt). */
  handoverAt?: string | null;
  /** Когда средства уйдут продавцу (Hub escrowView.releaseAt; handed_over + 48 ч). */
  releaseAt?: string | null;
}
export interface KoinMarketModule {
  /** Hub (listModulesForSale): moduleMac + mod6 + customName + salePriceMilli + seller{...}. */
  moduleMac: string;
  mac?: string;
  mod6?: string;
  name?: string | null;
  customName?: string | null;
  seller?: { id: string; username: string; displayName?: string | null } | null;
  sellerUsername?: string | null;
  priceMilli?: number;
  salePriceMilli: number;
  /** Расстояние до модуля в км (Hub считает, только если клиент передал nearLat/nearLng). */
  distanceKm?: number | null;
  mapLat?: number | null;
  mapLon?: number | null;
}
/** Свой модуль с состоянием продажи (нормализованная форма listModules для экрана кошелька). */
export interface KoinMyModuleSale {
  moduleMac: string;
  /** MAC в формате aa:bb:cc:dd:ee:ff, если из hardwareId получилось выделить 12 hex; иначе сырой id. */
  mod6?: string;
  customName?: string | null;
  name?: string | null;
  /** Цена продажи в милии KOIN; null — не выставлен. */
  salePriceMilli?: number | null;
  saleEnabled?: boolean;
}
/** Сырой ответ покупки модуля: сделка (эскроу) + чат с продавцом, имена полей — как отдаст Hub. */
export interface KoinBuyResult {
  ok?: boolean;
  duplicate?: boolean;
  escrowId?: string;
  escrow?: KoinEscrow;
  chatId?: string | null;
  dealChatId?: string | null;
  sellerUsername?: string | null;
}

/* ---- админка экономики и kMesh-флота (только для роли admin) ---- */

/** Экономический конфиг Hub (PATCH /v1/admin/koin/config). Суммы в милии KOIN. */
export interface AdminKoinConfigView {
  pricePerMbMilli: number;
  /** Комиссия Kinto, базисные пункты: 200 = 2%. */
  serviceFeePercent: number;
  welcomeBonusMilli: number;
  installBonusMilli: number;
  uptimeMonthlyMilli: number;
  creditLimitMilli: number;
  moduleCreationRewardMilli: number;
  gatewayCreationRewardMilli: number;
  phoneRelayRewardPerMbMilli: number;
}

export interface AdminKoinLedgerEntry {
  id: number;
  deltaMilli: number;
  balanceAfter: number;
  kind: string;
  note: string | null;
  refType: string | null;
  refId: string | null;
  createdAt: string;
}

export interface AdminKoinEscrow extends KoinEscrow {
  buyer?: { id: string; username: string };
  seller?: { id: string; username: string };
}

export interface AdminKoinCheck {
  id: string;
  amountMilli: number;
  activations: number;
  acceptedCount: number;
  remaining: number;
  status: string;
  chatId: string | null;
  text: string | null;
  createdAt: string;
  expiresAt: string;
}

/** Строка kMesh-флота: реестр владения + радио-телеметрия. */
export interface AdminFleetModule {
  moduleMac: string;
  mod6: string;
  customName: string;
  ownerId: string;
  ownerUsername: string;
  ownerStatus: string;
  moduleId: string | null;
  publicId: string;
  status: 'online' | 'offline' | 'blocked';
  bucket: string;
  blocked: boolean;
  blockReason: string | null;
  lastSeenAt: string | null;
  online: boolean;
  batteryPct: number | null;
  firmwareVersion: string;
  firmwareBuild: number | null;
  chip: string;
  role: string;
  gatewayId: number | null;
  hopsToGw: number | null;
  rssi: number | null;
  otaState: number;
}

/** Строка каталога аккаунтов (GET /v1/admin/users/directory). */
export interface AdminUserDirectoryRow {
  id: string;
  username: string;
  displayName: string;
  email: string;
  status: string;
  suspendedReason: string | null;
  role: string;
  plan: string;
  isBot: boolean;
  createdAt: string;
  lastSeenAt: string;
  quotaBytes: number;
  usedBytes: number;
  balanceMilli: number;
  escrowHeldMilli: number;
  checkHeldMilli: number;
  modulesCount: number;
  devicesCount: number;
  warningsCount: number;
  chatsCount: number;
}

/** Полная карточка аккаунта (GET /v1/admin/users/:id/account). */
export interface AdminUserAccount {
  ok: true;
  user: {
    id: string;
    username: string;
    displayName: string;
    email: string;
    status: string;
    suspendedReason: string | null;
    role: string;
    plan: string;
    isBot: boolean;
    emailVerified: boolean;
    hasAvatar: boolean;
    quotaBytes: number;
    usedBytes: number;
    createdAt: string;
    updatedAt: string;
    lastSeenAt: string;
    usernameChangedAt: string;
    nextUsernameChangeAt: string;
    usernameChangeAvailable: boolean;
    cooldownDays: number;
  };
  devices: Array<{ id: string; name: string; platform: string; createdAt: string; lastSeenAt: string; revokedAt: string | null }>;
  sessions: Array<{
    id: string;
    deviceId: string;
    deviceName: string;
    platform: string;
    userAgent: string;
    ip: string;
    createdAt: string;
    expiresAt: string;
    revokedAt: string | null;
    active: boolean;
  }>;
  chatsOwned: Array<{ id: string; type: string; title: string; members: number; createdAt: string; updatedAt: string }>;
  modules: Array<{
    moduleMac: string;
    mod6: string;
    customName: string;
    claimedAt: string;
    moduleId: string | null;
    status: string | null;
    firmware: string | null;
    lastSeenAt: string | null;
    blocked: boolean;
    blockedReason: string | null;
    salePriceMilli: number | null;
  }>;
  warnings: Array<{ id: string; note: string; createdAt: string; adminUsername: string | null }>;
  support: { chatId: string; status: string; closedAt: string | null } | null;
  counters: { messages: number; chats: number; reportsAgainst: number; activeSessions: number };
}

/** Детали модуля kMesh для админ-карточки (GET /v1/admin/kmesh/modules/:id). */
export interface AdminKmeshModuleDetail {
  ok: true;
  module: {
    id: string;
    hardwareId: string | null;
    boardUuid: string;
    publicId: string;
    owner: { id: string; username: string | null; status: string | null };
    status: string;
    moduleType: string;
    kind: string;
    isPublic: boolean;
    role: string;
    transport: string;
    blocked: boolean;
    blockReason: string | null;
    hardwareBanned: boolean;
    firmware: string | null;
    battery: number | null;
    gateway: boolean | null;
    neighbors: number | null;
    lastSeenAt: string | null;
    lastIp: string | null;
    createdAt: string;
    updatedAt: string;
    firmwareUpdatedAt: string | null;
  };
  ownership: { moduleMac: string; mod6: string; customName: string; claimedAt: string; salePriceMilli: number | null } | null;
  telemetry: {
    chip: string;
    role: string;
    firmwareBuild: number | null;
    firmwareVersion: string;
    otaState: number;
    batteryPct: number;
    gatewayId: number | null;
    hopsToGw: number;
    rssi: number;
    firstSeenAt: string;
    lastSeenAt: string;
  } | null;
  presence: { gatewayId: number; lastSeenAt: string; expiresAt: string | null } | null;
  otaJobs: Array<{
    id: string;
    status: string;
    progress: number;
    error: string | null;
    version: string | null;
    createdAt: string;
    updatedAt: string;
    completedAt: string | null;
  }>;
  activeRollout: {
    id: string;
    targetBuild: number;
    chips: string[] | null;
    gateways: number[] | null;
    ifcMask: number;
    createdAt: string;
    applies: boolean;
  } | null;
  inbox: Record<string, number>;
  audit: Array<{ action: string; meta: unknown; createdAt: string }>;
}

/** Один отчёт о BLE-трафике через модуль за день (POST /v1/koin/traffic). */
export interface KoinTrafficReport {
  moduleMac: string;
  bytesUp: number;
  bytesDown: number;
  /** UTC-день потока в формате YYYY-MM-DD. */
  day: string;
}

/**
 * Один отчёт роли 'phone-gateway': сколько байтов телефон переслал между kMesh
 * и Hub за день (POST /v1/koin/phone-relay). Владелец телефона получает награду
 * по ставке Hub; с пользователя модуля ничего не списывается.
 */
export interface KoinPhoneRelayReport {
  /** UTC-день потока в формате YYYY-MM-DD. */
  day: string;
  bytesUp: number;
  bytesDown: number;
}

/** Участник, активировавший Koin-чек (header.accepted[]). */
export interface KoinCheckAcceptInfo {
  userId: string;
  username: string;
  /** Сколько получил этот участник (сумма одной активации на момент принятия). */
  amountMilli: number;
  /** ISO-время активации. */
  at: string;
}

/** Состояние Koin-чека из header сообщения kind='koin_check' (и из ответов API). */
export interface KoinCheckInfo {
  checkId: string;
  /** Сумма ОДНОЙ активации в милии KOIN. */
  amountMilli: number;
  /** Всего активаций (N). */
  activations: number;
  accepted: KoinCheckAcceptInfo[];
  /** Сколько активаций уже принято (может быть больше accepted.length, если аккаунт удалён). */
  acceptedCount?: number;
  text?: string;
  creatorId?: string;
  status?: 'active' | 'burned' | 'expired' | (string & {});
  expiresAt?: string;
}

/**
 * Koin-чек из header (или топ-левел check конверта). Hub хранит header чека
 * открытым (в E2E-чатах чеки не создаются), битые варианты отбрасываем.
 */
export function parseKoinCheckHeader(header: unknown, topLevel?: unknown): KoinCheckInfo | undefined {
  const h = header && typeof header === 'object' && !Array.isArray(header) ? (header as Record<string, unknown>) : {};
  const top = topLevel && typeof topLevel === 'object' && !Array.isArray(topLevel) ? topLevel : null;
  const nestedRaw = h.check && typeof h.check === 'object' && !Array.isArray(h.check) ? (h.check as Record<string, unknown>) : null;
  const nested = nestedRaw && typeof nestedRaw.checkId === 'string' ? nestedRaw : null;
  // Совместимость: ранние чеки Hub писал полями прямо в header (checkId, amountMilli…).
  const legacy = typeof h.checkId === 'string' ? h : null;
  const src = top ?? nested ?? legacy;
  if (!src || typeof src !== 'object' || Array.isArray(src)) return undefined;
  const raw = src as Record<string, unknown>;
  const checkId = typeof raw.checkId === 'string' ? raw.checkId : '';
  const amountMilli = Number(raw.amountMilli);
  const activations = Number(raw.activations);
  if (!checkId || !Number.isFinite(amountMilli) || amountMilli <= 0) return undefined;
  if (!Number.isInteger(activations) || activations < 1) return undefined;
  const accepted: KoinCheckAcceptInfo[] = Array.isArray(raw.accepted)
    ? (raw.accepted as unknown[]).flatMap((a) => {
        if (!a || typeof a !== 'object') return [];
        const r = a as Record<string, unknown>;
        if (typeof r.userId !== 'string' || !r.userId) return [];
        const amt = Number(r.amountMilli);
        return [{
          userId: r.userId,
          username: typeof r.username === 'string' ? r.username : '',
          amountMilli: Number.isFinite(amt) ? amt : amountMilli,
          at: typeof r.at === 'string' ? r.at : '',
        }];
      })
    : [];
  const acceptedCount = Number(raw.acceptedCount);
  return {
    checkId,
    amountMilli,
    activations,
    accepted,
    ...(Number.isFinite(acceptedCount) ? { acceptedCount } : {}),
    ...(typeof raw.text === 'string' && raw.text ? { text: raw.text } : {}),
    ...(typeof raw.creatorId === 'string' ? { creatorId: raw.creatorId } : {}),
    ...(typeof raw.status === 'string' ? { status: raw.status } : {}),
    ...(typeof raw.expiresAt === 'string' ? { expiresAt: raw.expiresAt } : {}),
  };
}

/** Идемпотентный clientId для денежных операций Hub (transfer/buyModule). */
function koinClientId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Koin по kMesh: ответ туннеля ограничен 24 КБ (services/hub/src/meshApi.ts, MAX_RESPONSE_BYTES),
 * поэтому страницы истории и рынка в офлайне меньше обычных. Денежные операции по kMesh не шлём:
 * туннель не заменяет TLS-доверие интернет-канала и не защищает от повторов, а цена ошибки другая.
 */
export const KOIN_MESH_HISTORY_LIMIT = 10;
export const KOIN_MESH_MARKET_LIMIT = 10;

/** Идёт ли Koin-запрос по kMesh прямо сейчас: нет интернета, но есть модуль/шлюз. */
function koinOverMesh(): boolean {
  const s = useStore.getState();
  return !s.transportOnline && (Boolean(s.transportModule) || s.transportGateway);
}

/** MAC модуля из строки вида «esp32-aabbccddeeff»/«aa:bb:…» → {mac колонками, mod6}; null — 12 hex не выделилось. */
export function koinMacParts(raw: string | null | undefined): { mac: string; mod6: string } | null {
  const hex = String(raw ?? '').replace(/^esp32-/i, '').replace(/[^0-9a-f]/gi, '').toLowerCase();
  if (!/^[0-9a-f]{12}$/.test(hex)) return null;
  return {
    mac: hex.replace(/(..)(..)(..)(..)(..)(..)/, '$1:$2:$3:$4:$5:$6'),
    mod6: hex.slice(-6).toUpperCase(),
  };
}

/**
 * Цена 1 МБ трафика из ответа /v1/koin/me (милии KOIN) или null.
 * Hub пока не отдаёт её клиенту: null означает «число не показываем».
 */
export function koinPerMbPriceMilli(me: KoinMe | null | undefined): number | null {
  const value = Number(me?.pricePerMbMilli);
  return me?.pricePerMbMilli != null && Number.isFinite(value) && value >= 0 ? value : null;
}

/** Формат милии KOIN для UI: «1 234,5 KOIN». */
export function formatKoin(milli: number | null | undefined): string {
  if (milli == null || !Number.isFinite(milli)) return '0 KOIN';
  const sign = milli < 0 ? '−' : '';
  const abs = Math.abs(Math.round(milli));
  const whole = Math.floor(abs / 1000);
  const frac = abs % 1000;
  const wholeStr = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const fracStr = frac ? `,${String(frac).padStart(3, '0').replace(/0+$/, '')}` : '';
  return `${sign}${wholeStr}${fracStr} KOIN`;
}

/** Парсинг суммы KOIN из ввода («12», «12.5», «12,50») в милии; null — невалидно. */
export function parseKoinToMilli(text: string): number | null {
  const t = text.trim().replace(/\s/g, '').replace(',', '.');
  if (!/^\d+(\.\d{1,3})?$/.test(t)) return null;
  const [whole, frac = ''] = t.split('.');
  const milli = Number(whole) * 1000 + Number((frac + '000').slice(0, 3));
  return Number.isSafeInteger(milli) ? milli : null;
}

/** Человеческий перевод кодов ошибок Koin (hub) для тостов. */
export function koinErrorText(err: unknown): string {
  if (err instanceof ApiError) {
    switch (err.code) {
      case 'insufficient_funds': case 'insufficient_balance': case 'not_enough_koin':
        return 'Недостаточно KOIN на балансе.';
      case 'invalid_amount': return 'Некорректная сумма.';
      case 'amount_too_large': return 'Сумма слишком большая.';
      case 'invalid_price': case 'invalid_price_milli': return 'Некорректная цена.';
      case 'price_too_large': return 'Цена слишком большая.';
      case 'invalid_module_mac': return 'Некорректный MAC модуля.';
      case 'user_not_found': case 'recipient_not_found': return 'Пользователь не найден.';
      case 'self_transfer': return 'Нельзя отправить KOIN самому себе.';
      case 'system_bot_recipient': return 'Системному боту переводить нельзя.';
      case 'module_not_for_sale': case 'not_for_sale': case 'already_sold':
        return 'Модуль уже не выставлен на продажу.';
      case 'own_module': return 'Это ваш модуль.';
      case 'module_not_found': case 'not_found': return 'Модуль не найден.';
      case 'not_module_owner': return 'Модуль принадлежит другому пользователю.';
      case 'module_sale_in_progress': return 'Модуль уже участвует в сделке.';
      case 'module_owner_changed': return 'Владелец модуля изменился.';
      case 'escrow_not_found': return 'Сделка не найдена.';
      case 'invalid_escrow_id': return 'Некорректный id сделки.';
      case 'escrow_not_held': return 'Сделка уже не в эскроу.';
      case 'escrow_not_appealable': return 'Спор по этой сделке уже недоступен.';
      case 'invalid_status': return 'Действие недоступно для текущего статуса сделки.';
      case 'not_buyer': return 'Открыть спор может только покупатель.';
      case 'not_seller': return 'Подтвердить передачу может только продавец.';
      case 'unknown_method': return 'Кошелёк временно недоступен на сервере.';
      case 'permission_denied': return 'Нет доступа: разрешите приложению права кошелька.';
      case 'wallet_app_only': case 'father_app_only': return 'Доступ только из приложения «Koin-кошелёк».';
      case 'offline': case 'timeout': return 'Нет связи с сервером. Попробуйте позже.';
      case 'response_too_large': return 'Ответ слишком большой для kMesh. Откройте кошелёк при интернет-соединении.';
      /* ---- Koin-чеки ---- */
      case 'chat_id_required': return 'Откройте чат, чтобы отправить чек.';
      case 'invalid_activations': return 'Активаций должно быть от 1 до 10.';
      case 'check_e2e_unsupported': return 'Чеки не поддерживаются в E2E-чатах.';
      case 'check_not_in_saved': return 'В «Избранном» чек отправить нельзя.';
      case 'invalid_check_id': return 'Некорректный чек.';
      case 'check_not_active': return 'Чек уже не активен.';
      case 'check_expired': return 'Срок чека истёк.';
      case 'check_chat_gone': return 'Чат чека больше недоступен.';
      case 'already_accepted': return 'Вы уже активировали этот чек.';
      case 'own_check': return 'Свой чек активировать нельзя.';
      case 'check_active': return 'Чек ещё активен: дождитесь активации или возврата.';
      case 'check_immutable': return 'Чек нельзя редактировать.';
      case 'not_a_member': return 'Вы не участник чата.';
      default: return err.message || 'Что-то пошло не так.';
    }
  }
  return err instanceof Error && err.message ? err.message : 'Что-то пошло не так. Попробуйте ещё раз.';
}
export type TopicsState = { ok: true; enabled: boolean; canManage?: boolean; topics: ChatTopic[] };

async function req<T>(path: string, init: RequestInit = {}): Promise<T> {
  const isAuthCall = path.startsWith('/v1/auth/');
  // Проактивно обновляем токен за минуту до истечения.
  if (!isAuthCall) await ensureAccessToken();

  // Нет интернета, но модуль подключён: не ждём HTTP-таймауты, сразу mesh.
  if (!isAuthCall && !useStore.getState().transportOnline && useStore.getState().transportModule) {
    const meshHttp = await import('../modules/meshHttp').catch(() => null);
    if (meshHttp?.meshHttpAvailable()) {
      const tunneled = await meshHttp.meshHttpFetch(path, init).catch(() => null);
      if (tunneled) {
        meshHttp.throwIfMeshError(tunneled);
        return tunneled.body as T;
      }
    }
  }

  const run = async (): Promise<Response> => {
    const headers = new Headers(init.headers ?? {});
    if (session?.accessToken) headers.set('authorization', `Bearer ${session.accessToken}`);
    if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
    beginRequest();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 9_000) : null;
    try {
      return await fetch(`${apiBase}${path}`, {
        ...init,
        headers,
        ...(controller && !init.signal ? { signal: controller.signal } : null),
      });
    } finally {
      if (timer) clearTimeout(timer);
      endRequest();
    }
  };

  primaryIfDue();
  let res = await (async (): Promise<Response> => {
    try {
      // Браузер знает, что сети нет — не ждём таймаут, сразу пробуем mesh.
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new Error('offline');
      }
      return await run();
    } catch (networkError) {
      // Домен может быть ещё не настроен — перебираем кандидатов по очереди,
      // чтобы нативный клиент не оставался на чёрном экране.
      let next = nextApiBase();
      while (next) {
        apiBase = next;
        try {
          return await run();
        } catch {
          next = nextApiBase();
        }
      }
      if (!isAuthCall) {
        // Интернета нет — пробуем тот же запрос через mesh-шлюз.
        const meshHttp = await import('../modules/meshHttp').catch(() => null);
        if (meshHttp) {
          const tunneled = await meshHttp.meshHttpFetch(path, init).catch(() => null);
          if (tunneled) {
            meshHttp.throwIfMeshError(tunneled);
            return {
              status: tunneled.status,
              text: async () => JSON.stringify(tunneled.body),
            } as unknown as Response;
          }
        }
      }
      throw networkError;
    }
  })();
  // 401 — токен всё же истёк: один раз обновляем и повторяем запрос.
  if (res.status === 401 && !isAuthCall && session?.refreshToken) {
    const token = await ensureAccessToken(true);
    if (token) res = await run();
  }

  // Cloudflare не достучался до сервера (521/522/523/530 и т.п.): пробуем запасной домен. Для записи
  // (POST и др.) — только когда запрос заведомо не дошёл до Hub.
  const reqMethod = String((init as { method?: string } | undefined)?.method ?? 'GET').toUpperCase();
  const unreachable = reqMethod === 'GET' ? [500, 502, 503, 504, 521, 522, 523, 524, 525, 526, 530] : [521, 522, 523, 530];
  if (unreachable.includes(res.status)) {
    const next = nextApiBase();
    if (next) {
      apiBase = next;
      try {
        res = await run();
      } catch {
        /* остаёмся с прежним ответом */
      }
    }
  }

  // Шлюз (Cloudflare/nginx) ответил ошибкой вместо Hub (перезапуск, таймаут):
  // для безопасных к повтору запросов повторяем до двух раз с паузой.
  const method = String((init as { method?: string } | undefined)?.method ?? 'GET').toUpperCase();
  for (let attempt = 0; attempt < 2 && GATEWAY_ERRORS.has(res.status) && method !== 'POST'; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
    res = await run();
  }

  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // HTML-страница ошибки прокси не показываем пользователю как есть.
    const html = /^\s*</.test(text);
    data = {
      error: 'invalid_response',
      message: html || GATEWAY_ERRORS.has(res.status)
        ? `Сервер временно недоступен (код ${res.status}). Повторите через минуту.`
        : text.slice(0, 200),
    };
  }

  if (!res.ok) {
    // Аккаунт заблокирован администрацией: оболочка покажет экран блокировки.
    if (res.status === 403 && data?.error === 'account_suspended') {
      void import('../state/useStore').then(({ useStore }) => useStore.setState({ accountSuspended: true } as never));
    }
    throw new ApiError(res.status, data?.error ?? 'error', data?.message ?? res.statusText, data?.details);
  }
  return data as T;
}

/**
 * Скачать экспорт своих данных (GET /v1/me/export): сырой JSON-текст документа и имя файла
 * из Content-Disposition. Отдельный fetch, а не req(): ответ большой (весь ящик), лимит
 * req() в 9 секунд не подходит — здесь 120 секунд. При 413 ApiError.details — тело ответа
 * целиком ({ error: 'export_too_large', count }).
 */
export async function downloadMyExport(): Promise<{ text: string; filename: string }> {
  await ensureAccessToken();
  const attempt = async (): Promise<Response> => {
    const headers = new Headers({ accept: 'application/json' });
    if (session?.accessToken) headers.set('authorization', `Bearer ${session.accessToken}`);
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 120_000) : null;
    beginRequest();
    try {
      return await fetch(`${apiBase}/v1/me/export`, {
        headers,
        ...(controller ? { signal: controller.signal } : null),
      });
    } finally {
      if (timer) clearTimeout(timer);
      endRequest();
    }
  };

  let res: Response;
  try {
    res = await attempt();
  } catch (networkError) {
    // Домен ещё не настроен — пробуем запасной адрес, как в req().
    const next = nextApiBase();
    if (!next) throw networkError;
    apiBase = next;
    res = await attempt();
  }
  // 401 — токен всё же истёк: обновляем и повторяем один раз, как в req().
  if (res.status === 401 && session?.refreshToken) {
    const token = await ensureAccessToken(true);
    if (token) res = await attempt();
  }

  const disposition = res.headers?.get?.('content-disposition') ?? '';
  const rawName = /filename\*=(?:UTF-8'')"?([^";]+)"?|filename="([^"]+)"/i.exec(disposition);
  const clean = (rawName?.[1] ?? rawName?.[2] ?? '').replace(/[^a-zA-Z0-9._-]/g, '_');
  const filename = clean || `klinto-export-${new Date().toISOString().slice(0, 10)}.json`;

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let data: { error?: string; message?: string; count?: number } | null = null;
    try {
      data = text ? (JSON.parse(text) as { error?: string; message?: string; count?: number }) : null;
    } catch {
      data = null;
    }
    throw new ApiError(res.status, data?.error ?? 'error', data?.message ?? res.statusText, data);
  }
  return { text: await res.text(), filename };
}

/* ----------------------------------------------------------- типы API ---- */

/** Аватар: зашифрованный объект на узлах + ключ расшифровки (base64url). */
export interface AvatarInfo {
  objectId: string;
  key: string;
  mime: string;
  /** BlurHash: размытый набросок, пока фото не скачано. */
  blur?: string;
}

/** Ссылка в профиле пользователя. */
export interface ProfileLink {
  label: string;
  url: string;
}

/** Видимость времени последней активности. */
export type LastSeenVisibility = 'everyone' | 'shared' | 'nobody';
/** Видимость расширенного био (ссылки, локация, ДР). */
export type BioVisibility = 'everyone' | 'chat';

/** Тип элемента истории поиска. */
export type SearchHistoryType = 'user' | 'chat' | 'group' | 'channel' | 'message';

/** Элемент истории поиска, синхронизируемый через /me. */
export interface SearchHistoryEntry {
  type: SearchHistoryType;
  id: string;
  title: string;
  subtitle?: string;
  username?: string;
  avatar?: AvatarInfo | null;
  at: string;
}

/** Канал или группа, закреплённые в профиле. */
export interface FeaturedChat {
  id: string;
  type: 'group' | 'channel';
  title: string;
  description: string;
  isMember: boolean;
  avatar?: AvatarInfo | null;
}

export interface User {
  id: string;
  email: string;
  username: string;
  displayName: string;
  plan: string;
  role?: string;
  /** Короткий статус профиля (публичный, до 80 символов). */
  status?: string;
  /** Служебный статус аккаунта: active / disabled. */
  accountStatus?: string;
  kdfSalt?: string;
  accountPub?: string;
  emailVerified: boolean;
  createdAt: string;
  quotaBytes: number;
  baseQuotaBytes: number;
  usedBytes: number;
  credits: number;
  invitePrivacy?: string;
  /** Кто может звонить: everyone | chats | nobody. */
  callPrivacy?: 'everyone' | 'chats' | 'nobody';
  notifyGroupCalls?: boolean;
  notifyGroupCallsInApp?: boolean;
  /* ---- расширенный профиль ---- */
  avatar?: AvatarInfo | null;
  /** Фон профиля (зашифрованное изображение на узлах). */
  background?: AvatarInfo | null;
  /** Канал/группа, закреплённые в профиле. */
  featuredChat?: FeaturedChat | null;
  banner?: string;
  links?: ProfileLink[];
  location?: string;
  birthday?: string | null;
  lastSeenVisibility?: LastSeenVisibility;
  bioVisibility?: BioVisibility;
  /* ---- синхронизируемые настройки интерфейса ---- */
  themeName?: string;
  accentName?: string;
  locale?: string;
  mutedChats?: string[];
  /** История поиска (последние 20), синхронизируется между устройствами. */
  searchHistory?: SearchHistoryEntry[];
  /** Папки чатов (стандартные + свои), синхронизируются между устройствами. */
  chatFolders?: ChatFoldersConfig;
  /** Обводка: у пользователя есть ESP32-модуль в статусе online. */
  moduleOnline?: boolean;
  /** Бот: служебный аккаунт без человеческого присутствия (Hub: isBot/is_bot). */
  isBot?: boolean;
  is_bot?: boolean;
  /** Привязанное мини-приложение бота, если есть. */
  miniAppId?: string | null;
  mini_app_id?: string | null;
  usernamePolicy: { value: string; canChangeAt: string; canChange: boolean; cooldownDays: number };
}

/** 'support' — служебный чат поддержки Kinto (один на пользователя, нельзя удалить/покинуть).
 *  'saved' — «Избранное»: личный чат пользователя с самим собой (один на пользователя, серверное шифрование). */
export type ChatKind = 'direct' | 'group' | 'channel' | 'support' | 'saved';

/** Обращение в поддержку в админке. */
export interface SupportTicket {
  chatId: string;
  userId: string;
  username: string;
  displayName: string;
  avatar: AvatarInfo | null;
  status: 'open' | 'closed';
  closedAt: string | null;
  updatedAt: string;
  unread: number;
  lastMessage:
    | (Pick<Envelope, 'id' | 'seq' | 'kind' | 'objectId' | 'nonce' | 'header' | 'envelopeB64' | 'scheme' | 'createdAt'> & {
        fromUser: boolean;
        keyVersion: number | null;
        systemText?: string;
      })
    | null;
}
export type SupportFilter = 'all' | 'open' | 'closed';
export type ChatEncryption = 'server' | 'e2e';

/* --------------------------------------------------- группы и каналы ------ */

export type ChatVisibility = 'public' | 'closed' | 'private';
export type ChatRole = 'owner' | 'admin' | 'moderator' | 'member';

/** Набор прав одной роли. */
export interface ChatPermissionSet {
  manageInfo: boolean;
  manageMembers: boolean;
  manageRoles: boolean;
  manageInvites: boolean;
  manageRequests: boolean;
  manageBans: boolean;
  deleteMessages: boolean;
  pinMessages: boolean;
  publish: boolean;
  /** Смена аватара группы/канала (владелец не ограничивается). */
  setAvatar: boolean;
  /** Смена фона группы/канала. */
  setBackground: boolean;
  /** Топики группы: включение, создание, переименование, удаление. */
  manageTopics: boolean;
}

/** Матрица прав чата по ролям (владелец — всегда всё). */
export interface ChatPermissions {
  admin: ChatPermissionSet;
  moderator: ChatPermissionSet;
}

/** Пригласительная ссылка в чат. */
export interface InviteLink {
  id: string;
  token: string;
  role: ChatRole;
  expiresAt: string | null;
  maxUses: number | null;
  uses: number;
  createdAt: string;
  revokedAt: string | null;
}

/** Предпросмотр ссылки до вступления. */
export interface InvitePreview {
  chatId: string;
  title: string;
  type: string;
  visibility: ChatVisibility;
  description: string;
  membersCount: number;
  requiresApproval: boolean;
  alreadyMember: boolean;
  banned: boolean;
  valid: boolean;
}

/** Заявка на вступление в чат. */
export interface JoinRequest {
  userId: string;
  username: string;
  displayName: string;
  requestedRole: ChatRole;
  createdAt: string;
  status: string;
}

/** Блокировка в чате. */
export interface ChatBanInfo {
  userId: string;
  username: string;
  displayName: string;
  reason: string;
  until: string | null;
  createdAt: string;
}

/** Активное заглушение участника (GET /chats/:id/mutes). */
export interface ChatMuteInfo {
  userId: string;
  username: string;
  displayName: string;
  reason: string;
  until: string;
  createdAt: string;
}

/** Запись журнала действий чата. */
export interface ChatAuditEntry {
  id: number;
  actorId: string | null;
  actorUsername: string | null;
  action: string;
  target: string;
  meta: unknown;
  createdAt: string;
}

/** Реакция на комментарий (агрегат по эмодзи). */
export interface CommentReaction {
  emoji: string;
  count: number;
  mine: boolean;
}

/**
 * Комментарий под постом канала. Hub отдаёт плоский список с метаданными
 * ветки: parentCommentId + rootCommentId/depth/repliesCount (дерево строит UI).
 */
export interface ChannelComment {
  id: string;
  messageId: string;
  userId: string;
  username: string;
  createdAt: string;
  objectId: string | null;
  nonce: string;
  header: unknown;
  canDelete: boolean;
  /** Ответ на комментарий (null у корня). */
  parentCommentId?: string | null;
  /** Корень ветки: у корня он сам. */
  rootCommentId?: string;
  /** 0 у корня, 1 у ответа, 2 у ответа на ответ… */
  depth?: number;
  /** У корня — все ответы ветки, у остальных — прямые ответы. */
  repliesCount?: number;
  reactions?: CommentReaction[];
  /** Комментарий скрыт модератором: обычной выдачей он не приходит. */
  hidden?: boolean;
  hiddenAt?: string | null;
  /** Зритель может скрыть/показать комментарий (право модерации канала). */
  canHide?: boolean;
}

/** Комментарий в очереди модерации канала (GET /chats/:id/comments/review). */
export interface ChannelCommentReview {
  id: string;
  messageId: string;
  userId: string;
  username: string;
  displayName: string;
  createdAt: string;
  hidden: boolean;
  hiddenAt: string | null;
  hiddenByUsername: string;
  reactions: number;
  postSeq: number;
  postCreatedAt: string;
}

/** Пост в статистике канала: счётчики Hub по этому сообщению. */
export interface ChannelPostStats {
  id: string;
  seq: number;
  createdAt: string;
  asChannel: boolean;
  senderUsername: string;
  views: number;
  reactions: number;
  comments: number;
}

/** Статистика канала за период (GET /chats/:id/stats?days=7|30|90). */
export interface ChannelStats {
  periodDays: number;
  summary: {
    subscribers: number;
    newSubscribers: number;
    posts: number;
    views: number;
    reactions: number;
    comments: number;
    hiddenComments: number;
  };
  posts: ChannelPostStats[];
}

/** Группа в каталоге поиска. */
export interface GroupSummary {
  id: string;
  title: string;
  description: string;
  visibility: 'public' | 'closed';
  membersCount: number;
  joined: boolean;
}

/** Краткая ссылка на чат в публичном профиле. */
export interface SharedChatRef {
  id: string;
  type: 'direct' | 'group' | 'channel';
  title: string;
  membersCount: number;
}

/** Публичный профиль пользователя + контекст просмотра. */
export interface UserProfile {
  userId: string;
  username: string;
  displayName: string;
  avatar?: AvatarInfo | null;
  /** Фон профиля, выбранный владельцем. */
  background?: AvatarInfo | null;
  featuredChat?: FeaturedChat | null;
  /** Модули владельца по ролям и примерная площадь покрытия. */
  modulesByRole?: { wearable: number; repeater: number; gateway: number };
  coverageKm2?: number;
  modulesList?: Array<{ id: string; name: string; role: string; online: boolean }>;
  banner?: string;
  /** Короткий статус профиля — публичный. */
  status?: string;
  bio: string;
  links?: ProfileLink[];
  location?: string;
  birthday?: string | null;
  bioVisibility?: BioVisibility;
  lastSeenVisibility?: LastSeenVisibility;
  createdAt: string;
  online: boolean;
  moduleOnline?: boolean;
  /** Бот: в профиле нет location/last-seen, есть bio и команды. */
  isBot?: boolean;
  is_bot?: boolean;
  /** Привязанное мини-приложение бота (кнопка «Открыть приложение»). */
  miniAppId?: string | null;
  mini_app_id?: string | null;
  /** Роль аккаунта: user / moderator / admin. */
  role?: string;
  modulesTotal?: number;
  modulesOnline?: number;
  /** null, если пользователь скрыл время последней активности. */
  lastSeenAt: string | null;
  isSelf: boolean;
  blockedByMe: boolean;
  blockedMe: boolean;
  sharedChats: SharedChatRef[];
}

/** Сводка для дашборда админки (GET /v1/admin/overview). */
export interface AdminOverview {
  ok: true;
  time: string;
  users: { total: number; active24: number; active7: number; new24: number; suspended: number };
  chats: { total: number; blocked: number };
  messages: { h24: number; h1: number };
  calls: { active: number; d24: number };
  kmesh: { gateways: { total: number; online: number }; nodes: { total: number; online: number } };
  reports: { open: number };
  storage: { usedBytes: number; quotaBytes: number };
  callServers: Array<{ id: string; domain: string; region: string; enabled: boolean; healthy: boolean; capacity: number; fail_count: number; last_check_at: string | null; active: number }>;
  firmware: Array<{ chip: string; build: number; n: number }>;
  messageSeries: Array<{ day: string; messages: number }>;
  audit: Array<{ id: number; actor: string | null; action: string; target: string; created_at: string }>;
}

/** Жалоба на пользователя в админ-панели (GET /v1/admin/reports). */
export interface AdminReport {
  id: number;
  reason: string;
  note: string;
  status: 'open' | 'resolved' | 'dismissed';
  resolutionNote: string;
  createdAt: string;
  resolvedAt: string | null;
  reporter: { userId: string; username: string; displayName: string };
  target: { userId: string; username: string; displayName: string; status: string };
  chatsCount: number;
}

/** Чат нарушителя в админ-панели (GET /v1/admin/users/:id/chats). */
export interface AdminChatRef {
  id: string;
  type: string;
  title: string;
  encryption: 'server' | 'e2e';
  membersCount: number;
  lastSeq: number;
}

/** Полное представление чата для модератора (GET /v1/admin/chats/:id/view). */
export interface AdminChatView {
  chat: { id: string; type: string; title: string; encryption: string; membersCount: number };
  members: { userId: string; username: string; displayName: string; role: string; inviteOverride?: 'allow' | 'deny' | null }[];
  /** Кто может приглашать: все или только администрация. */
  invitePolicy?: 'all' | 'admins';
  /** Может ли зритель приглашать в этот чат. */
  canInvite?: boolean;
  messages: {
    id: string;
    seq: number;
    kind: string;
    createdAt: string;
    senderUsername: string;
    objectId: string | null;
    nonce: string;
    header: unknown;
    scheme: 'server' | 'e2e';
    keyVersion: number | null;
  }[];
  key: { key: string; version: number } | null;
}

/** Заблокированный мной пользователь (GET /v1/me/blocked). */
export interface BlockedUser {
  userId: string;
  username: string;
  displayName: string;
  blockedAt: string;
}

export interface MessageReaction {
  emoji: string;
  count: number;
  mine: boolean;
}

/** Снимок предыдущей версии сообщения (GET .../messages/:id/edits, только автору). */
export interface MessageEditVersion {
  id: string;
  messageId: string;
  chatId: string;
  editorId: string;
  kind: string;
  header: unknown;
  inlineB64: string | null;
  objectId: string | null;
  nonce: string;
  scheme: 'server' | 'e2e';
  keyVersion: number | null;
  createdAt: string;
}

/** Участник, отреагировавший на сообщение (GET .../messages/:id/reactions). */
export interface MessageReactor {
  id: string;
  username: string;
  displayName: string;
}

/** Расшифровка голосового с Hub (только серверные чаты; POST .../transcript). */
export interface MessageTranscript {
  text: string;
  lang?: string | null;
}

/** Группа отреагировавших под одним эмодзи. */
export interface MessageReactorGroup {
  emoji: string;
  users: MessageReactor[];
}

/** Результаты опроса: голоса по вариантам, всего проголосовавших и мой выбор (null — не голосовал). */
export interface PollResults {
  counts: number[];
  voters: number;
  myChoices: number[] | null;
  closed: boolean;
}

/** Ссылка пересланного опроса на оригинал: голоса и закрытие живут там. */
export interface PollOrigin {
  chatId: string;
  messageId: string;
}

/** Метаданные опроса в header.poll (hub-visible; в E2E-чатах опросы не создаются). */
export interface PollHeader {
  question: string;
  options: string[];
  multiple: boolean;
  anonymous: boolean;
  closed?: boolean;
  results?: PollResults;
  /** Автор оригинала (для пересланного — автор оригинала, не пересылающий). */
  creatorId?: string;
  /** Опрос переслан: статистика читается с оригинального сообщения. */
  origin?: PollOrigin;
  /** Зритель может завершить опрос (автор или админ чата-оригинала). */
  canManage?: boolean;
  /** Зритель может голосовать (участник чата-оригинала, опрос не закрыт). */
  canVote?: boolean;
}

export interface PinnedMessageMeta {
  id: string;
  senderUsername: string;
  createdAt: string;
  kind: string;
}

/** Участник чата (chatInfo.members). */
export interface ChatMember {
  userId: string;
  username: string;
  displayName: string;
  avatar?: AvatarInfo | null;
  role: string;
  moduleOnline?: boolean;
  /** Участник — бот (Hub может отдавать isBot или is_bot). */
  isBot?: boolean;
  is_bot?: boolean;
  /** Привязанное мини-приложение бота-участника. */
  miniAppId?: string | null;
  mini_app_id?: string | null;
  /** Активное заглушение (ISO until): видно модераторам и самому участнику, иначе null. */
  mutedUntil?: string | null;
  /** Действующие переключатели прав бота-участника (mig 121; только для ботов). */
  botPermissions?: { canPost: boolean; canDelete: boolean; canPin: boolean };
}

/** Пользователь из поиска. */
export interface SearchUser {
  id: string;
  username: string;
  displayName: string;
  avatar?: AvatarInfo | null;
  moduleOnline?: boolean;
  isBot?: boolean;
  is_bot?: boolean;
  miniAppId?: string | null;
  mini_app_id?: string | null;
}

/** Telegram ReplyKeyboardMarkup из chatInfo: последняя клавиатура бота в чате (null/отсутствует — нет). */
export interface ReplyKeyboard {
  botId: string;
  rows: string[][];
}

export interface Chat {
  id: string;
  type: ChatKind;
  title: string;
  isPublic?: boolean;
  visibility: ChatVisibility;
  description: string;
  permissions?: ChatPermissions;
  /** Медленный режим группы в секундах (0 — выключен). */
  slowmodeSeconds?: number;
  myRole?: ChatRole;
  /** Есть ли у текущего пользователя право публиковать (в канале — «от имени канала»). */
  canPublish?: boolean;
  /** Есть ли право менять аватар группы/канала. */
  canSetAvatar?: boolean;
  /** Аватар группы/канала — зашифрованный объект на узлах. */
  avatar?: AvatarInfo | null;
  /** Фон чата: в личном чате меняет любой участник, в группе/канале — по праву setBackground. */
  background?: AvatarInfo | null;
  canSetBackground?: boolean;
  /** Мини-приложение, привязанное к боту этого чата (прямой чат с ботом). */
  miniAppId?: string | null;
  mini_app_id?: string | null;
  botMiniAppId?: string | null;
  /** Меню-кнопка мини-приложения бота (chatInfo.botMenuButton; mig 125) или null. */
  botMenuButton?: BotMenuButton | null;
  /** Приветствие бота для незапущенного прямого чата (chatInfo.botWelcomeText); ''/нет — карточки нет. */
  botWelcomeText?: string;
  pendingRequests?: number;
  encryption: ChatEncryption;
  createdAt: string;
  updatedAt: string;
  lastSeq: number;
  /** До какого seq текущий пользователь прочитал чат. */
  lastReadSeq?: number;
  membersCount?: number;
  ownerUsername?: string | null;
  unread: number;
  /** Непрочитанные @упоминания (в списке чатов вместо счётчика показывается "@"). */
  unreadMentions?: number;
  /** seq самого старого непрочитанного упоминания (0/нет — нет упоминаний). */
  mentionSeq?: number;
  /** seq самого нового непрочитанного упоминания. */
  lastMentionSeq?: number;
  /** id сообщения для mentionSeq: плашка "@" в чате скроллит к нему. */
  mentionMessageId?: string | null;
  /** Чат находится в архиве у текущего пользователя. */
  archived: boolean;
  pinnedMessageId?: string | null;
  pinnedMessage: PinnedMessageMeta | null;
  members: ChatMember[];
  lastMessage: { id: string; seq: number; kind: string; createdAt: string; senderUserId: string; senderUsername: string } | null;
  /** Reply-клавиатура бота (chatInfo.replyKeyboard): рендерится над композером, если Hub её отдаёт. */
  replyKeyboard?: ReplyKeyboard | null;
}

export interface Envelope {
  id: string;
  seq: number;
  chatId: string;
  kind: string;
  objectId: string | null;
  sizeBytes?: number;
  nonce: string;
  header: unknown;
  /** Шифротекст inline для mesh-доставки без интернета (base64url). */
  envelopeB64?: string;
  /** Длинное сообщение по kMesh: тело забирается частями. */
  long?: boolean;
  replyTo: string | null;
  scheme?: 'server' | 'e2e';
  keyVersion?: number;
  edited?: boolean;
  reactions?: MessageReaction[];
  /** Опрос (kind='poll'): метаданные из header.poll (+ результаты с Hub). */
  poll?: PollHeader;
  /** Koin-чек (kind='koin_check'): состояние из header.check (Hub ведёт accepted/status). */
  check?: KoinCheckInfo;
  /** @упоминания в сообщении (username'ы): Hub видит их только в открытом pushText/тексте ботов. */
  mentions?: string[];
  /** Расшифровка голосового с Hub (серверные чаты; пустое/отсутствует — нет). */
  transcript?: MessageTranscript;
  /** Инлайн-кнопки бота (kind любого): нормализованные Hub строки кнопок; основной источник — header.inlineButtons. */
  inlineButtons?: unknown;
  /** Число комментариев (только для постов каналов). */
  commentsCount?: number;
  /** Число просмотревших сообщение. */
  viewsCount?: number;
  /** Пост опубликован от имени канала. */
  asChannel?: boolean;
  createdAt: string;
  senderUserId: string;
  senderUsername: string;
  senderDeviceId: string;
  clientId?: string | null;
  /** KMesh msg_uuid (hex) для квитанций доставки/прочтения. */
  msgUuid?: string;
  delivered?: boolean;
  read?: boolean;
  /** Сколько не-отправителей прочитали сообщение (все == read, если totalMembers > 0). */
  readBy?: number;
  readCount?: number;
  /** Число не-отправителей — знаменатель для readBy/readCount. */
  totalMembers?: number;
  /* локальный маршрут доставки — только на клиенте */
  state?: 'pending' | 'sent' | 'failed';
}

export interface ObjectRoutes {
  id: string;
  sizeBytes: number;
  sha256: string;
  fragments: { index: number; nodeId: string; subnet: string; url: string; ticket: string; sizeBytes: number; nodeOnline: boolean }[];
}

export interface DeviceKeyRow {
  deviceId: string;
  wrappedKey: string;
}

/** Активный сеанс аккаунта: устройство с живым refresh-токеном (GET /v1/me/sessions). */
export interface AccountSession {
  /** id устройства; он же используется для отзыва сеанса. */
  id: string;
  deviceName: string;
  platform: string;
  /** IP последнего использования (в UI маскируется). */
  ip: string;
  userAgent: string;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
  /** Сеанс, с которого сделан текущий запрос. */
  current: boolean;
}

/** Запись журнала входов (GET /v1/me/login-history). */
export interface LoginEvent {
  id: string;
  at: string;
  ip: string;
  userAgent: string;
  deviceId: string | null;
  deviceName: string | null;
  method: 'password' | 'token';
}

export interface MissingKeyDevice {
  device_id: string;
  user_id: string;
  ecdh_pub: string;
  identity_pub: string;
}

export interface AccountKeyRow {
  userId: string;
  wrappedKey: string;
}

export interface AccountMissingUser {
  userId: string;
  username: string;
  accountPub: string;
}

export interface BundleDevice {
  deviceId: string;
  identityPub: string;
  ecdhPub: string;
  signedPrekey: string;
  prekeySig: string;
  oneTimePrekey: string | null;
}

export interface UploadedObject {
  id: string;
  sizeBytes: number;
  sha256: string;
  replicas: number;
  replicasDesired: number;
}

export interface ChannelSummary {
  id: string;
  title: string;
  description?: string;
  visibility?: ChatVisibility;
  owner_username: string | null;
  subscribers: number;
  subscribed: boolean;
  posts: number;
  last_post: string | null;
}

/** Глобальный поиск каналов (GET /v1/channels/search): каталог + фрагмент. */
export interface ChannelSearchHit extends ChannelSummary {
  snippet: string | null;
  matchedIn: 'title' | 'description' | null;
}

export type ModuleRole = 'gateway' | 'repeater' | 'wearable';
export type ModuleTransport = 'wifi' | 'lora' | 'ble' | 'usb';

export interface ModuleRow {
  id: string;
  /** Legacy-имя hardwareId; равно hardwareId. */
  board_uuid: string;
  boardUuid?: string;
  /** Стабильный esp32-<MAC> из eFuse. */
  hardwareId?: string;
  /** 8-значный публичный ID модуля в единой mesh-сети. */
  publicId?: string;
  role?: ModuleRole | string;
  transport?: ModuleTransport | string;
  attached?: boolean;
  online?: boolean;
  kind: string;
  firmware: string;
  name?: string;
  board?: string;
  hasFirmwareConfig?: boolean;
  battery: number;
  gateway: boolean;
  neighbors: number;
  rssi?: number;
  uptime?: number;
  status: 'online' | 'offline' | 'blocked' | string;
  blocked?: boolean;
  blockReason?: string;
  attachedAt?: string | null;
  lastSeenAt?: string | null;
  last_seen_at: string | null;
  created_at: string;
  /** Shadow-запись: модуль был привязан на другом устройстве. */
  shadow?: boolean;
  /** ID shadow-записи для dismiss/report. */
  shadowId?: string;
  /** Модуль перепривязан к другому аккаунту/устройству. */
  detachedToOther?: boolean;
  /** Пояснение для shadow-карточки. */
  message?: string;
  /** Текущий кластер mesh и признак border-ноды. */
  clusterId?: string;
  border?: boolean;
  /** Цена продажи модуля в милии KOIN; >0 — выставлен на продажу. */
  salePriceMilli?: number | null;
  /** Активные транспорты: wifi, lora, ble, usb. */
  transports?: string[];
  neighborsList?: { hardwareId?: string; publicId?: string; rssi?: number }[];
}

/** Shadow-запись модуля, привязанного на другом устройстве. */
export interface ModuleShadow {
  shadowId: string;
  publicId?: string;
  hardwareId?: string;
  message?: string;
  detachedToOther?: boolean;
  createdAt?: string;
}

/** Заявка на перенос модуля между пользователями. */
export interface ModuleTransferRow {
  id: string;
  moduleId: string;
  moduleName: string;
  hardwareId: string;
  publicId: string;
  role: string;
  status: 'pending' | 'accepted' | 'declined' | 'cancelled' | string;
  direction: 'incoming' | 'outgoing';
  requestedBy: string;
  ownerUsername: string;
  fromOwner: { id: string; username: string };
  toOwner: { id: string; username: string };
  createdAt: string;
  resolvedAt: string | null;
  expiresAt: string;
}

export interface ModuleTransfersResponse {
  incoming: ModuleTransferRow[];
  outgoing: ModuleTransferRow[];
  recentIncoming: ModuleTransferRow[];
  recentOutgoing: ModuleTransferRow[];
}

/** Ответ pair/claim/register, когда модуль принадлежит другому пользователю. */
export interface ModulePendingTransfer {
  ok: false;
  pendingTransfer: true;
  transferId: string;
  ownerUsername: string;
  moduleId: string;
}

export function isPendingTransfer(value: unknown): value is ModulePendingTransfer {
  return Boolean(
    value &&
      typeof value === 'object' &&
      (value as { pendingTransfer?: unknown }).pendingTransfer === true,
  );
}

export type ModulePairResponse =
  | (ModuleRow & { moduleToken: string; checkinIntervalSec: number })
  | ModulePendingTransfer;

export type ModuleClaimResponse = ModuleRow | ModulePendingTransfer;

/** Глобальная mesh-сеть: параметры, которые сервер подставляет в прошивку. */
export interface ModuleMesh {
  networkId?: string;
  ssid?: string;
  channel?: number;
  hidden?: boolean;
  lora?: {
    frequencyMhz?: number;
    spreadingFactor?: number;
    bandwidthKhz?: number;
  };
  hops?: number;
  publicIdLength?: number;
  modules?: ModuleRow[];
  [key: string]: unknown;
}

export interface MeshNeighbor {
  neighbor_uuid: string;
  rssi: number;
  channel: string;
  has_gateway: boolean;
  seen_at: string;
}

/* ---- сборка прошивок ESP32 (визард) ---- */

export type FirmwareBoard = 'esp32c3' | 'esp32' | 'esp32s3' | 'esp32c6' | 'esp32c5';
export type FirmwareRole = 'gateway' | 'repeater' | 'wearable';
export type FirmwareConnectivity = 'wifi' | 'wifi_lora' | 'lora';
export type FirmwareLoraChip = 'sx1278' | 'sx1276' | 'sx1262' | 'lr2021' | 'llcc68';

/** Пины LoRa-модуля (рекомендуемые значения подставляет визард). */
export interface FirmwareLoraPins {
  sck: number;
  miso: number;
  mosi: number;
  cs: number;
  rst: number;
  dio0: number;
  busy?: number;
}

/** Полная конфигурация прошивки, которую принимает Hub. */
export interface FirmwareConfig {
  board: FirmwareBoard;
  role: FirmwareRole;
  connectivity: FirmwareConnectivity;
  wifi?: { ssid: string; password: string };
  hubUrl?: string;
  moduleToken?: string;
  claimToken?: string;
  /** Отображаемое имя модуля (до 15 символов). */
  name?: string;
  lora?: {
    chip: FirmwareLoraChip;
    frequencyMhz: 433 | 868 | 915;
    spreadingFactor: number;
    bandwidthKhz: 125 | 250 | 500;
    syncWord: number;
    pins: FirmwareLoraPins;
  };
  battery?: { enabled: boolean; pin: number; ratio: number; intervalSec: number };
  /** GPIO светодиода индикации mesh-связи. */
  ledPin?: number;
  ota?: boolean;
}

export type FirmwareBuildStatus = 'queued' | 'building' | 'ready' | 'failed';

/** Запись истории серверной сборки. */
export interface FirmwareBuild {
  id: string;
  status: FirmwareBuildStatus;
  version: string;
  sizeBytes: number;
  sha256: string;
  log: string;
  config: FirmwareConfig;
  /** true — merged.bin (можно писать с 0x0 из браузера). */
  merged?: boolean;
  /** Прогресс сборки 0..100 (растёт монотонно). */
  progress?: number;
  /** Фаза сборки: queued | preparing | compiling | linking | finalizing | ready | failed | timeout. */
  phase?: string;
  /** Момент фактического старта сборки. */
  startedAt?: string | null;
  createdAt: string;
}

/** Состояние build-сервиса (запущен ли, установлено ли ядро). */
export interface FirmwareBuilderStatus {
  available: boolean;
  core: boolean;
  freeMb: number | null;
  coreVersion: string | null;
  boards?: string[];
  reason: 'unreachable' | 'core_missing' | null;
}

/* ---------------------------------------------------------------- API ---- */

export type CallMeshInfo = { key: string; keyId: number; scheme: number; codec: string; bitrate: 3200 | 1300 | 1200 | 700; frameMs: number; batch: number; nodeId: number; channel?: 'e-kmesh' | 'l-kmesh' };
export interface StickerInfo { id: string; packId: string; objectId: string; key: string; format: 'webp' | 'lottie' | 'dotlottie'; emoji: string; width: number; height: number; blocked?: boolean; blockedReason?: string }
export interface StickerPackInfo { id: string; slug: string; title: string; description: string; ownerUsername: string; count: number; blocked?: boolean; blockedReason?: string }
export interface StickerPack extends StickerPackInfo { stickers: StickerInfo[] }
export interface GifInfo { id: string; objectId: string; key: string; mime: string; width: number; height: number; tags: string; blocked?: boolean; blockedReason?: string }
export interface AdminSticker extends StickerInfo { blocked: boolean; blockedReason: string; packBlocked: boolean; reactionAllowed: boolean }
export interface AdminStickerPack extends StickerPackInfo { createdAt: string; blocked: boolean; blockedReason: string; stickers: AdminSticker[] }
export interface AdminStickerPackRow extends StickerPackInfo { createdAt: string; blocked: boolean; blockedReason: string; preview: AdminSticker | null }
export interface AdminGif extends GifInfo { ownerUsername: string; blocked: boolean; blockedReason: string; createdAt: string }
/** Реакция-стикер хранится как «sticker:<id>», обычные реакции — эмодзи. */
export const REACTION_STICKER_PREFIX = 'sticker:';

export interface MiniApp {
  id: string;
  name: string;
  description: string;
  category: string;
  url: string;
  origin: string;
  scopes: string[];
  launches: number;
  status?: 'pending' | 'approved' | 'rejected' | 'suspended';
  reviewNote?: string;
  /** Пути картинок (относительно apiBase) или null, если не загружены. */
  iconUrl?: string | null;
  coverUrl?: string | null;
}
export interface MiniAppInput {
  name: string;
  description?: string;
  category?: string;
  url: string;
  scopes: string[];
  /** base64 PNG/JPEG/WebP: иконка — квадрат, обложка — 1920x400; null при изменении — удалить. */
  icon?: string | null;
  cover?: string | null;
}
export interface MiniCategory { id: string; label: string; count: number }
export interface MiniCollection { id: string; title: string; subtitle: string; apps: MiniApp[] }
export interface MiniStore { banners: MiniApp[]; collections: MiniCollection[]; categories: MiniCategory[]; top: MiniApp[]; fresh: MiniApp[] }
export interface MiniCollectionAdmin { id: string; title: string; subtitle: string; position: number; published: boolean; apps: { id: string; name: string }[] }
/** Категории Mini (совпадают с Hub). */
export const MINI_CATEGORY_LIST: { id: string; label: string; icon: string }[] = [
  { id: 'games', label: 'Игры', icon: 'game-controller-outline' },
  { id: 'social', label: 'Общение', icon: 'chatbubbles-outline' },
  { id: 'tools', label: 'Инструменты', icon: 'construct-outline' },
  { id: 'productivity', label: 'Продуктивность', icon: 'checkmark-done-outline' },
  { id: 'finance', label: 'Финансы', icon: 'wallet-outline' },
  { id: 'education', label: 'Образование', icon: 'school-outline' },
  { id: 'entertainment', label: 'Развлечения', icon: 'film-outline' },
  { id: 'shopping', label: 'Покупки', icon: 'bag-outline' },
  { id: 'kmesh', label: 'kMesh', icon: 'hardware-chip-outline' },
  { id: 'other', label: 'Другое', icon: 'apps-outline' },
];
/** Полный адрес картинки Mini-приложения. */
export const miniImageUrl = (path?: string | null): string | null => (path ? `${apiBase}${path}` : null);
/** Права мини-приложений: locked — пользователь отказать не может (username, почта). */
export const MINI_SCOPES: { id: string; label: string; hint: string; locked: boolean }[] = [
  { id: 'username', label: 'Username', hint: 'Обязательное право: без него приложение не отличит аккаунт', locked: true },
  { id: 'email', label: 'Почта', hint: 'Обязательное право', locked: true },
  { id: 'name', label: 'Имя', hint: 'Отображаемое имя', locked: false },
  { id: 'avatar', label: 'Аватарка', hint: 'Фото профиля', locked: false },
  { id: 'birthday', label: 'Дата рождения', hint: '', locked: false },
  { id: 'city', label: 'Город', hint: '', locked: false },
  { id: 'kmesh.modules', label: 'Модули kMesh', hint: 'Список ваших модулей (без MAC-адресов)', locked: false },
  { id: 'messages.send', label: 'Писать вам сообщения', hint: 'Приложение сможет отправлять вам сообщения', locked: false },
  { id: 'messages.read', label: 'Получать ваши сообщения', hint: 'Приложение будет получать сообщения, которые вы ему пишете', locked: false },
  { id: 'storage', label: 'Хранилище', hint: 'Сохранять данные приложения, синхронизируются между устройствами', locked: false },
  // Камера/геопозиция — нативные API страницы (getUserMedia/watchPosition), а не bridge-вызовы:
  // эта строка согласия показывает намерение приложения; фактический доступ решает промпт браузера/OS.
  { id: 'camera', label: 'Камера', hint: 'Приложение сможет запрашивать доступ к камере; браузер или система спросят разрешение отдельно', locked: false },
  { id: 'geolocation', label: 'Геопозиция', hint: 'Приложение сможет запрашивать ваше местоположение; браузер или система спросят разрешение отдельно', locked: false },
];
export const MINI_SCOPE_LABELS: Record<string, string> = Object.fromEntries(MINI_SCOPES.map((s) => [s.id, s.label]));
export interface MiniConsent {
  app: { id: string; name: string; origin: string };
  declared: string[];
  granted: string[];
  denied: string[];
  pending: string[];
  locked: string[];
}
export interface MiniLaunch {
  url: string;
  origin: string;
  ticket: string;
  declared: string[];
  granted: string[];
  denied: string[];
  expiresIn: number;
  /** Deep-link параметр запуска (Hub может вернуть эхом из запроса launch). */
  startParam?: string;
}
/** Аналитика MiniApp для кабинета разработчика: только обезличенные агрегаты. */
export interface MiniAnalyticsDay {
  day: string;
  launches: number;
  users: number;
  errors: number;
}
export interface MiniAnalytics {
  app: { id: string; name: string };
  days: number;
  series: MiniAnalyticsDay[];
  totals: {
    launches: number;
    errors: number;
    /** Уникальные пользователи за период. */
    users: number;
    avgLaunchesPerDay: number;
    avgUsersPerDay: number;
  };
  /** DAU (сегодня) и WAU (последние 7 дней). */
  active: { dau: number; wau: number };
  topErrors: { code: string; count: number }[];
  consent: { granted: { scope: string; users: number }[]; denied: { scope: string; users: number }[] };
}
/** Сводка за 7 дней по одному приложению (для списка кабинета). */
export interface MiniAnalyticsSummary {
  id: string;
  name: string;
  launches7d: number;
  users7d: number;
  errors7d: number;
}

/* ---- боты: типы и защитные нормализаторы (контракт Hub может ещё дополняться) ---- */

/** Кнопка под сообщением бота: один из вариантов url / webApp / callbackData. */
export interface InlineButton {
  text: string;
  url?: string;
  webApp?: {
    appId?: string;
    id?: string;
    miniAppId?: string;
    startParam?: string;
    start_param?: string;
    url?: string;
  };
  callbackData?: string;
}

export interface BotCommand {
  command: string;
  description?: string;
}

/** Цвета меню-кнопки бота (имена раскрываются в палитру темы; можно и #RRGGBB). */
export const BOT_MENU_BUTTON_COLOR_PRESETS = ['accent', 'success', 'danger', 'warning', 'neutral'] as const;

/** Действующая меню-кнопка мини-приложения в прямом чате с ботом (Hub: menuButton/botMenuButton). */
export interface BotMenuButton {
  text: string;
  color: string;
  webAppUrl?: string | null;
}

export interface BotInfo {
  id: string;
  userId?: string;
  username: string;
  displayName?: string;
  description?: string;
  bio?: string;
  /** Приветствие незапущенного прямого чата с ботом (≤500 символов; пусто — нет карточки). */
  welcomeText?: string;
  /** Аватар профиля бота (users.avatar_*; зашифрованный объект на узлах). */
  avatar?: AvatarInfo | null;
  webhookUrl?: string | null;
  webhookSecret?: string | null;
  canReadAll?: boolean;
  miniAppId?: string | null;
  /** Закреплённое мини-приложение бота (тот же id, что miniAppId). */
  pinnedMiniAppId?: string | null;
  /** Меню-кнопка мини-приложения (текст/цвет/URL) или null. */
  menuButton?: BotMenuButton | null;
  miniAppName?: string;
  commands?: BotCommand[];
  status?: string;
  isBot?: boolean;
}

/**
 * Сценарий автопостинга бота (GET /v1/bots/:id/scenarios; движок на Hub —
 * botAutopost.ts). Поля зависят от type: schedule (cron/intervalMinutes),
 * command (command), moderation (bannedWords/blockLinks), giveaway
 * (endsAt/winnerCount/buttonText/phase).
 */
export interface BotScenario {
  id: string;
  type: 'schedule' | 'command' | 'moderation' | 'giveaway';
  chatId: string;
  enabled: boolean;
  template?: string;
  cron?: string;
  intervalMinutes?: number;
  nextRunAt?: string | null;
  command?: string;
  bannedWords?: string[];
  blockLinks?: boolean;
  buttonText?: string;
  endsAt?: string | null;
  winnerCount?: number;
  resultTemplate?: string;
  phase?: 'pending' | 'open' | 'done';
  lastRunAt?: string | null;
  lastError?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

/** Тело создания/редактирования сценария (Hub валидирует поля по type). */
export interface BotScenarioInput {
  type: BotScenario['type'];
  chatId: string;
  enabled?: boolean;
  template?: string;
  cron?: string;
  intervalMinutes?: number;
  command?: string;
  bannedWords?: string[];
  blockLinks?: boolean;
  buttonText?: string;
  endsAt?: string;
  winnerCount?: number;
  resultTemplate?: string;
}

/* ------------------------------------------ парсер-бот (Reddit/VK) ------ */

/** Парсер Reddit/VK из services/parser-bot (конфиг + состояние). */
export interface ParserBotParser {
  id: string;
  source: string;
  sourceType: 'reddit' | 'vk';
  sourceKey: string;
  sourceLabel: string;
  targetChatId: string;
  targetChatType: 'group' | 'channel';
  captionTemplate: string;
  cloneMedia: boolean;
  intervalMinutes: number;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  state: {
    primed: boolean;
    lastPostId: string | null;
    lastPostAt: string | null;
    lastPostUrl: string | null;
    lastRunAt: string | null;
    nextRunAt: string | null;
    lastError: string | null;
    errorCount: number;
    backoffUntil: string | null;
    pausedReason: string | null;
  };
  log: { at: string; level: string; message: string }[];
}

/** Подписка на бота (bot_subscriptions, общий контракт для ботов и мини-приложений). */
export interface BotSubscription {
  id: string;
  plan: string;
  amountMilli: number;
  amount: number;
  periodStart: string;
  periodEnd: string;
  status: 'active' | 'past_due' | 'canceled' | 'expired' | string;
  active: boolean;
  autoRenew: boolean;
  graceUntil: string | null;
  retryCount: number;
  nextRetryAt: string | null;
  lastChargeAt: string | null;
  lastError: string | null;
}

export interface BotSubscriptionPlan {
  id: string;
  label: string;
  amountMilli: number;
  amount: number;
  periodDays: number;
  maxUnits: number | null;
  features?: unknown;
}

export interface ParserBotConfig {
  botId: string | null;
  botUsername: string;
  plans: BotSubscriptionPlan[];
  subscription: BotSubscription | null;
  used: number;
  limit: number;
  freeMax: number;
  proMax: number;
  serviceOnline: boolean;
  vkConfigured: boolean;
}

export interface ParserBotList {
  parsers: ParserBotParser[];
  count: number;
  serviceOnline: boolean;
  vkConfigured: boolean;
  subscription: BotSubscription | null;
  limit: number;
  freeMax: number;
  proMax: number;
  plans: BotSubscriptionPlan[];
}

/** Тело создания/редактирования парсера (Hub проверяет источник и целевой канал). */
export interface ParserBotInput {
  source?: string;
  targetChatId?: string;
  captionTemplate?: string;
  cloneMedia?: boolean;
  intervalMinutes?: number;
  enabled?: boolean;
}

/** Переключатели прав бота-участника: null снимает переопределение. */
export interface BotChatPermissions {
  canPost?: boolean | null;
  canDelete?: boolean | null;
  canPin?: boolean | null;
}


/** Приветствие бота из payload любого вида (chatInfo.botWelcomeText / BotInfo.welcomeText). */
export function botWelcomeTextOf(x: unknown): string | null {
  if (!x || typeof x !== 'object') return null;
  const r = x as Record<string, unknown>;
  for (const c of [r.botWelcomeText, r.welcomeText, r.welcome_text]) {
    if (typeof c === 'string') return c;
  }
  return null;
}

/** Аватар из payload любого вида ({objectId,key,mime} Hub; snake_case — запасной вариант). */
export function avatarInfoOf(x: unknown): AvatarInfo | null {
  if (!x || typeof x !== 'object') return null;
  const r = x as Record<string, unknown>;
  const objectId = r.objectId ?? r.object_id;
  const key = r.key;
  const mime = r.mime;
  if (typeof objectId !== 'string' || !objectId || typeof key !== 'string' || !key || typeof mime !== 'string' || !mime) return null;
  return { objectId, key, mime, ...(typeof r.blur === 'string' && r.blur ? { blur: r.blur } : {}) };
}

/** Признак бота в payload любого вида (camelCase или snake_case от Hub). */
export function isBotFlag(x: unknown): boolean {
  if (!x || typeof x !== 'object') return false;
  const r = x as Record<string, unknown>;
  return r.isBot === true || r.is_bot === true;
}

/** Id привязанного мини-приложения из payload любого вида. */
export function botMiniAppIdOf(x: unknown): string | null {
  if (!x || typeof x !== 'object') return null;
  const r = x as Record<string, unknown>;
  const candidates = [r.miniAppId, r.mini_app_id, r.botMiniAppId, r.linkedMiniAppId, r.linked_mini_app_id];
  for (const c of candidates) {
    if (typeof c === 'string' && c) return c;
  }
  const nested = r.miniApp ?? r.linkedMiniApp;
  if (nested && typeof nested === 'object') {
    const id = (nested as Record<string, unknown>).id;
    if (typeof id === 'string' && id) return id;
  }
  return null;
}

/**
 * Меню-кнопка мини-приложения из payload любого вида (chatInfo.botMenuButton,
 * BotInfo.menuButton, snake_case). Отсутствие/мусор → null; текст и цвет
 * получают серверные дефолты, если пришли пустыми.
 */
export function botMenuButtonOf(x: unknown): BotMenuButton | null {
  if (!x || typeof x !== 'object') return null;
  const r = x as Record<string, unknown>;
  const raw = r.botMenuButton ?? r.bot_menu_button ?? r.menuButton ?? r.menu_button ?? r.effectiveMenuButton ?? r.effective_menu_button;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const b = raw as Record<string, unknown>;
  const text = typeof b.text === 'string' && b.text.trim() ? b.text.trim().slice(0, 32) : 'Открыть приложение';
  const color = typeof b.color === 'string' && b.color.trim() ? b.color.trim() : 'accent';
  const url = b.webAppUrl ?? b.web_app_url;
  return { text, color, webAppUrl: typeof url === 'string' && url ? url : null };
}

/**
 * Нормализация replyKeyboard из chatInfo (Hub-контракт может ещё не приземлиться —
 * отсутствие поля/null/мусор дают null, экран просто не рендерит клавиатуру).
 * Строки принимаем строками или объектами {text}; пустые выкидываем, потолки щедрые.
 */
export function normalizeReplyKeyboard(raw: unknown): ReplyKeyboard | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const rawRows = Array.isArray(r.rows) ? r.rows : Array.isArray(r.keyboard) ? (r.keyboard as unknown[]) : null;
  if (!rawRows?.length) return null;
  const rows: string[][] = [];
  for (const row of rawRows.slice(0, 20)) {
    if (!Array.isArray(row)) continue;
    const cells: string[] = [];
    for (const cell of row.slice(0, 8)) {
      const text =
        typeof cell === 'string'
          ? cell
          : cell && typeof cell === 'object' && typeof (cell as Record<string, unknown>).text === 'string'
            ? ((cell as Record<string, unknown>).text as string)
            : '';
      if (text) cells.push(text.slice(0, 128));
    }
    if (cells.length) rows.push(cells);
  }
  if (!rows.length) return null;
  return { botId: typeof r.botId === 'string' ? r.botId : '', rows };
}

export function normalizeBotCommand(raw: unknown): BotCommand | null {
  if (typeof raw === 'string') {
    const command = raw.trim().replace(/^\//, '');
    return command ? { command } : null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const command = String(r.command ?? r.name ?? r.cmd ?? '').trim().replace(/^\//, '');
  if (!command) return null;
  return { command, ...(typeof r.description === 'string' && r.description ? { description: r.description } : {}) };
}

export function normalizeBotCommands(raw: unknown): BotCommand[] {
  const src = raw as { commands?: unknown; items?: unknown } | null;
  const list = Array.isArray(raw) ? raw : Array.isArray(src?.commands) ? src.commands : Array.isArray(src?.items) ? src.items : [];
  const out: BotCommand[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const cmd = normalizeBotCommand(item);
    if (cmd && !seen.has(cmd.command)) {
      seen.add(cmd.command);
      out.push(cmd);
    }
  }
  return out;
}

export function normalizeBotInfo(raw: unknown): BotInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = String(r.id ?? r.botId ?? r.bot_id ?? r.userId ?? r.user_id ?? '');
  const username = String(r.username ?? '');
  if (!id && !username) return null;
  const webhookUrl = (r.webhookUrl ?? r.webhook_url) as string | null | undefined;
  const webhookSecret = (r.webhookSecret ?? r.webhook_secret) as string | null | undefined;
  const miniApp = (r.miniApp ?? r.linkedMiniApp) as Record<string, unknown> | undefined;
  return {
    id: id || username,
    userId: (r.userId ?? r.user_id ?? id) as string | undefined,
    username,
    displayName: (r.displayName ?? r.display_name) as string | undefined,
    description: r.description as string | undefined,
    bio: r.bio as string | undefined,
    welcomeText: (r.welcomeText ?? r.welcome_text) as string | undefined,
    avatar: avatarInfoOf(r.avatar),
    webhookUrl: webhookUrl ?? null,
    webhookSecret: webhookSecret ?? null,
    canReadAll: r.canReadAllMessages === true || r.canReadAll === true || r.can_read_all === true,
    miniAppId: botMiniAppIdOf(r),
    pinnedMiniAppId: botMiniAppIdOf(r),
    menuButton: botMenuButtonOf(r),
    miniAppName: typeof miniApp?.name === 'string' ? miniApp.name : (r.miniAppName as string | undefined),
    commands: Array.isArray(r.commands) ? normalizeBotCommands(r.commands) : undefined,
    status: r.status as string | undefined,
    isBot: true,
  };
}

/* ---- «Общие медиа» чата (GET /v1/chats/:id/media) ---- */
export type ChatMediaKind = 'media' | 'file' | 'voice' | 'link';

export interface ChatMediaFile {
  name: string;
  mime: string;
  size: number;
  durationSec?: number;
  /** Объект вложения на узлах; нужен существующему openMessageFile. */
  id?: string;
  /** Ключ файла (участник и так получает его в payload сообщения). */
  key?: string;
  /** Inline-звук Codec2 mesh-голосового (без объекта на узлах). */
  data?: string;
}

export interface ChatMediaItem {
  messageId: string;
  seq: number;
  kind: ChatMediaKind;
  createdAt: string;
  senderId: string;
  file: ChatMediaFile | null;
  /** Сниппет подписи/ссылки; у голосового без подписи — «Голосовое сообщение». */
  text?: string;
  url?: string;
}

export interface ChatMediaResponse {
  items: ChatMediaItem[];
  nextBeforeSeq: number | null;
  /** 'e2e_unavailable' — Hub не может читать E2E-чат, список пуст по этой причине. */
  note?: string;
}

/** Настройки push-уведомлений пользователя (скрытие текста, звук, вибрация). */
export interface PushPreferences {
  hideContent: boolean;
  sound: boolean;
  vibration: boolean;
}

/** Общее состояние сервера в санитизированном статусе флота. */
export type FleetServerState = 'ok' | 'warn' | 'bad' | 'idle';

/** Hub-сервер в санитизированном статусе флота (GET /v1/status/fleet). */
export interface FleetServerStatus {
  /** Нейтральная метка «Сервер N»: адресов и имён узлов здесь нет. */
  label: string;
  /** Этот сервер обслуживает текущую сессию пользователя. */
  current?: boolean;
  /** Общее состояние карточки: ok | warn | bad | idle. */
  state?: FleetServerState;
  /** Хотя бы один источник (Hub, БД, сборщик) ответил. */
  reachable?: boolean;
  hub: {
    /** Онлайн ли сервер; null — данных нет (неполный/старый ответ). */
    online: boolean | null;
    version: string | null;
    latencyMs: number | null;
  };
  db: {
    /** leader | replica | unknown */
    role: string;
    /** primary | streaming | lagging | running | unknown */
    state: string;
    lagMb: number | null;
    /** Откуда роль/лаг: локальный SQL или Patroni REST. */
    source?: 'sql' | 'patroni';
    /** Версия Patroni, если узел ответил по REST. */
    patroniVersion?: string | null;
    /** Сколько членов кластера видит Patroni этого сервера. */
    clusterMembers?: number | null;
    /** Видит ли Patroni этого сервера лидера. */
    seesLeader?: boolean | null;
  } | null;
  /** Сборщик прошивок, привязанный к этому серверу (если известен). */
  builder?: {
    available: boolean;
    boards: string[];
    queue: { active: number; queued: number };
  } | null;
  /** Что видно с ЭТОГО Hub'а: локальная точка зрения, без догадок. */
  seenFromHere?: {
    hub: boolean;
    db: boolean;
    builder: boolean | null;
  };
  /** Город и код страны сервера; IP/домена здесь нет. null/undefined - неизвестно. */
  location?: {
    city: string;
    countryCode: string;
    country?: string;
  } | null;
  /** Только detail=1 у админа: реальные адреса Hub и Patroni. */
  address?: { hub: string; patroni: string };
}

/** Сборщик прошивок в админском режиме: адрес и здоровье без санитизации. */
export interface FleetBuilderTarget {
  label: string;
  url: string;
  local: boolean;
  available: boolean;
  core: boolean | null;
  freeMb: number | null;
  boards: string[];
  libChips: string[];
  queue: { active: number; queued: number; board: string | null; startedAt: number | null };
  firmware: { version: string; build: number | null } | null;
}

/** Только detail=1 у админа: локальные ресурсы, обслуживание и сервисы. */
export interface FleetAdminDetails {
  hostname: string;
  publicUrl: string;
  disk: { freeMb: number; freePct: number; totalMb: number } | null;
  process: { uptimeSec: number; rssMb: number; heapUsedMb: number; node: string; pid: number };
  db: {
    connections: number | null;
    sizeMb: number | null;
    version: string | null;
    replicas: number | null;
    replicaMaxLagMb: number | null;
  };
  maintenance: {
    available: boolean;
    stateDir: string;
    logPath: string;
    updateLockPath: string;
    selfHealLockPath: string;
    lastApplyAt: string | null;
    blockUntil: string | null;
    blocked: boolean;
    updateLock: { path: string; exists: boolean; modifiedAt: string | null; size: number | null };
    selfHealLock: { path: string; exists: boolean; modifiedAt: string | null; size: number | null };
    logTail: string[];
    note: string;
  };
  parserBot: {
    url: string;
    online: boolean;
    latencyMs: number | null;
    version: string | null;
    parsers: number | null;
    vkConfigured: boolean;
    checkedAt: string;
  };
  commands: Array<{ id: string; label: string; command: string; hint: string }>;
}

/** Санитизированный статус флота: серверы, БД и сборщик прошивок. */
export interface FleetStatus {
  servers: FleetServerStatus[];
  builder: {
    available: boolean;
    boards: string[];
    queue: { active: number; queued: number };
  };
  /** Сервер, который отвечает на этот запрос. */
  session?: { current: string };
  /** Какие серверы сейчас доступны пользователю через общий адрес. */
  access?: { available: string[]; degraded: string[]; unavailable: string[] };
  /** Сводка кластера БД по ответам Patroni. */
  dbCluster?: { members: number | null; patroniReachable: number; serversSeeingLeader: number };
  checkedAt?: string;
  /** Только detail=1: адреса и здоровье сборщиков. */
  builderTargets?: FleetBuilderTarget[];
  /** Только detail=1 у админа. */
  detail?: FleetAdminDetails;
}

export const api = {
  /* ---- auth ---- */
  async register(input: {
    email: string;
    username: string;
    password: string;
    displayName?: string;
    device: {
      deviceId: string;
      deviceName: string;
      platform: string;
      identityPub: string;
      ecdhPub: string;
      signedPrekey: string;
      prekeySig: string;
      prekeys: string[];
    };
  }) {
    return req<{ user: User; deviceId: string; accessToken: string; refreshToken: string; expiresIn: number }>(
      '/v1/auth/register',
      { method: 'POST', body: JSON.stringify(input) },
    );
  },

  async login(input: { login: string; password: string; device: Record<string, unknown> }) {
    return req<{ user: User; deviceId: string; accessToken: string; refreshToken: string; expiresIn: number }>(
      '/v1/auth/login',
      { method: 'POST', body: JSON.stringify(input) },
    );
  },

  resendVerify: (email: string) =>
    req<{ ok: true }>('/v1/auth/resend-verify', { method: 'POST', body: JSON.stringify({ email }) }),
  resetRequest: (email: string) =>
    req<{ ok: true; devCode?: string }>('/v1/auth/reset/request', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),
  resetConfirm: (email: string, code: string, password: string) =>
    req<{ ok: true }>('/v1/auth/reset/confirm', {
      method: 'POST',
      body: JSON.stringify({ email, code, password }),
    }),

  refresh: (refreshToken: string) =>
    req<{ accessToken: string; refreshToken: string; expiresIn: number }>('/v1/auth/refresh', {
      method: 'POST',
      body: JSON.stringify({ refreshToken }),
    }),

  /* ---- push-уведомления ---- */
  registerPushToken: (input: { token: string; platform: 'ios' | 'android' | 'web'; deviceId?: string }) =>
    req<{ ok: true }>('/v1/push/token', { method: 'POST', body: JSON.stringify(input) }),
  unregisterPushToken: (token: string) =>
    req<{ ok: true }>('/v1/push/token', { method: 'DELETE', body: JSON.stringify({ token }) }),
  getPushPreferences: () => req<PushPreferences>('/v1/push/preferences'),
  /** Частичное обновление: отсутствующие поля сервер сохраняет как есть. */
  setPushPreferences: (patch: Partial<PushPreferences>) =>
    req<{ ok: true } & PushPreferences>('/v1/push/preferences', {
      method: 'POST',
      body: JSON.stringify(patch),
    }),
  pushHistory: () => req<any[]>('/v1/notifications'),
  pendingNotifications: (platform: string, deviceId?: string) =>
    req<any[]>(
      `/v1/notifications/pending?platform=${encodeURIComponent(platform)}${deviceId ? `&deviceId=${encodeURIComponent(deviceId)}` : ''}`,
    ),
  markNotificationDelivered: (id: string) =>
    req<{ ok: true }>(`/v1/notifications/${encodeURIComponent(id)}/delivered`, { method: 'POST' }),

  logout: (refreshToken?: string) => req('/v1/auth/logout', { method: 'POST', body: JSON.stringify({ refreshToken }) }),

  verifyEmail: (email: string, code: string) =>
    req('/v1/auth/verify-email', { method: 'POST', body: JSON.stringify({ email, code }) }),

  checkUsername: (username: string) =>
    req<{ available: boolean }>(`/v1/auth/check-username?username=${encodeURIComponent(username)}`),

  /* ---- profile ---- */
  me: () => req<User>('/v1/me'),
  patchMe: (
    input:
      | {
          displayName?: string;
          bio?: string;
          /** Короткий статус профиля (до 80 символов); пустая строка — сброс. */
          status?: string;
          invitePrivacy?: 'everyone' | 'shared' | 'chat' | 'nobody';
          callPrivacy?: 'everyone' | 'chats' | 'nobody';
          notifyGroupCalls?: boolean;
          notifyGroupCallsInApp?: boolean;
          links?: ProfileLink[];
          location?: string;
          birthday?: string | null;
          banner?: string;
          lastSeenVisibility?: LastSeenVisibility;
          bioVisibility?: BioVisibility;
          themeName?: string;
          accentName?: string;
          locale?: string;
          mutedChats?: string[];
          searchHistory?: SearchHistoryEntry[];
          chatFolders?: ChatFoldersConfig;
        }
      | string,
  ) =>
    req('/v1/me', {
      method: 'PATCH',
      body: JSON.stringify(typeof input === 'string' ? { displayName: input } : input),
    }),
  /** BlurHash аватарки: Hub прикладывает его ко всем ответам, где она встречается. */
  putMediaBlur: (input: { objectId: string; blur: string }) =>
    req<{ ok: true }>('/v1/media/blur', { method: 'POST', body: JSON.stringify(input) }),
  /** Сохранить аватар: клиент уже загрузил шифротекст, Hub хранит ключ и mime. */
  putAvatar: (input: { objectId: string; key: string; mime: string }) =>
    req<{ avatar: AvatarInfo }>('/v1/me/avatar', { method: 'PUT', body: JSON.stringify(input) }),
  deleteAvatar: () => req<{ ok: true }>('/v1/me/avatar', { method: 'DELETE' }),
  /** Фон профиля. */
  putBackground: (input: { objectId: string; key: string; mime: string }) =>
    req<{ background: AvatarInfo }>('/v1/me/background', { method: 'PUT', body: JSON.stringify(input) }),
  deleteBackground: () => req<{ ok: true }>('/v1/me/background', { method: 'DELETE' }),
  /** Закрепить канал/группу в профиле (null — открепить). */
  setFeaturedChat: (chatId: string | null) =>
    req<{ featuredChat: FeaturedChat | null }>('/v1/me/featured-chat', {
      method: 'PUT',
      body: JSON.stringify({ chatId }),
    }),
  recentPresence: () =>
    req<{ users: { username: string; online: boolean; lastSeenAt: string | null }[] }>('/v1/presence/recent'),
  userProfile: (username: string) => req<UserProfile>('/v1/users/' + encodeURIComponent(username) + '/profile'),
  setBlock: (username: string, blocked: boolean) =>
    req<{ blocked: boolean }>(`/v1/users/${encodeURIComponent(username)}/block`, {
      method: blocked ? 'POST' : 'DELETE',
    }),
  myBlocked: () => req<BlockedUser[]>('/v1/me/blocked'),
  reportUser: (username: string, reason: string, note?: string) =>
    req<{ ok: true }>(`/v1/users/${encodeURIComponent(username)}/report`, {
      method: 'POST',
      body: JSON.stringify({ reason, note }),
    }),
  changePassword: (oldPassword: string, newPassword: string) =>
    req<{ ok: boolean }>('/v1/auth/password', { method: 'POST', body: JSON.stringify({ oldPassword, newPassword }) }),
  changeUsername: (username: string) =>
    req<{ username: string; canChangeAt: string }>('/v1/me/username', {
      method: 'POST',
      body: JSON.stringify({ username }),
    }),
  listDevices: (token: string) =>
    req<{ id: string; name: string; platform: string; created_at: string }[]>('/v1/me/devices', {
      method: 'GET',
      headers: { authorization: `Bearer ${token}` },
    }),
  revokeDevice: (id: string) => req(`/v1/me/devices/${id}`, { method: 'DELETE' }),
  /* ---- устройства и сеансы ---- */
  listSessions: () => req<{ sessions: AccountSession[] }>('/v1/me/sessions'),
  revokeSession: (id: string) =>
    req<{ ok: true; revoked: number; tokens: number }>(`/v1/me/sessions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  /** exceptCurrent=true (по умолчанию) оставляет текущее устройство. */
  revokeOtherSessions: (exceptCurrent = true) =>
    req<{ ok: true; revoked: number }>('/v1/me/sessions/revoke-all', {
      method: 'POST',
      body: JSON.stringify({ exceptCurrent }),
    }),
  loginHistory: (limit = 20) => req<{ events: LoginEvent[] }>(`/v1/me/login-history?limit=${limit}`),
  /** Удаление аккаунта; пароль подтверждает необратимое действие. */
  deleteAccount: (password: string) =>
    req<{ ok: true }>('/v1/me', { method: 'DELETE', body: JSON.stringify({ password }) }),

  /* ---- ключевой материал ---- */
  getBundle: (username: string) =>
    req<{ userId: string; username: string; accountPub?: string; devices: BundleDevice[] }>(
      `/v1/users/${encodeURIComponent(username)}/bundle`,
    ),
  myChatKeys: (chatId: string) => req<DeviceKeyRow[]>(`/v1/chats/${chatId}/keys`),
  missingKeys: (chatId: string) => req<MissingKeyDevice[]>(`/v1/chats/${chatId}/missing-keys`),
  uploadChatKeys: (chatId: string, keys: { deviceId: string; wrappedKey: string }[]) =>
    req(`/v1/chats/${chatId}/keys`, { method: 'POST', body: JSON.stringify({ keys }) }),

  /* ---- серверный ключ чата (основной режим) ---- */
  chatKey: (chatId: string, version?: number) =>
    req<{ key: string; version: number; rotatedAt: string }>(
      `/v1/chats/${chatId}/key${version !== undefined ? `?version=${version}` : ''}`,
    ),
  pinMessage: (chatId: string, messageId: string | null) =>
    req<{ ok: true }>(`/v1/chats/${chatId}/pin`, { method: 'POST', body: JSON.stringify({ messageId }) }),
  typing: (chatId: string) =>
    req<{ ok: true }>(`/v1/chats/${chatId}/typing`, { method: 'POST', body: JSON.stringify({}) }),
  setReaction: (chatId: string, messageId: string, emoji: string) =>
    req<MessageReaction[]>(`/v1/chats/${chatId}/messages/${messageId}/reactions`, {
      method: 'PUT',
      body: JSON.stringify({ emoji }),
    }),
  votePoll: (chatId: string, messageId: string, choices: number[]) =>
    req<PollResults>(`/v1/chats/${chatId}/messages/${messageId}/vote`, {
      method: 'POST',
      body: JSON.stringify({ choices }),
    }),
  closePoll: (chatId: string, messageId: string) =>
    req<PollResults>(`/v1/chats/${chatId}/messages/${messageId}/poll/close`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  editMessage: (chatId: string, messageId: string, body: { objectId: string; nonce: string; header?: unknown }) =>
    req<{ ok: true }>(`/v1/chats/${chatId}/messages/${messageId}`, { method: 'PATCH', body: JSON.stringify(body) }),
  /** История правок сообщения (снимки предыдущих версий; только автору). */
  messageEdits: (chatId: string, messageId: string) =>
    req<MessageEditVersion[]>(`/v1/chats/${chatId}/messages/${messageId}/edits`),
  /** Кто отреагировал на сообщение, группами по эмодзи (участникам чата). */
  messageReactions: (chatId: string, messageId: string) =>
    req<MessageReactorGroup[]>(`/v1/chats/${chatId}/messages/${messageId}/reactions`),

  /* ---- ключи уровня аккаунта (мультиустройство) ---- */
  putAccountKey: (accountPub: string) =>
    req<{ ok: true }>('/v1/me/account-key', { method: 'PUT', body: JSON.stringify({ accountPub }) }),
  userAccountKey: (username: string) =>
    req<{ userId: string; username: string; accountPub: string }>(
      `/v1/users/${encodeURIComponent(username)}/account-key`,
    ),
  myAccountChatKeys: (chatId: string) => req<AccountKeyRow[]>(`/v1/chats/${chatId}/account-keys`),
  accountMissing: (chatId: string) => req<AccountMissingUser[]>(`/v1/chats/${chatId}/account-missing`),
  uploadAccountChatKeys: (chatId: string, keys: { userId: string; wrappedKey: string }[]) =>
    req(`/v1/chats/${chatId}/account-keys`, { method: 'POST', body: JSON.stringify({ keys }) }),

  /* ---- объекты: 2-фазная загрузка прямо на узлы ---- */
  async objectInit(
    size: number,
    sha256: string,
  ): Promise<{
    id: string;
    sizeBytes: number;
    sha256: string;
    replicasDesired: number;
    replicas: { index: number; nodeId: string; url: string; ticket: string }[];
  }> {
    return req<{
      id: string;
      sizeBytes: number;
      sha256: string;
      replicasDesired: number;
      replicas: { index: number; nodeId: string; url: string; ticket: string }[];
    }>('/v1/objects/init', { method: 'POST', body: JSON.stringify({ size, sha256 }) });
  },

  objectCommit: (id: string, replicas: { index: number; nodeId: string; size: number; sha256: string }[]) =>
    req<UploadedObject>(`/v1/objects/${id}/commit`, {
      method: 'POST',
      body: JSON.stringify({ replicas }),
    }),

  objectRoutes: (id: string) => req<ObjectRoutes>(`/v1/objects/${id}`),

  async putFragment(url: string, ticket: string, bytes: Uint8Array): Promise<{ size: number; sha256: string } | null> {
    // RN (Hermes) принимает ArrayBuffer, web — и Uint8Array
    const body: BodyInit =
      Platform.OS === 'web' ? (bytes as unknown as BodyInit) : (bytes.slice().buffer as unknown as BodyInit);
    beginRequest();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 25_000) : null;
    try {
      const res = await fetch(nodeUrl(url), {
        method: 'PUT',
        headers: { 'content-type': 'application/octet-stream', 'x-sg-ticket': ticket },
        body,
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (!res.ok) return null;
      const data = (await res.json().catch(() => ({}))) as { size?: number; sha256?: string };
      return { size: data.size ?? bytes.length, sha256: data.sha256 ?? '' };
    } catch {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
      endRequest();
    }
  },

  async uploadObjectRelay(bytes: Uint8Array): Promise<UploadedObject> {
    // Резервный путь: Hub сам раскладывает объект на узлы. Нужен на native,
    // где прямое HTTP-подключение к узлам блокируется ATS/cleartext-политикой.
    const body: BodyInit =
      Platform.OS === 'web' ? (bytes as unknown as BodyInit) : (bytes.slice().buffer as unknown as BodyInit);
    beginRequest();
    try {
      const res = await fetch(`${apiBase}/v1/objects`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${session?.accessToken ?? ''}`,
          'content-type': 'application/octet-stream',
        },
        body,
      });
      const data = (await res.json().catch(() => null)) as
        (UploadedObject & { error?: string; message?: string }) | null;
      if (!res.ok || !data?.id) {
        throw new ApiError(
          res.status,
          data?.error ?? 'upload_failed',
          data?.message ?? 'Не удалось загрузить объект на сервер.',
        );
      }
      return data;
    } finally {
      endRequest();
    }
  },

  async fetchFragment(fragment: { url: string; ticket: string }): Promise<Uint8Array> {
    beginRequest();
    try {
      const res = await fetch(nodeUrl(fragment.url), { headers: { 'x-sg-ticket': fragment.ticket } });
      if (!res.ok) throw new ApiError(res.status, 'node_error', `node returned ${res.status}`);
      const buf = await res.arrayBuffer();
      return new Uint8Array(buf);
    } finally {
      endRequest();
    }
  },

  searchUsers: (q: string) =>
    req<SearchUser[]>(`/v1/users/search?q=${encodeURIComponent(q)}`).catch(async (error) => {
      // Hub недоступен ни напрямую, ни через шлюз: спрашиваем телефоны кластера.
      if (useStore.getState().transportOnline || !useStore.getState().transportModule) throw error;
      return (await import('../modules/meshPeer')).peerSearch(q);
    }),

  proxyObject: (id: string) => `${BASE}/v1/objects/${id}/proxy`,

  /* ---- чаты ---- */
  listChats: (archived = false) => req<Chat[]>(`/v1/chats${archived ? '?archived=1' : ''}`),
  getChat: (id: string) => req<Chat>(`/v1/chats/${id}`),
  /** Архивировать/вернуть из архива (персональный флаг участника). */
  setChatArchived: (id: string, archived: boolean) =>
    req<{ ok: true }>(`/v1/chats/${id}/archive`, { method: 'POST', body: JSON.stringify({ archived }) }),
  createChat: (input: {
    type: ChatKind;
    username?: string;
    title?: string;
    isPublic?: boolean;
    visibility?: ChatVisibility;
    description?: string;
    members?: string[];
    keys?: { deviceId: string; wrappedKey: string }[];
    encryption?: ChatEncryption;
  }) => req<Chat>('/v1/chats', { method: 'POST', body: JSON.stringify(input) }),
  joinChat: (id: string) =>
    req<{ status: 'joined' | 'requested'; chatId: string }>(`/v1/chats/${id}/join`, { method: 'POST' }),
  leaveChat: (id: string) => req<{ ok: true }>(`/v1/chats/${id}/leave`, { method: 'POST' }),
  /** scope: 'all' — удалить у всех (хранится на сервере 7 дней), 'me' — только у себя (на сервере сохраняется). */
  deleteChat: (id: string, scope: 'all' | 'me' = 'all') =>
    req<{ ok: true }>(`/v1/chats/${id}?scope=${scope}`, { method: 'DELETE' }),

  /* ---- группы/каналы: настройки, права, роли ---- */
  patchChat: (id: string, input: { title?: string; description?: string; visibility?: ChatVisibility }) =>
    req<Chat>(`/v1/chats/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),
  /** Медленный режим группы (PATCH /chats/:id/settings, только группы). */
  setChatSlowmode: (id: string, slowmodeSeconds: number) =>
    req<Chat>(`/v1/chats/${id}/settings`, { method: 'PATCH', body: JSON.stringify({ slowmodeSeconds }) }),
  getChatPermissions: (id: string) => req<ChatPermissions & { myRole: ChatRole }>(`/v1/chats/${id}/permissions`),
  setChatPermissions: (
    id: string,
    input: { admin?: Partial<ChatPermissionSet>; moderator?: Partial<ChatPermissionSet> },
  ) =>
    req<ChatPermissions & { myRole: ChatRole }>(`/v1/chats/${id}/permissions`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
  setMemberRole: (id: string, userId: string, role: 'admin' | 'moderator' | 'member') =>
    req<{ ok: true; role: ChatRole }>(`/v1/chats/${id}/members/${userId}/role`, {
      method: 'POST',
      body: JSON.stringify({ role }),
    }),
  removeMember: (id: string, userId: string) =>
    req<{ ok: true }>(`/v1/chats/${id}/members/${userId}`, { method: 'DELETE' }),
  transferOwnership: (id: string, userId: string) =>
    req<{ ok: true }>(`/v1/chats/${id}/transfer`, { method: 'POST', body: JSON.stringify({ userId }) }),

  /* ---- пригласительные ссылки ---- */
  chatInvites: (id: string) => req<InviteLink[]>(`/v1/chats/${id}/invites`),
  createInvite: (
    id: string,
    input: { role?: 'member' | 'moderator' | 'admin'; expiresInHours?: number | null; maxUses?: number | null } = {},
  ) =>
    req<Omit<InviteLink, 'createdAt' | 'revokedAt'>>(`/v1/chats/${id}/invites`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  revokeInvite: (id: string, inviteId: string) =>
    req<{ ok: true }>(`/v1/chats/${id}/invites/${inviteId}`, { method: 'DELETE' }),
  invitePreview: (token: string) => req<InvitePreview>(`/v1/invites/${encodeURIComponent(token)}`),
  joinInvite: (token: string) =>
    req<{ status: 'joined' | 'requested'; chatId: string }>(`/v1/invites/${encodeURIComponent(token)}/join`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  /* ---- аватар группы/канала ---- */
  /** Сохранить аватар чата (объект уже загружен на узлы). */
  setChatAvatar: (id: string, input: { objectId: string; key: string; mime: string }) =>
    req<Chat>(`/v1/chats/${id}/avatar`, { method: 'POST', body: JSON.stringify(input) }),
  deleteChatAvatar: (id: string) => req<Chat>(`/v1/chats/${id}/avatar`, { method: 'DELETE' }),
  /* ---- фон чата ---- */
  setChatBackground: (id: string, input: { objectId: string; key: string; mime: string }) =>
    req<Chat>(`/v1/chats/${id}/background`, { method: 'PUT', body: JSON.stringify(input) }),
  deleteChatBackground: (id: string) => req<Chat>(`/v1/chats/${id}/background`, { method: 'DELETE' }),

  /** Постоянная ссылка-приглашение публичной группы/канала (доступна участникам). */
  chatShareLink: (id: string) => req<{ token: string }>(`/v1/chats/${id}/share-link`),
  /** Кандидаты на приглашение: собеседники или поиск, с учётом их приватности. */
  inviteCandidates: (id: string, q = '') =>
    req<
      Array<{
        userId: string;
        username: string;
        displayName: string;
        avatar: AvatarInfo | null;
        /** Кандидат — бот (добавлять ботов в чат может только администрация). */
        isBot?: boolean;
        invitable: boolean;
        reason: string;
      }>
    >(`/v1/chats/${id}/invite-candidates${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  directInvite: (id: string, username: string) =>
    req<{ ok: true; chatId: string; added: boolean }>(`/v1/chats/${id}/invite`, {
      method: 'POST',
      body: JSON.stringify({ username }),
    }),

  /* ---- заявки на вступление ---- */
  joinRequests: (id: string, status: 'pending' | 'all' = 'pending') =>
    req<JoinRequest[]>(`/v1/chats/${id}/requests?status=${encodeURIComponent(status)}`),
  approveRequest: (id: string, userId: string) =>
    req<{ ok: true; status: string }>(`/v1/chats/${id}/requests/${userId}/approve`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  rejectRequest: (id: string, userId: string) =>
    req<{ ok: true; status: string }>(`/v1/chats/${id}/requests/${userId}/reject`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  /* ---- блокировки и журнал ---- */
  chatBans: (id: string) => req<ChatBanInfo[]>(`/v1/chats/${id}/bans`),
  banMember: (id: string, input: { userId: string; reason?: string; durationHours?: number }) =>
    req<{ ok: true }>(`/v1/chats/${id}/bans`, { method: 'POST', body: JSON.stringify(input) }),
  unbanMember: (id: string, userId: string) =>
    req<{ ok: true }>(`/v1/chats/${id}/bans/${userId}`, { method: 'DELETE' }),
  /* ---- заглушения (mute) ---- */
  chatMutes: (id: string) => req<ChatMuteInfo[]>(`/v1/chats/${id}/mutes`),
  muteMember: (id: string, userId: string, input: { minutes: number; reason?: string }) =>
    req<{ ok: true; userId: string; until: string }>(`/v1/chats/${id}/members/${userId}/mute`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  unmuteMember: (id: string, userId: string) =>
    req<{ ok: true; userId: string }>(`/v1/chats/${id}/members/${userId}/mute`, { method: 'DELETE' }),
  chatAudit: (id: string) => req<ChatAuditEntry[]>(`/v1/chats/${id}/audit`),

  listMessages: (chatId: string, params: { before?: number; after?: number; limit?: number } = {}) => {
    const qs = new URLSearchParams();
    if (params.before) qs.set('before', String(params.before));
    if (params.after) qs.set('after', String(params.after));
    qs.set('limit', String(params.limit ?? 50));
    return req<Envelope[]>(`/v1/chats/${chatId}/messages?${qs.toString()}`);
  },
  getMessage: (chatId: string, messageId: string) => req<Envelope>(`/v1/chats/${chatId}/messages/${messageId}`),

  /** «Общие медиа»: медиа/файлы/голосовые/ссылки чата с пагинацией по beforeSeq. */
  getChatMedia: (
    chatId: string,
    params: { kind: ChatMediaKind; q?: string; beforeSeq?: number; limit?: number } = { kind: 'media' },
  ) => {
    const qs = new URLSearchParams();
    qs.set('kind', params.kind);
    if (params.q) qs.set('q', params.q);
    if (params.beforeSeq) qs.set('beforeSeq', String(params.beforeSeq));
    qs.set('limit', String(params.limit ?? 30));
    return req<ChatMediaResponse>(`/v1/chats/${chatId}/media?${qs.toString()}`);
  },

  sendMessage: (
    chatId: string,
    body: {
      objectId: string;
      nonce: string;
      header?: unknown;
      kind?: string;
      clientId?: string;
      replyTo?: string;
      /** Опубликовать от имени канала (только каналы с правом publish). */
      asChannel?: boolean;
    },
  ) => req<Envelope>(`/v1/chats/${chatId}/messages`, { method: 'POST', body: JSON.stringify(body) }),

  /**
   * Переслать опрос: Hub создаёт копию-ссылку на оригинал (origin), поэтому
   * статистика и голоса живут в оригинальном сообщении.
   */
  forwardPoll: (chatId: string, messageId: string, toChatId: string, clientId?: string) =>
    req<{ ok: true; duplicate?: boolean; chatId: string; messageId: string; seq: number; createdAt: string }>(
      `/v1/chats/${chatId}/messages/${messageId}/forward`,
      { method: 'POST', body: JSON.stringify({ toChatId, ...(clientId ? { clientId } : {}) }) },
    ),

  postReceipt: (chatId: string, messageId: string) =>
    req(`/v1/chats/${chatId}/messages/${messageId}/receipt`, { method: 'POST', body: JSON.stringify({}) }),

  /** Голосовое прослушано (≥90%): отдельная квитанция, не «прочитано». */
  markPlayed: (chatId: string, messageId: string) =>
    req(`/v1/chats/${chatId}/messages/${messageId}/played`, { method: 'POST', body: JSON.stringify({}) }),

  /** Поделиться локально сделанной расшифровкой голосового (только серверные чаты). */
  postMessageTranscript: (chatId: string, messageId: string, body: { text: string; lang?: string }) =>
    req<{ ok: true }>(`/v1/chats/${chatId}/messages/${messageId}/transcript`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  /** Отметить сообщение просмотренным; возвращает актуальное число просмотров. */
  markMessageView: (chatId: string, messageId: string) =>
    req<{ ok: true; views: number }>(`/v1/chats/${chatId}/messages/${messageId}/view`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  markRead: (chatId: string, seq: number) =>
    req(`/v1/chats/${chatId}/read`, { method: 'POST', body: JSON.stringify({ seq }) }),

  deleteMessage: (chatId: string, messageId: string, scope: 'me' | 'all' = 'all') =>
    req(`/v1/chats/${chatId}/messages/${messageId}?scope=${scope}`, { method: 'DELETE' }),

  /** Отмена «удалить у меня»: снять свою строку message_hidden (undo тоста). */
  unhideMessage: (chatId: string, messageId: string) =>
    req<{ ok: true; restored: boolean }>(`/v1/chats/${chatId}/messages/${messageId}/unhide`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  /* ---- каналы ---- */
  listChannels: (search = '') => req<ChannelSummary[]>(`/v1/channels?search=${encodeURIComponent(search)}`),
  /** Глобальный поиск каналов по названию/описанию (pg_trgm на Hub). */
  searchChannels: (q: string, limit = 20) =>
    req<ChannelSearchHit[]>(`/v1/channels/search?q=${encodeURIComponent(q)}&limit=${limit}`),
  searchGroups: (search = '') => req<GroupSummary[]>(`/v1/groups?search=${encodeURIComponent(search)}`),
  mySubscriptions: () => req<Chat[]>('/v1/channels/subscriptions'),
  createChannel: (title: string) => req<Chat>('/v1/channels', { method: 'POST', body: JSON.stringify({ title }) }),
  subscribe: (id: string) =>
    req<Chat | { status: 'requested'; chatId: string }>(`/v1/channels/${id}/subscribe`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  unsubscribe: (id: string) => req(`/v1/channels/${id}/subscribe`, { method: 'DELETE' }),

  /* ---- перевод сообщений ---- */
  /** Перевод текста сервером Hub (провайдер задаётся в окружении сервера). */
  translate: (input: { text: string; to: string; from?: string }) =>
    req<{ text: string; to: string; from: string | null; detected: string | null; provider: string | null; cached: boolean }>(
      '/v1/translate',
      { method: 'POST', body: JSON.stringify(input) },
    ),
  /** Доступен ли перевод на этом сервере (провайдер не раскрывается клиенту). */
  translateStatus: () =>
    req<{ available: boolean; provider: string | null; maxChars: number }>('/v1/translate/status'),

  /* ---- комментарии под постами каналов ---- */
  channelComments: (chatId: string, messageId: string) =>
    req<ChannelComment[]>(`/v1/chats/${chatId}/posts/${messageId}/comments`),
  createChannelComment: (
    chatId: string,
    messageId: string,
    input: { objectId: string; nonce: string; header?: unknown; parentCommentId?: string | null },
  ) =>
    req<ChannelComment>(`/v1/chats/${chatId}/posts/${messageId}/comments`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  deleteChannelComment: (chatId: string, messageId: string, commentId: string) =>
    req<{ ok: true }>(`/v1/chats/${chatId}/posts/${messageId}/comments/${commentId}`, { method: 'DELETE' }),
  /** Очередь модерации комментариев канала: все посты, свежие первыми. */
  channelCommentsReview: (chatId: string, filter: 'all' | 'hidden' | 'visible' = 'all') =>
    req<ChannelCommentReview[]>(
      `/v1/chats/${chatId}/comments/review?filter=${encodeURIComponent(filter)}`,
    ),
  /** Мягко скрыть комментарий (модерация канала). */
  hideChannelComment: (chatId: string, messageId: string, commentId: string) =>
    req<{ ok: true; hidden: boolean }>(
      `/v1/chats/${chatId}/posts/${messageId}/comments/${commentId}/hide`,
      { method: 'POST' },
    ),
  /** Вернуть скрытый комментарий в обсуждение. */
  unhideChannelComment: (chatId: string, messageId: string, commentId: string) =>
    req<{ ok: true; hidden: boolean }>(
      `/v1/chats/${chatId}/posts/${messageId}/comments/${commentId}/hide`,
      { method: 'DELETE' },
    ),
  /** Сводка и посты канала за 7/30/90 дней (владелец и администраторы). */
  channelStats: (chatId: string, days: 7 | 30 | 90 = 7) =>
    req<ChannelStats>(`/v1/chats/${chatId}/stats?days=${days}`),
  /** Реакция на комментарий: POST ставит, DELETE снимает; ответ — агрегаты. */
  addChannelCommentReaction: (chatId: string, messageId: string, commentId: string, emoji: string) =>
    req<CommentReaction[]>(
      `/v1/chats/${chatId}/posts/${messageId}/comments/${commentId}/reactions`,
      { method: 'POST', body: JSON.stringify({ emoji }) },
    ),
  removeChannelCommentReaction: (chatId: string, messageId: string, commentId: string, emoji: string) =>
    req<CommentReaction[]>(
      `/v1/chats/${chatId}/posts/${messageId}/comments/${commentId}/reactions`,
      { method: 'DELETE', body: JSON.stringify({ emoji }) },
    ),

  /* ---- лента ---- */
  /** Лента постов каналов: opaque-курсор из ответа передаётся обратно как ?cursor=.
   *  limit необязателен: фоновая загрузка первой страницы просит 5 постов,
   *  остальные страницы идут с серверным размером. Форма ответа не контрактная:
   *  экран /feed нормализует её защитно (feedTypes). */
  feed: (cursor?: string, limit?: number) => {
    const params: string[] = [];
    if (cursor) params.push(`cursor=${encodeURIComponent(cursor)}`);
    if (limit !== undefined && Number.isFinite(limit)) {
      params.push(`limit=${Math.max(1, Math.min(60, Math.floor(limit)))}`);
    }
    return req<{ items?: unknown[]; posts?: unknown[]; nextCursor?: string | null; cursor?: string | null }>(
      `/v1/feed${params.length ? `?${params.join('&')}` : ''}`,
    );
  },
  /** Поиск по тексту постов каналов и по каналам: форма нормализуется в feedTypes. */
  feedSearch: (q: string, limit = 20) =>
    req<{ posts?: unknown[]; channels?: unknown[] }>(
      `/v1/feed/search?q=${encodeURIComponent(q)}&limit=${limit}`,
    ),

  /* ---- esp32 модули ---- */
  pairModule: (input: {
    hardwareId?: string;
    boardUuid?: string;
    /** BLE MAC — алиас для сопоставления с Wi-Fi MAC. */
    bleMac?: string;
    /** 8-значный публичный ID из INFO модуля. */
    publicId?: string;
    role?: ModuleRole | string;
    transport?: ModuleTransport | string;
    moduleType?: string;
    isPublic?: boolean;
    kind?: string;
    firmware?: string;
    battery?: number;
    board?: string;
    firmwareConfig?: unknown;
  }) =>
    req<ModulePairResponse>('/v1/modules/pair', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  listModules: () => req<ModuleRow[]>('/v1/modules'),
  /** Реестр устройств по mesh_addr (MAC) для отладки идентичности. */
  listMeshDevices: () =>
    req<
      Array<{
        id: string;
        meshAddr: string;
        bleMac?: string;
        publicId?: string;
        role?: string;
        transport?: string;
        kind?: string;
        status?: string;
        lastSeenAt?: string | null;
        clusterId?: string;
        border?: boolean;
        transports?: string[];
        neighbors?: number;
        firmware?: string;
      }>
    >('/v1/devices'),
  /** Агрегат mesh-сети: кластеры, RSSI, хендоверы, outbox. */
  meshNetwork: () =>
    req<{
      clusters: Array<{ clusterId: string; modules: number; avgRssi: number; handovers: number }>;
      onlineModules: number;
      handoversLastHour: number;
      maxOutboxDepth: number;
    }>('/v1/mesh/network'),
  /** Батчевый приём подписанных офлайн-пакетов (ESK). */
  flushOfflineBatch: (
    packets: Array<{
      clientId: string;
      chatId: string;
      createdAt: string;
      payloadHash: string;
      ephemeralPubkey: string;
      signature: string;
    }>,
  ) =>
    req<{
      ok: boolean;
      accepted: number;
      rejected: Array<{ clientId: string; reason: string }>;
    }>('/v1/mesh/outbox/flush', {
      method: 'POST',
      body: JSON.stringify({ packets }),
    }),
  /**
   * Добавить подготовленный модуль по 8-значному ID.
   * 404 означает «модуль ещё не появился в сети» — ConnectModuleFlow
   * опрашивает повторно каждые 3 секунды до 60 секунд.
   */
  claimModule: (publicId: string) =>
    req<ModuleClaimResponse>('/v1/modules/claim', {
      method: 'POST',
      body: JSON.stringify({ publicId }),
    }),
  /* ---- заявки на перенос модулей ---- */
  listModuleTransfers: () => req<ModuleTransfersResponse>('/v1/modules/transfers'),
  requestModuleTransfer: (id: string, target: { username?: string; userId?: string }) =>
    req<{
      ok: true;
      transferId: string;
      moduleId: string;
      status: string;
      to: { id: string; username: string };
    }>(`/v1/modules/${encodeURIComponent(id)}/transfer`, {
      method: 'POST',
      body: JSON.stringify(target),
    }),
  acceptModuleTransfer: (id: string) =>
    req<{ ok: true; transferId: string; moduleId: string; status: string }>(
      `/v1/modules/transfers/${encodeURIComponent(id)}/accept`,
      { method: 'POST', body: JSON.stringify({}) },
    ),
  declineModuleTransfer: (id: string) =>
    req<{ ok: true; transferId: string; status: string }>(`/v1/modules/transfers/${encodeURIComponent(id)}/decline`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  cancelModuleTransfer: (id: string) =>
    req<{ ok: true; transferId: string; status: string }>(`/v1/modules/transfers/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  /** Параметры единой глобальной mesh-сети (только чтение из UI). */
  getModuleMesh: () => req<ModuleMesh>('/v1/modules/mesh'),
  /** Удалить shadow-запись «модуль привязан на другом устройстве». */
  dismissModuleShadow: (id: string) =>
    req<{ ok: true }>(`/v1/modules/shadows/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  /** Сообщить «это не я» — shadow-запись уходит в поддержку. */
  reportModuleShadow: (id: string) =>
    req<{ ok: true }>(`/v1/modules/shadows/${encodeURIComponent(id)}/report`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  getModule: (id: string) => req<ModuleRow>(`/v1/modules/${encodeURIComponent(id)}`),
  unbindModule: (id: string) => req(`/v1/modules/${id}`, { method: 'DELETE' }),
  attachModule: (id: string, transport: 'ble' | 'usb') =>
    req<{ ok: boolean; attached: boolean; transport: string }>(`/v1/modules/${id}/attach`, {
      method: 'POST',
      body: JSON.stringify({ transport }),
    }),
  detachModule: (id: string) => req<{ ok: boolean; attached: boolean }>(`/v1/modules/${id}/detach`, { method: 'POST' }),
  blockModule: (id: string, reason?: string) =>
    req<{ ok: boolean; blocked: boolean; blockReason: string }>(`/v1/modules/${id}/block`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  unblockModule: (id: string) =>
    req<{ ok: boolean; blocked: boolean }>(`/v1/modules/${id}/unblock`, { method: 'POST' }),
  moduleNeighbors: (id: string) => req<MeshNeighbor[]>(`/v1/modules/${id}/neighbors`),
  moduleOta: (id: string, buildId?: string) =>
    req<{ ok: boolean; jobId: string; version: string }>(`/v1/modules/${encodeURIComponent(id)}/ota`, {
      method: 'POST',
      body: JSON.stringify(buildId ? { buildId } : {}),
    }),
  moduleOtaStatus: (id: string) =>
    req<{
      job: null | {
        id: string;
        status: string;
        progress: number;
        error: string | null;
        version: string;
        sizeBytes: number;
        sha256: string;
        url: string;
        createdAt: string;
        updatedAt: string;
      };
    }>(`/v1/modules/${encodeURIComponent(id)}/ota`),
  moduleFirmwareConfig: (id: string) =>
    req<{ ok: boolean; config: FirmwareConfig | null; board: string }>(
      `/v1/modules/${encodeURIComponent(id)}/firmware-config`,
    ),

  /* ---- серверная сборка прошивок ---- */
  buildFirmware: (config: FirmwareConfig) =>
    req<{ id: string; status: FirmwareBuildStatus; progress?: number; phase?: string }>('/v1/firmware/build', {
      method: 'POST',
      body: JSON.stringify({ config }),
    }),
  firmwareBuilds: () => req<FirmwareBuild[]>('/v1/firmware/builds'),
  firmwareBuild: (id: string) => req<FirmwareBuild>(`/v1/firmware/builds/${encodeURIComponent(id)}`),
  firmwareBuilderStatus: () => req<FirmwareBuilderStatus>('/v1/firmware/builder'),
  firmwareReleases: () => req<{ board: string; version: string; updatedAt: string }[]>('/v1/firmware/releases'),
  /** Прямая ссылка на .bin (токен в query, чтобы работал <a download>). */
  downloadFirmware: (id: string) => {
    const token = session?.accessToken ? `?access_token=${encodeURIComponent(session.accessToken)}` : '';
    return `${BASE}/v1/firmware/builds/${encodeURIComponent(id)}/download${token}`;
  },
  deleteFirmwareBuild: (id: string) =>
    req<{ ok: true }>(`/v1/firmware/builds/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  /* ---- админ (роль admin или x-admin-token) ---- */
  adminUsers: (q: string) =>
    req<
      {
        id: string;
        email: string;
        username: string;
        role: string;
        plan: string;
        status: string;
        used_bytes: number;
        quota_bytes: number;
        created_at: string;
      }[]
    >(`/v1/admin/users?q=${encodeURIComponent(q)}`),
  adminNodes: () =>
    req<
      {
        id: string;
        name: string;
        owner_id: string | null;
        owner_username: string | null;
        status: string;
        blocked_reason: string | null;
        public_url: string;
        subnet: string;
        last_ip: string;
        hw_hash: string;
        region: string;
        reputation: number;
        capacity_bytes: number;
        used_bytes: number;
        free_bytes: number;
        last_heartbeat_at: string | null;
        registered_at: string;
      }[]
    >('/v1/admin/nodes'),
  /** Плавный вывод системного узла: реплики переносятся, узел гасится. */
  adminDrainNode: (id: string) =>
    req<{ ok: true; status: string }>(`/v1/admin/nodes/${id}/drain`, { method: 'POST' }),
  adminModules: () =>
    req<
      {
        id: string;
        board_uuid: string;
        module_type: string;
        is_public: boolean;
        kind: string;
        owner_id: string;
        owner_username: string;
        status: string;
        blocked_reason: string | null;
        firmware: string;
        battery: number;
        gateway: boolean;
        neighbors: number;
        last_seen_at: string | null;
      }[]
    >('/v1/admin/modules'),
  adminSupportTickets: (status: SupportFilter = 'all') =>
    req<{ tickets: SupportTicket[] }>(`/v1/admin/support/tickets?status=${status}`),
  /** Ключ чата обращения (для расшифровки превью без входа в чат). */
  adminSupportKey: (chatId: string, version?: number) =>
    req<{ key: string; version: number }>(
      `/v1/admin/support/tickets/${chatId}/key${version !== undefined ? `?version=${version}` : ''}`,
    ),
  adminSupportOpen: (chatId: string) => req<Chat>(`/v1/admin/support/tickets/${chatId}/open`, { method: 'POST' }),
  adminSupportClose: (chatId: string) =>
    req<{ ok: true; changed: boolean }>(`/v1/admin/support/tickets/${chatId}/close`, { method: 'POST' }),
  adminSupportReopen: (chatId: string) =>
    req<{ ok: true; changed: boolean }>(`/v1/admin/support/tickets/${chatId}/reopen`, { method: 'POST' }),
  /** Чат поддержки текущего пользователя (создаётся при необходимости). */
  supportChat: () => req<Chat>('/v1/support'),
  adminChats: () =>
    req<
      {
        id: string;
        type: string;
        title: string;
        is_public: boolean;
        blocked_reason: string | null;
        owner_id: string;
        owner_username: string | null;
        members: number;
        messages: number;
      }[]
    >('/v1/admin/chats'),
  adminAudit: () =>
    req<
      {
        id: number;
        actor_id: string;
        actor: string;
        action: string;
        target: string;
        meta: unknown;
        created_at: string;
      }[]
    >('/v1/admin/audit'),
  adminOverview: () => req<AdminOverview>('/v1/admin/overview'),
  /* ------------------------------------------------ Магазин прошивок -- */
  fwStoreList: (opts: { chip?: string; q?: string; mine?: boolean } = {}) =>
    req<FwStoreItem[]>(
      `/v1/fw-store/items?chip=${encodeURIComponent(opts.chip ?? '')}&q=${encodeURIComponent(opts.q ?? '')}&mine=${opts.mine ? '1' : '0'}`,
    ),
  fwStoreUpload: (body: {
    title: string;
    description: string;
    chip: string;
    kind: 'source' | 'binary';
    version: string;
    isPublic: boolean;
    dataB64: string;
  }) => req<FwStoreItem>('/v1/fw-store/items', { method: 'POST', body: JSON.stringify(body) }),
  fwStoreDelete: (id: string) => req<{ ok: boolean }>(`/v1/fw-store/items/${id}`, { method: 'DELETE' }),
  fwStoreBuild: (id: string) =>
    req<{ ok: boolean; appBase64: string; appSha256: string; chip: string }>(`/v1/fw-store/items/${id}/build`, {
      method: 'POST',
      signal: AbortSignal.timeout(25 * 60 * 1000),
    }),
  fwStoreDownload: (id: string) =>
    req<{ dataB64: string; sha256: string; kind: string; chip: string }>(`/v1/fw-store/items/${id}/download`),
  /* ------------------------------------------------------------- Mini -- */
  miniApps: (q = '', category = '', offset = 0, sort = 'popular', limit = 60) =>
    req<{ apps: MiniApp[] }>(
      `/v1/mini/apps?q=${encodeURIComponent(q)}&sort=${sort}&limit=${limit}${category ? `&category=${category}` : ''}${offset ? `&offset=${offset}` : ''}`,
    ),
  miniStore: () => req<MiniStore>('/v1/mini/store'),
  adminMiniCollections: () => req<{ collections: MiniCollectionAdmin[] }>('/v1/admin/mini/collections'),
  adminMiniCollectionCreate: (body: { title: string; subtitle?: string; published?: boolean }) =>
    req<MiniCollectionAdmin>('/v1/admin/mini/collections', { method: 'POST', body: JSON.stringify(body) }),
  adminMiniCollectionUpdate: (
    id: string,
    body: { title?: string; subtitle?: string; published?: boolean; position?: number; appIds?: string[] },
  ) => req<MiniCollectionAdmin>(`/v1/admin/mini/collections/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  adminMiniCollectionDelete: (id: string) => req(`/v1/admin/mini/collections/${id}`, { method: 'DELETE' }),
  miniMy: () => req<{ apps: MiniApp[] }>('/v1/mini/my'),
  /** Сводка 7 дней по своим приложениям (запуски, люди, ошибки). */
  miniAnalyticsSummary: () => req<{ apps: MiniAnalyticsSummary[] }>('/v1/mini/analytics/summary'),
  /** Дневная аналитика приложения (владелец или админ), days 1…90. */
  miniAnalytics: (id: string, days = 30) => req<MiniAnalytics>(`/v1/mini/apps/${id}/analytics?days=${days}`),
  /** Сообщить об ошибке страницы мини-приложения: только короткий код, без текста. */
  miniAnalyticsReport: (id: string, kind: 'js_error' | 'load_error', code: string) =>
    req<{ ok: true }>(`/v1/mini/apps/${id}/analytics/report`, { method: 'POST', body: JSON.stringify({ kind, code }) }),
  miniCreate: (body: MiniAppInput) =>
    req<MiniApp & { secret: string }>('/v1/mini/apps', { method: 'POST', body: JSON.stringify(body) }),
  miniUpdate: (id: string, body: Partial<MiniAppInput>) =>
    req<MiniApp>(`/v1/mini/apps/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  miniRotateSecret: (id: string) => req<{ secret: string }>(`/v1/mini/apps/${id}/rotate-secret`, { method: 'POST' }),
  miniDelete: (id: string) => req(`/v1/mini/apps/${id}`, { method: 'DELETE' }),
  miniConsent: (id: string) => req<MiniConsent>(`/v1/mini/apps/${id}/consent`),
  miniConsentSave: (id: string, allow: string[], deny: string[]) =>
    req<{ granted: string[]; denied: string[] }>(`/v1/mini/apps/${id}/consent`, {
      method: 'POST',
      body: JSON.stringify({ allow, deny }),
    }),
  miniLaunch: (id: string, startParam?: string) =>
    req<MiniLaunch>(`/v1/mini/apps/${id}/launch`, {
      method: 'POST',
      ...(startParam ? { body: JSON.stringify({ startParam }) } : {}),
    }),
  miniCall: <T = Record<string, unknown>>(id: string, method: string, params: Record<string, unknown> = {}) =>
    req<T>(`/v1/mini/apps/${id}/call`, { method: 'POST', body: JSON.stringify({ method, ...params }) }),
  miniGrantChange: (id: string, allow: string[], deny: string[]) =>
    req<{ granted: string[]; denied: string[] }>(`/v1/mini/grants/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ allow, deny }),
    }),
  miniGrants: () =>
    req<{
      grants: {
        id: string;
        name: string;
        scopes: string[];
        denied: string[];
        declared: string[];
        granted_at: string;
      }[];
    }>('/v1/mini/grants'),
  miniRevoke: (id: string) => req(`/v1/mini/grants/${id}`, { method: 'DELETE' }),
  /* -------------------------------------------------------------- Боты -- */
  /** Мои боты (GET /v1/bots/my). Формы ответа Hub нормализуем к BotInfo[]. */
  botsMy: async (): Promise<BotInfo[]> => {
    const raw = await req<unknown>('/v1/bots/my');
    const list = Array.isArray(raw)
      ? raw
      : Array.isArray((raw as { bots?: unknown })?.bots)
        ? ((raw as { bots: unknown[] }).bots)
        : Array.isArray((raw as { items?: unknown })?.items)
          ? ((raw as { items: unknown[] }).items)
          : [];
    return list.map(normalizeBotInfo).filter((b): b is BotInfo => Boolean(b));
  },
  /**
   * Команды бота (GET /v1/bots/:botId/commands). Не-владелец допускается только
   * как участник чата с этим ботом — для него нужен ?chatId= (проверка членства на Hub).
   */
  botCommands: async (botId: string, chatId?: string): Promise<BotCommand[]> => {
    const raw = await req<unknown>(
      `/v1/bots/${encodeURIComponent(botId)}/commands${chatId ? `?chatId=${encodeURIComponent(chatId)}` : ''}`,
    );
    return normalizeBotCommands(raw);
  },
  botUpdate: (
    id: string,
    patch: {
      webhookUrl?: string | null;
      webhookSecret?: string | null;
      canReadAll?: boolean;
      commands?: BotCommand[];
      description?: string;
      welcomeText?: string | null;
      /** Меню-кнопка мини-приложения: {text, color} или null (снять). */
      menuButton?: { text?: string | null; color?: string | null; webAppUrl?: string | null } | null;
    },
  ) =>
    req<unknown>(`/v1/bots/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      // Hub читает canReadAllMessages (canReadAll как алиас не принимает).
      body: JSON.stringify({ ...patch, ...(patch.canReadAll !== undefined ? { canReadAllMessages: patch.canReadAll } : {}) }),
    }),
  /**
   * Аватар бота владельцем (POST /v1/bots/:botId/avatar): клиент уже загрузил
   * зашифрованное изображение объектом сессией владельца; Hub ставит его в
   * users.avatar_* бота и выдаёт боту grant на объект.
   */
  botSetAvatar: (id: string, input: { objectId: string; key: string; mime: string }) =>
    req<unknown>(`/v1/bots/${encodeURIComponent(id)}/avatar`, { method: 'POST', body: JSON.stringify(input) }),
  /** Снять аватар бота владельцем (DELETE /v1/bots/:botId/avatar). */
  botDeleteAvatar: (id: string) =>
    req<unknown>(`/v1/bots/${encodeURIComponent(id)}/avatar`, { method: 'DELETE' }),
  /** Привязка мини-приложения к боту (PATCH miniAppId не принимает — отдельный эндпоинт Hub). */
  botLinkMini: (id: string, miniAppId: string) =>
    req<unknown>(`/v1/bots/${encodeURIComponent(id)}/link-mini`, { method: 'POST', body: JSON.stringify({ miniAppId }) }),
  botUnlinkMini: (id: string) =>
    req<unknown>(`/v1/bots/${encodeURIComponent(id)}/unlink-mini`, { method: 'POST' }),
  /** Ротация токена бота; новый токен Hub показывает один раз. */
  botRotateToken: async (id: string): Promise<string> => {
    const raw = await req<Record<string, unknown>>(`/v1/bots/${encodeURIComponent(id)}/rotate-token`, { method: 'POST' });
    const token = raw?.token ?? raw?.newToken ?? raw?.secret;
    if (typeof token !== 'string' || !token) throw new Error('Hub не вернул новый токен');
    return token;
  },
  /* ------------------------------ сценарии автопостинга бота --------------- */
  /** Сценарии бота (GET /v1/bots/:id/scenarios): schedule/command/moderation/giveaway. */
  botScenarios: async (id: string): Promise<BotScenario[]> => {
    const raw = await req<unknown>(`/v1/bots/${encodeURIComponent(id)}/scenarios`);
    const list = (raw as { scenarios?: unknown })?.scenarios;
    return Array.isArray(list) ? (list as BotScenario[]) : [];
  },
  botScenarioCreate: (id: string, body: BotScenarioInput) =>
    req<BotScenario>(`/v1/bots/${encodeURIComponent(id)}/scenarios`, { method: 'POST', body: JSON.stringify(body) }),
  botScenarioUpdate: (id: string, scenarioId: string, body: Partial<BotScenarioInput> & { enabled?: boolean }) =>
    req<BotScenario>(`/v1/bots/${encodeURIComponent(id)}/scenarios/${encodeURIComponent(scenarioId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  botScenarioDelete: (id: string, scenarioId: string) =>
    req<{ ok: true }>(`/v1/bots/${encodeURIComponent(id)}/scenarios/${encodeURIComponent(scenarioId)}`, { method: 'DELETE' }),

  /* ------------------------------- парсер-бот (Reddit/VK → каналы) ------ */
  /** Конфиг экрана парсера: бот, тарифы, подписка, использовано/лимит. */
  parserBotConfig: () => req<ParserBotConfig>('/v1/parser-bot/config'),
  /** Мои парсеры + подписка и лимит (сервис парсинга может быть offline). */
  parserBotList: () => req<ParserBotList>('/v1/parser-bot/parsers'),
  /** Каналы/группы, где парсер-бот участник, а я могу управлять правами. */
  parserBotChannels: () => req<{ id: string; title: string; type: string }[]>('/v1/parser-bot/channels'),
  parserBotCreate: (body: ParserBotInput & { source: string; targetChatId: string }) =>
    req<ParserBotParser>('/v1/parser-bot/parsers', { method: 'POST', body: JSON.stringify(body) }),
  parserBotUpdate: (id: string, body: ParserBotInput) =>
    req<ParserBotParser>(`/v1/parser-bot/parsers/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) }),
  parserBotDelete: (id: string) =>
    req<{ ok: true }>(`/v1/parser-bot/parsers/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  /** Внеочередной тик парсера («Проверить сейчас»). */
  parserBotCheck: (id: string) =>
    req<ParserBotParser>(`/v1/parser-bot/parsers/${encodeURIComponent(id)}/check`, { method: 'POST' }),

  /* --------------------------- подписки ботов (общий контракт) --------- */
  botSubscription: (botId: string) =>
    req<{ botId: string; plans: BotSubscriptionPlan[]; subscription: BotSubscription | null }>(
      `/v1/bot-subscriptions/${encodeURIComponent(botId)}`,
    ),
  botSubscribe: (botId: string, plan: string) =>
    req<{ ok: true; subscription: BotSubscription }>(`/v1/bot-subscriptions/${encodeURIComponent(botId)}/subscribe`, {
      method: 'POST',
      body: JSON.stringify({ plan }),
    }),
  botCancelSubscription: (botId: string) =>
    req<{ ok: true; subscription: BotSubscription | null }>(`/v1/bot-subscriptions/${encodeURIComponent(botId)}/cancel`, { method: 'POST' }),
  botResumeSubscription: (botId: string) =>
    req<{ ok: true; subscription: BotSubscription | null }>(`/v1/bot-subscriptions/${encodeURIComponent(botId)}/resume`, { method: 'POST' }),
  botRetrySubscription: (botId: string) =>
    req<{ ok: true; subscription: BotSubscription | null }>(`/v1/bot-subscriptions/${encodeURIComponent(botId)}/retry`, { method: 'POST' }),
  /** Переключатели canPost/canDelete/canPin бота-участника (владелец/админ чата). */
  setBotChatPermissions: (chatId: string, userId: string, permissions: BotChatPermissions) =>
    req<{ ok: true; userId: string; permissions: Record<string, boolean> }>(
      `/v1/parser-bot/chats/${encodeURIComponent(chatId)}/members/${encodeURIComponent(userId)}/permissions`,
      { method: 'PUT', body: JSON.stringify(permissions) },
    ),

  /** Нажатие callback-кнопки бота (POST /v1/chats/:id/messages/:mid/callback; Hub читает row/column или buttonPath). */
  messageCallback: (chatId: string, messageId: string, row: number, col: number) =>
    req<{ callbackId?: string; text?: string; ok?: boolean }>(`/v1/chats/${chatId}/messages/${messageId}/callback`, {
      method: 'POST',
      body: JSON.stringify({ row, column: col, buttonPath: [row, col] }),
    }),
  /* --------------------------------------------------- стикеры и GIF -- */
  stickerMine: () => req<{ packs: StickerPack[] }>('/v1/stickers/mine'),
  stickerPack: (id: string) => req<StickerPack>(`/v1/stickers/packs/${id}`),
  stickerPackBySlug: (slug: string) => req<StickerPack>(`/v1/stickers/packs/by-slug/${encodeURIComponent(slug)}`),
  stickerSearchPacks: (q: string) =>
    req<{ packs: StickerPackInfo[] }>(`/v1/stickers/search/packs?q=${encodeURIComponent(q)}`),
  stickerSearch: (q: string) => req<{ stickers: StickerInfo[] }>(`/v1/stickers/search?q=${encodeURIComponent(q)}`),
  stickerGet: (id: string) => req<StickerInfo>(`/v1/stickers/${id}`),
  stickerAddPack: (id: string) => req(`/v1/stickers/mine/${id}`, { method: 'POST' }),
  stickerRemovePack: (id: string) => req(`/v1/stickers/mine/${id}`, { method: 'DELETE' }),
  stickerUpdatePack: (id: string, body: { title: string; description?: string }) =>
    req<StickerPack>(`/v1/stickers/packs/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  stickerDeletePack: (id: string) => req(`/v1/stickers/packs/${id}`, { method: 'DELETE' }),
  stickerAddStickers: (
    id: string,
    stickers: { objectId: string; key: string; format: string; emoji: string; width?: number; height?: number }[],
  ) => req<StickerPack>(`/v1/stickers/packs/${id}/stickers`, { method: 'POST', body: JSON.stringify({ stickers }) }),
  stickerSetEmoji: (packId: string, stickerId: string, emoji: string) =>
    req<StickerPack>(`/v1/stickers/packs/${packId}/stickers/${stickerId}`, {
      method: 'PATCH',
      body: JSON.stringify({ emoji }),
    }),
  stickerDelete: (packId: string, stickerId: string) =>
    req<StickerPack>(`/v1/stickers/packs/${packId}/stickers/${stickerId}`, { method: 'DELETE' }),
  stickerCreatePack: (body: {
    title: string;
    description?: string;
    stickers: { objectId: string; key: string; format: string; emoji: string; width?: number; height?: number }[];
  }) => req<StickerPack>('/v1/stickers/packs', { method: 'POST', body: JSON.stringify(body) }),
  gifMine: (q = '') => req<{ gifs: GifInfo[] }>(`/v1/gifs/mine?q=${encodeURIComponent(q)}`),
  gifAdd: (body: { objectId: string; key: string; mime: string; width?: number; height?: number; tags?: string }) =>
    req<GifInfo>('/v1/gifs', { method: 'POST', body: JSON.stringify(body) }),
  gifCheck: (body: { objectIds?: string[]; keys?: string[] }) =>
    req<{ blocked: Record<string, string> }>('/v1/gifs/check', { method: 'POST', body: JSON.stringify(body) }),
  gifRemove: (id: string) => req(`/v1/gifs/${id}`, { method: 'DELETE' }),
  stickerReactions: () => req<{ stickers: StickerInfo[] }>('/v1/stickers/reactions'),
  adminStickerPacks: (q = '') =>
    req<{ packs: AdminStickerPackRow[] }>(`/v1/admin/stickers/packs?q=${encodeURIComponent(q)}`),
  adminStickerPack: (id: string) => req<AdminStickerPack>(`/v1/admin/stickers/packs/${id}`),
  adminStickerPackEdit: (id: string, body: { title: string; description: string }) =>
    req<AdminStickerPack>(`/v1/admin/stickers/packs/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  adminStickerPackBlock: (id: string, blocked: boolean, reason: string) =>
    req<AdminStickerPack>(`/v1/admin/stickers/packs/${id}/block`, {
      method: 'POST',
      body: JSON.stringify({ blocked, reason }),
    }),
  adminStickerBlock: (id: string, blocked: boolean, reason: string) =>
    req<AdminStickerPack>(`/v1/admin/stickers/${id}/block`, {
      method: 'POST',
      body: JSON.stringify({ blocked, reason }),
    }),
  adminStickerReaction: (id: string, allowed: boolean) =>
    req<AdminStickerPack>(`/v1/admin/stickers/${id}/reaction`, { method: 'PUT', body: JSON.stringify({ allowed }) }),
  adminStickerReactions: () => req<{ stickers: AdminSticker[] }>('/v1/admin/stickers/reactions'),
  adminGifs: (q = '') => req<{ gifs: AdminGif[] }>(`/v1/admin/gifs?q=${encodeURIComponent(q)}`),
  adminGifBlock: (id: string, blocked: boolean, reason: string) =>
    req<{ ok: true; blocked: boolean }>(`/v1/admin/gifs/${id}/block`, {
      method: 'POST',
      body: JSON.stringify({ blocked, reason }),
    }),
  adminMiniApps: (status = 'pending') => req<{ apps: MiniApp[] }>(`/v1/admin/mini/apps?status=${status}`),
  adminMiniReview: (id: string, status: string, note = '') =>
    req(`/v1/admin/mini/apps/${id}/review`, { method: 'POST', body: JSON.stringify({ status, note }) }),
  adminMiniSettings: () => req<{ autoApprove: boolean }>('/v1/admin/mini/settings'),
  adminMiniSetAutoApprove: (autoApprove: boolean) =>
    req<{ autoApprove: boolean }>('/v1/admin/mini/settings', { method: 'PUT', body: JSON.stringify({ autoApprove }) }),
  adminUserStatus: (id: string, status: string, reason: string) =>
    req(`/v1/admin/users/${id}/status`, { method: 'POST', body: JSON.stringify({ status, reason }) }),
  adminNodeBlock: (id: string, reason: string) =>
    req(`/v1/admin/nodes/${id}/block`, { method: 'POST', body: JSON.stringify({ reason }) }),
  adminNodeUnblock: (id: string, reason?: string) =>
    req(`/v1/admin/nodes/${id}/unblock`, { method: 'POST', body: JSON.stringify({ reason }) }),
  adminModuleBlock: (id: string, reason: string) =>
    req(`/v1/admin/modules/${id}/block`, { method: 'POST', body: JSON.stringify({ reason }) }),
  adminModuleUnblock: (id: string, reason?: string) =>
    req(`/v1/admin/modules/${id}/unblock`, { method: 'POST', body: JSON.stringify({ reason }) }),
  adminChatBlock: (id: string, reason: string) =>
    req(`/v1/admin/chats/${id}/block`, { method: 'POST', body: JSON.stringify({ reason }) }),
  adminChatUnblock: (id: string) => req(`/v1/admin/chats/${id}/unblock`, { method: 'POST', body: JSON.stringify({}) }),
  adminChatDelete: (id: string, reason?: string) =>
    req(`/v1/admin/chats/${id}`, { method: 'DELETE', body: JSON.stringify({ reason }) }),

  /* ---- админ: жалобы и модерация переписки ---- */
  adminReports: (status: 'open' | 'all') =>
    req<AdminReport[]>(`/v1/admin/reports?status=${encodeURIComponent(status)}`),
  adminResolveReport: (id: number, status: 'open' | 'resolved' | 'dismissed', note?: string) =>
    req<{ ok: true; status: string }>(`/v1/admin/reports/${id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ status, note }),
    }),
  adminDeleteMessage: (id: string) =>
    req<{ ok: true }>(`/v1/admin/messages/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  adminWarnUser: (id: string, note: string) =>
    req<{ ok: true }>(`/v1/admin/users/${encodeURIComponent(id)}/warn`, {
      method: 'POST',
      body: JSON.stringify({ note }),
    }),
  /** Карточка аккаунта: профиль, сессии/устройства, чаты, модули, предупреждения. */
  adminUserAccount: (id: string) =>
    req<AdminUserAccount>(`/v1/admin/users/${encodeURIComponent(id)}/account`),
  /** Принудительный выход: без deviceId - со всех устройств, с deviceId - с одного. */
  adminUserLogout: (id: string, opts: { deviceId?: string; reason?: string } = {}) =>
    req<{ ok: true; sessions: number; devices: number }>(`/v1/admin/users/${encodeURIComponent(id)}/logout`, {
      method: 'POST',
      body: JSON.stringify(opts),
    }),
  /** Сброс кулдауна смены username (по умолчанию 90 дней). */
  adminUserResetUsernameCooldown: (id: string) =>
    req<{ ok: true; cooldownDays: number }>(`/v1/admin/users/${encodeURIComponent(id)}/username-cooldown`, {
      method: 'POST',
      body: '{}',
    }),
  /** Сообщение администратора в чат «Поддержка» пользователя (замена заметки админа). */
  adminUserSupportMessage: (id: string, title: string, text: string) =>
    req<{ ok: true; via: string }>(`/v1/admin/users/${encodeURIComponent(id)}/support`, {
      method: 'POST',
      body: JSON.stringify({ title, text }),
    }),
  /** Доступные роли аккаунта и число пользователей в каждой. */
  adminUserRoles: () =>
    req<{ roles: Array<{ id: string; label: string; count: number }>; total: number }>('/v1/admin/users/roles'),
  /** Смена роли аккаунта: только админ по JWT; последний админ и боты защищены на Hub. */
  adminUserRole: (id: string, role: 'user' | 'admin') =>
    req<{ ok: true; role: string; previousRole: string; changed: boolean }>(
      `/v1/admin/users/${encodeURIComponent(id)}/role`,
      { method: 'PATCH', body: JSON.stringify({ role }) },
    ),

  /* ---- резерв ключей (шифрованный на сервере) ---- */
  getBackup: () => req<{ kdfSalt: string; blob: string | null; updatedAt: string | null }>('/v1/me/backup'),
  putBackup: (blob: string) =>
    req<{ ok: true; updatedAt: string }>('/v1/me/backup', { method: 'PUT', body: JSON.stringify({ blob }) }),

  /* ---- статистика ---- */
  stats: () =>
    req<{
      users: number;
      nodes: { total: number; online: number };
      capacityBytes: number;
      storedBytes: number;
      objects: number;
      messages: number;
    }>('/v1/stats'),
  /** Статус всех серверов кластера без адресов: Hub/БД/сборщик (санитизировано Hub'ом). */
  fleetStatus: () => req<FleetStatus>('/v1/status/fleet'),
  /** Только админ: тот же статус с адресами, диском, обслуживанием и сервисами (Hub проверяет роль). */
  fleetStatusDetailed: () => req<FleetStatus>('/v1/status/fleet?detail=1'),
  /* ---- Аудиозвонки (личные и групповые): LiveKit, сервер звонка выдаёт Hub ---- */
  callStart: (body: {
    chatId?: string;
    members?: string[];
    channel?: 'internet' | 'e-kmesh' | 'l-kmesh';
    region?: string;
    serverId?: string;
    /** Ключ сеанса звонка на этом устройстве: другие устройства аккаунта из звонка выводятся. */
    sessionKey?: string;
    /** Без интернета: вход по kMesh тем же запросом (Hub 1.16+). */
    mesh?: { bitrate: number; channel: 'e-kmesh' | 'l-kmesh' };
  }) =>
    req<{
      ok: true;
      callId: string;
      mesh?: CallMeshInfo;
      peers?: number;
      rejoined?: boolean;
      /** Сервер, на котором идёт звонок: медиа-трафик — напрямую на его домен. */
      server: { id: string; url: string; domain: string; region: string };
      roomName: string;
      token: string;
      members: string[];
    }>('/v1/calls/start', { method: 'POST', body: JSON.stringify(body) }),
  /* ---- топики групп ---- */
  setInvitePolicy: (chatId: string, policy: 'all' | 'admins') =>
    req<{ ok: true; invitePolicy: 'all' | 'admins' }>(`/v1/chats/${encodeURIComponent(chatId)}/invite-policy`, {
      method: 'PATCH',
      body: JSON.stringify({ policy }),
    }),
  setInviteOverride: (chatId: string, userId: string, override: 'allow' | 'deny' | null) =>
    req<{ ok: true }>(`/v1/chats/${encodeURIComponent(chatId)}/members/${encodeURIComponent(userId)}/invite-override`, {
      method: 'PUT',
      body: JSON.stringify({ override }),
    }),
  getTopics: (chatId: string) => req<TopicsState>(`/v1/chats/${encodeURIComponent(chatId)}/topics`),
  setTopicsEnabled: (chatId: string, enabled: boolean) =>
    req<TopicsState>(`/v1/chats/${encodeURIComponent(chatId)}/topics-enabled`, {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    }),
  createTopic: (chatId: string, kind: 'text' | 'voice', title: string) =>
    req<TopicsState>(`/v1/chats/${encodeURIComponent(chatId)}/topics`, {
      method: 'POST',
      body: JSON.stringify({ kind, title }),
    }),
  renameTopic: (topicId: string, title: string) =>
    req<TopicsState>(`/v1/topics/${encodeURIComponent(topicId)}`, { method: 'PATCH', body: JSON.stringify({ title }) }),
  deleteTopic: (topicId: string) => req<TopicsState>(`/v1/topics/${encodeURIComponent(topicId)}`, { method: 'DELETE' }),
  topicVoiceJoin: (topicId: string, body: { sessionKey?: string; serverId?: string } = {}) =>
    req<{
      ok: true;
      /** Автоматический голосовой топик — это групповой звонок: входим как в обычный. */
      callId?: string;
      topicId?: string;
      chatId?: string;
      title?: string;
      server?: { id: string; url: string; domain: string; region: string };
      roomName?: string;
      token?: string;
    }>(`/v1/topics/${encodeURIComponent(topicId)}/voice/join`, { method: 'POST', body: JSON.stringify(body) }),
  topicVoiceLeave: (topicId: string) =>
    req<{ ok: true }>(`/v1/topics/${encodeURIComponent(topicId)}/voice/leave`, { method: 'POST', body: '{}' }),
  /** Модератор: запретить/вернуть участнику микрофон у всех (групповой звонок). */
  callModerate: (callId: string, userId: string, muted: boolean) =>
    req<{ ok: true }>(`/v1/calls/${encodeURIComponent(callId)}/moderate`, {
      method: 'POST',
      body: JSON.stringify({ userId, muted }),
    }),
  topicVoiceModerate: (topicId: string, userId: string, muted: boolean) =>
    req<{ ok: true }>(`/v1/topics/${encodeURIComponent(topicId)}/voice/moderate`, {
      method: 'POST',
      body: JSON.stringify({ userId, muted }),
    }),
  callServers: () =>
    req<{ ok: true; servers: { id: string; domain: string; region: string; enabled: boolean; healthy: boolean }[] }>(
      '/v1/calls/servers',
    ),
  callJoin: (callId: string, sessionKey?: string) =>
    req<{
      ok: true;
      callId: string;
      server: { id: string; url: string; domain: string; region: string };
      roomName: string;
      token: string;
      channel: string;
    }>(`/v1/calls/${encodeURIComponent(callId)}/join`, { method: 'POST', body: JSON.stringify({ sessionKey }) }),
  /** Вход в звонок через E-kMesh: Hub регистрирует участника на kMesh audio gateway и выдаёт ключ голоса. */
  callMeshLora: (callId: string, seconds: number) =>
    req<{ ok: true; leftSec: number }>(`/v1/calls/${encodeURIComponent(callId)}/mesh/lora`, {
      method: 'POST',
      body: JSON.stringify({ seconds }),
    }),
  callMeshJoin: (
    callId: string,
    bitrate: number = 1300,
    channel: 'e-kmesh' | 'l-kmesh' = 'e-kmesh',
    sessionKey?: string,
  ) =>
    req<{
      ok: true;
      callId: string;
      mesh: CallMeshInfo;
      peers?: number;
    }>(`/v1/calls/${encodeURIComponent(callId)}/mesh/join`, {
      method: 'POST',
      body: JSON.stringify({ bitrate, channel, sessionKey }),
    }),
  callMeshLeave: (callId: string) =>
    req<{ ok: true }>(`/v1/calls/${encodeURIComponent(callId)}/mesh/leave`, { method: 'POST', body: '{}' }),
  callEnd: (callId: string) =>
    req<{ ok: true; durationMs?: number; left?: boolean }>(`/v1/calls/${encodeURIComponent(callId)}/end`, {
      method: 'POST',
      body: '{}',
    }),
  callPermission: (chatId: string, userId: string, allow: boolean) =>
    req<{ ok: true; canStartCalls: boolean }>('/v1/calls/permissions', {
      method: 'POST',
      body: JSON.stringify({ chatId, userId, allow }),
    }),
  callCanStart: (chatId: string) =>
    req<{ ok: true; canStart: boolean }>(`/v1/calls/can-start?chatId=${encodeURIComponent(chatId)}`),
  callActive: (chatId: string) =>
    req<{
      ok: true;
      call: { id: string; chatId: string | null; startedAt: number; durationMs: number; participants: number } | null;
    }>(`/v1/calls/active?chatId=${encodeURIComponent(chatId)}`),
  callHistory: (chatId?: string, limit = 50) =>
    req<{
      ok: true;
      calls: Array<{
        id: string;
        chatId: string | null;
        kind: string;
        channel: string;
        startedAt: number;
        durationMs: number;
      }>;
    }>(`/v1/calls/history${chatId ? `?chatId=${encodeURIComponent(chatId)}&limit=${limit}` : `?limit=${limit}`}`),
  /* ---- KMesh_v1: синхронизация оффлайн-истории ---- */
  kmeshV1Sync: (body: {
    msg_uuid: string;
    chat_id: string;
    sender_node_id: number;
    receiver_node_id: number;
    timestamp: number;
    ciphertext_b64: string;
    nonce: string;
    kind?: string;
    header?: Record<string, unknown>;
    signature: string;
    sig_alg?: 'ecdsa-p256' | 'ed25519';
    resign_mode?: 'client' | 'server';
    chat_ref?: number;
  }) =>
    req<{
      ok: true;
      deduped: boolean;
      msg_uuid: string;
      message_id?: string;
      server_seq: number;
      permanent_signature: string;
      sig_alg?: string;
      resign_mode?: string;
    }>('/v1/kmesh/v1/sync', { method: 'POST', body: JSON.stringify(body) }),

  kmeshV1Messages: (chatId: string, since = 0, limit = 100) =>
    req<
      Array<{
        msgUuid: string;
        chatId: string;
        senderUserId: string;
        senderNodeId: number;
        receiverNodeId: number;
        kind: string;
        ciphertextB64: string;
        nonce: string;
        header: Record<string, unknown>;
        permanentSignature: string;
        sigAlg: string;
        resignMode: string;
        serverSeq: number;
        createdAt: string;
        syncedAt: string;
      }>
    >(`/v1/kmesh/v1/messages?chatId=${encodeURIComponent(chatId)}&since=${since}&limit=${limit}`),

  kmeshV1Presence: (nodeId: number) =>
    req<{
      nodeId: number;
      online: boolean;
      gatewayId: number;
      fallbackGatewayIds?: number[];
      rssi?: number;
      hops?: number;
    }>(`/v1/kmesh/v1/presence/${nodeId}`),

  kmeshV1Ack: (messageUuids: string[]) =>
    req<{ ok: true; accepted: number; rejected: number }>('/v1/kmesh/v1/ack', {
      method: 'POST',
      body: JSON.stringify({ messageUuids }),
    }),

  kmeshV1MeIdentity: () =>
    req<{ ok: true; userId: string; netId: number; blePrefix: string }>('/v1/kmesh/v1/me/identity'),

  /** Карта кластера вокруг узла пользователя (Hub 1.4.7+). */
  kmeshV1Topology: (nodeId?: number) =>
    req<{
      ok: true;
      root: number;
      nodes: Array<{
        nodeId: number;
        name: string;
        gatewayId: number;
        hub: boolean;
        online: boolean;
        rssi: number;
        battery: number | null;
        role: number;
        sameCluster: boolean;
        lastSeenAt: string;
        loraState?: number;
        loraErr?: number;
        hasLora?: boolean;
      }>;
      links: Array<{ a: number; b: number; rssi: number; flags: number; loraRssi?: number; espnowRssi?: number }>;
    }>(`/v1/kmesh/v1/topology${nodeId ? `?node_id=${nodeId}` : ''}`),

  /** Копия чужого KMesh-сообщения с подписью автора (выгружает любой участник чата). */
  kmeshV1RelaySync: (body: {
    client_id?: string;
    msg_uuid: string;
    chat_id: string;
    timestamp: number;
    text_sha256: string;
    sender_sig: string;
    ciphertext_b64: string;
    nonce: string;
    key_version: number;
  }) =>
    req<{ ok: true; deduped?: boolean }>('/v1/kmesh/v1/relay-sync', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  /** Зарегистрировать chat_ref = CRC16(chatId) для серверной маршрутизации. */
  kmeshV1RegisterRef: (chatId: string) =>
    req<{ ok: true; chat_ref: number }>('/v1/kmesh/v1/ref', {
      method: 'POST',
      body: JSON.stringify({ chat_id: chatId }),
    }),

  kmeshV1Links: (nodeId: number, nb: number[][], lora?: [number, number]) =>
    req<{ ok: true }>('/v1/kmesh/v1/links', {
      method: 'POST',
      body: JSON.stringify({ node_id: nodeId, nb, ...(lora ? { lora } : {}) }),
    }),

  /* ---- коллективная карта модулей ---- */
  geoConsent: () =>
    req<{ ok: true; enabled: boolean; consentedAt: string | null; ttlDays: number }>('/v1/kmesh/v1/geo/consent'),
  geoSetConsent: (enabled: boolean) =>
    req<{ ok: true; enabled: boolean }>('/v1/kmesh/v1/geo/consent', {
      method: 'POST',
      body: JSON.stringify({ enabled }),
    }),
  geoSendMeasurements: (items: GeoMeasurement[]) =>
    req<{ ok: true; accepted: number; rejected: number }>('/v1/kmesh/v1/geo/measurements', {
      method: 'POST',
      body: JSON.stringify({ items }),
    }),
  geoMap: () => req<GeoMapResponse>('/v1/kmesh/v1/geo/map'),

  /* ---- Koin-кошелёк (session REST; mini-app ходит bridge-вызовами wallet.*) ---- */
  koinMe: () => req<KoinMe>('/v1/koin/me'),
  /**
   * История ledger; beforeId — id последней показанной записи (страница старше неё, Hub ORDER BY id DESC).
   * По kMesh страница урезается: 30 записей с длинными note могут не влезть в 24 КБ ответа туннеля.
   */
  koinHistory: (limit = 50, beforeId?: string | number | null) => {
    const effLimit = koinOverMesh() ? Math.min(limit, KOIN_MESH_HISTORY_LIMIT) : limit;
    return req<{ ok: true; entries: KoinLedgerEntry[]; limit?: number }>(
      `/v1/koin/history?limit=${effLimit}${beforeId != null && String(beforeId) !== '' ? `&beforeId=${encodeURIComponent(String(beforeId))}` : ''}`,
    ).then((res) => ({ ...res, limit: effLimit }));
  },
  koinTransfer: (username: string, amountMilli: number, clientId: string = koinClientId('tx')) =>
    req<{ ok: true; balanceMilli?: number }>('/v1/koin/transfer', {
      method: 'POST',
      body: JSON.stringify({ username, toUsername: username, amountMilli, amount_milli: amountMilli, clientId }),
    }),
  /** Рынок: near (необязательно) — координаты вызывающего, Hub вернёт distanceKm и отсортирует по расстоянию. */
  koinMarket: (near?: { lat: number; lng: number } | null) => {
    const qs: string[] = [];
    if (near) qs.push(`nearLat=${near.lat}`, `nearLng=${near.lng}`);
    // По kMesh просим меньше карточек: полный список модулей не влезает в 24 КБ ответа туннеля.
    if (koinOverMesh()) qs.push(`limit=${KOIN_MESH_MARKET_LIMIT}`);
    return req<{ ok: true; modules: KoinMarketModule[] }>(
      `/v1/koin/modules-for-sale${qs.length ? `?${qs.join('&')}` : ''}`,
    );
  },
  /** Свои модули с ценами продажи. REST-эндпоинта myModulesSale нет — собираем из GET /v1/modules (salePriceMilli уже в ModuleRow). */
  koinMyModulesSale: async (): Promise<KoinMyModuleSale[]> => {
    const rows = await req<ModuleRow[]>('/v1/modules');
    return rows.map((m) => {
      const parts = koinMacParts(m.hardwareId ?? m.boardUuid ?? m.board_uuid ?? m.id);
      return {
        moduleMac: parts?.mac ?? m.hardwareId ?? m.boardUuid ?? m.board_uuid ?? m.id,
        mod6: parts?.mod6,
        customName: m.name ?? null,
        name: m.name ?? null,
        salePriceMilli: m.salePriceMilli ?? null,
        saleEnabled: (m.salePriceMilli ?? 0) > 0,
      };
    });
  },
  koinMyEscrows: () =>
    req<{ ok: true; asBuyer?: KoinEscrow[]; asSeller?: KoinEscrow[]; escrows?: KoinEscrow[] }>('/v1/koin/escrows'),
  /** Дельты BLE-трафика по модулям за дни (Hub копит upsert'ом; свои модули не тарифицируются). */
  koinReportTraffic: (reports: KoinTrafficReport[]) =>
    req<{ ok: true; accepted: number }>('/v1/koin/traffic', {
      method: 'POST',
      body: JSON.stringify({ reports }),
    }),
  /** Раздача интернета кластеру телефоном: отдельно от трафика модулей, без списания. */
  koinReportPhoneRelay: (reports: KoinPhoneRelayReport[]) =>
    req<{ ok: true; accepted: number }>('/v1/koin/phone-relay', {
      method: 'POST',
      body: JSON.stringify({ reports }),
    }),
  koinConfirmHandover: (escrowId: string) =>
    req<{ ok: true; status?: string }>(`/v1/koin/escrows/${encodeURIComponent(escrowId)}/confirm-handover`, { method: 'POST' }),
  koinAppealEscrow: (escrowId: string, reason: string) =>
    req<{ ok: true; status?: string }>(`/v1/koin/escrows/${encodeURIComponent(escrowId)}/appeal`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  /** Покупка выставленного модуля: деньги уходят в эскроу (48 ч), возвращается сделка и чат с продавцом. */
  koinBuyModule: (moduleMac: string, clientId: string = koinClientId('buy')) =>
    req<KoinBuyResult>(`/v1/modules/${encodeURIComponent(moduleMac)}/buy`, {
      method: 'POST',
      body: JSON.stringify({ clientId }),
    }),
  /** Цена продажи своего модуля в милии KOIN (0 — снять с продажи). */
  koinSetModuleSale: (moduleMac: string, priceMilli: number) =>
    req<{ ok: true; salePriceMilli?: number | null }>(`/v1/modules/${encodeURIComponent(moduleMac)}/sale`, {
      method: 'PATCH',
      body: JSON.stringify({ priceMilli, price_milli: priceMilli, salePriceMilli: priceMilli, sale_price_milli: priceMilli }),
    }),
  /**
   * Отправить Koin-чек в чат: amountMilli — сумма ОДНОЙ активации, activations
   * (1..10), text. chatId необязателен: по умолчанию открытый чат (activeChat).
   * Hub дебетует создателя на amountMilli×activations и вставляет карточку.
   */
  koinCreateCheck: (opts: { amountMilli: number; text?: string; activations?: number; chatId?: string; clientId?: string }) => {
    const chatId = opts.chatId ?? (opts as { chat_id?: string }).chat_id ?? useStore.getState().activeChat?.id ?? '';
    if (!chatId) return Promise.reject(new Error('Откройте чат, чтобы отправить чек.'));
    return req<{ ok: true; checkId: string; messageId: string; chatId: string; remaining?: number; status?: string; check?: KoinCheckInfo }>('/v1/koin/checks', {
      method: 'POST',
      body: JSON.stringify({ ...opts, chatId }),
    });
  },
  /** Активировать чек (один раз на пользователя; последняя активация сжигает чек). */
  koinAcceptCheck: (checkId: string) =>
    req<{ ok: true; checkId: string; accepted: number; acceptorUsername?: string; remaining: number; burned: boolean; check?: KoinCheckInfo }>(
      `/v1/koin/checks/${encodeURIComponent(checkId)}/accept`,
      { method: 'POST' },
    ),
  kmeshBuildConfig: () => req<{ ok: true; hubUrl: string; bootKey: string }>('/v1/kmesh/v1/build-config'),

  kmeshV1Modules: () =>
    req<{
      ok: true;
      identity: { userId: string; netId: number; blePrefix: string };
      modules: Array<{
        moduleMac: string;
        mod6: string;
        customName: string;
        claimedAt: string;
        bleName: string;
        online?: boolean;
        nodeId?: number;
        gatewayId?: number;
        /** Кластер: имя шлюза, «через телефон» или «свой кластер». */
        clusterName?: string;
        /** Когда модуль последний раз был слышен в kMesh. */
        lastSeenAt?: string;
        rssi?: number | null;
        fwBuild?: number;
        fwVersion?: string;
        chip?: string;
        roleName?: string;
        radioCaps?: number;
        /** 0 — LoRa нет, 1 — работает, 2 — ошибка инициализации (loraErr — код RadioLib). */
        loraState?: number;
        loraErr?: number;
        loraRssi?: number | null;
        espnowRssi?: number | null;
        loraNeighbors?: number;
        /** Цена продажи в милии KOIN; >0 — модуль выставлен. */
        salePriceMilli?: number | null;
      }>;
      incoming: Array<{
        id: string;
        moduleMac: string;
        mod6: string;
        toUserId: string;
        toUsername: string;
        createdAt: string;
      }>;
      outgoing: Array<{
        id: string;
        moduleMac: string;
        mod6: string;
        fromUserId: string;
        fromUsername: string;
        createdAt: string;
      }>;
      claims: Array<{
        id: string;
        moduleMac: string;
        mod6: string;
        claimToken: string;
        oldBleName: string;
        resolvedAt: string;
      }>;
    }>('/v1/kmesh/v1/modules'),

  kmeshV1ClaimModule: (moduleMac: string, customName = '') =>
    req<{
      ok: boolean;
      moduleMac?: string;
      mod6?: string;
      ownerNetId?: number;
      blePrefix?: string;
      epoch?: number;
      claimToken?: string;
      bleName?: string;
      needsTransfer?: boolean;
      error?: string;
    }>('/v1/kmesh/v1/modules/claim', {
      method: 'POST',
      body: JSON.stringify({ module_mac: moduleMac, custom_name: customName }),
    }),

  /** Подпись Hub на настройку железа модуля (владелец). p — строка параметров, см. docs/06. */
  kmeshV1ModuleConfigToken: (moduleMac: string, p: string) =>
    req<{ ok: true; moduleMac: string; mod6: string; epoch: number; p: string; sig: string }>(
      `/v1/kmesh/v1/modules/${encodeURIComponent(moduleMac)}/config`,
      { method: 'POST', body: JSON.stringify({ p }) },
    ),

  apiKeysList: () => req<{ ok: true; scopes: Record<string, string>; keys: ApiKeyItem[] }>('/v1/api-keys'),
  apiKeysCreate: (body: {
    name: string;
    scopes: string[];
    expiresInDays?: number;
    chatIds?: string[];
    allowedIps?: string[];
    allowedOrigins?: string[];
    ratePerMin?: number;
  }) =>
    req<{ ok: true; key: string; item: ApiKeyItem }>('/v1/api-keys', { method: 'POST', body: JSON.stringify(body) }),
  apiKeysPatch: (
    id: string,
    body: {
      enabled?: boolean;
      name?: string;
      scopes?: string[];
      chatIds?: string[];
      allowedIps?: string[];
      allowedOrigins?: string[];
      ratePerMin?: number;
      expiresInDays?: number;
    },
  ) =>
    req<{ ok: true; item: ApiKeyItem }>(`/v1/api-keys/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  apiKeysRotate: (id: string) =>
    req<{ ok: true; key: string; item: ApiKeyItem }>(`/v1/api-keys/${encodeURIComponent(id)}/rotate`, {
      method: 'POST',
    }),
  apiKeysDelete: (id: string) => req<{ ok: true }>(`/v1/api-keys/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  /** Личный ключ модуля: статус (самого ключа Hub не отдаёт). */
  kmeshV1ModuleKeyStatus: (moduleMac: string) =>
    req<{
      ok: true;
      hasKey: boolean;
      pending: boolean;
      expiresAt: string | null;
      expired: boolean;
      needsRekey: boolean;
    }>(`/v1/kmesh/v1/modules/${encodeURIComponent(moduleMac)}/key-status`),

  /** Новый личный ключ модуля: Hub генерирует его и подписывает команду; модуль применяет её по BLE/USB или по mesh. */
  kmeshV1ModuleRekeyToken: (moduleMac: string) =>
    req<{ ok: true; moduleMac: string; mod6: string; epoch: number; p: string; sig: string }>(
      `/v1/kmesh/v1/modules/${encodeURIComponent(moduleMac)}/config`,
      { method: 'POST', body: JSON.stringify({ rekey: true }) },
    ),

  /** Hub сам доставит подписанную настройку через шлюз кластера (kMesh downlink). */
  kmeshV1ModuleConfigViaHub: (moduleMac: string, p: string) =>
    req<{ ok: true; queued: true; nodeId: number; gatewayId: number; epoch: number }>(
      `/v1/kmesh/v1/modules/${encodeURIComponent(moduleMac)}/config`,
      { method: 'POST', body: JSON.stringify({ p, deliver: 'hub' }) },
    ),

  /** Пропуск телефона на модули сети и действующие разрешения владельцев. */
  kmeshAccessPass: (pub: string) =>
    req<{
      ok: true;
      pass: { prefix: string; netId: number; keyId: number; pub: string; iat: number; exp: number; sig: string };
      grants: Array<{ id: string; mod6: string; netId: number; iat: number; exp: number; sig: string | null }>;
    }>('/v1/kmesh/v1/access/pass', { method: 'POST', body: JSON.stringify({ pub }) }),
  kmeshAccess: () => req<KmeshAccessState>('/v1/kmesh/v1/access'),
  kmeshAccessRequest: (ownerPrefix: string, mod6: string) =>
    req<{ ok: true; status: string; deduped: boolean }>('/v1/kmesh/v1/access/request', {
      method: 'POST',
      body: JSON.stringify({ ownerPrefix, mod6 }),
    }),
  /** minutes: 10, 30, 120 или 0 — до отключения вручную. */
  kmeshAccessResolve: (id: string, allow: boolean, minutes = 30) =>
    req<{ ok: true; status: string }>(`/v1/kmesh/v1/access/${id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ allow, minutes }),
    }),
  kmeshAccessRevoke: (id: string) =>
    req<{ ok: true; config: KmeshSignedConfig | null }>(`/v1/kmesh/v1/access/${id}/revoke`, {
      method: 'POST',
      body: '{}',
    }),
  kmeshModuleAccess: (moduleMac: string, patch: Partial<KmeshModuleAccess>) =>
    req<Partial<KmeshModuleAccess> & { ok: true; config: KmeshSignedConfig | null }>(
      `/v1/kmesh/v1/modules/${encodeURIComponent(moduleMac)}/access`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    ),

  /** Прошивка для обновления модуля из приложения. */
  kmeshModuleFirmware: (mac: string, chip: number, build: number) =>
    req<
      | { ok: true; upToDate: true }
      | {
          ok: true;
          upToDate: false;
          id: number;
          chip: string;
          build: number;
          version: string;
          size: number;
          chunks: number;
          announce: string;
        }
    >(`/v1/kmesh/v1/modules/${encodeURIComponent(mac)}/firmware?chip=${chip}&build=${build}`),
  kmeshModuleFirmwarePart: (mac: string, chip: string, build: number, offset: number) =>
    req<{ ok: true; data: string }>(
      `/v1/kmesh/v1/modules/${encodeURIComponent(mac)}/firmware/${chip}/${build}/${offset}`,
    ),
  /** API-ключ модуля: секрет получает только сам модуль. */
  kmeshModuleApiKey: (mac: string, scopes: string[]) =>
    req<{ ok: true }>(`/v1/kmesh/v1/modules/${encodeURIComponent(mac)}/api-key`, {
      method: 'POST',
      body: JSON.stringify({ scopes }),
    }),
  kmeshModuleApiKeyDelete: (mac: string) =>
    req<{ ok: true; config: KmeshSignedConfig }>(`/v1/kmesh/v1/modules/${encodeURIComponent(mac)}/api-key`, {
      method: 'DELETE',
    }),

  /** Удалить модуль из аккаунта по MAC (работает и для модулей без данных на сервере). */
  kmeshV1DeleteModule: (moduleMac: string) =>
    req<{ ok: true; deleted: boolean }>(`/v1/kmesh/v1/modules/${encodeURIComponent(moduleMac)}`, { method: 'DELETE' }),

  adminOtaOverview: () =>
    req<{
      ok: true;
      releases: Array<{ chip: string; variant: number; build_number: number; full_size: number; created_at: string }>;
      patches?: Array<{ chip: string; variant: number; base_build: number; target_build: number; patch_size: number }>;
      rollouts: Array<{
        id: string;
        gateways: number[] | null;
        ifc_mask: number;
        target_build: number;
        status: string;
        created_at: string;
        stopped_at: string | null;
        chips?: string[] | null;
      }>;
      gateways: Array<{ gatewayId: number; lastSeenAt: string; nodes: number; name: string }>;
      nodes: Array<{
        nodeId: number;
        chip: string;
        variant: number;
        fwBuild: number;
        otaState: number;
        gatewayId: number;
        lastSeenAt: string;
        name: string;
      }>;
      job: { status: 'running' | 'done' | 'failed'; startedAt: string; log: string[]; build?: number } | null;
    }>('/v1/kmesh/v1/admin/ota/rollouts'),
  adminOtaBuildRelease: (chips: string[]) =>
    req<{ ok: true }>('/v1/kmesh/v1/admin/ota/build-release', { method: 'POST', body: JSON.stringify({ chips }) }),
  adminOtaStartRollout: (input: {
    gateways: number[] | null;
    ifc_mask: number;
    target_build?: number;
    chips?: string[] | null;
  }) =>
    req<{ ok: true; id: string; target_build: number }>('/v1/kmesh/v1/admin/ota/rollouts', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  adminOtaStopRollout: (id: string) =>
    req<{ ok: true }>(`/v1/kmesh/v1/admin/ota/rollouts/${encodeURIComponent(id)}/stop`, { method: 'POST', body: '{}' }),

  /* ---- админ: Koin-экономика ---- */
  adminUserBalances: (opts: { q?: string; limit?: number; offset?: number; sort?: string; status?: string; positive?: boolean } = {}) =>
    req<{
      users: Array<{
        id: string; username: string; displayName: string; email: string; status: string; role: string;
        isBot: boolean; createdAt: string; lastSeenAt: string;
        balanceMilli: number; escrowHeldMilli: number; checkHeldMilli: number; modulesCount: number;
      }>;
      total: number; limit: number; offset: number;
    }>(
      `/v1/admin/users/balances?q=${encodeURIComponent(opts.q ?? '')}&limit=${opts.limit ?? 50}&offset=${opts.offset ?? 0}` +
        `&sort=${encodeURIComponent(opts.sort ?? 'balance_desc')}&status=${encodeURIComponent(opts.status ?? '')}` +
        `&positive=${opts.positive ? 'true' : 'false'}`,
    ),
  /** Каталог аккаунтов для панели «Пользователи»: фильтры, сортировка, total. */
  adminUserDirectory: (opts: { q?: string; status?: string; role?: string; plan?: string; sort?: string; limit?: number; offset?: number } = {}) =>
    req<{
      users: AdminUserDirectoryRow[];
      total: number;
      limit: number;
      offset: number;
      /** Глобальные счётчики (не зависят от фильтров): всего/активные/заблокированные/админы/боты. */
      stats: { total: number; active: number; suspended: number; admins: number; bots: number };
    }>(
      `/v1/admin/users/directory?q=${encodeURIComponent(opts.q ?? '')}&status=${encodeURIComponent(opts.status ?? '')}` +
        `&role=${encodeURIComponent(opts.role ?? '')}&plan=${encodeURIComponent(opts.plan ?? '')}` +
        `&sort=${encodeURIComponent(opts.sort ?? 'created')}&limit=${opts.limit ?? 30}&offset=${opts.offset ?? 0}`,
    ),
  adminKoinConfig: () =>
    req<{
      ok: true;
      config: AdminKoinConfigView;
      defaults: Record<string, string>;
      feeUnit: 'basis_points';
      maxServiceFeePercent: number;
    }>('/v1/admin/koin/config'),
  adminKoinSetConfig: (patch: Partial<Record<keyof AdminKoinConfigView, number>>) =>
    req<{ ok: true; config: AdminKoinConfigView }>('/v1/admin/koin/config', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  adminKoinStats: () =>
    req<{
      totalSupplyMilli: number; balancesMilli: number; escrowHeldMilli: number; checkEscrowMilli: number;
      accountsCount: number; salesCount: number; trafficChargedTodayMilli: number; config: AdminKoinConfigView;
    }>('/v1/admin/koin/stats'),
  adminKoinUser: (id: string) =>
    req<{
      ok: true;
      user: {
        id: string; username: string; displayName: string; email: string; status: string; role: string;
        isBot: boolean; createdAt: string; lastSeenAt: string; balanceMilli: number; creditLimitMilli: number;
      };
      held: { escrowMilli: number; checkMilli: number; totalMilli: number };
      config: AdminKoinConfigView;
      ledger: AdminKoinLedgerEntry[];
      escrows: AdminKoinEscrow[];
      checks: AdminKoinCheck[];
      modules: Array<{ moduleMac: string; mod6: string; customName: string; salePriceMilli: number | null }>;
    }>(`/v1/admin/koin/users/${encodeURIComponent(id)}`),
  adminKoinUserLedger: (id: string, beforeId?: number, limit = 50) =>
    req<{ ok: true; entries: AdminKoinLedgerEntry[] }>(
      `/v1/admin/koin/users/${encodeURIComponent(id)}/ledger?limit=${limit}${beforeId ? `&beforeId=${beforeId}` : ''}`,
    ),
  adminKoinAdjust: (userId: string, amountMilli: number, note: string) =>
    req<{ ok: true; balanceMilli: number; entryId: number | null }>('/v1/admin/koin/adjust', {
      method: 'POST',
      body: JSON.stringify({ userId, amountMilli, note }),
    }),
  adminKoinEscrowResolve: (escrowId: string, action: 'release' | 'refund') =>
    req<{ ok: true; escrowId: string; status: string; duplicate: boolean; feeMilli?: number; ownershipReversed?: boolean }>(
      `/v1/admin/koin/escrows/${encodeURIComponent(escrowId)}/resolve`,
      { method: 'POST', body: JSON.stringify({ action }) },
    ),

  /* ---- админ: kMesh-флот ---- */
  adminKmeshFleet: (opts: { q?: string; status?: string; limit?: number; offset?: number; sort?: string; chip?: string; ota?: string } = {}) =>
    req<{
      ok: true;
      total: number; limit: number; offset: number;
      modules: AdminFleetModule[];
      /** Фильтр по чипу/OTA применяется после соединения с телеметрией. */
      filtered?: boolean;
      scanned?: number;
      scannedTotal?: number;
    }>(
      `/v1/admin/kmesh/fleet?q=${encodeURIComponent(opts.q ?? '')}&status=${encodeURIComponent(opts.status ?? '')}` +
        `&limit=${opts.limit ?? 50}&offset=${opts.offset ?? 0}&sort=${encodeURIComponent(opts.sort ?? '')}` +
        `&chip=${encodeURIComponent(opts.chip ?? '')}&ota=${encodeURIComponent(opts.ota ?? '')}`,
    ),
  adminKmeshMap: () =>
    req<{
      ok: true;
      gateways: { total: number; online: number };
      presence: { total: number; online: number };
      clusters: Array<{ gatewayId: number; nodes: number; lastSeenAt: string }>;
      fleet: { total: number; online: number; blocked: number };
      chips: Array<{ chip: string; count: number }>;
      ota: { activeRollouts: number; targetBuild: number | null };
      generatedAt: string;
    }>('/v1/admin/kmesh/map'),
  adminKmeshProblems: (opts: { offlineMinutes?: number; batteryMax?: number; limit?: number } = {}) =>
    req<{
      ok: true;
      thresholds: { offlineMinutes: number; batteryMax: number };
      scanned: number;
      totalProblems: number;
      counts: { offline: number; lowBattery: number; outdated: number; otaFailed: number; blocked: number };
      modules: Array<AdminFleetModule & { reasons: Array<{ code: string; label: string; severity: 'high' | 'medium' | 'low' }> }>;
    }>(
      `/v1/admin/kmesh/problems?offlineMinutes=${opts.offlineMinutes ?? 60}&batteryMax=${opts.batteryMax ?? 20}&limit=${opts.limit ?? 100}`,
    ),
  adminKmeshOtaBuilds: () =>
    req<{
      ok: true;
      builds: Array<{ id: string; version: string; board: string; status: string; appSizeBytes: number; createdAt: string; ownerUsername: string | null }>;
      networkReleases: Array<{ chip: string; variant: number; buildNumber: number; version: string; fullSize: number; createdAt: string }>;
    }>('/v1/admin/kmesh/ota/builds'),
  adminKmeshOtaPush: (input: { moduleIds?: string[]; all?: boolean; buildId?: string; reason?: string }) =>
    req<{ ok: true; buildId: string; version: string; requested: number; queued: number; skipped: string[] }>(
      '/v1/admin/kmesh/ota/push',
      { method: 'POST', body: JSON.stringify(input) },
    ),
  adminKmeshModuleNotify: (id: string, title: string, text: string) =>
    req<{ ok: true }>(`/v1/admin/kmesh/modules/${encodeURIComponent(id)}/notify`, {
      method: 'POST',
      body: JSON.stringify({ title, text }),
    }),
  adminKmeshBulkNotify: (moduleIds: string[], title: string, text: string) =>
    req<{ ok: true; modules: number; owners: number }>('/v1/admin/kmesh/modules/bulk/notify', {
      method: 'POST',
      body: JSON.stringify({ moduleIds, title, text }),
    }),
  adminKmeshModuleRekey: (id: string) =>
    req<{ ok: true; nodeId: number; gatewayIds: number[] }>(`/v1/admin/kmesh/modules/${encodeURIComponent(id)}/rekey`, {
      method: 'POST',
      body: '{}',
    }),
  adminKmeshModuleDrain: (id: string, reason: string) =>
    req<{ ok: true; drained: boolean }>(`/v1/admin/kmesh/modules/${encodeURIComponent(id)}/drain`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  adminKmeshModuleRestore: (id: string) =>
    req<{ ok: true; blocked: boolean }>(`/v1/admin/kmesh/modules/${encodeURIComponent(id)}/restore`, {
      method: 'POST',
      body: '{}',
    }),
  /** Детали модуля: реестр, телеметрия, история OTA, раскатка, аудит. */
  adminKmeshModuleDetail: (id: string) =>
    req<AdminKmeshModuleDetail>(`/v1/admin/kmesh/modules/${encodeURIComponent(id)}`),
  adminFirmwareOtaReleases: () =>
    req<{
      ok: true;
      releases: Array<{ chip: string; variant: number; buildNumber: number; version: string; fullSize: number; createdAt: string }>;
      patches: Array<{ chip: string; variant: number; baseBuild: number; targetBuild: number; patchSize: number; version: string; createdAt: string }>;
      rollouts: Array<{
        id: string; gateways: number[] | null; ifcMask: number; targetBuild: number; status: string;
        createdAt: string; stoppedAt: string | null; chips: string[] | null;
        progress: { targets: number; updated: number; failed: number; inProgress: number; pending: number };
      }>;
      gateways: Array<{ gatewayId: number; lastSeenAt: string; uplinkOk: number; uplinkFail: number; version: string; nodes: number }>;
      otaErrors: Array<{
        id: string; moduleId: string; status: string; error: string | null; version: string | null;
        progress: number; updatedAt: string; hardwareId: string | null; mod6: string | null; ownerUsername: string | null;
      }>;
      jobCounts: Record<string, number>;
      buildDistribution: Array<{ chip: string; buildNumber: number; count: number }>;
      nodesSeen: number;
      signingAvailable: boolean;
      generatedAt: string;
    }>('/v1/admin/firmware/ota/releases'),
  adminFirmwareOtaAnnounce: (input: { targetBuild?: number; chips?: string[]; gateways?: number[]; moduleId?: string; ifcMask?: number; reason?: string }) =>
    req<{ ok: true; id: string; targetBuild: number; chips: string[]; gateways: number[]; ifcMask: number }>(
      '/v1/admin/firmware/ota/announce',
      { method: 'POST', body: JSON.stringify(input) },
    ),
  adminFirmwareOtaStop: (id: string) =>
    req<{ ok: true }>(`/v1/admin/firmware/ota/rollouts/${encodeURIComponent(id)}/stop`, { method: 'POST', body: '{}' }),

  adminDocs: () => req<Array<{ name: string; title: string; size: number; updatedAt: string }>>('/v1/admin/docs'),
  adminDoc: (name: string) => req<{ name: string; content: string }>(`/v1/admin/docs/${encodeURIComponent(name)}`),

  kmeshV1RenameModule: (moduleMac: string, customName: string) =>
    req<{ ok: true; moduleMac: string; customName: string }>(`/v1/kmesh/v1/modules/${encodeURIComponent(moduleMac)}`, {
      method: 'PATCH',
      body: JSON.stringify({ custom_name: customName }),
    }),

  kmeshV1RequestModuleTransfer: (moduleMac: string) =>
    req<{ ok: true; id: string; status: string; deduped?: boolean }>('/v1/kmesh/v1/modules/transfer/request', {
      method: 'POST',
      body: JSON.stringify({ module_mac: moduleMac }),
    }),

  kmeshV1AcceptModuleTransfer: (id: string) =>
    req<{
      ok: true;
      id: string;
      status: string;
      moduleMac: string;
      mod6: string;
      ownerNetId: number;
      blePrefix: string;
      epoch: number;
      claimToken: string;
      bleName: string;
    }>(`/v1/kmesh/v1/modules/transfer/${encodeURIComponent(id)}/accept`, { method: 'POST' }),

  kmeshV1ConsumeModuleClaim: (id: string) =>
    req<{ ok: true }>(`/v1/kmesh/v1/modules/transfer/${encodeURIComponent(id)}/claim-consumed`, {
      method: 'POST',
    }),

  kmeshV1RejectModuleTransfer: (id: string) =>
    req<{ ok: true; id: string; status: string }>(`/v1/kmesh/v1/modules/transfer/${encodeURIComponent(id)}/reject`, {
      method: 'POST',
    }),

  kmeshV1CancelModuleTransfer: (id: string) =>
    req<{ ok: true; id: string; status: string }>(`/v1/kmesh/v1/modules/transfer/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
    }),

  kmeshV1MobileArchive: (body: { gateway_id: number; msg_uuid: string; packet_b64: string }) =>
    req<{ ok: true; msg_uuid: string; status: string }>('/v1/kmesh/v1/mobile/archive', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  kmeshV1NodeBind: (nodeId: number) =>
    req<{ ok: true; nodeId: number }>('/v1/kmesh/v1/node/bind', {
      method: 'POST',
      body: JSON.stringify({ node_id: nodeId }),
    }),

  kmeshV1MobilePresence: (body: {
    gateway_id: number;
    node_id: number;
    rssi: number;
    hops: number;
    battery?: number;
    role?: number;
    fw_build?: number;
    chip_arch?: number;
    node_role?: number;
    radio_caps?: number;
    ota_state?: number;
    battery_pct?: number;
    /** Соседи «id:rssi:flags;…», LoRa-соседи «id:rssi;…» и состояние LoRa из хвоста presence (прошивка ≥1.5.8). */
    nb?: string;
    lnb?: string;
    lora_state?: number;
    lora_err?: number;
  }) =>
    req<{ ok: true }>('/v1/kmesh/v1/mobile/presence', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  /** Uplink мобильного шлюза: модуль → приложение → Hub. */
  kmeshV1MobileRelay: (body: {
    gateway_id: number;
    msg_uuid: string;
    packet_b64: string;
    src_id?: number;
    packet_id?: number;
    rssi?: number;
    iface?: number;
  }) =>
    req<{ ok: true; gateway_id: number }>('/v1/kmesh/v1/mobile/relay', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  /** Downlink мобильного шлюза: Hub → приложение → модуль. */
  kmeshV1MobileDownlink: (gatewayId: number, since = 0) =>
    req<{
      ok: true;
      cursor: number;
      items: Array<{
        kind: string;
        dst_node_id: number;
        packet_id: number;
        msg_uuid?: string;
        packet_b64?: string;
      }>;
    }>(`/v1/kmesh/v1/mobile/downlink?gateway_id=${gatewayId}&since=${since}`),

  kmeshV1Search: (q: string, type: 'all' | 'users' | 'groups' | 'channels' = 'all') =>
    req<{
      ok: true;
      query: string;
      results: Array<{ entityId: number; type: string; name: string; username?: string }>;
    }>(`/v1/kmesh/v1/search?q=${encodeURIComponent(q)}&type=${type}`),

  kmeshV1Feed: (since = 0) =>
    req<{
      ok: true;
      items: Array<{
        entityId: number;
        chatId: string;
        type: string;
        title: string;
        unreadCount: number;
        lastMsgUuid: string;
        timestamp: number;
        preview: string;
      }>;
    }>(`/v1/kmesh/v1/feed?since=${since}`),

  kmeshV1History: (chatId: string, before = 0, limit = 10) =>
    req<{
      ok: true;
      chatId: string;
      items: Array<{
        msgUuid: string;
        senderNodeId: number;
        ciphertextB64: string;
        nonce: string;
        header: Record<string, unknown>;
        timestamp: number;
      }>;
    }>(`/v1/kmesh/v1/history?chatId=${encodeURIComponent(chatId)}&before=${before}&limit=${limit}`),

  kmeshV1ChannelGateways: (chatId: string) =>
    req<{ ok: true; chatId: string; gateways: Array<{ gatewayId: number; members: number }> }>(
      `/v1/kmesh/v1/channel/gateways?chatId=${encodeURIComponent(chatId)}`,
    ),

  kmeshV1AdminNodesStatus: (params: { outdatedOnly?: boolean; role?: string; chip?: string } = {}) => {
    const q = new URLSearchParams();
    if (params.outdatedOnly) q.set('outdated_only', 'true');
    if (params.role) q.set('role', params.role);
    if (params.chip) q.set('chip', params.chip);
    return req<{
      ok: true;
      summary: {
        total: number;
        upToDate: number;
        outdated: number;
        downloading: number;
        pendingReboot: number;
        failed: number;
        byChip: Record<string, number>;
        byRole: Record<string, number>;
        latestByChip: Record<string, number>;
      };
      nodes: Array<{
        nodeId: number;
        chip: string;
        role: string;
        fwBuild: number;
        fwVersion: string;
        latestBuild: number;
        outdated: boolean;
        otaState: number;
        batteryPct: number;
        lastGatewayId: number;
        lastSeenAt: string;
      }>;
    }>(`/v1/kmesh/v1/admin/nodes/status${q.toString() ? `?${q}` : ''}`);
  },
};

export { toB64u };

export interface KmeshModuleAccess { public: boolean; guests: boolean; requests: boolean; relay: boolean; maxClients: number; mapVisible?: boolean; place?: { lat: number; lon: number; acc: number; at?: string } | null }
/** Подписанная Hub команда: queued — уже ушла модулю через шлюз. */
export interface KmeshSignedConfig { epoch: number; p: string; sig: string; queued: boolean }
export interface KmeshAccessItem {
  id: string; status: 'pending' | 'granted'; moduleMac: string; mod6: string; moduleName: string;
  username: string; displayName: string; netId: number; createdAt: string; expiresAt: string | null;
}
export interface KmeshAccessState {
  ok: true;
  incoming: KmeshAccessItem[];
  outgoing: KmeshAccessItem[];
  modules: Array<KmeshModuleAccess & { moduleMac: string; mod6: string; nodeId: number; apiKey?: { scopes: string[]; lastUsedAt: string | null } | null }>;
}

export interface FwStoreItem {
  id: string; title: string; description: string; chip: string; board: string; kind: 'source' | 'binary' | 'builtin';
  version: string; isPublic: boolean; status: string; reviewNote: string; sizeBytes: number; sha256: string;
  downloads: number; mine: boolean; createdAt: string;
}
