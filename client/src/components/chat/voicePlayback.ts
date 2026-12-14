/**
 * Один проигрыватель голосовых на всё приложение: запуск другого голосового останавливает текущее,
 * а по окончании сразу начинается следующее голосовое того же чата.
 */
import React from 'react';
import { Platform } from 'react-native';
import { openMessageFile, type ViewMessage } from '../../data/messaging';
import { isVoiceMessage } from '../../data/voiceLabel';
import { syncKv } from '../../storage/kv';

export type VoiceState = {
  playing: boolean;
  loading: boolean;
  broken: boolean;
  position: number;
  duration: number | null;
};

const IDLE: VoiceState = { playing: false, loading: false, broken: false, position: 0, duration: null };

interface VoicePlayer {
  play(): Promise<void>;
  pause(): Promise<void>;
  release(): void;
  /** Смена скорости без перезапуска аудио (pitch correction включён). */
  setRate(rate: number): Promise<void>;
}

/* ---- Скорость воспроизведения: глобальная настройка плеера, переживает смену голосового и перезапуск приложения. ---- */

export const VOICE_SPEEDS = [1, 1.5, 2, 3] as const;
export type VoiceSpeed = (typeof VOICE_SPEEDS)[number];

const VOICE_SPEED_KEY = 'sg:voice-speed';

function loadVoiceSpeed(): VoiceSpeed {
  try {
    const raw = syncKv.getNumber(VOICE_SPEED_KEY, 1);
    return (VOICE_SPEEDS as readonly number[]).includes(raw) ? (raw as VoiceSpeed) : 1;
  } catch {
    return 1;
  }
}

let voiceSpeed: VoiceSpeed = loadVoiceSpeed();
const speedListeners = new Set<() => void>();

export function getVoiceSpeed(): VoiceSpeed {
  return voiceSpeed;
}

/** Применяет скорость к текущему плееру на месте (без рестарта) и запоминает её для следующих голосовых. */
export function setVoiceSpeed(rate: number): void {
  const next = (VOICE_SPEEDS as readonly number[]).includes(rate) ? (rate as VoiceSpeed) : 1;
  voiceSpeed = next;
  try {
    syncKv.setNumber(VOICE_SPEED_KEY, next);
  } catch {
    /* хранилище недоступно — скорость живёт до перезапуска */
  }
  speedListeners.forEach((l) => l());
  void player?.setRate(next).catch(() => undefined);
}

/** Следующая скорость по циклу: 1 → 1.5 → 2 → 3 → 1. */
export function cycleVoiceSpeed(): VoiceSpeed {
  const at = VOICE_SPEEDS.indexOf(voiceSpeed);
  const next = VOICE_SPEEDS[(at + 1) % VOICE_SPEEDS.length];
  setVoiceSpeed(next);
  return next;
}

export function useVoiceSpeed(): VoiceSpeed {
  return React.useSyncExternalStore(
    (fn) => {
      speedListeners.add(fn);
      return () => {
        speedListeners.delete(fn);
      };
    },
    getVoiceSpeed,
    getVoiceSpeed,
  );
}

type Events = { duration: (s: number) => void; position: (s: number) => void; ended: () => void };

/* Web: один элемент audio на все голосовые. iOS разрешает запуск без касания только элементу, который уже играл
 * по касанию, — иначе следующее голосовое не стартовало бы само. */
let webAudio: HTMLAudioElement | null = null;

