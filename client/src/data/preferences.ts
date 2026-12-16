/**
 * Синхронизация настроек интерфейса (тема, акцент, язык, приглушённые чаты,
 * история поиска) между устройствами через PATCH /v1/me.
 *
 * Правила:
 *  - серверные значения применяются в store без обратной отправки (applyingRemote);
 *  - локальные изменения дебаунсятся и уходят только полями настроек;
 *  - пока настройки не применены с сервера, синхронизация не активна.
 */
import { api, type SearchHistoryEntry, type User } from './api';
import { useStore, type ThemeName } from '../state/useStore';
import { ACCENTS, type AccentName } from '../theme/theme';
import { kv } from '../crypto/storage';
import { syncKv } from '../storage/kv';
import { CHAT_FOLDERS_PENDING_KEY, normalizeChatFolders, type ChatFoldersConfig } from '../state/chatFolders';

/** Пока true — изменения store пришли с сервера и не должны отправляться назад. */
let applyingRemote = false;

/**
 * Локальный выбор темы, который ещё не подтверждён сервером (PATCH не ушёл
 * или не успел до закрытия PWA — debounce 900 мс). Ключ kv «sg:theme-pending»
 * переживает перезапуск: без него applyServerPreferences при повторном
 * открытии молча откатывала явный локальный выбор к устаревшему серверному
 * значению (и переписывала им локальные ключи) — приложение «вдруг» становилось
 * светлым и оставалось таким до ручного переключения. Незакоммиченная локальная
 * тема выигрывает у серверной; серверную догоняем повторной отправкой.
 */
const THEME_PENDING_KEY = 'sg:theme-pending';
let localThemePending: ThemeName | null = null;
/** Запланированная отправка из initPreferenceSync (для applyServerPreferences). */
let schedulePushImpl: ((force?: boolean) => void) | null = null;

function validTheme(v: unknown): ThemeName | null {
  return v === 'dark' || v === 'light' || v === 'system' ? v : null;
}

/** Web: флаг читаем синхронно из localStorage — первый api.me() может прийти
 *  раньше асинхронного kv.get (на native флаг догружается в initPreferenceSync). */
function readThemePendingSync(): ThemeName | null {
  try {
    if (typeof localStorage !== 'undefined') return validTheme(localStorage.getItem(THEME_PENDING_KEY));
  } catch {
    /* хранилище недоступно */
  }
  return null;
}
localThemePending = readThemePendingSync();

function clearThemePending(): void {
  localThemePending = null;
  void kv.remove(THEME_PENDING_KEY).catch(() => undefined);
}

/** Синхронизация включается после первого применения серверных настроек. */
let syncReady = false;
/** Активная подписка (initPreferenceSync должен вызываться один раз). */
let activeUnsubscribe: (() => void) | null = null;

const THEMES: readonly ThemeName[] = ['dark', 'light', 'system'];
/** Языки, которые сейчас поддерживает интерфейс. */
const LOCALES = ['ru', 'en', 'de'];

/** Допустимые типы истории поиска. */
const SEARCH_TYPES: readonly SearchHistoryEntry['type'][] = ['user', 'chat', 'group', 'channel', 'message'];
/** Сервер и клиент хранят не больше 20 последних элементов. */
const SEARCH_HISTORY_LIMIT = 20;

/** Только поля настроек — ровно то, что синхронизируется с сервером. */
type PrefSnapshot = {
  themeName: ThemeName;
  accentName: AccentName;
  locale: string;
  mutedChats: string[];
  searchHistory: SearchHistoryEntry[];
  chatFolders: ChatFoldersConfig;
};

function snapshot(): PrefSnapshot {
  const s = useStore.getState();
  return {
    themeName: s.themeName,
    accentName: s.accentName,
    locale: s.locale,
    mutedChats: [...s.mutedChats],
    searchHistory: [...s.searchHistory],
    chatFolders: s.chatFolders,
  };
}

