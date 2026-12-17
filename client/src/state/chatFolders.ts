/**
 * Папки чатов: единая модель для пилюль фильтров, редактора и синхронизации.
 *
 * Хранится в двух местах:
 *  - локально — syncKv `sg:chat-folders-v2` (синхронное чтение на старте, без
 *    вспышки «все папки видны»); старый формат v1 {enabled, hidden[]} читается
 *    как миграция;
 *  - между устройствами — users.chat_folders на Hub через PATCH /v1/me
 *    (см. src/data/preferences.ts), тем же путём, что тема и язык.
 *
 * Стандартные папки («Непрочитанные», «Группы», «Каналы») — правила по
 * данным чата; пользовательские — явный список chatIds и/или правила.
 * Оценка папки чистая (matchFolder), поэтому счётчики и список чатов
 * считаются одинаково.
 */
import { syncKv } from '../storage/kv';
import { fromB64u, toB64u, utf8Decode, utf8Encode } from '../crypto/core';

export type StandardFolderKey = 'unread' | 'groups' | 'channels';
export type ChatFolderKind = 'all' | 'standard' | 'custom';
/** Типы чатов, по которым можно строить правило папки. */
export type FolderChatType = 'direct' | 'group' | 'channel' | 'saved' | 'support';

export interface ChatFolderRules {
  /** Типы чатов; пусто/нет — тип не ограничивает. */
  types?: FolderChatType[];
  /** Только чаты с непрочитанными. */
  unreadOnly?: boolean;
  /** Только чаты без звука. */
  mutedOnly?: boolean;
}

export interface ChatFolder {
  id: string;
  kind: ChatFolderKind;
  /** Название и иконка: у стандартных берутся из каталога, у своих хранятся тут. */
  title?: string;
  icon?: string;
  /** Скрыта из строки пилюль (для всех, включая стандартные). */
  hidden?: boolean;
  /** Явный список чатов (свои папки). */
  chatIds?: string[];
  /** Правила авто-включения чатов (свои папки). */
  rules?: ChatFolderRules;
}

export interface ChatFoldersConfig {
  version: 2;
  /** Мастер-переключатель строки папок. */
  enabled: boolean;
  /** Порядок = порядок пилюль; «Все» хранится неявно первой. */
  folders: ChatFolder[];
}

/** Каталог стандартных папок: id + подписи/иконки по умолчанию. */
export const STANDARD_FOLDERS: { key: StandardFolderKey; label: string; icon: string }[] = [
  { key: 'unread', label: 'Непрочитанные', icon: 'mail-unread-outline' },
  { key: 'groups', label: 'Группы', icon: 'people-outline' },
  { key: 'channels', label: 'Каналы', icon: 'megaphone-outline' },
];

export const ALL_FOLDER_ID = 'all';

export const DEFAULT_CHAT_FOLDERS: ChatFoldersConfig = {
  version: 2,
  enabled: true,
  folders: STANDARD_FOLDERS.map((f) => ({ id: f.key, kind: 'standard' as const })),
};

export const CHAT_FOLDERS_KEY = 'sg:chat-folders-v2';
/** Старый локальный ключ (v1): читается один раз как миграция. */
export const CHAT_FOLDERS_LEGACY_KEY = 'sg:chat-folders-v1';
/** Локальная правка ещё не подтверждена сервером: серверное значение не откатывает её. */
export const CHAT_FOLDERS_PENDING_KEY = 'sg:chat-folders-pending';

/** Иконки на выбор в редакторе (строки Ionicons; UI кастует к glyphMap). */
export const FOLDER_ICON_CHOICES = [
  'folder-outline',
  'people-outline',
  'megaphone-outline',
  'mail-unread-outline',
  'star-outline',
  'heart-outline',
  'briefcase-outline',
  'game-controller-outline',
  'school-outline',
  'wallet-outline',
  'bot-outline',
  'chatbubbles-outline',
] as const;

const CHAT_TYPES: readonly FolderChatType[] = ['direct', 'group', 'channel', 'saved', 'support'];
export const MAX_FOLDERS = 30;
const MAX_FOLDER_CHATS = 500;

function cleanTitle(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, 48) : undefined;
}

function cleanIcon(v: unknown): string | undefined {
  return typeof v === 'string' && /^[a-z0-9-]{1,48}$/i.test(v) ? v : undefined;
}

