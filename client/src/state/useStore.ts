import { create } from 'zustand';
import { kv } from '../crypto/storage';
import { syncKv } from '../storage/kv';
import { saveChatPreview, type ChatPreview } from '../data/cache';
import type { Chat, SearchHistoryEntry, User } from '../data/api';
import type { AccentName } from '../theme/theme';
import {
  CHAT_FOLDERS_KEY,
  CHAT_FOLDERS_PENDING_KEY,
  loadChatFolders,
  normalizeChatFolders,
  type ChatFoldersConfig,
} from './chatFolders';

export type ThemeName = 'dark' | 'light' | 'system';

export interface Toast {
  id: string;
  kind: 'info' | 'success' | 'error';
  message: string;
  actionLabel?: string;
  action?: () => void;
  durationMs?: number;
}

/** Плавающее уведомление внутри приложения (сообщение или системное). */
export interface InAppNotice {
  id: string;
  kind: 'message' | 'system';
  chatId?: string;
  messageId?: string;
  title: string;
  body: string;
  createdAt: number;
}

interface SessionSummary {
  userId: string;
  username: string;
  deviceId: string;
  accessToken: string;
  refreshToken: string;
  accessExp: number;
}

interface AppState {
  themeName: ThemeName;
  setThemeName: (t: ThemeName) => void;
  accentName: AccentName;
  /** iOS 26: «жидкое стекло» или фирменный вид Kinto. */
  uiVariant: 'liquid' | 'brand';
  setUiVariant: (value: 'liquid' | 'brand') => void;
  setAccent: (name: AccentName) => void;
  /** Язык интерфейса (синхронизируется через /me). */
  locale: string;
  setLocale: (locale: string) => void;
  transportOnline: boolean;
  setTransportOnline: (v: boolean) => void;
  /**
   * Известно ли реальное состояние WebSocket. В первые секунды после запуска
   * до открытия/ошибки сокета транспорт «неизвестен» — тогда отправка даёт
   * HTTP короткое окно и уходит в mesh, а не висит 12 с.
   */
  transportKnown: boolean;
  setTransportKnown: (v: boolean) => void;
  /** Пришли ли входящие данные через mesh хотя бы раз за сессию. */
  meshIncomingActive: boolean;
  setMeshIncomingActive: (v: boolean) => void;
  transportDirectPeer: boolean;
  setTransportDirectPeer: (v: boolean) => void;
  transportModule: { gateway: boolean; model: string } | null;
  setTransportModule: (m: { gateway: boolean; model: string } | null) => void;
  /** Есть ли путь к серверам через mesh-шлюз. */
  transportGateway: boolean;
  setTransportGateway: (v: boolean) => void;
  /**
   * Путь к шлюзу есть хотя бы у одного подключённого модуля пула (не только у
   * рабочего). Рабочий модуль мог быть ретранслятором без маршрута в эту секунду,
   * пока шлюз доступен через соседний модуль: подпись kMesh не должна гаснуть.
   */
  meshGateway: boolean;
  setMeshGateway: (v: boolean) => void;
  /** Пользователи, видимые в mesh (profile presence). */
  meshPeers: Record<string, { userId: string; username: string; publicId?: string; lastSeen: number }>;
  setMeshPeer: (peer: { userId: string; username: string; publicId?: string }) => void;
  /** Найденные рядом носимые модули (для предложения подключения). */
  nearbyModules: { id: string; name: string; rssi: number; seenAt: number }[];
  setNearbyModules: (list: { id: string; name: string; rssi: number }[]) => void;
  pushEvent: { kind: string; payload: any } | null;
  setPushEvent: (e: { kind: string; payload: any } | null) => void;
  session: SessionSummary | null;
  setSession: (s: SessionSummary | null) => void;
  ready: boolean;
  setReady: (v: boolean) => void;
  /** Почта, ожидающая подтверждения кодом сразу после регистрации: до ввода кода приложение не уходит с экрана подтверждения. */
  pendingVerifyEmail: string | null;
  setPendingVerifyEmail: (email: string | null) => void;
  /**
   * Когда почта была подтверждена на этом устройстве. Гарды не разворачивают
   * пользователя обратно на /verify, пока свежий /me не подтвердит флаг:
   * после успешного кода серверная реплика может ответить старым false.
   */
  emailVerifiedAt: number | null;
  markEmailVerified: () => void;
  me: User | null;
  setMe: (u: User | null) => void;
  activeChat: Chat | null;
  setActiveChat: (c: Chat | null) => void;
  /** chatId → username → отметка времени последнего typing-события (несколько печатающих в группе). */
  typingByChat: Record<string, Map<string, number>>;
  setTyping: (chatId: string, username: string) => void;
  /** Сброс typing: одного пользователя или всех в чате (отправка/blur у себя, протухание >4 c). */
  clearTyping: (chatId: string, username?: string) => void;
  /** Чаты без звука и без бейджа непрочитанных. */
  mutedChats: string[];
  toggleMuted: (chatId: string) => void;
  hydrateMuted: () => Promise<void>;
  /** Пользователи, от которых не показываем звук/вибрацию. */
  mutedUsers: string[];
  toggleMutedUser: (username: string) => void;
  hydrateMutedUsers: () => Promise<void>;
  /** Серверная история поиска (последние 20); персист и синк — в preferences.ts. */
  searchHistory: SearchHistoryEntry[];
  setSearchHistory: (entries: SearchHistoryEntry[]) => void;
  /** Папки чатов: стандартные + свои, порядок пилюль; синхронизируются через /me. */
  chatFolders: ChatFoldersConfig;
  setChatFolders: (next: ChatFoldersConfig) => void;
  /** Применение серверной конфигурации: без пометки «локально не отправлено». */
  hydrateChatFolders: (next: ChatFoldersConfig) => void;
  toasts: Toast[];
  pushToast: (t: Omit<Toast, 'id'>) => void;
  dismissToast: (id: string) => void;
  /** In-app уведомления: показываются, только если чат сейчас не открыт. */
  inApp: InAppNotice[];
  pushInApp: (n: Omit<InAppNotice, 'id' | 'createdAt'>) => void;
  dismissInApp: (id: string) => void;
  dismissAllInApp: () => void;
  /** Расшифрованные превью последних сообщений для списка чатов. */
  chatPreviews: Record<string, ChatPreview>;
  hydrateChatPreviews: (previews: Record<string, ChatPreview>) => void;
  setChatPreview: (chatId: string, preview: ChatPreview) => void;
  /** Уведомления о модулях kMesh: все, только внутри приложения, только запросы доступа или никаких. */
  moduleNotify: ModuleNotify;
  setModuleNotify: (mode: ModuleNotify) => void;
}

