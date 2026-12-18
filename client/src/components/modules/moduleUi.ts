/** Общие константы и подписи экрана модулей. */

export const MESH_ALWAYS = {
  /** Глобальная сеть едина для всех модулей; UI только показывает параметры. */
  networkLine: 'Сеть SG-MESH · канал 11 · 868.95 МГц · SF7 / BW250 · hops 14/12',
  publicIdLength: 8,
} as const;

export function moduleRoleLabel(role: string | undefined | null): string {
  switch (role) {
    case 'repeater':
      return 'Модуль сети';
    case 'wearable':
      return 'Модуль сети';
    case 'gateway':
      return 'Шлюз';
    default:
      return 'Шлюз';
  }
}

export function moduleTransportLabel(transport: string | undefined | null): string {
  switch (transport) {
    case 'lora':
      return 'LoRa';
    case 'ble':
      return 'BLE';
    case 'usb':
      return 'USB';
    default:
      return 'Wi-Fi';
  }
}

/** Среда работы модуля: Wi-Fi, LoRa или оба канала. */
export function moduleEnvironmentLabel(kind: string | undefined | null, transport?: string | null): string {
  const value = `${kind ?? ''} ${transport ?? ''}`.toLowerCase();
  if (value.includes('lora')) return 'Wi-Fi + LoRa';
  if (value.includes('ble')) return 'BLE';
  if (value.includes('usb')) return 'USB';
  return 'Wi-Fi';
}

/* ---- маршрут на карте покрытия (public/geomap.html) ---- */

/** Радио одного участка пути: ESP-NOW, LoRa или неизвестно. */
export type MapPathKind = 'espnow' | 'lora' | 'unknown';

/** Участок маршрута в [lon, lat] — формат GeoJSON/MapLibre. */
export interface MapPathSegment {
  from: [number, number];
  to: [number, number];
  kind: MapPathKind;
}

export type ModuleStatusText = 'онлайн' | 'офлайн' | 'заблокирован' | 'отвязан';
export type ModuleStatusTone = 'success' | 'neutral' | 'danger' | 'warning';

/** Единый статус карточки и узла карты: блокировка важнее online. */
export function moduleStatusView(module: {
  blocked?: boolean;
  status?: string;
  online?: boolean;
}): { text: ModuleStatusText; tone: ModuleStatusTone } {
  if (module.blocked || module.status === 'blocked') return { text: 'заблокирован', tone: 'danger' };
  if (module.status === 'detached') return { text: 'отвязан', tone: 'warning' };
  if (module.online === true) return { text: 'онлайн', tone: 'success' };
  return { text: 'офлайн', tone: 'neutral' };
}

/**
 * Хопы до шлюза: показываем только если сервер реально прислал число.
 * Ничего не додумываем — иначе карта и карточки начнут врать.
 * null/'' пропускаем: Number(null) === 0 раньше превращал «нет данных» в «0 хопов».
 */
export function moduleHops(module: object): number | null {
  const raw = module as Record<string, unknown>;
  for (const key of ['hops', 'hopCount', 'hopsToGateway', 'hops_to_gateway']) {
    const value = raw[key];
    if (value == null || value === '') continue;
    const n = Number(value);
    if (Number.isFinite(n) && n >= 0) return Math.trunc(n);
  }
  return null;
}

/** Хопы до шлюза и откуда они взялись: от самого шлюза, presence Hub или INFO. */
export interface GatewayHops {
  hops: number;
  source: 'self' | 'presence' | 'neighbor';
}

/**
 * Хопы до шлюза без выдуманных нулей. Presence Hub точнее всего, но 0 для
 * не-шлюза ничего не доказывает (поле могли не заполнить) — его не показываем.
 * Тогда смотрим INFO: модуль сам шлюз (0) или слышит шлюз напрямую (1).
 * Иначе null → «Неизвестно». Число хопов прошивка в INFO пока не шлёт:
 * есть только gi (первый хоп) и lp (LoRa на пути).
 */
export function gatewayHops(input: {
  gateway?: boolean;
  presenceHops?: number | null;
  nb?: readonly number[][] | null;
}): GatewayHops | null {
  if (input.gateway) return { hops: 0, source: 'self' };
  const presence = Number(input.presenceHops);
  if (input.presenceHops != null && Number.isFinite(presence) && presence > 0) {
    return { hops: Math.trunc(presence), source: 'presence' };
  }
  if (Array.isArray(input.nb) && input.nb.some((n) => Array.isArray(n) && n.length >= 3 && (Number(n[2]) & 1) !== 0)) {
    return { hops: 1, source: 'neighbor' };
  }
  return null;
}

/** Подпись хопов: «Неизвестно» вместо ложного нуля; 0 честно только для шлюза. */
export function gatewayHopsText(value: GatewayHops | null): string {
  if (!value) return 'Неизвестно';
  if (value.hops === 0) return '0 · сам шлюз';
  const word = value.hops === 1 ? 'хоп' : value.hops < 5 ? 'хопа' : 'хопов';
  return `${value.hops} ${word} до шлюза${value.source === 'neighbor' ? ' (напрямую)' : ''}`;
}

/** Оценка качества связи из RSSI (0…100), только для реальных значений. */
export function qualityFromRssi(rssi: number | undefined | null): number | null {
  const value = Number(rssi);
  if (!Number.isFinite(value) || value === 0) return null;
  return Math.max(0, Math.min(100, Math.round(2 * (value + 100))));
}


/**
 * Есть ли новая прошивка. Версии прошивки — как у приложения: 1.4.3, 1.4.4 … Старые модули
 * (до 1.4.3) сообщали «1.4/<сборка>» — любая версия в новом формате для них новее.
 */
export function firmwareUpdateAvailable(latest: string | undefined | null, current: string | undefined | null): boolean {
  if (!latest || !current) return false;
  const semver = (v: string) => (/^\d+(\.\d+){1,3}$/.test(v) ? v.split('.').map(Number) : null);
  const l = semver(latest);
  const c = semver(current);
  if (l && c) {
    for (let i = 0; i < Math.max(l.length, c.length); i += 1) {
      const d = (l[i] ?? 0) - (c[i] ?? 0);
      if (d !== 0) return d > 0;
    }
    return false;
  }
  if (l && current.includes('/')) return true;
  const [lv, lb] = latest.split('/');
  const [cv, cb] = current.split('/');
  if (lb && cb) return Number(lb) > Number(cb);
  return lv !== cv;
}

/** Человекочитаемая версия прошивки: «1.4/179» (старый формат) → «1.4 (сборка 179)». */
export function firmwareLabel(v: string | undefined | null): string {
  if (!v) return '—';
  const [ver, build] = v.split('/');
  return build ? `${ver} (сборка ${build})` : v;
}
