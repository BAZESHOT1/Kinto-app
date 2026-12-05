/**
 * Один проигрыватель голосовых на всё приложение: запуск другого голосового останавливает текущее,
 * а по окончании сразу начинается следующее голосовое того же чата.
 */
import React from 'react';
import { Platform } from 'react-native';
import { openMessageFile, type ViewMessage } from '../../data/messaging';
import { isVoiceMessage } from '../../data/voiceLabel';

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
    audio.onloadedmetadata = () => Number.isFinite(audio.duration) && on.duration(audio.duration);
    audio.ontimeupdate = () => on.position(audio.currentTime);
    audio.onended = () => on.ended();
    return {
      play: () => audio.play(),
      pause: async () => audio.pause(),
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
    { shouldPlay: false, progressUpdateIntervalMillis: 150 },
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