function cleanRules(raw: unknown): ChatFolderRules | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const row = raw as Record<string, unknown>;
  const rules: ChatFolderRules = {};
  if (Array.isArray(row.types)) {
    const rawTypes = row.types as unknown[];
    const types = CHAT_TYPES.filter((t) => rawTypes.includes(t));
    if (types.length) rules.types = types;
  }
  if (row.unreadOnly === true) rules.unreadOnly = true;
  if (row.mutedOnly === true) rules.mutedOnly = true;
  return rules.types?.length || rules.unreadOnly || rules.mutedOnly ? rules : undefined;
}

function cleanFolder(raw: unknown): ChatFolder | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  if (typeof row.id !== 'string' || !row.id || row.id.length > 64) return null;
  if (row.kind !== 'all' && row.kind !== 'standard' && row.kind !== 'custom') return null;
  const folder: ChatFolder = { id: row.id, kind: row.kind };
  const title = cleanTitle(row.title);
  if (title) folder.title = title;
  const icon = cleanIcon(row.icon);
  if (icon) folder.icon = icon;
  if (row.hidden === true) folder.hidden = true;
  if (Array.isArray(row.chatIds)) {
    const ids = row.chatIds
      .filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 200)
      .slice(0, MAX_FOLDER_CHATS);
    if (ids.length) folder.chatIds = ids;
  }
  const rules = cleanRules(row.rules);
  if (rules) folder.rules = rules;
  return folder;
}

/**
 * Приводит любой вход (v2 с сервера/диска, v1 со старым {enabled, hidden}) к
 * актуальной форме: неизвестное отбрасывается, стандартные папки всегда есть
 * в каталоге, «Все» в списке не хранится, дубликаты id схлопываются.
 */
export function normalizeChatFolders(raw: unknown): ChatFoldersConfig {
  let enabled = true;
  let foldersRaw: unknown = [];
  let hidden: unknown[] = [];
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const row = raw as Record<string, unknown>;
    enabled = row.enabled !== false;
    if (Array.isArray(row.folders)) foldersRaw = row.folders;
    else if (Array.isArray(row.hidden)) hidden = row.hidden; // v1
  }
  const seen = new Set<string>();
  const out: ChatFolder[] = [];
  for (const item of Array.isArray(foldersRaw) ? foldersRaw : []) {
    const folder = cleanFolder(item);
    if (!folder || folder.id === ALL_FOLDER_ID || seen.has(folder.id)) continue;
    seen.add(folder.id);
    if (hidden.includes(folder.id)) folder.hidden = true;
    out.push(folder);
    if (out.length >= MAX_FOLDERS) break;
  }
  // Стандартные папки есть всегда, даже если старый конфиг их не содержал;
  // недостающие дописываем в каноническом порядке после пользовательских.
  for (const std of STANDARD_FOLDERS) {
    if (seen.has(std.key)) continue;
    const folder: ChatFolder = { id: std.key, kind: 'standard' };
    if (hidden.includes(std.key)) folder.hidden = true;
    out.push(folder);
  }
  return { version: 2, enabled, folders: out };
}

/** Конфигурация с локального диска: сначала v2, затем миграция со старого v1. */
export function loadChatFolders(): ChatFoldersConfig {
  try {
    const current = syncKv.getJSON<unknown>(CHAT_FOLDERS_KEY);
    if (current) return normalizeChatFolders(current);
    const legacy = syncKv.getJSON<unknown>(CHAT_FOLDERS_LEGACY_KEY);
    if (legacy) return normalizeChatFolders(legacy);
  } catch {
    /* хранилище недоступно — дефолт */
  }
  return normalizeChatFolders(null);
}

/** Подпись папки: стандартные из каталога, свои из конфига. */
export function folderLabel(folder: ChatFolder): string {
  if (folder.id === ALL_FOLDER_ID) return 'Все';
  const std = STANDARD_FOLDERS.find((s) => s.key === folder.id);
  return folder.title || std?.label || 'Папка';
}

/** Иконка папки: стандартные из каталога, свои из конфига. */
export function folderIcon(folder: ChatFolder): string {
  if (folder.id === ALL_FOLDER_ID) return 'chatbubbles-outline';
  const std = STANDARD_FOLDERS.find((s) => s.key === folder.id);
  return folder.icon || std?.icon || 'folder-outline';
}

