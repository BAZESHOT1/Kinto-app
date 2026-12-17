/**
 * Аудиосессия звонка и быстрое переключение вывода звука.
 * Web и Windows (браузерная оболочка): отдельная сессия не нужна, маршрут вывода выбирается через
 * setSinkId на элементах удалённого аудио (в браузерах, где он есть); iOS/Android — см. audioSession.native.ts.
 */
export type AudioRouteKind = 'speaker' | 'earpiece' | 'bluetooth' | 'headset' | 'output';
export type AudioRoute = { id: string; label: string; kind: AudioRouteKind };

export const supportsSpeakerToggle = false;
export const supportsAudioRouteSwitch =
  typeof navigator !== 'undefined' &&
  typeof window !== 'undefined' &&
  'setSinkId' in (window.HTMLMediaElement?.prototype ?? {});

const ROUTE_KEY = 'sg:audio-route';
let current = '';
try {
  current = (typeof localStorage !== 'undefined' && localStorage.getItem(ROUTE_KEY)) || '';
} catch {
  current = '';
}
const listeners = new Set<(id: string) => void>();

export async function startCallAudioSession(): Promise<void> {}
export async function stopCallAudioSession(): Promise<void> {}

function kindOf(label: string): AudioRouteKind {
  const l = label.toLowerCase();
  if (/bluetooth|airpods|bluetooth/.test(l)) return 'bluetooth';
  if (/headset|headphone|наушник|гарнитур/.test(l)) return 'headset';
  if (/speaker|динамик|громк/.test(l)) return 'speaker';
  if (/earpiece|разговор|телефон/.test(l)) return 'earpiece';
  return 'output';
}

/** Доступные выходы: «по умолчанию» + устройства вывода (названия браузер отдаёт после разрешения на микрофон). */
export async function listAudioRoutes(): Promise<AudioRoute[]> {
  const routes: AudioRoute[] = [{ id: '', label: 'По умолчанию', kind: 'output' }];
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    devices
      .filter((d) => d.kind === 'audiooutput')
      .forEach((d, i) => {
        const label = d.label || `Устройство вывода ${i + 1}`;
        if (!routes.some((r) => r.id === d.deviceId)) routes.push({ id: d.deviceId, label, kind: kindOf(label) });
      });
  } catch {
    /* перечисление недоступно */
  }
  return routes;
}

export function getAudioRoute(): string {
  return current;
}

/** Выбрать выход. Возвращает false, если браузер не умеет setSinkId (выбор тогда не применяется). */
export async function setAudioRoute(id: string): Promise<boolean> {
  if (!supportsAudioRouteSwitch) return false;
  current = id;
  try {
    localStorage.setItem(ROUTE_KEY, id);
  } catch {
    /* приватный режим */
  }
  listeners.forEach((fn) => fn(id));
  return true;
}

/** Применить выбранный выход к элементу аудио (web). На native — no-op. */
export function applyAudioRoute(el: { setSinkId?: (id: string) => Promise<void> }): void {
  if (current && el.setSinkId) void el.setSinkId(current).catch(() => undefined);
}

export function onAudioRouteChanged(fn: (id: string) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Совместимость со старым API кнопки громкой связи (на web её нет). */
export async function setSpeakerphone(_on: boolean): Promise<void> {}
