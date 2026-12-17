/**
 * Счётчики kMesh-трафика через BLE для оплаты Koin (POST /v1/koin/traffic).
 *
 * Что считаем (v1, осознанно):
 * - bytesUp — байты, успешно записанные в GATT (RX-характеристика модуля),
 *   включая обёртку кадра как есть. bytesDown — байты, прочитанные из
 *   TX-характеристика. Заголовки BLE/MTU не считаем отдельно: пакет ≤512 Б,
 *   накладные расходы малы на фоне полезной нагрузки, а единообразие важнее.
 * - Статусная характеристика (a5c3) НЕ считается: это link-телеметрия, а не
 *   kMesh-данные, и она легко отделяется. Сканирование/RSSI не считаем.
 * - Интернет-HTTP не считаем: считаем только на BLE-линке (native + web BT).
 *   USB (Web Serial) не считаем — это не BLE-атрибуция feature 2.
 * - Свои модули тоже репортим: Hub сам исключает их из списания (own free),
 *   а фильтрация на клиенте не нужна и была бы источником расхождений.
 *
 * Атрибуция: канонический MAC Hub выводит из hardwareId (`esp32-<12 hex>` →
 * `aa:bb:cc:dd:ee:ff`), поэтому именно он первичен. Резерв — bleMod6 из INFO
 * через карту mod6→MAC (учим из hardwareId и сеем из списка модулей Hub).
 * BLE MAC / deviceId НЕ используем как fallback: у ESP32 это другой адрес,
 * Hub его в user_modules не знает, и весь батч ушёл бы в unknown_module.
 * Неразрешённый MAC → в отчёт не попадает, только в debug-счётчик unknown*.
 *
 * Семантика доставки: батчи — дельты «с последнего ack». После 200 вычитаем
 * ровно отправленный снимок (трафик, пришедший во время POST, не теряется).
 * При ошибке бакеты остаются и уйдут следующим flush (at-least-once: окно
 * «Hub принял, а клиент убили до вычитания» даст повторное списание байтов —
 * идемпотентного ключа в протоколе Hub нет, окно узкое).
 *
 * Локальная статистика для UI: рядом с pending-очередью `buckets` в том же
 * состоянии лежит накопительный `usage` (та же форма {день: {MAC: up/down}}),
 * который НЕ вычитается после успешной отправки. По нему приложение показывает
 * трафик за 30 дней, сегодня и мини-бары 7 дней; новых запросов к Hub нет.
 */

import { noteBleWrite } from '../perf/metrics';

export interface TrafficBucket {
  up: number;
  down: number;
}

export type TrafficBuckets = Record<string, Record<string, TrafficBucket>>;

export interface TrafficReportInput {
  moduleMac: string;
  bytesUp: number;
  bytesDown: number;
  day: string;
}

export interface TrafficState {
  v: 1;
  /** Pending-очередь: уходит на Hub и вычитается после успешного POST. */
  buckets: TrafficBuckets;
  /** Накопительная статистика для UI: не вычитается при отправке, живёт 31 день. */
  usage: TrafficBuckets;
  mod6Mac: Record<string, string>;
  unknownUp: number;
  unknownDown: number;
}

/** Подсказка атрибуции из ModuleInfo подключённого модуля. */
export interface TrafficMacHint {
  hardwareId?: string | null;
  bleMod6?: string | null;
}

export interface TrafficStorage {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove?(key: string): Promise<void>;
}

export interface TrafficReporterDeps {
  storage: TrafficStorage;
  post: (reports: TrafficReportInput[]) => Promise<unknown>;
  now?: () => number;
  storageKey?: string;
}

export interface KoinTrafficFlushResult {
  sent: number;
  failed: number;
  pendingBytes: number;
}

export const KOIN_TRAFFIC_STORAGE_KEY = 'kl:koin-traffic-v1';
/** Hub: не больше 500 МБ (up+down) в одном отчёте и 365 отчётов в POST. */
export const MAX_TRAFFIC_REPORT_BYTES = 500_000_000;
export const MAX_REPORTS_PER_POST = 365;
/**
 * Hub принимает дни [сегодня−31, сегодня]; храним 31 день — этого хватает
 * 30-дневной сводке UI и одному дню запаса на рассинхрон часов.
 * Объём: ~40 MAC × 31 день × 2 счётчика × 2 (pending + usage) ≈ 120 КБ JSON.
 */
