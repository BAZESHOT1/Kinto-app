/**
 * Сбор измерений для коллективной карты модулей (добровольно, только пока приложение открыто).
 *
 * Источник RSSI — уже существующее INFO носимого модуля (список услышанных соседей по ESP-NOW/LoRa): в эфир ничего
 * не добавляется. Геопозиция телефона запрашивается разово (не чаще раза в 20 с, без фонового слежения), сопоставляется
 * с замером по времени и отбрасывается при низкой точности, скачках и устаревании. Данные уходят в Hub пачками через
 * интернет; при его потере хранится небольшая ограниченная очередь (≤100 записей, срок жизни 24 ч).
 */
import { AppState, Platform } from 'react-native';
import { kv } from '../crypto/storage';
import * as api from '../data/api';
import type { GeoMeasurement } from '../data/api';
import { useStore } from '../state/useStore';
import type { ModuleInfo } from '../modules/types';

const ENABLED_KEY = 'sg:geo:enabled';
const QUEUE_KEY = 'sg:geo:queue';
const MIN_SAMPLE_MS = 20_000;
const FLUSH_MS = 45_000;
const QUEUE_MAX = 100;
const QUEUE_TTL_MS = 24 * 3600_000;
const MAX_ACC_M = 100;
const MAX_FIX_SKEW_MS = 10_000;
const MAX_SPEED_MS = 8; // быстрее ~29 км/ч (транспорт): замеры с большой задержкой сопоставления недостоверны
const MAX_JUMP_M = 400;

let enabled = false;
let loaded = false;
let queue: GeoMeasurement[] = [];
let lastSampleAt = 0;
let lastFlushAt = 0;
let lastFix: { lat: number; lon: number; t: number } | null = null;
let busy = false;
const seen = new Set<string>();

export type GeoFix = { lat: number; lon: number; acc: number; t: number };

function distM(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const R = 6371000;
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

async function load(): Promise<void> {
  if (loaded) return;
  loaded = true;
  try {
    enabled = (await kv.get(ENABLED_KEY)) === '1';
    const raw = await kv.get(QUEUE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as GeoMeasurement[];
      const now = Date.now();
      queue = Array.isArray(parsed) ? parsed.filter((m) => now - m.t < QUEUE_TTL_MS).slice(-QUEUE_MAX) : [];
    }
  } catch {
    /* хранилище недоступно — работаем без очереди */
  }
}

function persistQueue(): void {
  void kv.set(QUEUE_KEY, JSON.stringify(queue)).catch(() => undefined);
}

export async function isGeoEnabled(): Promise<boolean> {
  await load();
  return enabled;
}

/** Разовая геопозиция. Нативно — expo-location (foreground, сбалансированная точность), web — navigator.geolocation. */
async function getFix(): Promise<GeoFix | null> {
  try {
    if (Platform.OS === 'web') {
      if (typeof navigator === 'undefined' || !navigator.geolocation || (typeof document !== 'undefined' && document.hidden)) return null;
      return await new Promise<GeoFix | null>((resolve) => {
        navigator.geolocation.getCurrentPosition(
          (p) => resolve({ lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, t: p.timestamp || Date.now() }),
          () => resolve(null),
          { enableHighAccuracy: false, maximumAge: 15_000, timeout: 8_000 },
        );
      });
    }
    const Location = await import('expo-location');
    const perm = await Location.getForegroundPermissionsAsync();
    if (!perm.granted) return null;
    const p = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
    return { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy ?? 999, t: p.timestamp || Date.now() };
  } catch {
    return null;
  }
}

/** Запрос разрешения на геопозицию (только при явном включении участия). */
export async function requestGeoPermission(): Promise<'granted' | 'denied' | 'unavailable'> {
  try {
    if (Platform.OS === 'web') {
      if (typeof navigator === 'undefined' || !navigator.geolocation) return 'unavailable';
      return await new Promise((resolve) => {
        navigator.geolocation.getCurrentPosition(() => resolve('granted'), (e) => resolve(e.code === 1 ? 'denied' : 'unavailable'), { timeout: 10_000 });
      });
    }
    const Location = await import('expo-location');
    const res = await Location.requestForegroundPermissionsAsync();
    return res.granted ? 'granted' : 'denied';
  } catch {
    return 'unavailable';
  }
}

/** Включить/выключить участие. Выключение удаляет локальную очередь и (на сервере) свои измерения. */
export async function setGeoEnabled(next: boolean): Promise<{ ok: boolean; reason?: string }> {
  await load();
  if (next) {
    const perm = await requestGeoPermission();
    if (perm !== 'granted') return { ok: false, reason: perm === 'denied' ? 'Разрешение на геопозицию не выдано' : 'Геолокация недоступна на этом устройстве' };
  }
  try {
    await api.api.geoSetConsent(next);
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : 'Нет связи с сервером' };
  }
  enabled = next;
  await kv.set(ENABLED_KEY, next ? '1' : '0').catch(() => undefined);
  if (!next) {
    queue = [];
    seen.clear();
    lastFix = null;
    persistQueue();
  }
  return { ok: true };
}

