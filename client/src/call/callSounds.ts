/**
 * Звуки звонка (web + нативные сборки): рингтон входящего, гудки ожидания исходящего,
 * вход в звонок, выход, включение/выключение микрофона.
 * Web — WebAudio-тона, native — короткие wav из assets/sounds через expo-av.
 * Звук никогда не должен ломать звонок: все ошибки подавляются.
 */
import { Platform } from 'react-native';
import { playTones, readEnabled } from '../components/useSounds';

type Name = 'ring' | 'ringback' | 'call_connect' | 'call_leave' | 'mic_on' | 'mic_off';

const SOURCES: Record<Name, number> = {
  ring: require('../../assets/sounds/ring.wav'),
  ringback: require('../../assets/sounds/ringback.wav'),
  call_connect: require('../../assets/sounds/call_connect.wav'),
  call_leave: require('../../assets/sounds/call_leave.wav'),
  mic_on: require('../../assets/sounds/mic_on.wav'),
  mic_off: require('../../assets/sounds/mic_off.wav'),
};

const isWeb = Platform.OS === 'web';
const nativeSounds = new Map<Name, import('expo-av').Audio.Sound>();
let loopName: Name | null = null;
let webTimer: ReturnType<typeof setInterval> | null = null;

async function nativePlay(name: Name, loop: boolean): Promise<void> {
  try {
    const { Audio } = await import('expo-av');
    await Audio.setAudioModeAsync({ playsInSilentModeIOS: true, shouldDuckAndroid: true, staysActiveInBackground: false }).catch(() => undefined);
    let s = nativeSounds.get(name);
    if (!s) {
      s = (await Audio.Sound.createAsync(SOURCES[name], { volume: 0.8, isLooping: loop })).sound;
      nativeSounds.set(name, s);
    }
    await s.setIsLoopingAsync(loop).catch(() => undefined);
    await s.setPositionAsync(0).catch(() => undefined);
    // Сообщение о остановке могло прийти раньше завершения загрузки.
    if (loop && loopName !== name) return;
    await s.playAsync();
  } catch {
    /* звук не критичен */
  }
}

async function nativeStop(name: Name): Promise<void> {
  try {
    await nativeSounds.get(name)?.stopAsync();
  } catch {
    /* ignore */
  }
}

const WEB_PATTERNS: Partial<Record<Name, () => void>> = {
  ring: () => playTones([
    { freq: 659, at: 0, duration: 170 }, { freq: 784, at: 190, duration: 170 },
    { freq: 659, at: 380, duration: 170 }, { freq: 784, at: 570, duration: 170 },
  ]),
  ringback: () => playTones([{ freq: 425, at: 0, duration: 1000 }]),
};

function enabled(): boolean {
  return isWeb ? readEnabled() : true;
}

function once(name: Name, web: () => void): void {
  if (!enabled()) return;
  if (isWeb) web();
  else void nativePlay(name, false);
}

export function playCallConnect(): void {
  once('call_connect', () => playTones([{ freq: 660, at: 0, duration: 90 }, { freq: 880, at: 100, duration: 140 }]));
}
export function playCallLeave(): void {
  once('call_leave', () => playTones([{ freq: 660, at: 0, duration: 90 }, { freq: 440, at: 100, duration: 160 }]));
}
export function playMic(on: boolean): void {
  once(on ? 'mic_on' : 'mic_off', () => playTones([{ freq: on ? 900 : 500, at: 0, duration: on ? 70 : 90 }]));
}

/** Зацикленный звук: рингтон входящего или гудки ожидания. Повторный вызов с тем же именем ничего не делает. */
export function startLoop(name: 'ring' | 'ringback'): void {
  if (loopName === name) return;
  stopLoop();
  if (!enabled()) return;
  loopName = name;
  if (isWeb) {
    const pattern = WEB_PATTERNS[name]!;
    pattern();
    webTimer = setInterval(pattern, name === 'ring' ? 3000 : 4000);
  } else {
    void nativePlay(name, true);
  }
}

export function stopLoop(only?: 'ring' | 'ringback'): void {
  if (only && loopName !== only) return;
  const prev = loopName;
  loopName = null;
  if (webTimer) { clearInterval(webTimer); webTimer = null; }
  if (prev && !isWeb) void nativeStop(prev);
}