async function createPlayer(bytes: Uint8Array, mime: string, on: Events): Promise<VoicePlayer> {
  if (Platform.OS === 'web') {
    const url = URL.createObjectURL(new Blob([bytes as unknown as BlobPart], { type: mime || 'audio/webm' }));
    const audio = (webAudio ??= new globalThis.Audio());
    audio.src = url;
    audio.playbackRate = voiceSpeed;
    if ('preservesPitch' in audio) audio.preservesPitch = true;
    audio.onloadedmetadata = () => Number.isFinite(audio.duration) && on.duration(audio.duration);
    audio.ontimeupdate = () => on.position(audio.currentTime);
    audio.onended = () => on.ended();
    return {
      play: () => audio.play(),
      pause: async () => audio.pause(),
      setRate: async (rate: number) => {
        audio.playbackRate = rate;
        if ('preservesPitch' in audio) audio.preservesPitch = true;
      },
      release: () => {
        audio.onloadedmetadata = null;
        audio.ontimeupdate = null;
        audio.onended = null;
        audio.pause();
        URL.revokeObjectURL(url);
      },
    };
  }
  const FS = await import('expo-file-system');
  const { Audio: ExpoAudio } = await import('expo-av');
  const ext = mime.includes('wav')
    ? 'wav'
    : mime.includes('mp4') || mime.includes('m4a')
      ? 'm4a'
      : mime.includes('ogg')
        ? 'ogg'
        : mime.includes('mpeg')
          ? 'mp3'
          : 'webm';
  const path = `${FS.cacheDirectory}voice-${Date.now()}.${ext}`;
  const { toB64 } = await import('../../crypto/core');
  await FS.writeAsStringAsync(path, toB64(bytes), { encoding: FS.EncodingType.Base64 });
  await ExpoAudio.setAudioModeAsync({ playsInSilentModeIOS: true, allowsRecordingIOS: false }).catch(() => undefined);
  const { sound } = await ExpoAudio.Sound.createAsync(
    { uri: path },
    { shouldPlay: false, progressUpdateIntervalMillis: 150, rate: voiceSpeed, shouldCorrectPitch: true },
    (st) => {
      if (!st.isLoaded) return;
      if (st.durationMillis) on.duration(st.durationMillis / 1000);
      on.position(st.positionMillis / 1000);
      if (st.didJustFinish) on.ended();
    },
  );
  return {
    play: async () => {
      const st = await sound.getStatusAsync();
      if (st.isLoaded && st.durationMillis && st.positionMillis >= st.durationMillis - 50)
        await sound.setPositionAsync(0);
      await sound.playAsync();
    },
    pause: async () => {
      await sound.pauseAsync();
    },
    setRate: async (rate: number) => {
      await sound.setRateAsync(rate, true);
    },
    release: () => {
      sound.setOnPlaybackStatusUpdate(null);
      void sound.unloadAsync().catch(() => undefined);
      void FS.deleteAsync(path, { idempotent: true }).catch(() => undefined);
    },
  };
}

/** Ключ не меняется, когда отправляемое сообщение получает номер от сервера. */
export const voiceKey = (m: ViewMessage): string => String(m.clientId ?? m.id);

let currentKey: string | null = null;
let player: VoicePlayer | null = null;
let state: VoiceState = IDLE;
let queue: ViewMessage[] = [];
/** Растёт при каждой смене голосового: опоздавшая загрузка прежнего ничего не запускает. */
let generation = 0;
const listeners = new Set<() => void>();

function emit(patch: Partial<VoiceState>): void {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

export function stopVoice(): void {
  generation += 1;
  player?.release();
  player = null;
  currentKey = null;
  state = IDLE;
  listeners.forEach((l) => l());
}

/** Сообщения открытого чата по порядку: из них берётся следующее голосовое. */
export function setVoiceQueue(messages: ViewMessage[]): void {
  queue = messages.filter(isVoiceMessage);
}

function playNext(after: string): void {
  const at = queue.findIndex((m) => voiceKey(m) === after);
  const next = at >= 0 ? queue[at + 1] : undefined;
  if (next) void start(next);
  else stopVoice();
}

async function start(item: ViewMessage): Promise<void> {
  stopVoice();
  const mine = generation;
  const key = voiceKey(item);
  currentKey = key;
  emit({ loading: true, duration: item.file?.duration ?? null });
  let created: VoicePlayer | null = null;
  try {
    const opened = await openMessageFile(item);
    if (mine !== generation) return;
    if (!opened) {
      emit({ loading: false, broken: true });
      return;
    }
    created = await createPlayer(opened.bytes, opened.mime || item.file?.mime || 'audio/webm', {
      duration: (d) => mine === generation && emit({ duration: d }),
      position: (p) => mine === generation && emit({ position: p }),
      ended: () => mine === generation && playNext(key),
    });
    if (mine !== generation) {
      created.release();
      return;
    }
    player = created;
    await created.play();
    if (mine === generation) emit({ loading: false, playing: true });
  } catch (e) {
    console.warn('[voice] playback failed', e);
    // Плеер создан, но запуск отклонён (iOS требует нового касания) — следующее нажатие сыграет.
    if (mine === generation) emit({ loading: false, playing: false, broken: !created });
  }
}

export function toggleVoice(item: ViewMessage): void {
  if (currentKey !== voiceKey(item) || (!player && !state.loading)) {
    void start(item);
    return;
  }
  const p = player;
  if (!p) return;
  if (state.playing) {
    emit({ playing: false });
    void p.pause().catch(() => undefined);
  } else {
    emit({ playing: true });
    void p.play().catch(() => emit({ playing: false }));
  }
}

export function useVoiceState(item: ViewMessage): VoiceState {
  const key = voiceKey(item);
  const read = () => (currentKey === key ? state : IDLE);
  return React.useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    read,
    read,
  );
}
