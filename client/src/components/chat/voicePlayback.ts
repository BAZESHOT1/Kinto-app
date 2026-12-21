/**
 * Один проигрыватель голосовых на всё приложение: запуск другого голосового останавливает текущее,
 * а по окончании сразу начинается следующее голосовое того же чата.
 * Плюс: перемотка, запоминание позиции (syncKv, LRU ~200), байтовый кэш расшифрованных файлов
 * (LRU ~128 МБ), отмена загрузки повторным нажатием, битые записи помечаются и пропускаются
 * в автовоспроизведении, событие «прослушано» (≥90% или до конца−1с, один раз за сессию на ключ).
 */
import React from 'react';
import { Platform } from 'react-native';
import { openMessageFile, type ViewMessage } from '../../data/messaging';
import { isVoiceMessage } from '../../data/voiceLabel';
import { syncKv } from '../../storage/kv';
import { registerMediaStore } from './mediaBudget';
import { isDataSaverActive } from '../../data/dataSaver';
import { MESH_VOICE_MIME } from '../../data/voiceMesh';
import { amplifyPcm16, VOICE_GAIN, VOICE_GAIN_MESH } from '../../data/voiceGain';

export type VoiceState = {
  playing: boolean;
  loading: boolean;
  broken: boolean;
  position: number;
  duration: number | null;
  /** Процент загрузки, если загрузчик его умеет; openMessageFile не умеет — всегда null (честный indeterminate). */
  loadPct: number | null;
};

const IDLE: VoiceState = { playing: false, loading: false, broken: false, position: 0, duration: null, loadPct: null };