export interface FolderMatchContext {
  id: string;
  type: FolderChatType;
  unread: number;
  muted: boolean;
}

/** Попадает ли чат в папку. Чистая функция: счётчики и список используют её одинаково. */
export function matchFolder(folder: ChatFolder | null | undefined, ctx: FolderMatchContext): boolean {
  if (!folder || folder.id === ALL_FOLDER_ID || folder.kind === 'all') return true;
  if (folder.id === 'unread') return ctx.unread > 0;
  if (folder.id === 'groups') return ctx.type === 'group';
  if (folder.id === 'channels') return ctx.type === 'channel';
  if (folder.kind === 'standard') return true;
  if (folder.chatIds?.includes(ctx.id)) return true;
  const rules = folder.rules;
  if (!rules) return false;
  if (rules.types?.length && !rules.types.includes(ctx.type)) return false;
  if (rules.unreadOnly && ctx.unread <= 0) return false;
  if (rules.mutedOnly && !ctx.muted) return false;
  return true;
}

/** Видимые пилюли: «Все» + не скрытые папки (при выключенном мастере — пусто). */
export function visibleFolders(config: ChatFoldersConfig): ChatFolder[] {
  if (!config.enabled) return [];
  const all: ChatFolder = { id: ALL_FOLDER_ID, kind: 'all' };
  return [all, ...config.folders.filter((f) => !f.hidden)];
}

/** Новая своя папка с уникальным id. */
export function createFolder(): ChatFolder {
  return {
    id: `f-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 6)}`,
    kind: 'custom',
    title: 'Новая папка',
    icon: 'folder-outline',
    chatIds: [],
  };
}

/* ------------------------------------------------------------- шаринг папки ---
 * Папка целиком помещается в код: сервер ничего не хранит, получатель
 * импортирует её как свою. Код = base64url JSON {v,t,i,c}; ссылка ведёт на
 * экран чатов с параметром folder, но тот же код работает и вставкой. */

/** Префикс ссылки: приложение открывает чаты и предлагает импорт. */
export const FOLDER_SHARE_LINK_PREFIX = 'klinto://chats?folder=';

/** Разобранная папка из кода шаринга. */
export interface FolderSharePayload {
  title: string;
  icon?: string;
  chatIds: string[];
}

interface FolderShareWire {
  v: 1;
  t: string;
  i?: string;
  c: string[];
}

/** Кодирует папку в компактную ссылку (chatIds уже должны быть итоговыми). */
export function encodeFolderShare(folder: ChatFolder): string {
  const wire: FolderShareWire = {
    v: 1,
    t: folderLabel(folder).slice(0, 48),
    ...(folder.icon ? { i: folder.icon } : {}),
    c: [...new Set(folder.chatIds ?? [])].slice(0, MAX_FOLDER_CHATS),
  };
  return FOLDER_SHARE_LINK_PREFIX + toB64u(utf8Encode(JSON.stringify(wire)));
}

/**
 * Разбирает ссылку или голый код (в т.ч. вставленный внутри текста).
 * null — это не папка или код повреждён.
 */
export function decodeFolderShare(raw: string): FolderSharePayload | null {
  let text = raw.trim();
  if (!text) return null;
  const at = text.indexOf('folder=');
  if (at >= 0) text = text.slice(at + 'folder='.length);
  else if (/^[a-z]+:\/\//i.test(text)) return null;
  // Хвост после кода (пробел, перевод строки, решётка) не часть payload.
  text = text.split(/[\s&#]/)[0] ?? '';
  if (!text || text.length > 20000) return null;
  try {
    const parsed = JSON.parse(utf8Decode(fromB64u(text))) as Partial<FolderShareWire> | null;
    if (!parsed || parsed.v !== 1 || typeof parsed.t !== 'string') return null;
    const title = cleanTitle(parsed.t);
    if (!title) return null;
    const icon = cleanIcon(parsed.i);
    const chatIds = Array.isArray(parsed.c)
      ? [...new Set(
          parsed.c.filter(
            (id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 200,
          ),
        )].slice(0, MAX_FOLDER_CHATS)
      : [];
    return { title, ...(icon ? { icon } : {}), chatIds };
  } catch {
    return null;
  }
}
