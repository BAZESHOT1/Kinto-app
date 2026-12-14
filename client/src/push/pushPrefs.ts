/** Общие настройки push, доступные и в фоне, и в UI. */
import { kv } from '../crypto/storage';

export const HIDE_PUSH_CONTENT_KEY = 'sg:notify-hide-content';
export const PUSH_SOUND_KEY = 'sg:notify-push-sound';
export const PUSH_VIBRATION_KEY = 'sg:notify-push-vibration';

export async function isPushContentHidden(): Promise<boolean> {
  try {
    return (await kv.get(HIDE_PUSH_CONTENT_KEY)) === '1';
  } catch {
    return false;
  }
}

/** Звук push-уведомлений на этом устройстве (зеркало серверной настройки). Дефолт — вкл. */
export async function isPushSoundEnabled(): Promise<boolean> {
  try {
    return (await kv.get(PUSH_SOUND_KEY)) !== '0';
  } catch {
    return true;
  }
}

/** Вибрация push-уведомлений на этом устройстве (зеркало серверной настройки). Дефолт — вкл. */
export async function isPushVibrationEnabled(): Promise<boolean> {
  try {
    return (await kv.get(PUSH_VIBRATION_KEY)) !== '0';
  } catch {
    return true;
  }
}

export interface LocalPushPrefs {
  hideContent: boolean;
  sound: boolean;
  vibration: boolean;
}

export async function getLocalPushPrefs(): Promise<LocalPushPrefs> {
  const [hideContent, sound, vibration] = await Promise.all([
    isPushContentHidden(),
    isPushSoundEnabled(),
    isPushVibrationEnabled(),
  ]);
  return { hideContent, sound, vibration };
}

/**
 * Парсит булев флаг из FCM data (строки '1'/'0'/'true'/'false') или boolean.
 * undefined — флага нет, вызывающий берёт локальную настройку.
 */
export function parsePushFlag(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (value === '1' || value === 'true') return true;
  if (value === '0' || value === 'false') return false;
  return undefined;
}

/**
 * Id Android-канала под комбинацию звук×вибрация. Свойства канала неизменяемы
 * после создания, поэтому каждая комбинация — свой канал: база (klinto-messages /
 * klinto-system) + '-v2' + суффикс. Функция нормализует любой вход (legacy-ид,
 * уже вариантный ид) к актуальному варианту, поэтому безопасна при повторном вызове.
 */
export function pushChannelId(base: string, sound: boolean, vibration: boolean): string {
  const clean = base.replace(/-v2(?:-silent-novib|-silent|-novib)?$|-(?:silent-novib|silent|novib)$/, '');
  const suffix = !sound && !vibration ? '-silent-novib' : !sound ? '-silent' : !vibration ? '-novib' : '';
  return `${clean}-v2${suffix}`;
}