interface VoicePlayer {
  play(): Promise<void>;
  pause(): Promise<void>;
  release(): void;
  seek(sec: number): Promise<void>;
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

type Events = { duration: (s: number) => void; position: (s: number) => void; ended: () => void; error: () => void };

/* Web: один элемент audio на все голосовые. iOS разрешает запуск без касания только элементу, который уже играл
 * по касанию — иначе следующее голосовое не стартовало бы само. */
let webAudio: HTMLAudioElement | null = null;

/**
 * cache: entryKey — запись байтового кэша, к которой привязать временный файл;
 * pathKey — имя файла. Оно включает применённое усиление, чтобы старый файл без
 * gain (или с другим gain) не переиспользовался по совпадению размера.
 */
async function createPlayer(bytes: Uint8Array, mime: string, on: Events, cache?: { entryKey: string; pathKey: string }): Promise<VoicePlayer> {
  if (Platform.OS === 'web') {
    const url = URL.createObjectURL(new Blob([bytes as unknown as BlobPart], { type: mime || 'audio/webm' }));
    const audio = (webAudio ??= new globalThis.Audio());
    audio.src = url;
    // Громкость элемента уже максимальная; реальное усиление WAV сделано в PCM до этого.
    audio.volume = 1;
    audio.playbackRate = voiceSpeed;
    if ('preservesPitch' in audio) audio.preservesPitch = true;
    audio.onloadedmetadata = () => Number.isFinite(audio.duration) && on.duration(audio.duration);
    audio.ontimeupdate = () => on.position(audio.currentTime);
    audio.onended = () => on.ended();
    audio.onerror = () => on.error();
    return {
      play: () => audio.play(),
      pause: async () => audio.pause(),
      seek: async (sec) => {
        audio.currentTime = Math.max(0, sec);
      },
      setRate: async (rate: number) => {
        audio.playbackRate = rate;
        if ('preservesPitch' in audio) audio.preservesPitch = true;
      },
      release: () => {
        audio.onloadedmetadata = null;
        audio.ontimeupdate = null;
        audio.onended = null;
        audio.onerror = null;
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
  // С ключом кэша путь детерминирован: файл переживает смену плеера и переиспользуется, а не пишется/удаляется на каждое нажатие.
  let path: string;
  let needsWrite = true;
  if (cache) {
    const safe = cache.pathKey.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
    path = `${FS.cacheDirectory}voice-${safe}.${ext}`;
    try {
      const info = await FS.getInfoAsync(path);
      if (info.exists && info.size === bytes.length) needsWrite = false;
    } catch {
      /* запишем заново */
    }
  } else {
    path = `${FS.cacheDirectory}voice-${Date.now()}.${ext}`;
  }
  if (needsWrite) {
    const { toB64 } = await import('../../crypto/core');
    await FS.writeAsStringAsync(path, toB64(bytes), { encoding: FS.EncodingType.Base64 });
  }
  if (cache) setCachePath(cache.entryKey, path);
  await ExpoAudio.setAudioModeAsync({ playsInSilentModeIOS: true, allowsRecordingIOS: false }).catch(() => undefined);
  const { sound, status } = await ExpoAudio.Sound.createAsync(
    { uri: path },
    // volume 1.0 — потолок expo-av: сжатые голосовые (AAC/Opus/mp3) громче сделать нельзя
    // без декодера в PCM; WAV уже усилен в байтах, ему громкость не нужна.
    { shouldPlay: false, volume: 1, progressUpdateIntervalMillis: 150, rate: voiceSpeed, shouldCorrectPitch: true },
    (st) => {
      if (!st.isLoaded) return;
      if (st.durationMillis) on.duration(st.durationMillis / 1000);
      on.position(st.positionMillis / 1000);
      if (st.didJustFinish) on.ended();
    },
  );
  if (!status.isLoaded) {
    void sound.unloadAsync().catch(() => undefined);
    throw new Error(`voice_decode_failed:${'error' in status ? String(status.error ?? '') : ''}`);
  }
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
    seek: async (sec) => {
      await sound.setPositionAsync(Math.max(0, Math.round(sec * 1000)));
    },
    setRate: async (rate: number) => {
      await sound.setRateAsync(rate, true);
    },
    release: () => {
      sound.setOnPlaybackStatusUpdate(null);
      void sound.unloadAsync().catch(() => undefined);
      if (!cache) void FS.deleteAsync(path, { idempotent: true }).catch(() => undefined);
    },
  };
}

/** Ключ не меняется, когда отправляемое сообщение получает номер от сервера. */
export const voiceKey = (m: ViewMessage): string => String(m.clientId ?? m.id);

/** Ключ кэша/позиции: id объекта файла, иначе (inline/pending) — id сообщения. */
function fileKey(item: ViewMessage): string {
  const id = item.file?.id;
  return id && id !== 'inline' && id !== 'pending' ? `f:${id}` : `m:${voiceKey(item)}`;
}

/* ------------------------------------------------- позиция прослушивания (syncKv, LRU ~200) */

const POS_STORE_KEY = 'sg:voice-pos';
const POS_MAX_KEYS = 200;
type PosStore = { order: string[]; pos: Record<string, number> };

function loadPosStore(): PosStore {
  try {
    const raw = syncKv.getJSON<PosStore>(POS_STORE_KEY);
    if (raw && Array.isArray(raw.order) && raw.pos && typeof raw.pos === 'object') return raw;
  } catch {
    /* пустой стор */
  }
  return { order: [], pos: {} };
}

function savePosStore(store: PosStore): void {
  try {
    syncKv.setJSON(POS_STORE_KEY, store);
  } catch {
    /* хранилище недоступно — позиция живёт только в этой сессии */
  }
}

export function getSavedVoicePosition(item: ViewMessage): number | null {
  const v = loadPosStore().pos[fileKey(item)];
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

function saveVoicePos(item: ViewMessage, sec: number, duration?: number | null): void {
  const key = fileKey(item);
  const store = loadPosStore();
  if (!Number.isFinite(sec) || sec <= 0.05 || (duration != null && duration > 0 && sec >= duration - 0.5)) {
    delete store.pos[key];
    store.order = store.order.filter((k) => k !== key);
  } else {
    store.pos[key] = Math.round(sec * 10) / 10;
    store.order = [key, ...store.order.filter((k) => k !== key)];
    while (store.order.length > POS_MAX_KEYS) {
      const evicted = store.order.pop()!;
      delete store.pos[evicted];
    }
  }
  savePosStore(store);
}

function clearVoicePos(item: ViewMessage): void {
  saveVoicePos(item, 0);
}

/** Сохранить текущую позицию, если сейчас играет именно это голосовое (вызывается на паузу/размонтирование). */
export function saveVoicePositionFor(item: ViewMessage): void {
  if (currentKey !== voiceKey(item) || !player) return;
  saveVoicePos(item, state.position, state.duration);
}

/* ------------------------------------------------- кэш расшифрованных байтов (LRU ~128 МБ) */

const CACHE_MAX_BYTES = 128 * 1024 * 1024;
interface CacheEntry {
  bytes: Uint8Array;
  mime: string;
  name: string;
  /** Native: путь временного файла, чтобы переиспользовать запись на диск. */
  path?: string;
  /** Время последнего касания: порядок глобального вытеснения в mediaBudget. */
  lastUsed?: number;
}
const byteCache = new Map<string, CacheEntry>();
let byteCacheBytes = 0;

function cacheGet(key: string): CacheEntry | undefined {
  const entry = byteCache.get(key);
  if (!entry) return undefined;
  byteCache.delete(key);
  byteCache.set(key, entry);
  entry.lastUsed = Date.now();
  return entry;
}

function cacheDelete(key: string): void {
  const entry = byteCache.get(key);
  if (!entry) return;
  byteCache.delete(key);
  byteCacheBytes -= entry.bytes.length;
  // Усиленные копии этого файла больше не нужны (ключ: <entryKey>|g<gain>).
  for (const ampKey of [...ampCache.keys()]) {
    if (!ampKey.startsWith(`${key}|g`)) continue;
    ampCacheBytes -= ampCache.get(ampKey)!.length;
    ampCache.delete(ampKey);
  }
  if (entry.path && Platform.OS !== 'web') {
    void import('expo-file-system')
      .then((FS) => FS.deleteAsync(entry.path!, { idempotent: true }))
      .catch(() => undefined);
  }
}

function setCachePath(key: string, path: string): void {
  const entry = byteCache.get(key);
  if (entry) entry.path = path;
}

function cachePut(key: string, entry: CacheEntry): void {
  if (entry.bytes.length > CACHE_MAX_BYTES) return;
  entry.lastUsed = Date.now();
  const prev = byteCache.get(key);
  if (prev) {
    byteCacheBytes -= prev.bytes.length;
    byteCache.delete(key);
    if (prev.path && prev.path !== entry.path) {
      const oldPath = prev.path;
      void import('expo-file-system').then((FS) => FS.deleteAsync(oldPath, { idempotent: true })).catch(() => undefined);
    }
  }
  byteCache.set(key, entry);
  byteCacheBytes += entry.bytes.length;
  while (byteCacheBytes > CACHE_MAX_BYTES && byteCache.size > 1) {
    const oldest = byteCache.keys().next().value;
    if (oldest === undefined || oldest === key) break;
    cacheDelete(oldest);
  }
}

/* ---------------------------- кэш усиленных WAV (LRU ~32 МБ, ключ: entryKey|g<gain>) */

const AMP_CACHE_MAX_BYTES = 32 * 1024 * 1024;
const ampCache = new Map<string, Uint8Array>();
let ampCacheBytes = 0;

/**
 * Усиленные байты для записи кэша. Кэш отдельный от сырых: сырьё остаётся
 * нетронутым, поэтому повторное усиление возможно только из оригинала, а
 * ключ с gain исключает двойное усиление при переиспользовании.
 */
function amplifiedBytes(entryKey: string, bytes: Uint8Array, gain: number): Uint8Array {
  if (!(gain > 1)) return bytes;
  const key = `${entryKey}|g${gain}`;
  const hit = ampCache.get(key);
  if (hit) {
    ampCache.delete(key);
    ampCache.set(key, hit);
    return hit;
  }
  const out = amplifyPcm16(bytes, gain);
  if (out === bytes || out.length > AMP_CACHE_MAX_BYTES) return out;
  ampCache.set(key, out);
  ampCacheBytes += out.length;
  while (ampCacheBytes > AMP_CACHE_MAX_BYTES && ampCache.size > 1) {
    const oldest = ampCache.keys().next().value;
    if (oldest === undefined || oldest === key) break;
    ampCacheBytes -= ampCache.get(oldest)!.length;
    ampCache.delete(oldest);
  }
  return out;
}

/** Усиление голосового: kMesh (Codec2 в сообщении) — 2.5×, остальные голосовые — 2×. */
function voiceGainFor(item: ViewMessage, mime: string, name: string): number {
  const mesh = item.file?.mime === MESH_VOICE_MIME || mime === MESH_VOICE_MIME || /\.c2$/i.test(name);
  return mesh ? VOICE_GAIN_MESH : VOICE_GAIN;
}

/* ------------------------------------------ статистика/очистка (экран «Хранилище») */

export interface VoiceCacheStats {
  bytes: number;
  count: number;
}

/** Размер кэша голосовых в памяти, включая усиленные WAV-копии (native temp-файлы удаляются вместе с записями). */
export function getVoiceCacheStats(): VoiceCacheStats {
  return { bytes: byteCacheBytes + ampCacheBytes, count: byteCache.size + ampCache.size };
}

/**
 * Очистить кэш голосовых, НЕ трогая текущее (играющее или загружающееся) голосовое:
 * его запись и native-файл остаются, воспроизведение не прерывается. Прочие записи
 * удаляются вместе с их временными файлами на диске (см. cacheDelete).
 */
export function clearVoiceCache(): void {
  const keepKey = currentItem ? fileKey(currentItem) : null;
  for (const key of [...byteCache.keys()]) {
    if (keepKey !== null && key === keepKey) continue;
    cacheDelete(key);
  }
}

/* Регистрация в общем бюджете медиа: голосовые живут в памяти, поэтому у них
 * остаётся свой потолок 128 МБ, а общий лимит может вытеснить их раньше. */
registerMediaStore({
  id: 'voice-memory',
  kind: 'voice',
  bytes: () => byteCacheBytes + ampCacheBytes,
  count: () => byteCache.size + ampCache.size,
  oldest: () => {
    const key = byteCache.keys().next().value as string | undefined;
    if (key !== undefined) return { key, lastUsed: byteCache.get(key)?.lastUsed ?? 0 };
    const ampKey = ampCache.keys().next().value as string | undefined;
    return ampKey !== undefined ? { key: ampKey, lastUsed: 0 } : null;
  },
  evictOldest: () => {
    const key = byteCache.keys().next().value as string | undefined;
    if (key !== undefined) {
      const size = byteCache.get(key)?.bytes.length ?? 0;
      cacheDelete(key);
      return size;
    }
    const ampKey = ampCache.keys().next().value as string | undefined;
    if (ampKey === undefined) return 0;
    const size = ampCache.get(ampKey)?.length ?? 0;
    ampCacheBytes -= size;
    ampCache.delete(ampKey);
    return size;
  },
  clear: () => clearVoiceCache(),
});

/**
 * Фоновый прогрев байтового кэша голосового без плеера (открытие чата):
 * тот же openMessageFile + cachePut, что и в start(), но НИКАКИХ побочных
 * эффектов воспроизведения — currentItem/generation/состояние не трогаются,
 * битым запись не помечает (неудача = просто false, повторный тап попробует
 * сам). Тихие/крошечные WAV в кэш не кладём (start их тоже выбрасывает).
 * Дедупа против одновременного start() нет — как и у двух быстрых нажатий
 * подряд: worst case лишняя загрузка того же файла, cachePut идемпотентен.
 * Политику трафика (dataSaver) не проверяем — решение вызывающего.
 */
const warmInflight = new Map<string, Promise<boolean>>();

export function warmVoiceCache(item: ViewMessage): Promise<boolean> {
  if (!isVoiceMessage(item)) return Promise.resolve(false);
  const key = fileKey(item);
  if (brokenKeys.has(key) || brokenKeys.has(voiceKey(item))) return Promise.resolve(false);
  if (cacheGet(key)) return Promise.resolve(true);
  const pending = warmInflight.get(key);
  if (pending) return pending;
  const task = (async (): Promise<boolean> => {
    try {
      const opened = await openMessageFile(item);
      if (!opened) return false;
      if (isSilentOrShortWav(opened.bytes, opened.mime)) return false;
      cachePut(key, { bytes: opened.bytes, mime: opened.mime, name: opened.name });
      return true;
    } catch {
      return false;
    } finally {
      warmInflight.delete(key);
    }
  })();
  warmInflight.set(key, task);
  return task;
}

/** Битые WAV (нулевой/крошечный PCM — например, Opus-нули у mesh) не должны «играть тишину»: помечаем битыми сразу. */
function isSilentOrShortWav(bytes: Uint8Array, mime: string): boolean {
  if (!mime.toLowerCase().includes('wav')) return false;
  if (bytes.length < 44) return true;
  // Ищем чанк data: заголовок WAV от meshVoiceToWav кладёт его на 36, но не полагаемся на смещение.
  let dataAt = -1;
  for (let i = 12; i + 4 <= bytes.length; i += 1) {
    if (bytes[i] === 0x64 && bytes[i + 1] === 0x61 && bytes[i + 2] === 0x74 && bytes[i + 3] === 0x61) {
      dataAt = i + 8;
      break;
    }
  }
  if (dataAt < 0) dataAt = 44;
  const samples = Math.floor((bytes.length - dataAt) / 2);
  if (samples < 1600) return true; // <100 мс на 16 кГц — не голосовое
  for (let i = dataAt; i + 1 < bytes.length; i += 1) {
    if (bytes[i] !== 0 || bytes[i + 1] !== 0) return false;
  }
  return true;
}

/* ------------------------------------------------- событие «прослушано» */

const playedListeners = new Set<(key: string, item: ViewMessage) => void>();
const playedFired = new Set<string>();

/** Слушатель вызывается один раз за сессию на голосовое при ≥90% или позиции ≥ длительность−1с (и на ended). */
export function onVoicePlayed(listener: (key: string, item: ViewMessage) => void): () => void {
  playedListeners.add(listener);
  return () => {
    playedListeners.delete(listener);
  };
}

function firePlayed(key: string, item?: ViewMessage): void {
  if (playedFired.has(key)) return;
  playedFired.add(key);
  playedListeners.forEach((l) => {
    try {
      l(key, item as ViewMessage);
    } catch {
      /* слушатель не должен ронять плеер */
    }
  });
}

/* ------------------------------------------------- состояние плеера */

let currentKey: string | null = null;
let currentItem: ViewMessage | null = null;
let player: VoicePlayer | null = null;
let state: VoiceState = IDLE;
let queue: ViewMessage[] = [];
/** Растёт при каждой смене голосового: опоздавшая загрузка прежнего ничего не запускает. */
let generation = 0;
/** Ключи, помеченные битыми в этой сессии: автовоспроизведение их пропускает, ручной запуск — пробует снова. */
const brokenKeys = new Set<string>();
const listeners = new Set<() => void>();

function emit(patch: Partial<VoiceState>): void {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

export function stopVoice(): void {
  generation += 1;
  // Смена голосового/размонтирование: позиция текущего не теряется (пауза/ended сюда тоже приходят).
  if (currentItem && player) saveVoicePos(currentItem, state.position, state.duration);
  player?.release();
  player = null;
  currentKey = null;
  currentItem = null;
  state = IDLE;
  listeners.forEach((l) => l());
}

/** Сообщения открытого чата по порядку: из них берётся следующее голосовое. */
export function setVoiceQueue(messages: ViewMessage[]): void {
  queue = messages.filter(isVoiceMessage);
}

function playNext(after: string): void {
  const at = queue.findIndex((m) => voiceKey(m) === after);
  for (let i = at + 1; i < queue.length; i += 1) {
    const next = queue[i]!;
    const key = voiceKey(next);
    // Пропускаем битое и ещё не докачанное (pending без файла): автовоспроизведение не должно на них спотыкаться.
    if (brokenKeys.has(fileKey(next)) || brokenKeys.has(key)) continue;
    const fid = next.file?.id;
    if (!fid || fid === 'pending') continue;
    // Экономия трафика: следующее голосовое без нажатия не качаем (предзагрузки очереди нет —
    // start сам грузит через openMessageFile); закэшированное играет как раньше.
    if (isDataSaverActive() && !cacheGet(fileKey(next))) {
      stopVoice();
      return;
    }
    void start(next, { autoNext: true });
    return;
  }
  stopVoice();
}

async function start(item: ViewMessage, opts?: { autoNext?: boolean; seekTo?: number }): Promise<void> {
  stopVoice();
  const mine = generation;
  const key = voiceKey(item);
  const fkey = fileKey(item);
  brokenKeys.delete(fkey);
  brokenKeys.delete(key);
  currentKey = key;
  currentItem = item;
  emit({ loading: true, loadPct: null, broken: false, position: 0, playing: false, duration: item.file?.duration ?? null });

  let knownDur: number | null = item.file?.duration ?? null;
  let resolveDur: ((d: number | null) => void) | null = null;
  const durPromise = new Promise<number | null>((res) => {
    resolveDur = res;
    setTimeout(() => res(null), 1500);
  });

  const markBroken = () => {
    brokenKeys.add(fkey);
    brokenKeys.add(key);
    emit({ loading: false, playing: false, broken: true });
    if (opts?.autoNext) playNext(key);
  };

  let created: VoicePlayer | null = null;
  try {
    const ckey = fkey;
    let entry = cacheGet(ckey);
    if (!entry) {
      const opened = await openMessageFile(item);
      if (mine !== generation) return;
      if (!opened) {
        markBroken();
        return;
      }
      entry = { bytes: opened.bytes, mime: opened.mime, name: opened.name };
      cachePut(ckey, entry);
    }
    if (isSilentOrShortWav(entry.bytes, entry.mime)) {
      // Тишина/мусор: не «играем», помечаем битым и не держим в кэше (повторная попытка перечитает).
      cacheDelete(ckey);
      markBroken();
      return;
    }
    const gain = voiceGainFor(item, entry.mime, entry.name);
    const playBytes = amplifiedBytes(ckey, entry.bytes, gain);
    // Имя файла включает фактически применённый gain: старый файл без усиления
    // (или с другим gain) не переиспользуется по совпадению размера WAV.
    const pathKey = playBytes !== entry.bytes ? `${ckey}|g${gain}` : ckey;
    created = await createPlayer(playBytes, entry.mime || item.file?.mime || 'audio/webm', {
      duration: (d) => {
        if (mine !== generation) return;
        knownDur = d;
        resolveDur?.(d);
        emit({ duration: d });
      },
      position: (p) => {
        if (mine !== generation) return;
        emit({ position: p });
        if (knownDur && knownDur > 0 && (p >= knownDur - 1 || p >= knownDur * 0.9)) firePlayed(key, item);
      },
      ended: () => {
        if (mine !== generation) return;
        clearVoicePos(item);
        firePlayed(key, item);
        playNext(key);
      },
      error: () => {
        if (mine !== generation) return;
        if (player === created) player = null;
        markBroken();
      },
    }, { entryKey: ckey, pathKey });
    if (mine !== generation) {
      created.release();
      return;
    }
    player = created;

    // Стартовая позиция: явная перемотка — как есть; сохранённая — только если <90% (иначе с начала и очистить).
    const saved = getSavedVoicePosition(item);
    const target = opts?.seekTo ?? saved;
    if (target != null && target > 0) {
      if (knownDur == null) knownDur = await durPromise;
      if (mine !== generation) return;
      const d = knownDur;
      if (d && d > 0) {
        if (opts?.seekTo != null || target < d * 0.9) {
          await created.seek(Math.min(target, Math.max(0, d - 0.05))).catch(() => undefined);
          if (mine === generation) emit({ position: Math.min(target, Math.max(0, d - 0.05)) });
        } else {
          clearVoicePos(item);
        }
      }
    }

    await created.play();
    if (mine === generation) emit({ loading: false, playing: true });
  } catch (e) {
    // Ошибка расшифровки (TranscribeError) не имеет права помечать карточку «битой»
    // для воспроизведения: движок расшифровки живёт отдельно (transcribe.*), его сбой
    // сюда попадать не должен; если когда-нибудь попадёт — гасим только загрузку.
    // (Проверяем по name, чтобы не импортировать transcribeShared и не плодить цикл:
    // transcribeShared сам импортирует отсюда voiceKey.)
    if (e && typeof e === 'object' && (e as { name?: unknown }).name === 'TranscribeError') {
      if (mine !== generation) return;
      emit({ loading: false, playing: false, broken: false });
      return;
    }
    console.warn('[voice] playback failed', e);
    // Плеер создан, но запуск отклонён (iOS требует нового касания) — следующее нажатие сыграет.
    if (mine !== generation) return;
    if (!created) markBroken();
    else emit({ loading: false, playing: false, broken: false });
  }
}

export function toggleVoice(item: ViewMessage): void {
  const key = voiceKey(item);
  // Повторное нажатие во время загрузки — отмена (состояние назад в idle, загрузка отбрасывается поколением).
  if (currentKey === key && state.loading && !player) {
    stopVoice();
    return;
  }
  if (currentKey !== key || (!player && !state.loading)) {
    void start(item);
    return;
  }
  const p = player;
  if (!p) return;
  if (state.playing) {
    saveVoicePos(item, state.position, state.duration);
    emit({ playing: false });
    void p.pause().catch(() => undefined);
  } else {
    emit({ playing: true });
    void p.play().catch(() => emit({ playing: false }));
  }
}

/**
 * Перемотка. commit=false — живьём во время драга (без сохранения и без старта);
 * commit=true (тап/конец драга) — сохранить позицию и играть (если не играло — начать с этой точки).
 */
export function seekVoice(item: ViewMessage, sec: number, opts?: { commit?: boolean }): void {
  const commit = opts?.commit !== false;
  const key = voiceKey(item);
  if (currentKey !== key || (!player && !state.loading)) {
    if (commit) void start(item, { seekTo: sec });
    return;
  }
  const p = player;
  if (!p) return;
  const dur = state.duration ?? item.file?.duration ?? null;
  const target = dur && dur > 0 ? Math.max(0, Math.min(sec, Math.max(0, dur - 0.05))) : Math.max(0, sec);
  emit({ position: target });
  void p
    .seek(target)
    .then(async () => {
      if (!commit || currentKey !== key) return;
      saveVoicePos(item, target, dur);
      if (!state.playing) {
        emit({ playing: true });
        await p.play().catch(() => emit({ playing: false }));
      }
    })
    .catch(() => undefined);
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

/* ------------------------------------------ глобальное состояние (капсула) --- */

/** Снимок глобального плеера целиком: текущий элемент (или null) + его состояние. */
export interface GlobalVoiceState extends VoiceState {
  item: ViewMessage | null;
  key: string | null;
}

let globalSnap: GlobalVoiceState | null = null;
let globalSnapItem: ViewMessage | null = null;
let globalSnapState: VoiceState | null = null;

/**
 * Кэшированный снимок для useSyncExternalStore: пересоздаётся только при смене
 * элемента/состояния, между тиками позиции ссылка стабильна — подписчики не
 * зацикливаются и не рендерятся без изменений.
 */
function readGlobalVoiceState(): GlobalVoiceState {
  if (globalSnap && globalSnapItem === currentItem && globalSnapState === state) return globalSnap;
  globalSnap = { ...state, item: currentItem, key: currentKey };
  globalSnapItem = currentItem;
  globalSnapState = state;
  return globalSnap;
}

const subscribeGlobalVoice = (fn: () => void): (() => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

/** Текущий снимок глобального плеера без подписки (для разовых чтений вне рендера). */
export function getGlobalVoiceState(): GlobalVoiceState {
  return readGlobalVoiceState();
}

/**
 * Подписка на глобальный плеер целиком (для AudioCapsule): рендерит на каждом
 * тике позиции — только для маленьких компонентов, НЕ для больших экранов.
 */
export function useGlobalVoiceState(): GlobalVoiceState {
  return React.useSyncExternalStore(subscribeGlobalVoice, readGlobalVoiceState, readGlobalVoiceState);
}

/**
 * Булева видимость капсулы (элемент загружен и не битый). Снимок-примитив:
 * экраны (диалог/список чатов) подписаны на это и НЕ перерендериваются на тиках
 * позиции — ссылка boolean стабильна между эмитами.
 */
export function useVoiceCapsuleVisible(): boolean {
  const read = () => currentItem != null && !state.broken;
  return React.useSyncExternalStore(subscribeGlobalVoice, read, read);
}