/** Один элемент истории с сервера: битое/неизвестное отбрасываем (null). */
function parseHistoryEntry(raw: unknown): SearchHistoryEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  if (typeof row.type !== 'string' || !(SEARCH_TYPES as readonly string[]).includes(row.type)) return null;
  if (typeof row.id !== 'string' || !row.id || row.id.length > 200) return null;
  if (typeof row.title !== 'string' || !row.title) return null;
  if (typeof row.at !== 'string' || Number.isNaN(Date.parse(row.at))) return null;

  const entry: SearchHistoryEntry = {
    type: row.type as SearchHistoryEntry['type'],
    id: row.id,
    title: row.title.slice(0, 120),
    at: row.at,
  };
  if (typeof row.subtitle === 'string' && row.subtitle) entry.subtitle = row.subtitle.slice(0, 160);
  if (typeof row.username === 'string' && row.username) entry.username = row.username.slice(0, 64);
  const avatar = row.avatar;
  if (avatar && typeof avatar === 'object' && !Array.isArray(avatar)) {
    const a = avatar as Record<string, unknown>;
    if (typeof a.objectId === 'string' && typeof a.key === 'string' && typeof a.mime === 'string') {
      entry.avatar = { objectId: a.objectId, key: a.key, mime: a.mime };
    }
  }
  return entry;
}

/** История поиска с сервера: фильтруем битые элементы и обрезаем до 20. */
function parseHistory(raw: unknown): SearchHistoryEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(parseHistoryEntry)
    .filter((entry): entry is SearchHistoryEntry => entry !== null)
    .slice(0, SEARCH_HISTORY_LIMIT);
}

function samePrefs(a: PrefSnapshot, b: PrefSnapshot): boolean {
  return (
    a.themeName === b.themeName &&
    a.accentName === b.accentName &&
    a.locale === b.locale &&
    a.mutedChats.length === b.mutedChats.length &&
    a.mutedChats.every((id, i) => id === b.mutedChats[i]) &&
    // История и папки — структуры; порядок важен, сравниваем целиком.
    JSON.stringify(a.searchHistory) === JSON.stringify(b.searchHistory) &&
    JSON.stringify(a.chatFolders) === JSON.stringify(b.chatFolders)
  );
}

/**
 * Применить серверные настройки к store. Неизвестные/отсутствующие значения
 * игнорируются — остаются локальные (например, выбранные до входа).
 */
export function applyServerPreferences(user: Partial<User> | null): void {
  if (!user) return;
  applyingRemote = true;
  try {
    if (typeof user.themeName === 'string' && (THEMES as readonly string[]).includes(user.themeName)) {
      const serverTheme = user.themeName as ThemeName;
      const currentTheme = useStore.getState().themeName;
      if (localThemePending && localThemePending === currentTheme) {
        // Явный локальный выбор ещё не на сервере — не откатываем его к
        // серверному значению, а отправляем локальное на сервер.
        if (serverTheme === currentTheme) clearThemePending();
        // Отложенно: schedulePush игнорирует вызовы при applyingRemote=true,
        // а он ещё поднят на время этого apply (finally сбросит).
        else setTimeout(() => schedulePushImpl?.(true), 0);
      } else {
        useStore.getState().setThemeName(serverTheme);
      }
    }
    if (typeof user.accentName === 'string' && user.accentName in ACCENTS) {
      useStore.getState().setAccent(user.accentName as AccentName);
    }
    if (typeof user.locale === 'string' && LOCALES.includes(user.locale)) {
      useStore.getState().setLocale(user.locale);
    }
    if (Array.isArray(user.mutedChats)) {
      const ids = user.mutedChats
        .filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 200)
        .slice(0, 200);
      useStore.setState({ mutedChats: ids });
      void kv.set('sg:muted-chats', JSON.stringify(ids)).catch(() => undefined);
    }
    // История поиска приходит с сервера; локальный ключ sg:search-history
    // (старый формат) не перезаписываем — UI сам решит, что читать.
    if (Array.isArray(user.searchHistory)) {
      useStore.getState().setSearchHistory(parseHistory(user.searchHistory));
    }
    // Папки чатов: незакоммиченная локальная правка (pending в syncKv) выигрывает
    // у серверной и досылается, как тема. Пустой серверный массив = «ещё не
    // настроено»: локальную конфигурацию (в т.ч. миграцию v1) не затираем, а
    // поднимаем на сервер. Иначе применяем серверную конфигурацию.
    if (user.chatFolders != null) {
      let pending = false;
      try {
        pending = syncKv.getString(CHAT_FOLDERS_PENDING_KEY) === '1';
      } catch {
        /* хранилище недоступно */
      }
      const server = normalizeChatFolders(user.chatFolders);
      const local = useStore.getState().chatFolders;
      // «Настроено» = есть свои папки/скрытые/выключенный мастер. Дефолтную
      // конфигурацию сервера не считаем источником правды: локальную (в т.ч.
      // миграцию старого формата v1) не затираем, а поднимаем на сервер.
      const configured = (c: ChatFoldersConfig) =>
        c.folders.some((f) => f.kind === 'custom' || f.hidden) || !c.enabled;
      if (!configured(server) && configured(local)) {
        setTimeout(() => schedulePushImpl?.(true), 0);
      } else if (pending && JSON.stringify(server) !== JSON.stringify(local)) {
        setTimeout(() => schedulePushImpl?.(true), 0);
      } else {
        useStore.getState().hydrateChatFolders(server);
      }
    }
  } finally {
    applyingRemote = false;
  }
}