export type ModuleNotify = 'all' | 'inapp' | 'requests' | 'off';

/** Записи «печатает» старше этого возраста считаются протухшими и режутся при записи. */
export const TYPING_TTL_MS = 4000;

/**
 * Приводит легаси-форму typing ({username, at} — один печатающий) и уже новую (Map) к Map.
 * Легаси-форма могла остаться от хот-релоада/параллельных писателей на длинной сессии.
 */
export function coerceTypingMap(value: unknown): Map<string, number> {
  if (value instanceof Map) return new Map(value as Map<string, number>);
  if (value && typeof value === 'object') {
    const legacy = value as { username?: unknown; at?: unknown };
    if (typeof legacy.username === 'string' && legacy.username) {
      return new Map([[legacy.username, Number(legacy.at) || 0]]);
    }
    const record = value as Record<string, unknown>;
    const map = new Map<string, number>();
    for (const [name, at] of Object.entries(record)) {
      const n = Number(at);
      if (name && Number.isFinite(n)) map.set(name, n);
    }
    return map;
  }
  return new Map();
}

export function pruneTypingMap(map: Map<string, number>, now: number): Map<string, number> {
  const next = new Map<string, number>();
  for (const [name, at] of map) if (now - at < TYPING_TTL_MS) next.set(name, at);
  return next;
}
const MODULE_NOTIFY: ModuleNotify[] = ['all', 'inapp', 'requests', 'off'];

/** Тема читается синхронно при старте (web), иначе первый кадр рисуется светлой темой и часть строк остаётся с тёмным текстом. */
function readStoredTheme(): ThemeName {
  // Порядок чтения обязан совпадать с pre-paint скриптом в app/+html.tsx:
  // сначала 'sg:theme' из kv (localStorage на web), и только потом syncKv-
  // зеркало. Оба ключа пишет setThemeName одним вызовом, но kv-запись на web
  // синхронна, а зеркало уходит на диск отложенно (idle ≤500 мс): при быстром
  // закрытии PWA после переключения темы зеркало остаётся СТАРЫМ, и чтение
  // зеркала первым давало на первом кадре чужую тему (при повторном открытии
  // навбар/оболочка резко светлели при тёмной теме приложения). Зеркало —
  // fallback (на native это MMKV, kv там асинхронный AsyncStorage).
  try {
    if (typeof localStorage !== 'undefined') {
      const v = localStorage.getItem('sg:theme');
      if (v === 'dark' || v === 'light' || v === 'system') return v;
    }
  } catch {
    /* хранилище недоступно */
  }
  try {
    const mirrored = syncKv.getString('sg:theme');
    if (mirrored === 'dark' || mirrored === 'light' || mirrored === 'system') return mirrored;
  } catch {
    /* хранилище недоступно */
  }
  // SSR (web static render в Node): localStorage нет, а useColorScheme на
  // сервере всегда 'light' — рендер в 'system' красил оболочку светлой темой
  // (#FAF8F5), которая потом расходилась с тёмной гидратацией. Тёмная — тема
  // по умолчанию приложения, её и рендерим на сервере.
  if (typeof window === 'undefined') return 'dark';
  return 'system';
}

