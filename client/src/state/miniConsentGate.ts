/**
 * Локальное согласие на первый запуск мини-приложения (гейт в MiniAppHost).
 *
 * Hub помнит гранты и «asked» по паре (пользователь, приложение) навсегда
 * (mini_grants), поэтому по одному hub-pending нельзя понять, запускал ли
 * пользователь это приложение на ЭТОМ устройстве: приложения без scopes
 * не получают pending никогда, а однажды отвеченные права hub больше не
 * переспрашивает. Гейт дополняет hub локальной записью на устройстве:
 * запись есть и fingerprint совпал — запуск без окна; иначе окно первого
 * запуска показывает ПОЛНЫЙ заявленный доступ, а «Разрешить» записывает
 * согласие и на Hub (POST /mini/apps/:id/consent), и сюда.
 *
 * Fingerprint = appId + origin + отсортированные заявленные scopes.
 * Смена origin или набора прав у приложения меняет fingerprint и окно
 * показывается снова; отзыв отдельного права в настройках — нет
 * (fingerprint не меняется, Hub и так отклоняет вызовы без гранта).
 *
 * Хранилище: syncKv, ключ sg:mini-consent-gate-v1 — карта
 * `${userId}:${appId}` -> запись, максимум 100, вытеснение LRU по at.
 * Только локально: переустановка приложения один раз переспросит —
 * это приемлемо и честнее, чем молчаливое доверие из облака.
 */
import { syncKv } from '../storage/kv';

export const MINI_CONSENT_GATE_KEY = 'sg:mini-consent-gate-v1';
export const MINI_CONSENT_GATE_MAX = 100;

export interface MiniConsentRecord {
  fingerprint: string;
  /** Что пользователь разрешил в окне гейта (без locked-записи Hub ничего не значит). */
  grantedScopes: string[];
  at: number;
}

type ConsentMap = Record<string, MiniConsentRecord>;

function strList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

function sanitize(v: unknown): MiniConsentRecord | null {
  if (!v || typeof v !== 'object') return null;
  const e = v as Record<string, unknown>;
  if (typeof e.fingerprint !== 'string' || !e.fingerprint) return null;
  return {
    fingerprint: e.fingerprint,
    grantedScopes: strList(e.grantedScopes),
    at: typeof e.at === 'number' && Number.isFinite(e.at) ? e.at : 0,
  };
}

function readMap(): ConsentMap {
  try {
    const raw = syncKv.getJSON<unknown>(MINI_CONSENT_GATE_KEY);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: ConsentMap = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const e = sanitize(v);
      if (e) out[k] = e;
    }
    return out;
  } catch {
    return {};
  }
}

function writeMap(map: ConsentMap): void {
  const keys = Object.keys(map)
    .sort((x, y) => map[y].at - map[x].at)
    .slice(0, MINI_CONSENT_GATE_MAX);
  const out: ConsentMap = {};
  for (const k of keys) out[k] = map[k];
  try {
    syncKv.setJSON(MINI_CONSENT_GATE_KEY, out);
  } catch {
    /* хранилище недоступно — согласие просто не запомнится */
  }
}

const recordKey = (userId: string, appId: string): string => `${userId || 'anon'}:${appId}`;

/** Стабильный отпечаток приложения для согласия: id + origin + отсортированные scopes (дубли схлопнуты). */
export function miniConsentFingerprint(appId: string, declared: readonly string[], origin: string): string {
  const scopes = [...new Set(declared.filter((s) => typeof s === 'string' && s.length > 0))].sort();
  return `${appId}|${origin ?? ''}|${scopes.join(',')}`;
}

/**
 * Можно ли запускать без окна: локальная запись совпала по fingerprint
 * И hub ничего не ждёт (pending пуст). Pending не пуст при совпадении —
 * hub забыл asked (гранты удалили в настройках), локальной записи верить
 * нельзя: окно покажет полный доступ и заново запишет согласие на Hub.
 */
export function miniConsentGateSatisfied(
  record: MiniConsentRecord | null | undefined,
  appId: string,
  declared: readonly string[],
  origin: string,
  hubPending?: readonly string[],
): boolean {
  if (!record) return false;
  if (hubPending && hubPending.length) return false;
  return record.fingerprint === miniConsentFingerprint(appId, declared, origin);
}

/** Запись согласия пользователя на этом устройстве или null (первый запуск здесь). */
export function getMiniConsentRecord(userId: string, appId: string): MiniConsentRecord | null {
  if (!appId) return null;
  return readMap()[recordKey(userId, appId)] ?? null;
}

/** Запомнить «Разрешить» в окне гейта: fingerprint по заявленным правам и origin на этот момент. */
export function recordMiniConsentAllow(
  userId: string,
  appId: string,
  args: { declared: readonly string[]; origin: string; grantedScopes: readonly string[] },
): void {
  if (!appId) return;
  const map = readMap();
  map[recordKey(userId, appId)] = {
    fingerprint: miniConsentFingerprint(appId, args.declared, args.origin),
    grantedScopes: [...new Set(args.grantedScopes)].sort(),
    at: Date.now(),
  };
  writeMap(map);
}

/** Забыть локальное согласие (например, при смене аккаунта); hub-гранты не трогает. */
export function forgetMiniConsentRecord(userId: string, appId: string): void {
  if (!appId) return;
  const map = readMap();
  delete map[recordKey(userId, appId)];
  writeMap(map);
}