async function flush(): Promise<void> {
  if (!queue.length || !useStore.getState().transportOnline) return;
  if (Date.now() - lastFlushAt < FLUSH_MS) return;
  lastFlushAt = Date.now();
  const batch = queue.slice(0, 50);
  try {
    await api.api.geoSendMeasurements(batch);
    queue = queue.slice(batch.length); // принятые и отклонённые сервером как невалидные — удаляем
    persistQueue();
  } catch (e) {
    const msg = e instanceof Error ? e.message : '';
    if (/geo_consent_required/.test(msg)) {
      enabled = false;
      await kv.set(ENABLED_KEY, '0').catch(() => undefined);
    }
    /* прочие ошибки — очередь остаётся, повтор позже */
  }
}

/** Вызывается на каждое INFO носимого модуля. Тяжёлую работу делает не чаще раза в MIN_SAMPLE_MS. */
export function feedModuleInfo(info: ModuleInfo | null | undefined): void {
  if (!info || busy) return;
  void (async () => {
    await load();
    if (!enabled || AppState.currentState !== 'active') {
      return;
    }
    const nb = info.nb;
    const now = Date.now();
    if (!nb?.length || now - lastSampleAt < MIN_SAMPLE_MS) {
      void flush();
      return;
    }
    busy = true;
    try {
      const fix = await getFix();
      lastSampleAt = Date.now();
      if (!fix) return;
      // Валидность фикса: точность, возраст относительно замера, скорость и скачок относительно прошлого фикса.
      if (fix.acc > MAX_ACC_M || Math.abs(now - fix.t) > MAX_FIX_SKEW_MS) return;
      let speedPenalty = 1;
      if (lastFix) {
        const dt = Math.max(1, (fix.t - lastFix.t) / 1000);
        const d = distM(lastFix, fix);
        if (d > MAX_JUMP_M && dt < 60) { lastFix = { lat: fix.lat, lon: fix.lon, t: fix.t }; return; }
        const v = d / dt;
        if (v > MAX_SPEED_MS) { lastFix = { lat: fix.lat, lon: fix.lon, t: fix.t }; return; }
        if (v > 2) speedPenalty = 0.7;
      }
      lastFix = { lat: fix.lat, lon: fix.lon, t: fix.t };
      const q = Math.max(0.05, Math.min(1, (1 - fix.acc / MAX_ACC_M) * speedPenalty));
      const own = Number(info.nodeId ?? 0) >>> 0;
      let added = 0;
      for (const e of nb) {
        const id = Number(e[0]) >>> 0;
        if (!id || id === own) continue;
        const flags = Number(e[2] ?? 0);
        const viaLora = (flags & 2) !== 0;
        const viaEsp = (flags & 4) !== 0 || !viaLora;
        const push = (iface: 0 | 1, rssi: number) => {
          if (!rssi || rssi > 0 || rssi < -127) return;
          const key = `${id}:${iface}:${Math.floor(now / MIN_SAMPLE_MS)}`;
          if (seen.has(key)) return;
          seen.add(key);
          if (seen.size > 400) seen.clear();
          queue.push({ node: id, iface, rssi, lat: fix.lat, lon: fix.lon, acc: Math.round(fix.acc), t: Math.round((now + fix.t) / 2), q: Math.round(q * 100) / 100, own: own || undefined });
          added += 1;
        };
        if (viaEsp) push(0, Number(e[4] || e[1] || 0));
        if (viaLora) push(1, Number(e[3] || e[1] || 0));
        if (added >= 12) break;
      }
      if (queue.length > QUEUE_MAX) queue = queue.slice(-QUEUE_MAX);
      if (added) persistQueue();
      await flush();
    } finally {
      busy = false;
    }
  })();
}