/**
 * Подписка на изменения настроек с debounce ~900 мс. Возвращает unsubscribe.
 * Первое срабатывание не отправляет ничего: снимок берётся сразу после init.
 */
export function initPreferenceSync(): () => void {
  if (activeUnsubscribe) return activeUnsubscribe;

  syncReady = true;
  let last = snapshot();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const schedulePush = (force = false) => {
    if (!syncReady || applyingRemote) return;
    const next = snapshot();
    if (!force && samePrefs(next, last)) return;
    last = next;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (!syncReady || applyingRemote) return;
      const current = snapshot();
      // Только настройки интерфейса: профиль не трогаем.
      void api
        .patchMe({
          themeName: current.themeName,
          accentName: current.accentName,
          locale: current.locale,
          mutedChats: current.mutedChats,
          searchHistory: current.searchHistory,
          chatFolders: current.chatFolders,
        })
        .then(() => {
          // Тема ушла на сервер и совпала с текущей — флаг «незакоммичено» снимаем.
          // Не удалось (reject ниже) — флаг остаётся для следующего запуска.
          if (localThemePending && localThemePending === current.themeName && useStore.getState().themeName === current.themeName) {
            clearThemePending();
          }
          // То же для папок: снимаем pending только если локально не успели изменить снова.
          if (JSON.stringify(useStore.getState().chatFolders) === JSON.stringify(current.chatFolders)) {
            try {
              syncKv.delete(CHAT_FOLDERS_PENDING_KEY);
            } catch {
              /* хранилище недоступно */
            }
          }
        })
        .catch(() => undefined);
    }, 900);
  };
  schedulePushImpl = schedulePush;

  // Native: синхронного localStorage нет — догружаем флаг из kv. На web он уже
  // прочитан при загрузке модуля; повторная загрузка безвредна (тот же ключ).
  void kv
    .get(THEME_PENDING_KEY)
    .then((v) => {
      const pending = validTheme(v);
      if (!pending) return;
      if (pending === useStore.getState().themeName) {
        localThemePending = pending;
        schedulePush(true);
      } else {
        // Флаг устарел (тему с тех пор меняли/применяли с сервера) — чистим.
        clearThemePending();
      }
    })
    .catch(() => undefined);

  const unsub = useStore.subscribe(() => {
    // Серверные значения и ранний старт не отправляем.
    if (!syncReady || applyingRemote) return;
    const next = snapshot();
    // Локальное переключение темы помечаем персистентно СРАЗУ: если приложение
    // закроют до debounce-PATCH, флаг переживёт перезапуск и серверное значение
    // не откатит выбор при следующем входе (см. applyServerPreferences).
    if (next.themeName !== last.themeName) {
      localThemePending = next.themeName;
      void kv.set(THEME_PENDING_KEY, next.themeName).catch(() => undefined);
    }
    schedulePush();
  });

  const unsubscribe = () => {
    syncReady = false;
    if (schedulePushImpl === schedulePush) schedulePushImpl = null;
    if (timer) clearTimeout(timer);
    timer = null;
    unsub();
    activeUnsubscribe = null;
  };
  activeUnsubscribe = unsubscribe;
  return unsubscribe;
}