export const MAX_STORED_DAYS = 31;
export const MAX_HUB_DAY_LAG_DAYS = 31;
/** Санитария хранилища: суммарные байты сверх этого режем с самых старых дней. */
export const MAX_STORED_BYTES = 2_000_000_000;
/** 1 МБ тарификации Hub = 1 000 000 байт (trafficChargeMilli: bytes × price / 1e6). */
export const TRAFFIC_MB_BYTES = 1_000_000;
/** Окно сводки в карточке трафика и число дней для мини-баров. */
export const USAGE_WINDOW_DAYS = 30;
export const USAGE_BAR_DAYS = 7;
const MAX_MOD6_ENTRIES = 256;
const PERSIST_DEBOUNCE_MS = 1000;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/* ------------------------------------------------------- чистые helpers -- */

export function utcDayISO(atMs: number): string {
  return new Date(atMs).toISOString().slice(0, 10);
}

export function addDaysISO(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function isValidDayISO(day: string): boolean {
  if (!DAY_RE.test(day)) return false;
  const d = new Date(`${day}T00:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === day;
}

/** Любое представление MAC → `aa:bb:cc:dd:ee:ff`; null, если не 12 hex. */
export function normalizeTrafficMac(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const hex = value
    .trim()
    .toLowerCase()
    .replace(/^esp32-/, '')
    .replace(/[^0-9a-f]/g, '');
  if (hex.length !== 12) return null;
  return hex.match(/.{2}/g)!.join(':');
}

export function mod6OfMac(mac: string): string {
  return mac.replace(/[^0-9a-f]/gi, '').toLowerCase().slice(-6);
}

function normalizeMod6(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const hex = value.trim().toLowerCase().replace(/^esp32-/, '').replace(/[^0-9a-f]/g, '');
  if (hex.length === 6) return hex;
  if (hex.length === 12) return hex.slice(-6);
  return null;
}

/**
 * MAC для отчёта: hardwareId (12 hex) → карта mod6→MAC по bleMod6 → null.
 * BLE MAC/deviceId сознательно не участвуют (см. шапку файла).
 */
export function resolveTrafficMac(
  hint: TrafficMacHint,
  mod6Mac: Record<string, string> = {},
): string | null {
  const fromHardware = normalizeTrafficMac(hint.hardwareId ?? undefined);
  if (fromHardware) return fromHardware;
  const mod6 = normalizeMod6(hint.bleMod6);
  if (mod6) {
    const mapped = normalizeTrafficMac(mod6Mac[mod6]);
    if (mapped) return mapped;
  }
  return null;
}

function sanitizeCount(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(Math.floor(n), MAX_STORED_BYTES);
}

export function emptyTrafficState(): TrafficState {
  return { v: 1, buckets: {}, usage: {}, mod6Mac: {}, unknownUp: 0, unknownDown: 0 };
}

/** Разобранное/починенное состояние из kv; любой мусор → пустое состояние. */
export function parseTrafficState(raw: string | null): TrafficState {
  if (!raw) return emptyTrafficState();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return emptyTrafficState();
  }
  return sanitizeTrafficState(parsed);
}

/** Разобрать {день: {MAC: {up, down}}}: битые дни/MAC/нули отбрасываем, счётчики чиним. */
function sanitizeBuckets(raw: unknown): TrafficBuckets {
  const out: TrafficBuckets = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [day, perMac] of Object.entries(raw as Record<string, unknown>)) {
    if (!isValidDayISO(day) || !perMac || typeof perMac !== 'object') continue;
    for (const [macRaw, bucketRaw] of Object.entries(perMac as Record<string, unknown>)) {
      const mac = normalizeTrafficMac(macRaw);
      if (!mac || !bucketRaw || typeof bucketRaw !== 'object') continue;
      const b = bucketRaw as Record<string, unknown>;
      const up = sanitizeCount(b.up);
      const down = sanitizeCount(b.down);
      if (!up && !down) continue;
      (out[day] ??= {})[mac] = { up, down };
    }
  }
  return out;
}

function copyBuckets(buckets: TrafficBuckets): TrafficBuckets {
  const out: TrafficBuckets = {};
  for (const [day, perMac] of Object.entries(buckets)) {
    out[day] = {};
    for (const [mac, b] of Object.entries(perMac)) out[day]![mac] = { ...b };
  }
  return out;
}

export function sanitizeTrafficState(raw: unknown): TrafficState {
  const out = emptyTrafficState();
  if (!raw || typeof raw !== 'object') return out;
  const r = raw as Record<string, unknown>;
  out.buckets = sanitizeBuckets(r.buckets);
  // Состояние старой версии: накопительной статистики ещё нет — начинаем её
  // с pending-бакетов, чтобы карточка не была пустой до первого flush.
  out.usage = r.usage && typeof r.usage === 'object' ? sanitizeBuckets(r.usage) : copyBuckets(out.buckets);
  const mod6Mac = r.mod6Mac && typeof r.mod6Mac === 'object' ? (r.mod6Mac as Record<string, unknown>) : {};
  for (const [mod6Raw, macRaw] of Object.entries(mod6Mac)) {
    const mod6 = normalizeMod6(mod6Raw);
    const mac = normalizeTrafficMac(macRaw);
    if (mod6 && mac) out.mod6Mac[mod6] = mac;
  }
  out.unknownUp = sanitizeCount(r.unknownUp);
  out.unknownDown = sanitizeCount(r.unknownDown);
  return out;
}

/**
 * Обрезка одних бакетов: дни старше последних MAX_STORED_DAYS выбрасываем,
 * затем — самые старые дни при переполнении суммарного бюджета байтов.
 * Будущие дни (рассинхрон часов) не трогаем: они не старше cutoff.
 */
function pruneBuckets(buckets: TrafficBuckets, todayISO: string): TrafficBuckets {
  const cutoff = addDaysISO(todayISO, -(MAX_STORED_DAYS - 1));
  const days = Object.keys(buckets)
    .filter((d) => isValidDayISO(d) && d >= cutoff)
    .sort();
  let total = 0;
  for (const d of days) {
    for (const b of Object.values(buckets[d]!)) total += b.up + b.down;
  }
  const out: TrafficBuckets = {};
  for (const d of days) {
    if (total > MAX_STORED_BYTES) {
      for (const b of Object.values(buckets[d]!)) total -= b.up + b.down;
      continue;
    }
    out[d] = buckets[d]!;
  }
  return out;
}

/**
 * Обрезка хранилища: pending и накопительная статистика живут по одинаковым
 * правилам (31 день + бюджет байтов), иначе карточка трафика теряла бы дни
 * раньше, чем очередь успевает уйти на Hub.
 */
export function pruneTrafficState(state: TrafficState, todayISO: string): TrafficState {
  const mod6Entries = Object.entries(state.mod6Mac).slice(0, MAX_MOD6_ENTRIES);
  return {
    v: 1,
    buckets: pruneBuckets(state.buckets, todayISO),
    usage: pruneBuckets(state.usage ?? {}, todayISO),
    mod6Mac: Object.fromEntries(mod6Entries),
    unknownUp: state.unknownUp,
    unknownDown: state.unknownDown,
  };
}

export function totalTrafficBytes(buckets: TrafficBuckets): number {
  let total = 0;
  for (const perMac of Object.values(buckets)) {
    for (const b of Object.values(perMac)) total += b.up + b.down;
  }
  return total;
}

/* -------------------------------------- локальная сводка для UI ---------- */

export interface TrafficUsageDay {
  day: string;
  up: number;
  down: number;
}

export interface ModuleTrafficUsage {
  mac: string;
  mod6: string;
  /** Сумма за окно (30 дней, включая сегодня). */
  up: number;
  down: number;
  todayUp: number;
  todayDown: number;
  /** Последние USAGE_BAR_DAYS дней по возрастанию; нулевые дни включены. */
  days: TrafficUsageDay[];
}

/** Дни окна по возрастанию: [todayISO−days+1 … todayISO]. */
export function usageDayList(todayISO: string, days: number): string[] {
  const out: string[] = [];
  const n = Math.max(1, Math.floor(days));
  for (let i = n - 1; i >= 0; i -= 1) out.push(addDaysISO(todayISO, -i));
  return out;
}

/**
 * Сводка по модулям из накопительных бакетов: 30 дней, сегодня и 7 дней для
 * мини-баров. MAC без трафика в окне не попадает; порядок — по убыванию суммы.
 * Чистая функция: проверяется node-smoke без RN и устройства.
 */
export function summarizeTrafficUsage(
  buckets: TrafficBuckets,
  todayISO: string,
  windowDays = USAGE_WINDOW_DAYS,
  barDays = USAGE_BAR_DAYS,
): ModuleTrafficUsage[] {
  if (!isValidDayISO(todayISO)) return [];
  const window = usageDayList(todayISO, windowDays);
  const bars = usageDayList(todayISO, Math.min(barDays, windowDays));
  const rows = new Map<string, ModuleTrafficUsage>();
  for (const day of window) {
    const perMac = buckets[day];
    if (!perMac) continue;
    for (const [mac, raw] of Object.entries(perMac)) {
      const up = sanitizeCount(raw.up);
      const down = sanitizeCount(raw.down);
      if (!up && !down) continue;
      let row = rows.get(mac);
      if (!row) {
        row = {
          mac,
          mod6: mod6OfMac(mac),
          up: 0,
          down: 0,
          todayUp: 0,
          todayDown: 0,
          days: bars.map((d) => ({ day: d, up: 0, down: 0 })),
        };
        rows.set(mac, row);
      }
      row.up += up;
      row.down += down;
      if (day === todayISO) {
        row.todayUp += up;
        row.todayDown += down;
      }
      const bar = row.days.find((b) => b.day === day);
      if (bar) {
        bar.up += up;
        bar.down += down;
      }
    }
  }
  return [...rows.values()].sort((a, b) => b.up + b.down - (a.up + a.down) || a.mac.localeCompare(b.mac));
}

/**
 * Оценка списания KOIN за байты, в милии KOIN: как Hub, ceil(bytes × price / 1 МБ).
 * null — цена неизвестна (Hub её не сообщил); 0 — трафика нет.
 */
export function estimateKoinMilli(bytes: number, pricePerMbMilli: number | null | undefined): number | null {
  const price = Number(pricePerMbMilli);
  if (pricePerMbMilli == null || !Number.isFinite(price) || price < 0) return null;
  if (!Number.isFinite(bytes) || bytes <= 0) return 0;
  return Math.ceil((bytes * price) / TRAFFIC_MB_BYTES);
}

/**
 * Бакеты → отчёты Hub: дни только [сегодня−31, сегодня], запись режется на
 * куски ≤500 МБ (up+down), порядок детерминирован (день, MAC).
 */
export function buildTrafficReports(buckets: TrafficBuckets, todayISO: string): TrafficReportInput[] {
  const earliest = addDaysISO(todayISO, -MAX_HUB_DAY_LAG_DAYS);
  const reports: TrafficReportInput[] = [];
  for (const day of Object.keys(buckets).sort()) {
    if (!isValidDayISO(day) || day > todayISO || day < earliest) continue;
    const perMac = buckets[day]!;
    for (const mac of Object.keys(perMac).sort()) {
      let up = Math.max(0, Math.floor(perMac[mac]!.up));
      let down = Math.max(0, Math.floor(perMac[mac]!.down));
      while (up > 0 || down > 0) {
        const takeUp = Math.min(up, MAX_TRAFFIC_REPORT_BYTES);
        const takeDown = Math.min(down, MAX_TRAFFIC_REPORT_BYTES - takeUp);
        reports.push({ moduleMac: mac, bytesUp: takeUp, bytesDown: takeDown, day });
        up -= takeUp;
        down -= takeDown;
      }
    }
  }
  return reports;
}

/** Вычитание отправленного снимка: новый трафик поверх снимка сохраняется. */
export function subtractTrafficReports(
  buckets: TrafficBuckets,
  reports: TrafficReportInput[],
): TrafficBuckets {
  const out: TrafficBuckets = {};
  for (const [day, perMac] of Object.entries(buckets)) {
    out[day] = {};
    for (const [mac, b] of Object.entries(perMac)) out[day]![mac] = { ...b };
  }
  for (const r of reports) {
    const perMac = out[r.day];
    const bucket = perMac?.[r.moduleMac];
    if (!perMac || !bucket) continue;
    bucket.up = Math.max(0, bucket.up - r.bytesUp);
    bucket.down = Math.max(0, bucket.down - r.bytesDown);
    if (!bucket.up && !bucket.down) delete perMac[r.moduleMac];
    if (!Object.keys(perMac).length) delete out[r.day];
  }
  return out;
}

/* ------------------------------------------------------------- репортер -- */

export class TrafficReporter {
  private state: TrafficState | null = null;
  private loadPromise: Promise<TrafficState> | null = null;
  private writeChain: Promise<void> = Promise.resolve();
  private flushPromise: Promise<KoinTrafficFlushResult> | null = null;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private dirty = false;
  private readonly nowFn: () => number;
  private readonly storageKey: string;

  constructor(private readonly deps: TrafficReporterDeps) {
    this.nowFn = deps.now ?? Date.now;
    this.storageKey = deps.storageKey ?? KOIN_TRAFFIC_STORAGE_KEY;
  }

  async load(): Promise<TrafficState> {
    if (this.state) return this.state;
    if (this.loadPromise) return this.loadPromise;
    this.loadPromise = (async () => {
      let state = emptyTrafficState();
      try {
        state = parseTrafficState(await this.deps.storage.get(this.storageKey));
      } catch {
        state = emptyTrafficState();
      }
      state = pruneTrafficState(state, utcDayISO(this.nowFn()));
      this.state = state;
      return state;
    })();
    return this.loadPromise;
  }

  /** Синхронный снимок для отладки; null — хранилище ещё не загружено. */
  peekState(): TrafficState | null {
    return this.state ? (JSON.parse(JSON.stringify(this.state)) as TrafficState) : null;
  }

  pendingBytes(): number {
    return this.state ? totalTrafficBytes(this.state.buckets) : 0;
  }

  /**
   * Записать байты. Транспорты зовут синхронный record(); recordAsync — для
   * тестов и мест, где ожидание допустимо. День — по моменту записи (UTC),
   * поэтому переход через полночь в открытой сессии идёт в новый бакет.
   */
  record(dir: 'up' | 'down', bytes: number, hint: TrafficMacHint = {}, atMs?: number): void {
    void this.recordAsync(dir, bytes, hint, atMs).catch(() => undefined);
  }

  async recordAsync(
    dir: 'up' | 'down',
    bytes: number,
    hint: TrafficMacHint = {},
    atMs?: number,
  ): Promise<string | null> {
    if (!Number.isFinite(bytes) || bytes <= 0) return null;
    const n = Math.floor(bytes);
    const at = atMs ?? this.nowFn();
    if (!Number.isFinite(at)) return null;
    const state = await this.load();
    const mac = resolveTrafficMac(hint, state.mod6Mac);
    if (!mac) {
      if (dir === 'up') state.unknownUp += n;
      else state.unknownDown += n;
      this.schedulePersist();
      return null;
    }
    state.mod6Mac[mod6OfMac(mac)] = mac;
    const day = utcDayISO(at);
    const bucket = ((state.buckets[day] ??= {})[mac] ??= { up: 0, down: 0 });
    if (dir === 'up') bucket.up += n;
    else bucket.down += n;
    // Та же дельта в накопительную статистику: flush вычитает только pending.
    const usage = (state.usage ??= {});
    const usageBucket = ((usage[day] ??= {})[mac] ??= { up: 0, down: 0 });
    if (dir === 'up') usageBucket.up += n;
    else usageBucket.down += n;
    this.state = pruneTrafficState(state, utcDayISO(this.nowFn()));
    this.schedulePersist();
    return mac;
  }

  /** Подсеять карту mod6→MAC (например, из GET /v1/kmesh/v1/modules). */
  rememberModuleMacs(entries: Array<{ moduleMac?: string | null }>): void {
    void this.rememberModuleMacsAsync(entries).catch(() => undefined);
  }

  async rememberModuleMacsAsync(entries: Array<{ moduleMac?: string | null }>): Promise<void> {
    const state = await this.load();
    for (const entry of entries) {
      const mac = normalizeTrafficMac(entry.moduleMac ?? undefined);
      if (mac) state.mod6Mac[mod6OfMac(mac)] = mac;
    }
    this.state = pruneTrafficState(state, utcDayISO(this.nowFn()));
    this.schedulePersist();
  }

  private schedulePersist(): void {
    this.dirty = true;
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      void this.persistNow().catch(() => undefined);
    }, PERSIST_DEBOUNCE_MS);
    (this.persistTimer as unknown as { unref?: () => void }).unref?.();
  }

  /** Записать состояние в kv; параллельные записи сериализуем цепочкой. */
  persistNow(force = false): Promise<void> {
    const run = async (): Promise<void> => {
      if (!this.state || (!force && !this.dirty)) return;
      const snapshot = JSON.stringify(this.state);
      this.dirty = false;
      await this.deps.storage.set(this.storageKey, snapshot);
    };
    const next = this.writeChain.then(run, run);
    this.writeChain = next.catch(() => undefined);
    return next;
  }

  flush(): Promise<KoinTrafficFlushResult> {
    if (this.flushPromise) return this.flushPromise;
    this.flushPromise = this.doFlush().finally(() => {
      this.flushPromise = null;
    });
    return this.flushPromise;
  }

  private async doFlush(): Promise<KoinTrafficFlushResult> {
    const loaded = await this.load();
    const today = utcDayISO(this.nowFn());
    this.state = pruneTrafficState(loaded, today);
    this.dirty = true;
    const reports = buildTrafficReports(this.state.buckets, today);
    if (!reports.length) {
      await this.persistNow(true).catch(() => undefined);
      return { sent: 0, failed: 0, pendingBytes: 0 };
    }
    // Снимок должен пережить kill приложения до POST (бакеты ещё pending).
    await this.persistNow(true).catch(() => undefined);

    // Батч на один MAC: «плохой» MAC (Hub 400) не блокирует остальные.
    const byMac = new Map<string, TrafficReportInput[]>();
    for (const r of reports) {
      const list = byMac.get(r.moduleMac) ?? [];
      list.push(r);
      byMac.set(r.moduleMac, list);
    }

    let sent = 0;
    let failed = 0;
    let abortRest = false;
    for (const batch of byMac.values()) {
      if (abortRest) {
        failed += batch.length;
        continue;
      }
      for (let off = 0; off < batch.length; off += MAX_REPORTS_PER_POST) {
        const chunk = batch.slice(off, off + MAX_REPORTS_PER_POST);
        try {
          await this.deps.post(chunk);
          this.state = {
            ...this.state!,
            buckets: subtractTrafficReports(this.state!.buckets, chunk),
          };
          this.dirty = true;
          sent += chunk.length;
        } catch (error) {
          failed += chunk.length;
          const status = (error as { status?: unknown } | null)?.status;
          const clientError = typeof status === 'number' && status >= 400 && status < 500;
          if (clientError) {
            // Этот MAC Hub не примет — пропускаем его остаток, пробуем прочих.
            failed += batch.length - off - chunk.length;
            break;
          }
          // Сеть/5xx/401: дальше тем же flush вряд ли лучше — стоп до след.
          abortRest = true;
          break;
        }
      }
    }
    await this.persistNow(true).catch(() => undefined);
    return { sent, failed, pendingBytes: totalTrafficBytes(this.state.buckets) };
  }
}

/* ------------------------------------------- синглтон по умолчанию ----- */

let shared: TrafficReporter | null = null;

export function getTrafficReporter(): TrafficReporter {
  if (!shared) {
    shared = new TrafficReporter({
      storage: {
        get: async (key) => (await import('../crypto/storage')).kv.get(key),
        set: async (key, value) => (await import('../crypto/storage')).kv.set(key, value),
      },
      post: async (reports) => (await import('../data/api')).api.koinReportTraffic(reports),
    });
  }
  return shared;
}

/** Сводка по модулям из локального накопительного хранилища (без запросов к Hub). */
export async function loadTrafficUsage(now = Date.now()): Promise<ModuleTrafficUsage[]> {
  const state = await getTrafficReporter().load();
  return summarizeTrafficUsage(state.usage ?? {}, utcDayISO(now));
}

/** Горячий путь BLE: никогда не бросает и не ждёт хранилище. */
export function recordTrafficBytes(
  dir: 'up' | 'down',
  bytes: number,
  hint: TrafficMacHint = {},
): void {
  // Счётчик для dev-панели: каждая фактическая GATT-запись вверх.
  if (dir === 'up') noteBleWrite(bytes);
  try {
    getTrafficReporter().record(dir, bytes, hint);
  } catch {
    /* счётчик не должен ломать BLE-обмен */
  }
}

export function flushKoinTraffic(): Promise<KoinTrafficFlushResult> {
  return getTrafficReporter().flush();
}

export function rememberKoinModuleMacs(entries: Array<{ moduleMac?: string | null }>): void {
  try {
    getTrafficReporter().rememberModuleMacs(entries);
  } catch {
    /* ignore */
  }
}
