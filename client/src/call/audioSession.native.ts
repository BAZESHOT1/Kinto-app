/**
 * Аудиосессия звонка на iOS/Android и быстрое переключение вывода:
 * динамик / разговорный динамик / Bluetooth / гарнитура.
 * Маршрутизацией владеет AudioSession из @livekit/react-native (react-native-incall-manager
 * в проекте не установлен). На iOS система сама отдаёт только «по умолчанию» и «громкая связь»;
 * Bluetooth/гарнитура выбирается системным пикером (showAudioRoutePicker).
 */
import { Platform } from 'react-native';
import { ensureCallGlobals } from './globals';

// Нативный модуль подключается лениво: при запуске приложения он не загружается.
const lk = () => {
  ensureCallGlobals();
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('@livekit/react-native') as typeof import('@livekit/react-native');
};

export type AudioRouteKind = 'speaker' | 'earpiece' | 'bluetooth' | 'headset' | 'output';
export type AudioRoute = { id: string; label: string; kind: AudioRouteKind };

export const supportsSpeakerToggle = true;
export const supportsAudioRouteSwitch = true;

const LABELS: Record<string, { label: string; kind: AudioRouteKind }> = {
  speaker: { label: 'Громкая связь', kind: 'speaker' },
  earpiece: { label: 'Разговорный динамик', kind: 'earpiece' },
  bluetooth: { label: 'Bluetooth', kind: 'bluetooth' },
  headset: { label: 'Гарнитура', kind: 'headset' },
  default: { label: 'По умолчанию (гарнитура или динамик)', kind: 'output' },
  force_speaker: { label: 'Громкая связь', kind: 'speaker' },
};

let current = 'speaker';
const listeners = new Set<(id: string) => void>();

export async function startCallAudioSession(): Promise<void> {
  const { AndroidAudioTypePresets, AudioSession } = lk();
  await AudioSession.configureAudio({
    android: {
      preferredOutputList: ['speaker', 'earpiece', 'bluetooth', 'headset'],
      audioTypeOptions: AndroidAudioTypePresets.communication,
    },
    ios: { defaultOutput: 'speaker' },
  });
  await AudioSession.startAudioSession();
  // iOS (после старта сессии): категория playAndRecord и режим voiceChat — системное шумо-/эхоподавление голосовой связи.
  // Android: AndroidAudioTypePresets.communication (MODE_IN_COMMUNICATION) включает аппаратные NS/AEC, где они есть.
  if (Platform.OS === 'ios') {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const mod = require('@livekit/react-native') as any;
      const cfg = mod.getDefaultAppleAudioConfigurationForMode?.('localAndRemote', true);
      if (cfg) await mod.AudioSession.setAppleAudioConfiguration({ ...cfg, audioMode: 'voiceChat' });
    } catch {
      /* не критично: LiveKit выставит конфигурацию сам */
    }
  }
}

export async function stopCallAudioSession(): Promise<void> {
  await lk().AudioSession.stopAudioSession();
}

/** Доступные выходы (после старта сессии). Если сессия ещё не стартовала — базовые варианты. */
export async function listAudioRoutes(): Promise<AudioRoute[]> {
  let ids: string[] = [];
  try {
    ids = await lk().AudioSession.getAudioOutputs();
  } catch {
    ids = [];
  }
  const fallback: AudioRoute[] = [
    { id: 'speaker', label: LABELS.speaker.label, kind: 'speaker' },
    { id: 'earpiece', label: LABELS.earpiece.label, kind: 'earpiece' },
  ];
  if (!ids.length) return fallback;
  return ids.map((id) => ({ id, label: LABELS[id]?.label ?? id, kind: LABELS[id]?.kind ?? 'output' }));
}

export function getAudioRoute(): string {
  return current;
}

/** Переключить вывод. iOS: только «громкая связь»/«по умолчанию» напрямую, остальное — системным пикером. */
export async function setAudioRoute(id: string): Promise<boolean> {
  const { AudioSession } = lk();
  try {
    if (Platform.OS === 'ios') {
      if (id === 'speaker' || id === 'force_speaker') await AudioSession.selectAudioOutput('force_speaker');
      else if (id === 'earpiece' || id === 'default') await AudioSession.selectAudioOutput('default');
      else {
        // Bluetooth/гарнитуру на iOS выбирает только системный UI.
        await AudioSession.showAudioRoutePicker();
      }
    } else {
      await AudioSession.selectAudioOutput(id);
    }
    current = id;
    listeners.forEach((fn) => fn(id));
    return true;
  } catch {
    return false;
  }
}

/** На native элементы аудио не наши: маршрут применяет AudioSession. */
export function applyAudioRoute(_el: { setSinkId?: (id: string) => Promise<void> }): void {}

export function onAudioRouteChanged(fn: (id: string) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Старый API кнопки громкой связи: теперь это частный случай маршрута. */
export async function setSpeakerphone(on: boolean): Promise<void> {
  await setAudioRoute(on ? 'speaker' : 'earpiece');
}