export const useStore = create<AppState>((set, get) => ({
  themeName: readStoredTheme(),
  setThemeName: (themeName) => {
    set({ themeName });
    // Синхронное зеркало для первого кадра следующего запуска (см. readStoredTheme).
    // flushSync сразу гонит зеркало на диск: отложенный idle-сброс не переживал
    // быстрое закрытие PWA, и следующий запуск читал старую тему из зеркала.
    try {
      syncKv.setString('sg:theme', themeName);
      syncKv.flushSync();
    } catch {
      /* зеркало необязательно: асинхронный kv ниже остаётся источником правды */
    }
    void kv.set('sg:theme', themeName);
  },
  accentName: 'orange',
  uiVariant: 'liquid',
  setUiVariant: (uiVariant) => {
    set({ uiVariant });
    void kv.set('sg:ui-variant', uiVariant);
  },
  setAccent: (accentName) => {
    set({ accentName });
    void kv.set('sg:accent', accentName);
  },
  locale: 'ru',
  setLocale: (locale) => {
    set({ locale });
    // Дублируем в kv для совместимости и мгновенного старта до ответа сервера.
    void kv.set('sg:locale', locale).catch(() => undefined);
  },
  transportOnline: false,
  setTransportOnline: (transportOnline) => set({ transportOnline }),
  transportKnown: false,
  setTransportKnown: (transportKnown) => set({ transportKnown }),
  meshIncomingActive: false,
  setMeshIncomingActive: (meshIncomingActive) => set({ meshIncomingActive }),
  transportDirectPeer: false,
  setTransportDirectPeer: (transportDirectPeer) => set({ transportDirectPeer }),
  transportModule: null,
  setTransportModule: (transportModule) => set({ transportModule }),
  transportGateway: false,
  setTransportGateway: (transportGateway) => set({ transportGateway }),
  meshGateway: false,
  setMeshGateway: (meshGateway) => set({ meshGateway }),
  meshPeers: {},
  setMeshPeer: (peer) => {
    if (!peer?.username) return;
    set({ meshPeers: { ...get().meshPeers, [peer.username.toLowerCase()]: { ...peer, lastSeen: Date.now() } } });
  },
  nearbyModules: [],
  setNearbyModules: (list) =>
    set({
      nearbyModules: (Array.isArray(list) ? list : []).map((item) => ({ ...item, seenAt: Date.now() })),
    }),
  pushEvent: null,
  setPushEvent: (pushEvent) => set({ pushEvent }),
  session: null,
  setSession: (session) =>
    set((state) => ({
      session,
      // Другой аккаунт или выход: окно «только что подтвердили почту» не переносим.
      ...(session?.userId !== state.session?.userId ? { emailVerifiedAt: null } : null),
    })),
  ready: false,
  setReady: (ready) => set({ ready }),
  pendingVerifyEmail: null,
  setPendingVerifyEmail: (email) => set({ pendingVerifyEmail: email }),
  emailVerifiedAt: null,
  markEmailVerified: () => set({ emailVerifiedAt: Date.now() }),
  me: null,
  setMe: (me) => set({ me }),
  activeChat: null,
  setActiveChat: (activeChat) => set({ activeChat }),
  typingByChat: {},
  setTyping: (chatId, username) => {
    if (!chatId || !username) return;
    const now = Date.now();
    const map = pruneTypingMap(coerceTypingMap(get().typingByChat[chatId]), now);
    map.set(username, now);
    set({ typingByChat: { ...get().typingByChat, [chatId]: map } });
  },
  clearTyping: (chatId, username) => {
    if (!chatId) return;
    const current = get().typingByChat[chatId];
    if (!current) return;
    const map = coerceTypingMap(current);
    if (username) map.delete(username);
    else map.clear();
    const next = { ...get().typingByChat };
    if (map.size) next[chatId] = map;
    else delete next[chatId];
    set({ typingByChat: next });
  },
  mutedChats: [],
  toggleMuted: (chatId) => {
    const prev = get().mutedChats;
    const next = prev.includes(chatId) ? prev.filter((id) => id !== chatId) : [...prev, chatId];
    set({ mutedChats: next });
    // Персистим в kv; ошибки хранилища не должны ломать UI.
    void kv.set('sg:muted-chats', JSON.stringify(next)).catch(() => undefined);
  },
  hydrateMuted: async () => {
    try {
      const raw = await kv.get('sg:muted-chats');
      if (!raw) return;
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        set({ mutedChats: parsed.filter((id): id is string => typeof id === 'string') });
      }
    } catch {
      /* повреждённое значение игнорируем */
    }
  },
  mutedUsers: [],
  toggleMutedUser: (username) => {
    const name = username.trim().toLowerCase();
    if (!name) return;
    const prev = get().mutedUsers;
    const next = prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name];
    set({ mutedUsers: next });
    void kv.set('sg:muted-users', JSON.stringify(next)).catch(() => undefined);
  },
  hydrateMutedUsers: async () => {
    try {
      const raw = await kv.get('sg:muted-users');
      if (!raw) return;
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        set({ mutedUsers: parsed.filter((name): name is string => typeof name === 'string') });
      }
    } catch {
      /* повреждённое значение игнорируем */
    }
  },
  searchHistory: [],
  // Только set: запись в kv и отправку на сервер делает preferences.ts.
  setSearchHistory: (searchHistory) => set({ searchHistory }),
  chatFolders: loadChatFolders(),
  setChatFolders: (next) => {
    const normalized = normalizeChatFolders(next);
    set({ chatFolders: normalized });
    // Синхронное зеркало для первого кадра следующего запуска; pending-флаг не
    // даёт серверному значению откатить ещё не отправленную правку.
    try {
      syncKv.setJSON(CHAT_FOLDERS_KEY, normalized);
      syncKv.setString(CHAT_FOLDERS_PENDING_KEY, '1');
      syncKv.flushSync();
    } catch {
      /* хранилище недоступно — конфигурация живёт до перезапуска */
    }
  },
  hydrateChatFolders: (next) => {
    const normalized = normalizeChatFolders(next);
    set({ chatFolders: normalized });
    try {
      syncKv.setJSON(CHAT_FOLDERS_KEY, normalized);
      syncKv.delete(CHAT_FOLDERS_PENDING_KEY);
      syncKv.flushSync();
    } catch {
      /* хранилище недоступно */
    }
  },
  toasts: [],
  pushToast: (t) => {
    const id = `t-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
    // Новые уведомления сверху, одновременно не больше четырёх.
    // Авто-скрытие и паузу таймера ведёт ToastHost (reduced-motion friendly).
    set({ toasts: [{ ...t, id }, ...get().toasts].slice(0, 4) });
  },
  dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
  inApp: [],
  pushInApp: (notice) => {
    // Одна карточка на чат: новое сообщение заменяет предыдущее.
    const id = `n-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
    const rest = notice.chatId
      ? get().inApp.filter((item) => item.chatId !== notice.chatId)
      : get().inApp;
    set({ inApp: [{ ...notice, id, createdAt: Date.now() }, ...rest].slice(0, 3) });
  },
  dismissInApp: (id) => set({ inApp: get().inApp.filter((n) => n.id !== id) }),
  dismissAllInApp: () => set({ inApp: [] }),
  chatPreviews: {},
  hydrateChatPreviews: (chatPreviews) => set({ chatPreviews }),
  // Дефолт «только запросы»: о подключении/отключении модулей не шумим,
  // показываем лишь запросы доступа. Явный выбор пользователя (в т.ч. 'all')
  // лежит в kv и применяется ниже поверх дефолта.
  moduleNotify: 'requests',
  setModuleNotify: (moduleNotify) => {
    set({ moduleNotify });
    void kv.set('sg:module-notify', moduleNotify).catch(() => undefined);
  },
  setChatPreview: (chatId, preview) => {
    set({ chatPreviews: { ...get().chatPreviews, [chatId]: preview } });
    saveChatPreview(get().me?.username, chatId, preview);
  },
}));

setTimeout(() => void kv.get('sg:theme').then?.((v: string | null) => {
  // инициализация темы подхватывается в RootLayout — здесь только типы
  void v;
}), 0);

void kv.get('sg:module-notify').then((v: string | null) => {
  if (v && (MODULE_NOTIFY as string[]).includes(v)) useStore.setState({ moduleNotify: v as ModuleNotify });
}).catch(() => undefined);
