/**
 * Постоянный кэш клиента для офлайн-старта.
 *
 * Хранилище — `kv` из `../crypto/storage` (AsyncStorage на native,
 * localStorage на web). Данные кладутся с версией и временем сохранения;
 * всё чтение/запись обёрнуто в try/catch, чтобы битый или переполненный
 * storage никогда не ломал UI.
 *
 * Синхронный in-memory слой (`Map`) нужен, чтобы react-query и Avatar
 * получали placeholder мгновенно, не дожидаясь асинхронного storage.
 * `loadCaches()` наполняет этот слой при старте приложения.
 */
import { Platform } from 'react-native';
import { kv } from '../crypto/storage';
import { syncKv } from '../storage/kv';
import {
  clearCachedMessages,
  getCachedMessagesSync,
  initMessageStore,
  prefetchTopChats,
  saveMessagesToStore,
} from '../storage/messages';
import { clearMessageSearchIndex, indexMessages } from './messageSearchIndex';
import type { Chat, User, UserProfile } from './api';

/** Версия формата записей: при несовпадении запись игнорируется. */
export const CACHE_VERSION = 1;

/** Не храним больше ~300 чатов на пользователя. */
export const MAX_CACHED_CHATS = 300;
/** Лента чата: держим последние сообщения, а не первые. */
export const MAX_CACHED_MESSAGES = 80;
/** Сколько лент предзагружаем в память при старте. */
const MAX_PRELOADED_MESSAGES = 80;
/** Максимальный размер одного аватара (data URI, символов ≈ байт base64). */
export const MAX_AVATAR_BYTES = 1_500_000;
/** Предохранитель для остальных записей (профиль/чаты), ~4 МБ. */
const MAX_ENTRY_CHARS = 4_000_000;
/** Сколько профилей индексируем для офлайн-загрузки. */
const MAX_CACHED_PROFILES = 100;
/** Аватары в памяти: LRU по objectId, чтобы не раздувать heap за долгую сессию. */
const MAX_MEMORY_AVATARS = 200;
/** Предохранитель по объёму строк base64 в памяти (одна аватарка ≤ MAX_AVATAR_BYTES). */
const MAX_MEMORY_AVATAR_BYTES = 24 * 1024 * 1024;

const PREFIX = 'sg:cache:';
const AVATAR_PREFIX = 'sg:avatar:';
const ME_KEY = `${PREFIX}me`;
const PROFILE_INDEX_KEY = `${PREFIX}profiles:index`;

const profileKey = (username: string) => `${PREFIX}profile:${username.trim().toLowerCase()}`;
const chatsKey = (username: string) => `${PREFIX}chats:${username}`;
/** Каналы: отдельный список подписок, потому что `/v1/chats` их не отдаёт. */
const subsKey = (username: string) => `${PREFIX}channels:${username}`;
/** Архив: `listChats()` без флага архивные не отдаёт — отдельный холодный снимок. */
const archivedKey = (username: string) => `${PREFIX}archived:${username}`;
const MESSAGE_INDEX_KEY = `${PREFIX}messages:index`;
const previewsKey = (username: string) => `${PREFIX}previews:${username}`;

/** Последнее сообщение чата для строки списка (текст уже расшифрован). */
export interface ChatPreview {
  id: string;
  text: string;
  kind: string;
  mine: boolean;
  at: string;
}

interface Envelope<T> {
  v: number;
  savedAt: number;
  data: T;
}

/** Синхронный слой: логический ключ → данные. */
const memory = new Map<string, unknown>();
/** Синхронный слой аватаров: objectId → data URI. */
const avatarMemory = new Map<string, string>();
let profileIndex: string[] = [];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function readEnvelope<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isObject(parsed)) return null;
    if (parsed.v !== CACHE_VERSION) return null;
    return (parsed.data as T) ?? null;
  } catch {
    return null;
  }
}

/** Безопасная запись: обновляет Map сразу, storage — в фоне. */
function writeEntry(key: string, data: unknown): void {
  try {
    const payload = JSON.stringify({ v: CACHE_VERSION, savedAt: Date.now(), data } satisfies Envelope<unknown>);
    if (payload.length > MAX_ENTRY_CHARS) return;
    void kv.set(key, payload).catch(() => undefined);
  } catch {
    /* circular / quota / serialization error */
  }
}

