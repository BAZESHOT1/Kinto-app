/**
 * Чистая оценка модуля для автовыбора рабочего канала kMesh.
 *
 * Компоненты (вес):
 *  - сигнал RSSI из INFO (0.45): −100 дБм → 0, −40 дБм → 1; неизвестен → 0.5;
 *  - батарея (0.10): только если модуль её сообщил, иначе вес не учитывается;
 *  - тариф (0.25): свой модуль бесплатен (1), чужой дешевле (1 / (1 + цена/2000));
 *  - нагрузка (0.15): очередь отправки 0 → 1, 8 → 0.5, 50 → 0.14;
 *  - шлюз (0.05): модуль видит Hub или сам является шлюзом.
 *
 * Итог 0..1: сумма «вес × значение» / сумма доступных весов. Функция без
 * состояния и побочных эффектов — проверяется node-smoke без RN и устройства.
 */
export type ModuleScoreKind = 'own' | 'granted' | 'public';

export interface ModuleScoreInput {
  kind: ModuleScoreKind;
  /** RSSI прямого канала, dBm; 0/undefined/≤−100 — неизвестен. */
  rssi?: number | null;
  /** Заряд 0..100; 0/undefined — модуль не сообщил. */
  battery?: number | null;
  /** Очередь отправки в модуль: больше — хуже. */
  queue?: number | null;
  /** Модуль видит шлюз (или сам шлюз). */
  gateway?: boolean | null;
  /** Цена 1 МБ через этот модуль, милии KOIN; null/undefined — неизвестна. */
  pricePerMbMilli?: number | null;
}

/** Веса компонентов; при отсутствии батареи оставшиеся нормируются заново. */
export const MODULE_SCORE_WEIGHTS = {
  signal: 0.45,
  battery: 0.1,
  tariff: 0.25,
  load: 0.15,
  gateway: 0.05,
} as const;

/** Переключаемся на запасной, только если он лучше рабочего минимум на 20%. */
export const DEFAULT_SWITCH_HYSTERESIS = 0.2;
/** И абсолютный минимум выигрыша: у нулевых оценок 20% — это почти ничего. */
export const MIN_SWITCH_GAIN = 0.05;

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

/** Сигнал: −100 дБм → 0, −40 дБм и лучше → 1; неизвестен → null. */
export function scoreSignal(rssi?: number | null): number | null {
  const value = Number(rssi);
  if (!Number.isFinite(value) || value === 0 || value <= -100) return null;
  return clamp01((value + 100) / 60);
}

/** Батарея: 0..100 → 0..1; не сообщена → null (вес не учитываем). */
export function scoreBattery(battery?: number | null): number | null {
  const value = Number(battery);
  if (!Number.isFinite(value) || value <= 0) return null;
  return clamp01(value / 100);
}

/** Тариф: свой модуль бесплатен; чужой тем дешевле, чем ниже цена за МБ. */
export function scoreTariff(kind: ModuleScoreKind, pricePerMbMilli?: number | null): number {
  if (kind === 'own') return 1;
  const price = Number(pricePerMbMilli);
  if (pricePerMbMilli == null || !Number.isFinite(price) || price < 0) return 0.5;
  return clamp01(1 / (1 + price / 2000));
}

/** Нагрузка: пустая очередь 1, 8 пакетов 0.5, 50 пакетов ≈ 0.14. */
export function scoreLoad(queue?: number | null): number {
  const value = Math.max(0, Number(queue) || 0);
  return 1 / (1 + value / 8);
}

export function scoreModule(input: ModuleScoreInput): number {
  const parts: Array<[weight: number, value: number]> = [];
  parts.push([MODULE_SCORE_WEIGHTS.signal, scoreSignal(input.rssi) ?? 0.5]);
  const battery = scoreBattery(input.battery);
  if (battery != null) parts.push([MODULE_SCORE_WEIGHTS.battery, battery]);
  parts.push([MODULE_SCORE_WEIGHTS.tariff, scoreTariff(input.kind, input.pricePerMbMilli)]);
  parts.push([MODULE_SCORE_WEIGHTS.load, scoreLoad(input.queue)]);
  parts.push([MODULE_SCORE_WEIGHTS.gateway, input.gateway ? 1 : 0]);
  let sum = 0;
  let weights = 0;
  for (const [weight, value] of parts) {
    sum += weight * value;
    weights += weight;
  }
  return weights > 0 ? sum / weights : 0;
}

/** Стоит ли менять текущий модуль на лучший: строго лучше, выигрыш ≥ гистерезиса и ≥ MIN_SWITCH_GAIN. */
export function isBetterModule(
  best: number,
  current: number,
  hysteresis = DEFAULT_SWITCH_HYSTERESIS,
): boolean {
  if (!Number.isFinite(best) || !Number.isFinite(current)) return false;
  return best > current && best - current >= MIN_SWITCH_GAIN && best >= current * (1 + Math.max(0, hysteresis));
}
