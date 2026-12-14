/**
 * «Тест связи» модуля: чистая логика вердиктов для двух режимов.
 *
 * Режим A (модуль подключён к этому клиенту напрямую): серия PING/PONG по
 * тому же BLE/USB-соединению, RTT измеряется в useConnectionTest.
 * Режим B (модуль не подключён / удалённый): вердикт собирается ТОЛЬКО из
 * реальных полей Hub (presence last_seen, RSSI, hops, battery, firmware).
 * Отсутствующие поля не выдумываются: они попадают в gaps и не участвуют
 * в вердикте (кроме возраста последнего сигнала, без которого вердикта нет).
 */

export type ConnectionVerdict = 'excellent' | 'good' | 'weak' | 'none' | 'unknown';

export const VERDICT_LABEL: Record<ConnectionVerdict, string> = {
  excellent: 'Отличная',
  good: 'Хорошая',
  weak: 'Слабая',
  none: 'Нет связи',
  unknown: 'Нет данных',
};

/* ------------------------------------------------------- режим A: live --- */

/** Сколько PING-ов в серии прямого теста. */
export const LIVE_PING_COUNT = 5;
/** Таймаут одного PING (запись + ожидание PONG). */
export const LIVE_PING_TIMEOUT_MS = 3000;
/**
 * Пороги вердикта прямого теста (все 5 PING):
 *  - «Отличная»: ответили все 5 и средний RTT ≤ 150 мс;
 *  - «Хорошая»: ответили ≥4 и средний RTT ≤ 400 мс;
 *  - «Слабая»: ответил хотя бы один, но условия выше не выполнены;
 *  - «Нет связи»: не ответил ни один.
 */
export const LIVE_EXCELLENT_MAX_AVG_MS = 150;
export const LIVE_GOOD_MAX_AVG_MS = 400;
/** Минимум ответов для «Хорошая» (из LIVE_PING_COUNT). */
export const LIVE_GOOD_MIN_RECEIVED = LIVE_PING_COUNT - 1;

export type PingOutcome = 'pong' | 'timeout' | 'send-failed';

export interface PingAttempt {
  index: number;
  /** RTT в мс; null — ответа не было (таймаут или кадр не ушёл). */
  rttMs: number | null;
  outcome: PingOutcome;
}

export interface PingSummary {
  total: number;
  received: number;
  lost: number;
  minMs: number | null;
  avgMs: number | null;
  maxMs: number | null;
}

export function summarizePings(attempts: PingAttempt[]): PingSummary {
  const rtts = attempts
    .map((a) => a.rttMs)
    .filter((v): v is number => v != null && Number.isFinite(v));
  return {
    total: attempts.length,
    received: rtts.length,
    lost: attempts.length - rtts.length,
    minMs: rtts.length ? Math.min(...rtts) : null,
    avgMs: rtts.length ? Math.round(rtts.reduce((s, v) => s + v, 0) / rtts.length) : null,
    maxMs: rtts.length ? Math.max(...rtts) : null,
  };
}

export function verdictForLivePings(summary: PingSummary): ConnectionVerdict {
  if (summary.received <= 0) return 'none';
  if (summary.total >= LIVE_PING_COUNT && summary.received >= LIVE_PING_COUNT
    && summary.avgMs != null && summary.avgMs <= LIVE_EXCELLENT_MAX_AVG_MS) {
    return 'excellent';
  }
  if (summary.received >= LIVE_GOOD_MIN_RECEIVED
    && summary.avgMs != null && summary.avgMs <= LIVE_GOOD_MAX_AVG_MS) {
    return 'good';
  }
  return 'weak';
}

/** Доля бара для RTT: линейно от scaleMs, минимум 5% у любого ответа. */
export function rttBarFraction(rttMs: number, scaleMs: number): number {
  if (!(scaleMs > 0)) return 0;
  return Math.max(0.05, Math.min(1, rttMs / scaleMs));
}

/* --------------------------------------------------- режим B: снимок Hub --- */

export interface RemoteModuleSnapshot {
  /** ISO-время последнего presence-сигнала от Hub; null — Hub его не сообщал. */
  lastSeenAt: string | null;
  /** Онлайн по Hub (presence/шлюз свежее 30 мин); null — неизвестно. */
  online: boolean | null;
  /** Лучший доступный RSSI (dBm); null — в данных Hub нет (0 трактуется как «нет данных»). */
  rssiDbm: number | null;
  /** Заряд, %; null — Hub не прислал. */
  batteryPct: number | null;
  /** Прошивка текстом, как прислал Hub/модуль; null — неизвестно. */
  firmware: string | null;
  /** Хопы в mesh (presence.hops или BFS по карте связей); null — неизвестно. */
  hops: number | null;
  /** Человекочитаемая роль; null — неизвестно. */
  roleLabel: string | null;
}

export interface RemoteAssessment {
  verdict: ConnectionVerdict;
  ageSec: number | null;
  /** Что именно известно и на чём стоит вердикт. */
  basis: string[];
  /** Каких полей не хватает — честно перечислены, а не подставлены. */
  gaps: string[];
}

/**
 * Пороги вердикта по возрасту последнего сигнала:
 *  - ≤ 2 мин → «Отличная» (понижение до «Хорошая» при RSSI ≤ −85 dBm или ≥3 хопов);
 *  - ≤ 15 мин → «Хорошая» (понижение до «Слабая» при RSSI ≤ −90 dBm или ≥4 хопов);
 *  - ≤ 60 мин → «Слабая»;
 *  - старше часа → «Нет связи»;
 *  - возраста нет вообще → «Нет данных» (вердикт без базы не выносим).
 * Battery/firmware/role на вердикт не влияют — только перечислены в basis.
 */