async function readEntry<T>(key: string): Promise<T | null> {
  try {
    return readEnvelope<T>(await kv.get(key));
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ me ---- */

export function getCachedMe(): User | null {
  const value = memory.get('me');
  return isObject(value) && typeof value.username === 'string' ? (value as unknown as User) : null;
}

export function saveMe(user: User | null | undefined): void {
  if (!isObject(user) || typeof user.username !== 'string' || !user.username) return;
  try {
    memory.set('me', user);
    writeEntry(ME_KEY, user);
  } catch {
    /* ignore */
  }
}

/* --------------------------------------------------------------- chats ---- */

export function getCachedChats(username: string | null | undefined): Chat[] | null {
  if (!username) return null;
  const value = memory.get(`chats:${username}`);
  return Array.isArray(value) ? (value as Chat[]) : null;
}

export function saveChats(username: string | null | undefined, chats: Chat[] | null | undefined): void {
  if (!username || !Array.isArray(chats)) return;
  try {
    const trimmed = chats.slice(0, MAX_CACHED_CHATS);
    memory.set(`chats:${username}`, trimmed);
    writeEntry(chatsKey(username), trimmed);
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------- каналы/подписки ---- */

export function getCachedChannelSubs(username: string | null | undefined): Chat[] | null {
  if (!username) return null;
  const value = memory.get(`channels:${username}`);
  return Array.isArray(value) ? (value as Chat[]) : null;
}

export function saveChannelSubs(username: string | null | undefined, chats: Chat[] | null | undefined): void {
  if (!username || !Array.isArray(chats)) return;
  try {
    const trimmed = chats.slice(0, MAX_CACHED_CHATS);
    memory.set(`channels:${username}`, trimmed);
    writeEntry(subsKey(username), trimmed);
  } catch {
    /* ignore */
  }
}

export function getCachedArchivedChats(username: string | null | undefined): Chat[] | null {
  if (!username) return null;
  const value = memory.get(`archived:${username}`);
  return Array.isArray(value) ? (value as Chat[]) : null;
}

export function saveArchivedChats(username: string | null | undefined, chats: Chat[] | null | undefined): void {
  if (!username || !Array.isArray(chats)) return;
  try {
    const trimmed = chats.slice(0, MAX_CACHED_CHATS);
    memory.set(`archived:${username}`, trimmed);
    writeEntry(archivedKey(username), trimmed);
  } catch {
    /* ignore */
  }
}

/**
 * Ищет чат любого типа (личный, группа, канал) в локальном кэше.
 * Нужно, чтобы экран чата открывался из памяти, не дожидаясь сервера.
 */
export function findCachedChat(
  username: string | null | undefined,
  chatId: string | null | undefined,
): Chat | null {
  if (!username || !chatId) return null;
  for (const list of [memory.get(`chats:${username}`), memory.get(`channels:${username}`)]) {
    if (!Array.isArray(list)) continue;
    const found = (list as Chat[]).find((chat) => chat?.id === chatId);
    if (found) return found;
  }
  return null;
}

/* ------------------------------------------- превью последнего сообщения ---- */

const previewWriteTimers = new Map<string, ReturnType<typeof setTimeout>>();

export function getCachedChatPreviews(
  username: string | null | undefined,
): Record<string, ChatPreview> | null {
  if (!username) return null;
  const value = memory.get(`previews:${username}`);
  return isObject(value) ? (value as Record<string, ChatPreview>) : null;
}

export function saveChatPreview(
  username: string | null | undefined,
  chatId: string | null | undefined,
  preview: ChatPreview | null | undefined,
): void {
  if (!username || !chatId) return;
  const current = getCachedChatPreviews(username) ?? {};
  const next = { ...current };
  if (preview) next[chatId] = preview;
  else delete next[chatId];
  memory.set(`previews:${username}`, next);
  // Пишем на диск не на каждое сообщение, а пачкой.
  if (previewWriteTimers.has(username)) return;
  const timer = setTimeout(() => {
    previewWriteTimers.delete(username);
    const latest = getCachedChatPreviews(username);
    if (latest) writeEntry(previewsKey(username), latest);
  }, 1200);
  previewWriteTimers.set(username, timer);
}

/* ------------------------------------------------------------- профили ---- */
export function getCachedProfile(username: string | null | undefined): UserProfile | null {
  if (!username) return null;
  const value = memory.get(`profile:${username.trim().toLowerCase()}`);
  return isObject(value) && typeof value.username === 'string' ? (value as unknown as UserProfile) : null;
}

/** Дочитывает профиль из постоянного кэша (для офлайн-открытия). */
export async function loadCachedProfile(username: string | null | undefined): Promise<UserProfile | null> {
  if (!username) return null;
  const inMemory = getCachedProfile(username);
  if (inMemory) return inMemory;
  try {
    const profile = await readEntry<UserProfile>(profileKey(username));
    if (isObject(profile) && typeof profile.username === 'string') {
      memory.set(`profile:${profile.username.trim().toLowerCase()}`, profile);
      return profile;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveProfile(profile: UserProfile | null | undefined): void {
  if (!isObject(profile) || typeof profile.username !== 'string' || !profile.username) return;
  const username = profile.username.trim().toLowerCase();
  try {
    memory.set(`profile:${username}`, profile);
    writeEntry(profileKey(username), profile);
    void addToProfileIndex(username);
  } catch {
    /* ignore */
  }
}

async function loadProfileIndex(): Promise<string[]> {
  if (profileIndex.length) return profileIndex;
  const stored = await readEntry<string[]>(PROFILE_INDEX_KEY);
  if (Array.isArray(stored)) {
    profileIndex = stored.filter((u): u is string => typeof u === 'string' && Boolean(u)).slice(0, MAX_CACHED_PROFILES);
  }
  return profileIndex;
}

async function addToProfileIndex(username: string): Promise<void> {
  try {
    const current = await loadProfileIndex();
    const next = [username, ...current.filter((u) => u !== username)].slice(0, MAX_CACHED_PROFILES);
    profileIndex = next;
    void kv.set(PROFILE_INDEX_KEY, JSON.stringify({ v: CACHE_VERSION, savedAt: Date.now(), data: next } satisfies Envelope<string[]>)).catch(() => undefined);
  } catch {
    /* ignore */
  }
}

/* -------------------------------------------------------------- аватары --- */

/**
 * Синхронное чтение. На web localStorage доступен сразу, поэтому холодный
 * старт тоже получает фото без мигания инициалов. На native до `loadCaches`
 * или асинхронного `loadCachedAvatar` вернёт null.
 */
export function getCachedAvatar(objectId: string | null | undefined): string | null {
  if (!objectId) return null;
  const fromMemory = avatarMemory.get(objectId);
  if (fromMemory) {
    // LRU-касание: недавно показанные аватары вытесняются последними.
    avatarMemory.delete(objectId);
    avatarMemory.set(objectId, fromMemory);
    return fromMemory;
  }
  if (Platform.OS === 'web') {
    try {
      const raw = localStorage.getItem(AVATAR_PREFIX + objectId);
      if (raw) {
        rememberAvatar(objectId, raw);
        return raw;
      }
    } catch {
      /* privacy mode */
    }
  }
  return null;
}

/** Асинхронно дочитывает аватар из постоянного кэша (native/localStorage). */
export async function loadCachedAvatar(objectId: string | null | undefined): Promise<string | null> {
  if (!objectId) return null;
  const cached = getCachedAvatar(objectId);
  if (cached) return cached;
  try {
    const raw = await kv.get(AVATAR_PREFIX + objectId);
    if (!raw || !raw.startsWith('data:image/') || raw.length > MAX_AVATAR_BYTES) return null;
    rememberAvatar(objectId, raw);
    return raw;
  } catch {
    return null;
  }
}

export function saveAvatar(objectId: string | null | undefined, dataUri: string | null | undefined): void {
  if (!objectId || !dataUri || !dataUri.startsWith('data:image/')) return;
  if (dataUri.length > MAX_AVATAR_BYTES) return;
  rememberAvatar(objectId, dataUri);
  void kv.set(AVATAR_PREFIX + objectId, dataUri).catch(() => undefined);
}

export function removeCachedAvatar(objectId: string | null | undefined): void {
  if (!objectId) return;
  avatarMemory.delete(objectId);
  void kv.remove(AVATAR_PREFIX + objectId).catch(() => undefined);
}

/* ------------------------------------------- хранилище аватаров (экран «Хранилище») */

/**
 * Размер постоянного кэша аватаров (`sg:avatar:<objectId>` → data-URI).
 * Web: ключи перечисляются в localStorage напрямую. Native: записи лежат в
 * AsyncStorage — наш kv-интерфейс перечисления не умеет, поэтому читаем
 * AsyncStorage напрямую (ленивый импорт, как в crypto/storage); при недоступности
 * модуля — оценка по in-memory слою (source: 'memory').
 */
export interface AvatarCacheStats {
  /** Длина хранимых data-URI (≈ размер на диске; сырые байты картинки ~на треть меньше). */
  bytes: number;
  count: number;
  source: 'disk' | 'memory';
}

async function nativeStorageModule(): Promise<any | null> {
  try {
    const mod: any = await import('@react-native-async-storage/async-storage');
    return mod.default ?? mod;
  } catch {
    return null;
  }
}

function memoryAvatarStats(): AvatarCacheStats {
  let bytes = 0;
  avatarMemory.forEach((uri) => {
    bytes += uri.length;
  });
  return { bytes, count: avatarMemory.size, source: 'memory' };
}

export async function getAvatarCacheStats(): Promise<AvatarCacheStats> {
  if (Platform.OS === 'web') {
    let bytes = 0;
    let count = 0;
    try {
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (!key?.startsWith(AVATAR_PREFIX)) continue;
        count += 1;
        bytes += (localStorage.getItem(key) ?? '').length;
      }
      return { bytes, count, source: 'disk' };
    } catch {
      return memoryAvatarStats();
    }
  }
  const storage = await nativeStorageModule();
  try {
    if (!storage?.getAllKeys || !storage?.multiGet) return memoryAvatarStats();
    const keys: string[] = (await storage.getAllKeys()).filter((k: string) => k.startsWith(AVATAR_PREFIX));
    if (!keys.length) return { bytes: 0, count: 0, source: 'disk' };
    const pairs: Array<[string, string | null]> = await storage.multiGet(keys);
    let bytes = 0;
    for (const [, value] of pairs) bytes += value?.length ?? 0;
    return { bytes, count: pairs.length, source: 'disk' };
  } catch {
    return memoryAvatarStats();
  }
}

/**
 * Удалить ВЕСЬ постоянный кэш аватаров + in-memory слой. Смонтированные Avatar держат
 * своё состояние и не мигают; следующие загрузки покажут инициалы до скачивания фото заново.
 * (Отдельный Map в Avatar.tsx чистится через invalidateAvatar() оттуда же.)
 */
export async function clearAllCachedAvatars(): Promise<void> {
  avatarMemory.clear();
  if (Platform.OS === 'web') {
    try {
      const keys: string[] = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (key?.startsWith(AVATAR_PREFIX)) keys.push(key);
      }
      for (const key of keys) localStorage.removeItem(key);
    } catch {
      /* ignore */
    }
    return;
  }
  const storage = await nativeStorageModule();
  try {
    if (!storage?.getAllKeys || !storage?.multiRemove) return;
    const keys: string[] = (await storage.getAllKeys()).filter((k: string) => k.startsWith(AVATAR_PREFIX));
    if (keys.length) await storage.multiRemove(keys);
  } catch {
    /* ignore */
  }
}

function memoryAvatarBytes(): number {
  let bytes = 0;
  avatarMemory.forEach((uri) => {
    bytes += uri.length;
  });
  return bytes;
}

/**
 * Под давлением памяти: оставить в in-memory LRU аватаров не больше `ratio`
 * (диск не трогаем — аватарки перечитаются оттуда при следующем показе).
 * Возвращает число выгруженных записей.
 */
export function trimAvatarMemoryCache(ratio = 0.5): number {
  const keep = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0.5));
  const target = Math.floor(avatarMemory.size * keep);
  let removed = 0;
  while (avatarMemory.size > target) {
    const oldest = avatarMemory.keys().next().value;
    if (oldest === undefined) break;
    avatarMemory.delete(oldest);
    removed += 1;
  }
  return removed;
}

/**
 * Под давлением памяти: выбросить кэш архивных чатов — список архива из
 * памяти и kv, а вместе с ним ленты сообщений архивных чатов (SQLite/IndexedDB
 * и in-memory слой). Сами чаты и сообщения остаются на сервере: архив
 * перечитается при следующем открытии, когда память снова доступна.
 * Возвращает число выброшенных архивных списков.
 */
export function dropArchivedChatCaches(): number {
  let dropped = 0;
  for (const key of [...memory.keys()]) {
    if (!key.startsWith('archived:')) continue;
    const username = key.slice('archived:'.length);
    const list = memory.get(key);
    memory.delete(key);
    void kv.remove(archivedKey(username)).catch(() => undefined);
    dropped += 1;
    if (!Array.isArray(list)) continue;
    for (const chat of list as Chat[]) {
      const chatId = chat?.id;
      if (!chatId) continue;
      memory.delete(`messages:${chatId}`);
      messageIndex = messageIndex.filter((id) => id !== chatId);
      void kv.remove(messageKey(chatId)).catch(() => undefined);
      void clearCachedMessages(chatId).catch(() => undefined);
    }
  }
  if (dropped) saveMessageIndex();
  return dropped;
}

function rememberAvatar(objectId: string, uri: string): void {
  try {
    // Повторная запись/чтение переставляет ключ в хвост — классический LRU на Map.
    avatarMemory.delete(objectId);
    avatarMemory.set(objectId, uri);
    while (
      avatarMemory.size > MAX_MEMORY_AVATARS ||
      (avatarMemory.size > 1 && memoryAvatarBytes() > MAX_MEMORY_AVATAR_BYTES)
    ) {
      const oldest = avatarMemory.keys().next().value;
      if (oldest === undefined) break;
      avatarMemory.delete(oldest);
    }
  } catch {
    /* ignore */
  }
}

/**
 * Полная очистка кэша (например, при выходе из аккаунта).
 * Аватары удаляются по objectId из `me` и закэшированных профилей.
 */
export function clearCaches(username?: string | null): void {
  try {
    const me = getCachedMe();
    const name = username ?? me?.username ?? null;
    const avatarIds = new Set<string>();
    if (me?.avatar?.objectId) avatarIds.add(me.avatar.objectId);
    memory.forEach((value) => {
      if (!isObject(value)) return;
      const avatar = value.avatar;
      if (isObject(avatar) && typeof avatar.objectId === 'string') avatarIds.add(avatar.objectId);
    });

    memory.clear();
    avatarMemory.clear();
    void kv.remove(ME_KEY).catch(() => undefined);
    if (name) void kv.remove(chatsKey(name)).catch(() => undefined);
    if (name) void kv.remove(subsKey(name)).catch(() => undefined);
    if (name) void kv.remove(archivedKey(name)).catch(() => undefined);
    if (name) void kv.remove(previewsKey(name)).catch(() => undefined);
    messageIndex.forEach((id) => void kv.remove(messageKey(id)).catch(() => undefined));
    messageIndex = [];
    void clearMessageSearchIndex().catch(() => undefined);
    void kv.remove(MESSAGE_INDEX_KEY).catch(() => undefined);
    profileIndex.forEach((u) => void kv.remove(profileKey(u)).catch(() => undefined));
    avatarIds.forEach((id) => void kv.remove(AVATAR_PREFIX + id).catch(() => undefined));
    profileIndex = [];
    void kv.remove(PROFILE_INDEX_KEY).catch(() => undefined);
  } catch {
    /* ignore */
  }
}

/* --------------------------------------------------------------- загрузка -- */

/* --------------------------------------------------------- сообщения чата -- */

const messageKey = (chatId: string) => `${PREFIX}messages:${chatId}`;
/** Недавно сохранённые ленты: нужны для фоновой предзагрузки при старте. */
let messageIndex: string[] = [];

function saveMessageIndex(): void {
  void writeEntry(MESSAGE_INDEX_KEY, messageIndex.slice(0, MAX_PRELOADED_MESSAGES));
}

/** Последние сообщения из памяти (для мгновенного открытия чата). */
export function getCachedMessages(chatId: string | null | undefined): unknown[] | null {
  if (!chatId) return null;
  const fast = getCachedMessagesSync(chatId);
  if (fast) {
    if (!memory.has(`messages:${chatId}`)) memory.set(`messages:${chatId}`, fast);
    return fast;
  }
  const value = memory.get(`messages:${chatId}`);
  return Array.isArray(value) ? value : null;
}

export async function loadCachedMessages(chatId: string | null | undefined): Promise<unknown[] | null> {
  if (!chatId) return null;
  const inMemory = getCachedMessages(chatId);
  if (inMemory) return inMemory;
  try {
    const data = await readEntry<unknown[]>(messageKey(chatId));
    if (!Array.isArray(data)) return null;
    memory.set(`messages:${chatId}`, data);
    return data;
  } catch {
    return null;
  }
}

export function saveMessages(chatId: string | null | undefined, messages: unknown[] | null | undefined): void {
  if (!chatId || !Array.isArray(messages) || messages.length === 0) return;
  // Лента хранится от старых к новым: важны ПОСЛЕДНИЕ сообщения.
  const limited = messages.slice(-MAX_CACHED_MESSAGES);
  memory.set(`messages:${chatId}`, limited);
  saveMessagesToStore(chatId, limited);
  // Поисковый индекс обновляется здесь же: это единственная точка, через
  // которую проходит каждая сохранённая расшифрованная лента.
  indexMessages(chatId, limited);
  writeEntry(messageKey(chatId), limited);
  if (messageIndex[0] !== chatId) {
    messageIndex = [chatId, ...messageIndex.filter((id) => id !== chatId)].slice(0, MAX_PRELOADED_MESSAGES);
    saveMessageIndex();
  }
}

/**
 * Фоновая предзагрузка лент в память: при открытии чата сообщения уже
 * доступны синхронно, без скелетонов.
 */
export async function preloadMessageCaches(): Promise<void> {
  try {
    const index = await readEntry<string[]>(MESSAGE_INDEX_KEY);
    if (Array.isArray(index)) {
      messageIndex = index.filter((id): id is string => typeof id === 'string').slice(0, MAX_PRELOADED_MESSAGES);
    }
    const entries = await Promise.all(
      messageIndex.map(async (chatId) => [chatId, await readEntry<unknown[]>(messageKey(chatId))] as const),
    );
    for (const [chatId, data] of entries) {
      if (Array.isArray(data) && !memory.has(`messages:${chatId}`)) {
        memory.set(`messages:${chatId}`, data);
      }
    }
  } catch {
    /* ignore */
  }
}

/**
 * Наполняет in-memory слой при старте приложения.
 * @param username — текущий пользователь; если не передан, берётся из кэша `me`.
 */
export async function loadCaches(username?: string | null): Promise<void> {
  try {
    initMessageStore();
    const me = await readEntry<User>(ME_KEY);
    if (isObject(me) && typeof me.username === 'string') memory.set('me', me);

    const name = username ?? (isObject(me) && typeof me.username === 'string' ? me.username : null);
    if (name) {
      // Все ключи читаем параллельно: раньше это была последовательная цепь
      // round-trip'ов до первого кадра (на старте важна каждая миллисекунда).
      const [chats, channels, archived, previews, index] = await Promise.all([
        readEntry<Chat[]>(chatsKey(name)),
        readEntry<Chat[]>(subsKey(name)),
        readEntry<Chat[]>(archivedKey(name)),
        readEntry<Record<string, ChatPreview>>(previewsKey(name)),
        readEntry<string[]>(MESSAGE_INDEX_KEY),
      ]);
      if (Array.isArray(chats)) memory.set(`chats:${name}`, chats.slice(0, MAX_CACHED_CHATS));
      if (Array.isArray(channels)) memory.set(`channels:${name}`, channels.slice(0, MAX_CACHED_CHATS));
      if (Array.isArray(archived)) memory.set(`archived:${name}`, archived.slice(0, MAX_CACHED_CHATS));
      if (isObject(previews)) memory.set(`previews:${name}`, previews);

      // Самые свежие ленты греем до первого кадра, остальные — в фоне.
      if (Array.isArray(index)) {
        messageIndex = index.filter((id): id is string => typeof id === 'string').slice(0, MAX_PRELOADED_MESSAGES);
        void prefetchTopChats(messageIndex.slice(0, 5));
        const warm = messageIndex.slice(0, 8);
        const entries = await Promise.all(
          warm.map(async (chatId) => [chatId, await readEntry<unknown[]>(messageKey(chatId))] as const),
        );
        for (const [chatId, data] of entries) {
          if (Array.isArray(data)) memory.set(`messages:${chatId}`, data);
        }
      }
    }
  } catch {
    /* offline / storage unavailable — работаем без кэша */
  }
}

/** Профили догружаем в фоне после старта, чтобы не задерживать первый кадр. */
export async function loadProfileCaches(): Promise<void> {
  try {
    const index = await loadProfileIndex();
    const profiles = await Promise.all(
      index.slice(0, MAX_CACHED_PROFILES).map((u) => readEntry<UserProfile>(profileKey(u))),
    );
    profiles.forEach((profile) => {
      if (isObject(profile) && typeof profile.username === 'string') {
        memory.set(`profile:${profile.username.trim().toLowerCase()}`, profile);
      }
    });
  } catch {
    /* ignore */
  }
}
