/**
 * Чистая логика адаптивного kMesh-туннеля (без RN/SQLite): окно
 * одновременно летящих запросов, backoff с джиттером и приоритеты путей.
 *
 * Вынесено отдельно, чтобы поведение проверялось node-смоуком без устройства
 * и чтобы meshHttp оставался тонким транспортом.
 */

/** Класс срочности запроса: 0 — фоновый опрос, 3 — сообщение/открытие чата. */
export type MeshPriority = 0 | 1 | 2 | 3;

export const MESH_PRIORITY = { lowest: 0, low: 1, normal: 2, high: 3 } as const;

/** Окно in-flight: 1 при плохом канале, 4 при стабильном. */
export const MESH_WINDOW_MIN = 1;
export const MESH_WINDOW_MAX = 4;
/** Как часто пересчитываем окно (не на каждый запрос). */
export const MESH_ADAPT_INTERVAL_MS = 5_000;
/** Сколько последних исходов учитывает доля успеха. */
export const MESH_SAMPLE_WINDOW = 24;
/** Ниже этого RSSI (dBm) тяжёлые передачи приостанавливаются, сообщения идут. */
export const MESH_WEAK_RSSI_DBM = -85;
/** Высокий RTT: окно не растёт выше 2, даже если ошибок мало. */
export const MESH_SLOW_RTT_MS = 15_000;

function clampWindow(value: number): number {
  return Math.min(MESH_WINDOW_MAX, Math.max(MESH_WINDOW_MIN, Math.round(value)));
}

/** Доля успехов 0..1 (пустой список — 0). */
export function successRate(samples: boolean[]): number {
  if (!samples.length) return 0;
  let ok = 0;
  for (const sample of samples) if (sample) ok += 1;
  return ok / samples.length;
}

export function average(values: number[]): number {
  if (!values.length) return 0;
  let sum = 0;
  for (const value of values) sum += value;
  return sum / values.length;
}

/**
 * Следующее окно по доле успеха с гистерезисом:
 *  - ≥95% успеха — +1 (до 4), но не выше 2 при среднем RTT > 15 с;
 *  - ≤60% — −1 (до 1);
 *  - между — без изменений (не дёргаем окно на каждом шуме).
 */
export function nextWindow(current: number, rate: number, avgRttMs = 0): number {
  const window = clampWindow(current);
  if (rate >= 0.95) {
    if (avgRttMs > MESH_SLOW_RTT_MS) return Math.min(window, 2);
    return Math.min(MESH_WINDOW_MAX, window + 1);
  }
  if (rate <= 0.6) return Math.max(MESH_WINDOW_MIN, window - 1);
  return window;
}

/**
 * Пауза после серии неудач: экспонента 0.5 с → 15 с с джиттером 0.5..1.5.
 * Потолок зависит от приоритета: сообщения ждут максимум 3 с, файлы/фон — дольше.
 */
export function backoffDelayMs(
  consecutiveFailures: number,
  priority: MeshPriority,
  random: () => number = Math.random,
): number {
  if (consecutiveFailures < 2) return 0;
  const base = Math.min(15_000, 500 * 2 ** Math.min(consecutiveFailures - 2, 5));
  const cap =
    priority >= MESH_PRIORITY.high ? 3_000 : priority >= MESH_PRIORITY.normal ? 10_000 : 30_000;
  const jitter = 0.5 + Math.max(0, Math.min(1, random()));
  return Math.min(cap, Math.round(base * jitter));
}

/**
 * Приоритет запроса по пути и методу:
 *  - HIGH: открытие чата/история/отправка сообщения/ключи чата, звонки;
 *  - NORMAL: прочие действия и чтения;
 *  - LOW: куски файловых transfer'ов;
 *  - LOWEST: фоновые опросы (presence, список чатов, профиль, карта, активный звонок)
 *    и служебные отметки (view/receipt/typing).
 */
export function priorityForPath(path: string, method = 'GET'): MeshPriority {
  // Тело длинного сообщения/голосового по открытию: это действие пользователя, а не bulk.
  if (/^\/v1\/chats\/[^/?]+\/messages\/[^/?]+\/mesh-part(\?|$)/.test(path)) return MESH_PRIORITY.high;
  if (/mesh-(file|part)/.test(path) || /\/objects\/[^/]+\/mesh-part/.test(path)) {
    return MESH_PRIORITY.low;
  }
  // Служебные отметки не меняют переписку: даже внутри пути чата они фоновые.
  if (/\/(view|receipt|typing)$/.test(path)) return MESH_PRIORITY.lowest;
  if (/^\/v1\/chats\/[^/?]+\/(messages|mesh-text|mesh-envelope|key|keys|account-keys)/.test(path)) {
    return MESH_PRIORITY.high;
  }
  if (/^\/v1\/calls\//.test(path)) {
    // Команды звонка идут отдельным bypass-путём, но активный статус — фоновый опрос.
    return /^\/v1\/calls\/active/.test(path) ? MESH_PRIORITY.lowest : MESH_PRIORITY.high;
  }
  if (method !== 'GET') return MESH_PRIORITY.high;
  if (/^\/v1\/(presence\/|chats(\?|$)|me(\?|$)|users\/|kmesh\/v1\/(modules|geo))/.test(path)) {
    return MESH_PRIORITY.lowest;
  }
  return MESH_PRIORITY.normal;
}

/** Тяжёлый трафик, который можно приостановить при слабом сигнале. */
export function isBulkPriority(priority: MeshPriority): boolean {
  return priority <= MESH_PRIORITY.low;
}

/** RSSI неизвестен (0) или ещё терпимый — не слабый. */
export function rssiIsWeak(rssiDbm: number): boolean {
  return Number.isFinite(rssiDbm) && rssiDbm < 0 && rssiDbm <= MESH_WEAK_RSSI_DBM;
}

/** Приостановить ли этот запрос при таком сигнале (bulk ждёт, сообщения идут). */
export function shouldPauseBulk(rssiDbm: number, priority: MeshPriority): boolean {
  return isBulkPriority(priority) && rssiIsWeak(rssiDbm);
}