export const REMOTE_EXCELLENT_MAX_AGE_SEC = 120;
export const REMOTE_GOOD_MAX_AGE_SEC = 15 * 60;
export const REMOTE_WEAK_MAX_AGE_SEC = 60 * 60;
export const REMOTE_EXCELLENT_WEAK_RSSI_DBM = -85;
export const REMOTE_GOOD_WEAK_RSSI_DBM = -90;
export const REMOTE_EXCELLENT_MANY_HOPS = 3;
export const REMOTE_GOOD_MANY_HOPS = 4;

/** «12 мин назад», «2 ч назад» — короткая форма для basis. */
export function formatAgeShort(ageSec: number): string {
  if (!Number.isFinite(ageSec) || ageSec < 5) return 'только что';
  if (ageSec < 60) return `${Math.floor(ageSec)} сек назад`;
  if (ageSec < 3600) return `${Math.floor(ageSec / 60)} мин назад`;
  if (ageSec < 86_400) return `${Math.floor(ageSec / 3600)} ч назад`;
  return `${Math.floor(ageSec / 86_400)} дн назад`;
}

export function assessRemote(snapshot: RemoteModuleSnapshot, nowMs: number): RemoteAssessment {
  const basis: string[] = [];
  const gaps: string[] = [];

  const seenMs = snapshot.lastSeenAt ? Date.parse(snapshot.lastSeenAt) : NaN;
  const ageSec = Number.isFinite(seenMs) ? Math.max(0, Math.floor((nowMs - seenMs) / 1000)) : null;

  if (ageSec != null) {
    basis.push(`последний сигнал — ${formatAgeShort(ageSec)}`);
  } else {
    gaps.push('нет времени последнего сигнала от Hub');
  }
  if (snapshot.online === true) basis.push('Hub считает модуль онлайн (presence моложе 30 мин)');
  if (snapshot.rssiDbm != null) {
    basis.push(`RSSI ${Math.round(snapshot.rssiDbm)} dBm`);
  } else {
    gaps.push('Hub не прислал RSSI для этого модуля');
  }
  if (snapshot.hops != null) {
    basis.push(snapshot.hops === 0
      ? 'сам корневой узел карты (0 хопов)'
      : `расстояние в mesh — ${snapshot.hops} хоп.`);
  } else {
    gaps.push('расстояние в mesh неизвестно (нет ни в карте связей, ни в presence)');
  }
  if (snapshot.batteryPct != null) {
    basis.push(`заряд ${Math.round(snapshot.batteryPct)}%`);
  } else {
    gaps.push('заряд в данных Hub не указан');
  }
  if (snapshot.firmware) {
    basis.push(`прошивка ${snapshot.firmware}`);
  } else {
    gaps.push('прошивка в данных Hub не указана');
  }
  if (snapshot.roleLabel) basis.push(snapshot.roleLabel);

  if (ageSec == null) return { verdict: 'unknown', ageSec, basis, gaps };

  const weakRssiExcellent = snapshot.rssiDbm != null && snapshot.rssiDbm <= REMOTE_EXCELLENT_WEAK_RSSI_DBM;
  const weakRssiGood = snapshot.rssiDbm != null && snapshot.rssiDbm <= REMOTE_GOOD_WEAK_RSSI_DBM;
  const manyHopsExcellent = snapshot.hops != null && snapshot.hops >= REMOTE_EXCELLENT_MANY_HOPS;
  const manyHopsGood = snapshot.hops != null && snapshot.hops >= REMOTE_GOOD_MANY_HOPS;

  let verdict: ConnectionVerdict;
  if (ageSec <= REMOTE_EXCELLENT_MAX_AGE_SEC) {
    verdict = weakRssiExcellent || manyHopsExcellent ? 'good' : 'excellent';
  } else if (ageSec <= REMOTE_GOOD_MAX_AGE_SEC) {
    verdict = weakRssiGood || manyHopsGood ? 'weak' : 'good';
  } else if (ageSec <= REMOTE_WEAK_MAX_AGE_SEC) {
    verdict = 'weak';
  } else {
    verdict = 'none';
  }
  return { verdict, ageSec, basis, gaps };
}

/** Лучший (ближайший к нулю) реальный RSSI из кандидатов; 0 — «нет данных». */
export function bestRssi(...values: Array<number | null | undefined>): number | null {
  let best: number | null = null;
  for (const value of values) {
    const n = Number(value);
    if (!Number.isFinite(n) || n === 0) continue;
    if (best == null || n > best) best = n;
  }
  return best;
}

/**
 * Хопы от корня карты до узла по карте связей Hub (BFS, неориентированный граф).
 * Возвращает null, если узла в карте нет: расстояние не выдумываем.
 */
export function hopsFromTopology(
  rootNodeId: number,
  targetNodeId: number,
  links: Array<{ a: number; b: number }>,
): number | null {
  if (!rootNodeId || !targetNodeId) return null;
  if (rootNodeId === targetNodeId) return 0;
  const adj = new Map<number, number[]>();
  for (const l of links) {
    const a = Number(l.a);
    const b = Number(l.b);
    if (!a || !b) continue;
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    adj.get(a)!.push(b);
    adj.get(b)!.push(a);
  }
  const seen = new Set<number>([rootNodeId]);
  let frontier = [rootNodeId];
  for (let depth = 1; depth <= 16; depth += 1) {
    const next: number[] = [];
    for (const node of frontier) {
      for (const nb of adj.get(node) ?? []) {
        if (nb === targetNodeId) return depth;
        if (!seen.has(nb)) {
          seen.add(nb);
          next.push(nb);
        }
      }
    }
    if (!next.length) return null;
    frontier = next;
  }
  return null;
}
