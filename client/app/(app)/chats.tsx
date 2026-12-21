/**
 * Экран «Чаты»: единый Telegram-подобный список, богатый поиск с фильтрами,
 * история запросов, архив, мультивыбор и контекстное меню.
 *
 * Все данные — реальные: пользователи ищутся через /users/search, группы и
 * каналы — через серверный поиск, сообщения — по последним 40 сообщениям
 * каждого чата (клиентская расшифровка). Фейковых строк нет.
 */
import { TabSlide } from '../../src/components/transitions/TabSlide';
import { stickerFallback, parseStickerText } from '../../src/data/stickers';
import { useLocalSearchParams, usePathname } from 'expo-router';
import { chatHref } from '../../src/components/chat/DirectChatResolver';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Keyboard,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Gesture, GestureDetector, type GestureType } from 'react-native-gesture-handler';
import { router } from 'expo-router';
import { useLayoutInsets } from '../../src/theme/useLayoutInsets';
import { useShellMetrics } from '../../src/components/AppShell';
import { CONTENT_BOTTOM_PAD, listBottomReserve } from '../../src/theme/layout';
import { useQueryClient } from '@tanstack/react-query';
import { MotiView } from 'moti';
import { useTheme } from '../../src/theme/useTheme';
import { useIsWide } from '../../src/theme/useIsWide';
import * as api from '../../src/data/api';
import type { Chat, ChannelSearchHit } from '../../src/data/api';
import {
  useArchivedChats,
  useChats,
  useChannelSearch,
  useMe,
  useMySubscriptions,
  useSearchUsers,
  useStats,
  humanError,
  prefetchChat,
} from '../../src/data/queries';
import { loadChatMessages, searchMessagesAcrossChats, type MessageSearchHit } from '../../src/data/messaging';
import type { MessageSearchFilters, SearchMessageKind } from '../../src/data/messageSearchIndex';
import { getServerChatKey, peekServerChatKey } from '../../src/data/chatkit';
import { loadCachedMessages, saveMessages } from '../../src/data/cache';
import { Avatar } from '../../src/components/Avatar';
import { Glass, GLASS_FILL_BUTTON, GLASS_FILL_DOCK } from '../../src/components/Glass';
import { EmptyState } from '../../src/components/EmptyState';
import { SkeletonChatList } from '../../src/components/skeletons/Skeleton';
import { LottieLoader } from '../../src/components/lottie/LottieLoader';
import { LottieRefreshControl, RefreshLottieOverlay } from '../../src/components/lottie/LottieRefreshControl';
import { HeaderCreateMenu } from '../../src/components/HeaderCreateMenu';
import { ModuleStatusPill } from '../../src/components/ModuleStatusPill';
import { ConnectionIndicator, useConnectionPhase } from '../../src/components/ConnectionStatus';
import { kv } from '../../src/crypto/storage';
import { PressableScale } from '../../src/components/chat/PressableScale';
import { BotBadge } from '../../src/components/chat/BotBadge';
import { MobileChatHeader } from '../../src/components/chat/MobileChatHeader';
import { useAutoHideHeader } from '../../src/components/useAutoHideHeader';
import { ChatsHeaderMenu } from '../../src/components/chat/ChatsHeaderMenu';
import { ChatFoldersSheet } from '../../src/components/chat/ChatFoldersSheet';
import {
  ALL_FOLDER_ID,
  folderIcon,
  folderLabel,
  matchFolder,
  visibleFolders,
  type ChatFolder,
  type FolderChatType,
  type FolderMatchContext,
} from '../../src/state/chatFolders';
import { AUDIO_CAPSULE_COLLAPSED_H, AudioCapsule } from '../../src/components/chat/AudioCapsule';
import { useVoiceCapsuleVisible } from '../../src/components/chat/voicePlayback';
import { syncKv } from '../../src/storage/kv';
import { registerAnchorNode, tourAnchorLayout, tourAnchorRef } from '../../src/components/tour/registry';
import { runAfterFirstFrame } from '../../src/utils/deferStartup';

import { getMotionScale, useEffectiveReduceMotion, useMotionScale } from '../../src/theme/perf';
import { SupportAvatar } from '../../src/components/SupportAvatar';
import { ChatContextMenu } from '../../src/components/chat/ChatContextMenu';
import type { OverlayFrame } from '../../src/components/chat/FloatingActionOverlay';
import { SelectionToolbar } from '../../src/components/chat/SelectionToolbar';
import { ConfirmDialog } from '../../src/components/chat/ConfirmDialog';
import { FlashList } from '@shopify/flash-list';
import Reanimated, {
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { prefetchTopChats } from '../../src/storage/messages';
import { motion } from '../../src/theme/motion';
import { useHaptics } from '../../src/components/useHaptics';
import { useStore } from '../../src/state/useStore';
import { invalidateMeshCache, meshHttpAvailable } from '../../src/modules/meshHttp';
import { onKmeshFeed, onKmeshHistory } from '../../src/kmesh/v1/events';
import { requestKmeshFeed, requestKmeshHistory } from '../../src/kmesh/v1/runtime';
import { crc16 } from '../../src/kmesh/v1/protocol';
import { cachePeerAccountKeys } from '../../src/kmesh/v1/pairKey';
import { setChatSearchActive } from '../../src/state/chatSearchState';
import { onReadAllRequest } from '../../src/state/chatEvents';
import { onChatsScrollToTop } from '../../src/state/chatsScrollToTop';
import { dbGet, dbSet } from '../../src/data/db';
import { useSearchGroupsSafe, type GroupSearchItem } from '../../src/components/chatinfo/ManageData';
import { hasRight, visibilityLabel, normalizeVisibility } from '../../src/components/chatinfo/ManageTypes';
import { previewTextOf, VOICE_LABEL } from '../../src/data/voiceLabel';
import {
  flushAllPendingDrafts,
  getDraftPreview,
  getDraftPreviewVersion,
  refreshMyDrafts,
  subscribeDraftPreviews,
} from '../../src/storage/chatState';

/* ------------------------------------------------------------------ утилиты */

const HISTORY_KEY = 'sg:search-history';

/**
 * Память скролла основного списка (только web): экран «Чаты» на телефоне —
 * отдельный экран стека под диалогом, при перемонтировании список на web
 * стартует сверху и с начальной страницы (30). Offset пишется из onScroll,
 * страница — при подгрузке; восстановление — в ChatsList (scrollToOffset
 * после монтирования). На native стек экран не размонтирует — память не нужна,
 * но и не вредит (restore только web).
 */
const chatsListScrollMemory = { offset: 0, page: 30 };
/** Основной список не инвертирован; ветка ниже готова к включению режима. */
const CHATS_LIST_INVERTED = false;

/** Кэш/ответ API может быть повреждён — приводим к массиву без падения. */
function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}const HISTORY_LIMIT = 8;

const WEEKDAYS_SHORT = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const MONTHS_SHORT = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];

/**
 * Дата строки чата в стиле Telegram: сегодня — «HH:MM», вчера — «Вчера»,
 * последние дни — день недели, этот год — «день месяц», старше — «д.м.гг».
 */
const timeAgo = (iso: string): string => {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  const now = new Date();
  if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()) {
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
  const dayMs = 86_400_000;
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startOfToday - startOfDay) / dayMs);
  if (diffDays === 1) return 'Вчера';
  if (diffDays > 1 && diffDays < 7) return WEEKDAYS_SHORT[d.getDay()];
  if (d.getFullYear() === now.getFullYear()) return `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}`;
  return `${d.getDate()}.${d.getMonth() + 1}.${String(d.getFullYear()).slice(2)}`;
};

const activityOf = (c: Chat): number => {
  const raw = c.lastMessage?.createdAt || c.updatedAt || c.createdAt;
  const t = new Date(raw).getTime();
  return Number.isFinite(t) ? t : 0;
};

const titleOf = (chat: Chat, myUsername: string): string => {
  if (chat.type === 'saved') return 'Избранное';
  if (chat.type !== 'direct') return chat.title;
  const peer = chat.members.find((m) => m.username !== myUsername);
  return peer?.displayName || peer?.username || chat.title;
};

const peerOf = (chat: Chat, myUsername: string) =>
  chat.type === 'direct' ? chat.members.find((m) => m.username !== myUsername) : undefined;

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * История поиска: записи-результаты (человек/чат/группа/канал/сообщение),
 * чтобы панель показывала аватар и открывала тот же экран.
 * Основное хранилище — useStore.searchHistory (синхронизируется через
 * preferences). Старый localStorage `sg:search-history` читаем как fallback.
 */
// 'query' хранится как type='chat' с id-префиксом: так запись проходит
// серверную валидацию SearchHistoryEntry и синхронизируется через preferences.
type SearchHistoryType = 'user' | 'chat' | 'group' | 'channel' | 'message';

interface SearchHistoryEntry {
  type: SearchHistoryType;
  id: string;
  title: string;
  subtitle?: string;
  username?: string;
  avatar?: api.AvatarInfo | null;
  /** Метка времени: число (мс) в новом формате, ISO-строка — в старом. */
  at: number | string;
}

const entryTime = (at: number | string): number => {
  if (typeof at === 'number') return at;
  const t = new Date(at).getTime();
  return Number.isFinite(t) ? t : 0;
};

const isHistoryEntry = (value: unknown): value is SearchHistoryEntry => {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return typeof v.type === 'string' && typeof v.id === 'string' && typeof v.title === 'string';
};

const readLegacyHistory = (): SearchHistoryEntry[] => {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const items: SearchHistoryEntry[] = [];
    for (const item of parsed) {
      if (typeof item === 'string' && item.trim()) {
        // Совсем старый формат — просто строки запросов.
        items.push({
          type: 'chat',
          id: `query:${item.trim().toLowerCase()}`,
          title: item.trim(),
          subtitle: 'Поисковый запрос',
          at: new Date(0).toISOString(),
        });
      } else if (isHistoryEntry(item)) {
        items.push(item);
      }
    }
    return items.slice(0, HISTORY_LIMIT);
  } catch {
    return [];
  }
};

const writeHistory = (items: SearchHistoryEntry[]): void => {
  try {
    const raw = items.length ? JSON.stringify(items) : '';
    if (typeof localStorage !== 'undefined') {
      if (!items.length) localStorage.removeItem(HISTORY_KEY);
      else localStorage.setItem(HISTORY_KEY, raw);
    }
    // На native localStorage нет: история должна переживать перезапуск.
    if (raw) void kv.set(HISTORY_KEY, raw).catch(() => undefined);
    else void kv.remove(HISTORY_KEY).catch(() => undefined);
  } catch {
    /* приватный режим / квота — просто не сохраняем */
  }
};

/** Записать историю в store; метод появляется от параллельного агента. */
const syncHistoryToStore = (items: SearchHistoryEntry[]): void => {
  try {
    const fn = (useStore.getState() as unknown as { setSearchHistory?: (v: SearchHistoryEntry[]) => void }).setSearchHistory;
    if (typeof fn === 'function') fn(items);
  } catch {
    /* store ещё без searchHistory — остаётся localStorage */
  }
};

const historyTypeLabel: Record<SearchHistoryType, string> = {
  user: 'Человек',
  chat: 'Чат',
  group: 'Группа',
  channel: 'Канал',
  message: 'Сообщение',
};

const infoUrlOf = (g: GroupSearchItem): string => {
  const qs = [
    `title=${encodeURIComponent(g.title)}`,
    `type=${encodeURIComponent(g.type)}`,
    `visibility=${encodeURIComponent(g.visibility)}`,
    `members=${encodeURIComponent(String(g.membersCount ?? 0))}`,
    g.description ? `description=${encodeURIComponent(g.description)}` : '',
  ]
    .filter(Boolean)
    .join('&');
  return `/chat/${g.id}/info?${qs}`;
};

/* -------------------------------------------------------------- типы строк */

/**
 * Строки основного списка. Блок закреплённых собран из служебных строк
 * (заголовок/«Ещё N»/подвал), чтобы он оставался частью одного FlashList:
 * скролл, пагинация и свайпы работают как у обычных строк.
 * `pinnedBlock` у чата включает подложку блока и кнопку открепления.
 */
type ChatListRow =
  | { kind: 'pinnedHeader'; count: number }
  | { kind: 'pinnedMore'; hidden: number; expanded: boolean }
  | { kind: 'pinnedFooter' }
  | { kind: 'chat'; chat: Chat; pinnedBlock?: boolean };

interface SearchUser {
  id: string;
  username: string;
  displayName: string;
  avatar?: api.AvatarInfo | null;
  moduleOnline?: boolean;
}

type SearchRow =
  | { kind: 'section'; title: string; count: number; /** Подзаголовок группы внутри секции. */ sub?: boolean; /** Уникальный ключ, если заголовки могут совпадать (группы сообщений по чатам). */ id?: string }
  | { kind: 'chat'; chat: Chat }
  | { kind: 'user'; user: SearchUser; mutual: number }
  | { kind: 'group'; group: GroupSearchItem }
  | { kind: 'message'; hit: MessageSearchHit };

type SearchFilter = 'all' | 'people' | 'chats' | 'groups' | 'channels' | 'messages';

/**
 * Закреплённые чаты: зеркало в syncKv рядом с основным `pinned_chats` в db.
 * Холодный старт: секция «Закреплённые» видна в первом кадре (syncKv читается
 * синхронно), а не появляется скачком после асинхронного dbGet в эффекте.
 * Запись db остаётся источником для старых установок без зеркала (см. загрузку ниже).
 */
const PINNED_SYNC_KEY = 'sg:pinned-chats-v1';

/** Сколько закреплённых чатов видно в блоке до переключателя «Ещё N». */
const PINNED_VISIBLE_LIMIT = 3;

/**
 * Подложка блока закреплённых: едва заметная полоса поверх фона приложения.
 * Фиксированные rgba вместо токенов темы: нужна именно полупрозрачность -
 * surface в тёмной теме заметно плотнее и превращал блок в карточку.
 */
const pinnedSurface = (dark: boolean): string => (dark ? 'rgba(255,255,255,0.045)' : 'rgba(16,24,40,0.035)');

function loadPinnedSync(): Record<string, boolean> {
  try {
    const raw = syncKv.getJSON<unknown>(PINNED_SYNC_KEY);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === 'boolean') out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function hasPinnedSyncMirror(): boolean {
  try {
    return syncKv.getJSON<unknown>(PINNED_SYNC_KEY) != null;
  } catch {
    return false;
  }
}

const FILTERS: { key: SearchFilter; label: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { key: 'all', label: 'Все', icon: 'apps' },
  { key: 'people', label: 'Люди', icon: 'people' },
  { key: 'chats', label: 'Чаты', icon: 'chatbubbles' },
  { key: 'groups', label: 'Группы', icon: 'people-circle' },
  { key: 'channels', label: 'Каналы', icon: 'megaphone' },
  { key: 'messages', label: 'Сообщения', icon: 'chatbox-ellipses' },
];

/* ------------------------------------------------ фильтры поиска сообщений */

type MessageDateRange = 'any' | 'today' | '7d' | '30d';

/** Локальное состояние панели фильтров сообщений (в запрос не попадает как есть). */
interface MessageFilterState {
  from: string;
  kind: SearchMessageKind | '';
  date: MessageDateRange;
  /** Ограничить чатом, который сейчас открыт (на широком экране он рядом). */
  onlyActiveChat: boolean;
}

const EMPTY_MESSAGE_FILTERS: MessageFilterState = { from: '', kind: '', date: 'any', onlyActiveChat: false };

const MESSAGE_KIND_OPTIONS: { key: SearchMessageKind | ''; label: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { key: '', label: 'Любой', icon: 'apps-outline' },
  { key: 'text', label: 'Текст', icon: 'text-outline' },
  { key: 'photo', label: 'Фото', icon: 'image-outline' },
  { key: 'video', label: 'Видео', icon: 'videocam-outline' },
  { key: 'file', label: 'Файл', icon: 'document-outline' },
  { key: 'voice', label: 'Голос', icon: 'mic-outline' },
  { key: 'gif', label: 'GIF', icon: 'film-outline' },
  { key: 'sticker', label: 'Стикер', icon: 'happy-outline' },
];

const MESSAGE_DATE_OPTIONS: { key: MessageDateRange; label: string }[] = [
  { key: 'any', label: 'Любая дата' },
  { key: 'today', label: 'Сегодня' },
  { key: '7d', label: '7 дней' },
  { key: '30d', label: '30 дней' },
];

function messageDateFrom(range: MessageDateRange): string | undefined {
  if (range === 'any') return undefined;
  const now = new Date();
  if (range === 'today') {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    return start.toISOString();
  }
  const days = range === '7d' ? 7 : 30;
  return new Date(now.getTime() - days * 24 * 3600 * 1000).toISOString();
}

/** Состояние панели → компактный запрос к слою поиска. */
function messageFiltersToQuery(filters: MessageFilterState, activeChatId?: string): MessageSearchFilters | undefined {
  const query: MessageSearchFilters = {};
  const from = filters.from.trim().replace(/^@+/, '');
  if (from) query.from = from;
  if (filters.kind) query.kind = filters.kind;
  const dateFrom = messageDateFrom(filters.date);
  if (dateFrom) query.dateFrom = dateFrom;
  if (filters.onlyActiveChat && activeChatId) query.chatId = activeChatId;
  return Object.keys(query).length ? query : undefined;
}

function messageFiltersCount(filters: MessageFilterState): number {
  let n = 0;
  if (filters.from.trim()) n += 1;
  if (filters.kind) n += 1;
  if (filters.date !== 'any') n += 1;
  if (filters.onlyActiveChat) n += 1;
  return n;
}

/** Стабильный ключ основного списка чатов: служебные строки блока закреплённых не зависят от индекса (иначе при вставке строк ключи всех строк ниже менялись и FlashList их перемонтировал). */
function chatListKey(r: ChatListRow): string {
  switch (r.kind) {
    case 'chat':
      return r.chat.id;
    case 'pinnedHeader':
      return 'pinned:header';
    case 'pinnedMore':
      return 'pinned:more';
    default:
      return 'pinned:footer';
  }
}
const rowKey = (r: SearchRow): string => {
  if (r.kind === 'section') return `s:${r.id ?? r.title}`;
  if (r.kind === 'chat') return `c:${r.chat.id}`;
  if (r.kind === 'user') return `u:${r.user.id}:${r.user.username}`;
  if (r.kind === 'group') return `g:${r.group.id}`;
  return `m:${r.hit.chatId}:${r.hit.message.id}`;
};

/* ---------------------------------------------------- поиск по сообщениям */

/**
 * Поиск сообщений по чатам с прогрессом. `searchMessagesAcrossChats` сам
 * обрабатывает один чат за вызов, поэтому вызываем его порциями — так видно,
 * сколько чатов уже проверено, и можно отменить устаревший запрос.
 */
function useMessageSearch(
  chats: Chat[],
  query: string,
  myUsername: string,
  enabled = true,
  filters?: MessageSearchFilters,
) {
  const [state, setState] = useState<{ loading: boolean; progress: number; hits: MessageSearchHit[] }>({
    loading: false,
    progress: 0,
    hits: [],
  });
  // Фильтры участвуют в запросе, но объект новый на каждый рендер: в зависимости
  // эффекта кладём сериализованный ключ, а актуальное значение читаем из ref.
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const filtersKey = filters ? JSON.stringify(filters) : '';

  useEffect(() => {
    const q = query.trim();
    if (!enabled || q.length < 2 || !chats.length) {
      // Не публикуем новый пустой объект на каждый чат-апдейт: setState с новой
      // ссылкой перерисовывал весь экран «Чаты» даже без активного поиска.
      setState((prev) =>
        prev.loading || prev.progress || prev.hits.length ? { loading: false, progress: 0, hits: [] } : prev,
      );
      return;
    }

    let cancelled = false;
    // Сразу показываем прогресс: между вводом и стартом расшифровки нет «пустоты».
    setState({ loading: true, progress: 0, hits: [] });
    const timer = setTimeout(() => {
      void (async () => {
        const activeFilters = filtersRef.current;
        const scoped = activeFilters?.chatId ? chats.filter((c) => c.id === activeFilters.chatId) : chats;
        // не разрастаемся бесконечно: самые активные чаты уже сверху
        const list = [...scoped].sort((a, b) => activityOf(b) - activityOf(a)).slice(0, 60);
        const acc: MessageSearchHit[] = [];
        for (let i = 0; i < list.length; i += 1) {
          if (cancelled) return;
          try {
            const part = await searchMessagesAcrossChats([list[i]], q, myUsername, 40, activeFilters);
            acc.push(...part);
          } catch {
            /* один чат не расшифровался — продолжаем */
          }
          if (cancelled) return;
          const sorted = [...acc].sort(
            (a, b) => new Date(b.message.createdAt).getTime() - new Date(a.message.createdAt).getTime(),
          );
          setState({ loading: true, progress: (i + 1) / list.length, hits: sorted });
        }
        if (!cancelled) {
          const sorted = [...acc].sort(
            (a, b) => new Date(b.message.createdAt).getTime() - new Date(a.message.createdAt).getTime(),
          );
          setState({ loading: false, progress: 1, hits: sorted });
        }
      })();
    }, 380);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [chats, query, myUsername, enabled, filtersKey]);

  return state;
}

/* ------------------------------------------------------------- подсветка */

function Highlight({
  text,
  query,
  color,
  accent,
  accentSoft,
  numberOfLines = 2,
}: {
  text: string;
  query: string;
  color: string;
  accent: string;
  accentSoft: string;
  numberOfLines?: number;
}) {
  const q = query.trim();
  if (!q) {
    return (
      <Text style={{ color }} numberOfLines={numberOfLines}>
        {text}
      </Text>
    );
  }
  const parts = text.split(new RegExp(`(${escapeRegExp(q)})`, 'ig'));
  return (
    <Text style={{ color }} numberOfLines={numberOfLines}>
      {parts.map((part, i) =>
        part.toLowerCase() === q.toLowerCase() ? (
          <Text key={i} style={{ backgroundColor: accentSoft, color: accent, fontWeight: '700' }}>
            {part}
          </Text>
        ) : (
          <React.Fragment key={i}>{part}</React.Fragment>
        ),
      )}
    </Text>
  );
}

/* ------------------------------------------------------------- свайп-ряд */

/* Геометрия свайп-кнопок: отдельные сквирклы (не блоки на всю высоту),
 * плавающие над фоном списка с зазорами; зона действий = кнопки + зазоры +
 * правый отступ 10px (выровнен по краю контента строки). */
const SWIPE_BUTTON_W = 64;
const SWIPE_BUTTON_H = 52;
const SWIPE_BUTTON_RADIUS = 16;
const SWIPE_BUTTON_GAP = 8;
const SWIPE_RIGHT_PAD = 10;
/** Полная ширина зоны: pad + n*кнопка + (n-1)*зазор (3 кнопки — 218, 2 — 146). */
const swipeActionsWidth = (count: number) =>
  SWIPE_RIGHT_PAD + count * SWIPE_BUTTON_W + Math.max(0, count - 1) * SWIPE_BUTTON_GAP;

/* Действия свайпа настраиваются порядком в этом массиве (слева направо).
 * Значение по умолчанию можно переопределить в syncKv `sg:swipe-actions`
 * (JSON-массив ключей) — UI настроек не требуется, порядок читается при
 * монтировании строки. Недоступные действия отфильтровываются: «прочитать»
 * только при непрочитанных, «архив»/«удалить» — по наличию колбэка/права. */
type SwipeActionKey = 'pin' | 'mute' | 'read' | 'archive' | 'delete';
const SWIPE_ACTIONS_KEY = 'sg:swipe-actions';
const SWIPE_ACTION_ORDER_DEFAULT: SwipeActionKey[] = ['pin', 'mute', 'read', 'delete'];
const SWIPE_ACTION_KEYS: SwipeActionKey[] = ['pin', 'mute', 'read', 'archive', 'delete'];

function loadSwipeActionOrder(): SwipeActionKey[] {
  try {
    const raw = syncKv.getJSON<unknown>(SWIPE_ACTIONS_KEY);
    if (Array.isArray(raw)) {
      const order = raw.filter((key): key is SwipeActionKey => SWIPE_ACTION_KEYS.includes(key as SwipeActionKey));
      // pin и delete обязательны: без них ломается full-swipe и удаление.
      if (order.includes('pin') && order.includes('delete')) return order;
    }
  } catch {
    /* хранилище недоступно — порядок по умолчанию */
  }
  return SWIPE_ACTION_ORDER_DEFAULT;
}
/** Читается один раз на модуль: смена порядка применяется после перезапуска. */
const SWIPE_ACTION_ORDER = loadSwipeActionOrder();

/* Нелинейный rubber-band: дисплейная дистанция — НЕ 1:1 за пальцем, а кривая
 * от СЫРОЙ (raw) дистанции пальца u=|raw|/W ∈ [0, 1.3]:
 *   u ≤ 0.6:  d = u                       (1:1, пороги 40%/60% не меняются)
 *   u > 0.6:  t=(u-0.6)/0.7 ∈ [0,1],
 *             d = 0.6 + 0.4*f(t), f(t)=0.45t³−1.2t²+1.75t (кубический Эрмит:
 *             f(0)=0, f(1)=1, наклон по u: 1.0 в точке 0.6 → ~0.39 у 1.22 → 0.4 в 1.3)
 * Итог: d(0.75)≈0.73, d(1.0)≈0.88, d(1.3)=1.0 — палец дальше номинала
 * «сжимается»: ряд асимптотически подходит к краю зоны (display clamp = W),
 * а сырой ход разрешён до 1.3W ради тактильности. Снап/пороги на release —
 * по СЫРОЙ дистанции (75% full-swipe, 40%/60% окна), не по дисплейной.
 * Числа кривой продублированы инлайн в ворклетах жеста (Reanimated). */

// Снап свайпа: чуть жёстче softSpring + velocity жеста (см. onEnd) и
// overshootClamping, чтобы ряд не выезжал за границу зоны действий.
const SWIPE_SPRING = {
  damping: motion.snapSpring.damping,
  stiffness: motion.snapSpring.stiffness,
  mass: motion.snapSpring.mass,
};

/** Ряд чата со свайпом влево: закрепить, без звука, удалить. Только смартфон.
 *  Жест: Gesture.Pan (активация только по горизонтали, вертикальный скролл
 *  списка выигрывает сразу через failOffsetY), движение — только shared
 *  values на UI-потоке. Дисплей = кривая от сырой дистанции (см. шапку выше):
 *  до 60% зоны 1:1 за пальцем, дальше прогрессивное сопротивление,
 *  сырой ход до 1.3W, дисплейный clamp [−actionWidth, 0].
 *  Родитель владеет openRowId (один открытый ряд): этот ряд лишь уведомляет
 *  родителя РАЗ на release/terminate; программные закрытия (скролл списка,
 *  открытие соседнего ряда) приходят обратно пропом `open` и анимируются
 *  здесь же, общего состояния во время драга никто не дёргает.
 *  Full-swipe (консервативно): быстрый флинг влево (vel ≤ −450), отпущенный
 *  при СЫРОЙ дистанции ≥75% зоны, выполняет первичное действие (pin); точка
 *  75% по пути туда даёт сильный тактильный отклик и подсветку pin, но сама
 *  по себе (медленный драг до конца) лишь открывает ряд. */
function SwipeChatRow(props: {
  chat: Chat;
  title: string;
  myUsername: string;
  unread: number;
  pinned: boolean;
  muted: boolean;
  /** Строка блока закреплённых: подложка блока в ChatRow. */
  pinnedBlock?: boolean;
  /** Строка блока закреплённых: справа статичный маркер булавки (не кнопка). */
  pinnedMarker?: boolean;
  open: boolean;
  onOpenChange: (id: string | null) => void;
  onTogglePin: () => void;
  onToggleMute: () => void;
  /** Отметить чат прочитанным (кнопка «Прочитать»). */
  onMarkRead: () => void;
  /** Убрать чат в архив (кнопка «Архив», если включена в порядке). */
  onArchive?: () => void;
  onDelete: () => void;
  onOpen: () => void;
  onMenu: (frame?: OverlayFrame) => void;
  /** Активировался горизонтальный свайп — отменяем отложенное закрытие. */
  onSwipeStart?: () => void;
  /** Свайп завершён (release/terminate). */
  onSwipeEnd?: () => void;
}) {
  const { chat, title, myUsername, unread, pinned, muted, pinnedBlock, pinnedMarker, open, onOpenChange, onTogglePin, onToggleMute, onMarkRead, onArchive, onDelete, onOpen, onMenu, onSwipeStart, onSwipeEnd } = props;
  const theme = useTheme();
  const haptics = useHaptics();
  const reduced = useEffectiveReduceMotion();
  const motionScale = useMotionScale();
  // Reduced motion / облегчённый режим: без пружин, снап мгновенно.
  const instant = reduced || motionScale === 0;

  const leave = (chat.type === 'group' || chat.type === 'channel') && chat.myRole !== 'owner';
  // Чат «Поддержка» и «Избранное» нельзя удалить или покинуть.
  const canRemove = chat.type !== 'support' && chat.type !== 'saved';
  const dangerLabel = leave ? 'Выйти' : 'Удалить';
  const dangerA11y = leave ? `Выйти из чата ${title}` : `Удалить чат ${title}`;
  // Состав и порядок кнопок: конфиг + фильтр доступности (см. SWIPE_ACTION_ORDER).
  const actions = SWIPE_ACTION_ORDER.filter((key) => {
    if (key === 'delete') return canRemove;
    if (key === 'read') return unread > 0;
    if (key === 'archive') return Boolean(onArchive) && chat.type !== 'saved';
    return true;
  });
  const actionCount = actions.length;
  const actionWidth = swipeActionsWidth(actionCount);
  /* Старт reveal-окна каждой кнопки: дистанция от правого края зоны до
   * ПРАВОГО края кнопки (центр кнопки − ширина/2). Кнопка проявляется, пока
   * правый край ряда проходит её ширину: segLocal=(display−start)/BUTTON_W.
   * Правая кнопка (индекс n−1) проявляется первой. */
  const revealStartOf = (key: SwipeActionKey) => {
    const index = actions.indexOf(key);
    return index < 0 ? Number.POSITIVE_INFINITY : SWIPE_RIGHT_PAD + (actionCount - 1 - index) * (SWIPE_BUTTON_W + SWIPE_BUTTON_GAP);
  };
  const pinRevealStart = revealStartOf('pin');
  const muteRevealStart = revealStartOf('mute');
  const readRevealStart = revealStartOf('read');
  const archiveRevealStart = revealStartOf('archive');
  const deleteRevealStart = revealStartOf('delete');
  // Локальный примитив для ворклетов reveal-стилей (захват по значению).
  const btnW = SWIPE_BUTTON_W;

  /* Движение — только shared values (UI-поток): ни одного setState в onUpdate.
   * tx — ДИСПЛЕЙНАЯ позиция ряда [−W,0] (её анимируют пружины снапа и читают
   * reveal-стили кнопок); rawTx/startRawTx — СЫРАЯ дистанция пальца [−1.3W,0]
   * (её читают пороги release и armed-состояние pin). */
  const tx = useSharedValue(0);
  const startTx = useSharedValue(0);
  const rawTx = useSharedValue(0);
  const startRawTx = useSharedValue(0);
  const pastThreshold = useSharedValue(false);
  // Full-swipe armed: отдельная визуальная величина 0..1 (сброс на release —
   // в покое открытый ряд не «светится») + булев гистерезис для тактильного отклика.
  const pinArm = useSharedValue(0);
  const armed = useSharedValue(false);
  // Драг начался из закрытого ряда → full-swipe вообще возможен (иначе armed глушим).
  const fullSwipeEligible = useSharedValue(false);
  const gestureActive = useSharedValue(false);
  const settled = useSharedValue(true);
  // Примитивы для ворклета: стабильно захватываются по значению.
  const springDamping = SWIPE_SPRING.damping;
  const springStiffness = SWIPE_SPRING.stiffness;
  const springMass = SWIPE_SPRING.mass;

  /* JS-зеркала пропов/состояния для колбэков с UI-потока (runOnJS):
   * родительский рендер после релиза может отстать от shared values. */
  const openRef = useRef(open);
  openRef.current = open;
  const targetPxRef = useRef(0);
  const swipeActiveRef = useRef(false);
  const chatIdRef = useRef(chat.id);
  chatIdRef.current = chat.id;
  const openChangeRef = useRef(onOpenChange);
  openChangeRef.current = onOpenChange;
  const swipeStartRef = useRef(onSwipeStart);
  swipeStartRef.current = onSwipeStart;
  const swipeEndRef = useRef(onSwipeEnd);
  swipeEndRef.current = onSwipeEnd;
  const togglePinRef = useRef(onTogglePin);
  togglePinRef.current = onTogglePin;
  const hapticsRef = useRef(haptics);
  hapticsRef.current = haptics;

  const settleTo = useCallback(
    (shouldOpen: boolean) => {
      const target = shouldOpen ? -actionWidth : 0;
      targetPxRef.current = target;
      tx.value = instant ? target : withSpring(target, { ...SWIPE_SPRING, overshootClamping: true });
    },
    [actionWidth, instant, tx],
  );

  /** Закрыть ряд и, только если он числился открытым у родителя, сбросить openRowId.
   *  Безусловный null здесь недопустим: чужой открытый ряд не должен сноситься
   *  (гонка колбэков старого Swipeable). */
  const closeAndNotify = useCallback(() => {
    settleTo(false);
    if (openRef.current) {
      openRef.current = false;
      openChangeRef.current(null);
    }
  }, [settleTo]);

  /** Исход release/terminate: целевой пиксель фиксируем ДО уведомления родителя,
   *  чтобы эффект `open` не перезапускал ту же пружину второй раз. */
  const notifySettled = useCallback(
    (shouldOpen: boolean) => {
      targetPxRef.current = shouldOpen ? -actionWidth : 0;
      if (shouldOpen) {
        if (!openRef.current) {
          openRef.current = true;
          openChangeRef.current(chatIdRef.current);
        }
      } else if (openRef.current) {
        openRef.current = false;
        openChangeRef.current(null);
      }
    },
    [actionWidth],
  );

  // Переиспользование ячейки FlashList: новый чат не наследует чужой офсет/снап.
  // Layout-эффект (до отрисовки кадра): пассивный useEffect оставил бы один кадр
  // с чужим смещением при быстром скролле. Объявлен ДО open-синхронизации —
  // на том же коммите открытый ряд (если новый id вдруг и есть openRowId)
  // корректно переоткрывается уже после сброса.
  useLayoutEffect(() => {
    tx.value = 0;
    startTx.value = 0;
    rawTx.value = 0;
    startRawTx.value = 0;
    pastThreshold.value = false;
    pinArm.value = 0;
    armed.value = false;
    fullSwipeEligible.value = false;
    gestureActive.value = false;
    settled.value = true;
    targetPxRef.current = 0;
    swipeActiveRef.current = false;
  }, [
    chat.id,
    tx,
    startTx,
    rawTx,
    startRawTx,
    pastThreshold,
    pinArm,
    armed,
    fullSwipeEligible,
    gestureActive,
    settled,
  ]);

  // Программное открытие/закрытие: скролл списка, соседний ряд, pin/mute снаружи.
  // Если цель уже достигнута или мы сами её выставили в release — не дёргаем пружину.
  useEffect(() => {
    const desired = open ? -actionWidth : 0;
    if (targetPxRef.current === desired) return;
    targetPxRef.current = desired;
    // Активный драг не перехватываем: исход определит onEnd/onFinalize.
    if (gestureActive.value) return;
    tx.value = instant ? desired : withSpring(desired, { ...SWIPE_SPRING, overshootClamping: true });
  }, [open, actionWidth, instant, tx, gestureActive]);

  // Смена закрепления переносит ряд в другую секцию: закрываем свайп,
  // чтобы открытые действия не «переезжали» вместе с чатом.
  const pinnedRef = useRef(pinned);
  useEffect(() => {
    if (pinnedRef.current === pinned) return;
    pinnedRef.current = pinned;
    if (openRef.current) closeAndNotify();
    else if (tx.value < 0 && targetPxRef.current !== 0 && !gestureActive.value) settleTo(false);
  }, [pinned, closeAndNotify, settleTo, tx, gestureActive]);

  // Стабильные колбэки (useHaptics отдаёт новый объект каждый рендер) —
  // иначе мемоизированный жест пересоздавался бы на каждый рендер строки.
  const tickHaptic = useCallback(() => {
    hapticsRef.current.tap();
  }, []);
  // Сильнее, чем tick: пересечение armed-точки full-swipe (native — medium
  // impact, web — двойной паттерн; тот же существующий useHaptics).
  const armedHaptic = useCallback(() => {
    hapticsRef.current.receive();
  }, []);
  const handleSwipeStart = useCallback(() => {
    swipeActiveRef.current = true;
    swipeStartRef.current?.();
  }, []);
  const handleSwipeEnd = useCallback(() => {
    if (!swipeActiveRef.current) return;
    swipeActiveRef.current = false;
    swipeEndRef.current?.();
  }, []);
  const handleFullSwipe = useCallback(() => {
    targetPxRef.current = 0;
    hapticsRef.current.tap();
    togglePinRef.current();
    if (openRef.current) {
      openRef.current = false;
      openChangeRef.current(null);
    }
  }, []);

  const runAction = (fn: () => void) => {
    haptics.tap();
    fn();
    closeAndNotify();
  };

  // Первый тап по открытому ряду лишь закрывает его; второй — открывает чат.
  // Длинный тап (контекстное меню) не перехватываем.
  const handleRowPress = () => {
    if (openRef.current || tx.value <= -actionWidth * 0.4) {
      closeAndNotify();
      return;
    }
    onOpen();
  };

  const rowAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: tx.value }],
  }));

  // Кнопки под рядом неподвижны; проявляются, когда правый край ряда проходит
  // их геометрию (см. *RevealStart выше): segLocal — проход по ширине кнопки,
  // scale 0.7→1 + opacity. На закрытии тот же tx идёт назад — stagger
  // разворачивается сам. У pin поверх — armed-подсветка (pinArm из сырого хода).
  const pinActionStyle = useAnimatedStyle(() => {
    const displayMag = Math.min(actionWidth, Math.max(0, -tx.value));
    const segLocal = Math.min(1, Math.max(0, (displayMag - pinRevealStart) / btnW));
    return {
      opacity: segLocal,
      transform: [{ scale: (0.7 + 0.3 * segLocal) * (1 + 0.12 * pinArm.value) }],
    };
  });
  // Иконка pin отдельно: 1→1.25 по мере сырого хода 75%→100%+ зоны.
  const pinIconStyle = useAnimatedStyle(() => ({
    transform: [{ scale: 1 + 0.25 * pinArm.value }],
  }));
  // «Glow»: акцентный оверлей поверх accentSoft, opacity 0→0.28 с armed.
  const pinGlowStyle = useAnimatedStyle(() => ({ opacity: 0.28 * pinArm.value }));
  const muteActionStyle = useAnimatedStyle(() => {
    const displayMag = Math.min(actionWidth, Math.max(0, -tx.value));
    const segLocal = Math.min(1, Math.max(0, (displayMag - muteRevealStart) / btnW));
    return {
      opacity: segLocal,
      transform: [{ scale: 0.7 + 0.3 * segLocal }],
    };
  });
  const readActionStyle = useAnimatedStyle(() => {
    const displayMag = Math.min(actionWidth, Math.max(0, -tx.value));
    const segLocal = Math.min(1, Math.max(0, (displayMag - readRevealStart) / btnW));
    return {
      opacity: segLocal,
      transform: [{ scale: 0.7 + 0.3 * segLocal }],
    };
  });
  const archiveActionStyle = useAnimatedStyle(() => {
    const displayMag = Math.min(actionWidth, Math.max(0, -tx.value));
    const segLocal = Math.min(1, Math.max(0, (displayMag - archiveRevealStart) / btnW));
    return {
      opacity: segLocal,
      transform: [{ scale: 0.7 + 0.3 * segLocal }],
    };
  });
  const deleteActionStyle = useAnimatedStyle(() => {
    const displayMag = Math.min(actionWidth, Math.max(0, -tx.value));
    const segLocal = Math.min(1, Math.max(0, (displayMag - deleteRevealStart) / btnW));
    return {
      opacity: segLocal,
      transform: [{ scale: 0.7 + 0.3 * segLocal }],
    };
  });

  const panGesture = useMemo(
    () =>
      Gesture.Pan()
    // Только горизонталь захватывает жест; вертикаль уводит в скролл списка —
    // одновременный внешний жест с FlashList не нужен, офсетов достаточно.
    .activeOffsetX([-12, 12])
    .failOffsetY([-12, 12])
    .onStart(() => {
      gestureActive.value = true;
      settled.value = false;
      startTx.value = tx.value;
      pastThreshold.value = tx.value <= -actionWidth * 0.4;
      // Сырой старт для кривой: обратная функция дисплейной позиции на старте
      // (ряд мог остановиться посреди пружины; для settled-открытого это 1.3W).
      // Инверсия кубического участка — бисекция по t (12 итераций, один раз).
      const startDisplayMag = Math.max(0, Math.min(actionWidth, -tx.value));
      let startRawMag = startDisplayMag;
      if (startDisplayMag > actionWidth * 0.6) {
        const targetNorm = startDisplayMag / actionWidth;
        let lo = 0;
        let hi = 1;
        for (let i = 0; i < 12; i += 1) {
          const mid = (lo + hi) / 2;
          const f = 0.45 * mid * mid * mid - 1.2 * mid * mid + 1.75 * mid;
          if (0.6 + 0.4 * f < targetNorm) lo = mid;
          else hi = mid;
        }
        startRawMag = actionWidth * (0.6 + 0.7 * ((lo + hi) / 2));
      }
      startRawTx.value = -startRawMag;
      rawTx.value = -startRawMag;
      // Armed возможен только из закрытого ряда; старт посреди пружины глубже
      // 40% уже числится «открытым» (как startedOpen в onEnd) — без подсветки.
      fullSwipeEligible.value = tx.value > -actionWidth * 0.4;
      pinArm.value = 0;
      armed.value = fullSwipeEligible.value && startRawMag >= actionWidth * 0.75;
      runOnJS(handleSwipeStart)();
    })
    .onUpdate((event) => {
      // Сырой ход пальца: clamp [−1.3W, 0]; дисплей — кривая от него (см. шапку).
      const raw = Math.max(-actionWidth * 1.3, Math.min(0, startRawTx.value + event.translationX));
      rawTx.value = raw;
      const rawMag = -raw;
      let displayMag = rawMag;
      if (rawMag > actionWidth * 0.6) {
        const t = Math.min(1, (rawMag / actionWidth - 0.6) / 0.7);
        const f = 0.45 * t * t * t - 1.2 * t * t + 1.75 * t;
        displayMag = actionWidth * (0.6 + 0.4 * f);
      }
      tx.value = -Math.min(actionWidth, displayMag);
      // Tick на пороге открытия 40% сырого хода (до 60% raw=display), сброс <25%.
      if (!pastThreshold.value && rawMag >= actionWidth * 0.4) {
        pastThreshold.value = true;
        runOnJS(tickHaptic)();
      } else if (pastThreshold.value && rawMag <= actionWidth * 0.25) {
        pastThreshold.value = false;
      }
      // Full-swipe armed: визуалка pinArm — сырой ход 75%→100% (насыщение выше),
      // тактильность — пересечения с гистерезисом ±3%: взвод ≥75%, сброс ≤72%.
      if (fullSwipeEligible.value) {
        pinArm.value = Math.min(1, Math.max(0, (rawMag / actionWidth - 0.75) / 0.25));
        if (!armed.value && rawMag >= actionWidth * 0.75) {
          armed.value = true;
          runOnJS(armedHaptic)();
        } else if (armed.value && rawMag <= actionWidth * 0.72) {
          armed.value = false;
          runOnJS(tickHaptic)();
        }
      }
    })
    .onEnd((event) => {
      settled.value = true;
      pinArm.value = 0;
      armed.value = false;
      const startedOpen = startTx.value <= -actionWidth * 0.4;
      const rawMag = -rawTx.value;
      const vel = event.velocityX;
      // Full-swipe pin: только быстрый флинг, отпущенный при сырых ≥75% зоны.
      if (!startedOpen && rawMag >= actionWidth * 0.75 && vel <= -450) {
        tx.value = instant ? 0 : withSpring(0, { damping: springDamping, stiffness: springStiffness, mass: springMass });
        runOnJS(handleFullSwipe)();
        return;
      }
      // Снап — по СЫРОЙ дистанции (пороги прежние: vel ±400, окна 40%/60%).
      let shouldOpen = false;
      if (vel <= -400) shouldOpen = true;
      else if (vel >= 400) shouldOpen = false;
      else if (startedOpen) shouldOpen = rawMag > actionWidth * 0.6;
      else shouldOpen = rawMag > actionWidth * 0.4;
      const target = shouldOpen ? -actionWidth : 0;
      // Скорость пальца подхватывает пружина: снап догоняет жест, а не стартует с нуля.
      const snapVelocity = Math.max(-2500, Math.min(2500, vel));
      tx.value = instant
        ? target
        : withSpring(target, {
            damping: springDamping,
            stiffness: springStiffness,
            mass: springMass,
            velocity: snapVelocity,
            overshootClamping: true,
          });
      runOnJS(notifySettled)(shouldOpen);
    })
    .onFinalize(() => {
      // Отмена/перехват (terminate) без onEnd: возвращаемся к состоянию на старте жеста,
      // ряд не остаётся висеть посередине. После onEnd settled=true — повтор запрещён.
      if (gestureActive.value && !settled.value) {
        const startedOpen = startTx.value <= -actionWidth * 0.4;
        const target = startedOpen ? -actionWidth : 0;
        tx.value = instant
          ? target
          : withSpring(target, {
              damping: springDamping,
              stiffness: springStiffness,
              mass: springMass,
              overshootClamping: true,
            });
        runOnJS(notifySettled)(startedOpen);
      }
      pinArm.value = 0;
      armed.value = false;
      gestureActive.value = false;
      runOnJS(handleSwipeEnd)();
    }),
    // Жест пересоздаётся только при смене ширины зоны/режима движения — не на каждый рендер.
    [
      actionWidth,
      instant,
      springDamping,
      springStiffness,
      springMass,
      tx,
      startTx,
      rawTx,
      startRawTx,
      pastThreshold,
      pinArm,
      armed,
      fullSwipeEligible,
      gestureActive,
      settled,
      tickHaptic,
      armedHaptic,
      handleSwipeStart,
      handleSwipeEnd,
      handleFullSwipe,
      notifySettled,
    ],
  );

  return (
    <GestureDetector gesture={panGesture}>
      <View style={styles.swipeWrap}>
        <View
          style={[
            styles.swipeActions,
            { width: actionWidth, position: 'absolute', right: 0, top: 0, bottom: 0 },
          ]}
        >
          {/* Сквирклы плавают в прозрачной зоне (виден фон списка): двухтоновые —
              мягкий тинт фона + насыщенная иконка/подпись, тач-цель ≥44 (64×52).
              Порядок и состав — из SWIPE_ACTION_ORDER (см. конфиг выше). */}
          {actions.map((key) => {
            if (key === 'pin') {
              return (
                <Reanimated.View key="pin" style={[pinActionStyle, styles.swipeActionSlot]}>
                  <Pressable
                    onPress={() => runAction(onTogglePin)}
                    accessibilityRole="button"
                    accessibilityLabel={pinned ? 'Открепить чат' : 'Закрепить чат'}
                    style={({ pressed }) => [
                      styles.swipeAction,
                      { backgroundColor: theme.accentSoft, borderColor: theme.line, opacity: pressed ? 0.7 : 1 },
                    ]}
                  >
                    <Reanimated.View
                      pointerEvents="none"
                      style={[pinGlowStyle, styles.swipePinGlow, { backgroundColor: theme.accent }]}
                    />
                    <Reanimated.View style={pinIconStyle}>
                      <Ionicons name="pin" size={18} color={theme.accent} style={styles.pinTilt} />
                    </Reanimated.View>
                    <Text
                      numberOfLines={1}
                      style={{ color: theme.accent, fontSize: 10, fontWeight: '600', marginTop: 3 }}
                    >
                      {pinned ? 'Открепить' : 'Закрепить'}
                    </Text>
                  </Pressable>
                </Reanimated.View>
              );
            }
            if (key === 'mute') {
              return (
                <Reanimated.View key="mute" style={[muteActionStyle, styles.swipeActionSlot]}>
                  <Pressable
                    onPress={() => runAction(onToggleMute)}
                    accessibilityRole="button"
                    accessibilityLabel={muted ? 'Включить звук' : 'Без звука'}
                    style={({ pressed }) => [
                      styles.swipeAction,
                      { backgroundColor: theme.surfacePressed, borderColor: theme.line, opacity: pressed ? 0.7 : 1 },
                    ]}
                  >
                    <Ionicons name={muted ? 'volume-high-outline' : 'notifications-off-outline'} size={18} color={theme.textPrimary} />
                    <Text
                      numberOfLines={1}
                      style={{ color: theme.textPrimary, fontSize: 10, fontWeight: '600', marginTop: 3 }}
                    >
                      {muted ? 'Со звуком' : 'Без звука'}
                    </Text>
                  </Pressable>
                </Reanimated.View>
              );
            }
            if (key === 'read') {
              return (
                <Reanimated.View key="read" style={[readActionStyle, styles.swipeActionSlot]}>
                  <Pressable
                    onPress={() => runAction(onMarkRead)}
                    accessibilityRole="button"
                    accessibilityLabel="Отметить чат прочитанным"
                    style={({ pressed }) => [
                      styles.swipeAction,
                      { backgroundColor: theme.successSoft, borderColor: theme.line, opacity: pressed ? 0.7 : 1 },
                    ]}
                  >
                    <Ionicons name="checkmark-done-outline" size={18} color={theme.success} />
                    <Text
                      numberOfLines={1}
                      style={{ color: theme.success, fontSize: 10, fontWeight: '600', marginTop: 3 }}
                    >
                      Прочитать
                    </Text>
                  </Pressable>
                </Reanimated.View>
              );
            }
            if (key === 'archive') {
              return (
                <Reanimated.View key="archive" style={[archiveActionStyle, styles.swipeActionSlot]}>
                  <Pressable
                    onPress={() => runAction(() => onArchive?.())}
                    accessibilityRole="button"
                    accessibilityLabel="Убрать чат в архив"
                    style={({ pressed }) => [
                      styles.swipeAction,
                      { backgroundColor: theme.surfacePressed, borderColor: theme.line, opacity: pressed ? 0.7 : 1 },
                    ]}
                  >
                    <Ionicons name="archive-outline" size={18} color={theme.textPrimary} />
                    <Text
                      numberOfLines={1}
                      style={{ color: theme.textPrimary, fontSize: 10, fontWeight: '600', marginTop: 3 }}
                    >
                      Архив
                    </Text>
                  </Pressable>
                </Reanimated.View>
              );
            }
            return (
              <Reanimated.View key="delete" style={[deleteActionStyle, styles.swipeActionSlot]}>
                <Pressable
                  onPress={() => runAction(onDelete)}
                  accessibilityRole="button"
                  accessibilityLabel={dangerA11y}
                  style={({ pressed }) => [
                    styles.swipeAction,
                    { backgroundColor: theme.dangerSoft, borderColor: theme.line, opacity: pressed ? 0.7 : 1 },
                  ]}
                >
                  <Ionicons name={leave ? 'exit-outline' : 'trash-outline'} size={18} color={theme.danger} />
                  <Text
                    numberOfLines={1}
                    style={{ color: theme.danger, fontSize: 10, fontWeight: '600', marginTop: 3 }}
                  >
                    {dangerLabel}
                  </Text>
                </Pressable>
              </Reanimated.View>
            );
          })}
        </View>
        <Reanimated.View style={rowAnimatedStyle}>
          <ChatRow
            chat={chat}
            title={title}
            myUsername={myUsername}
            unread={unread}
            pinned={pinned}
            muted={muted}
            pinnedBlock={pinnedBlock}
            pinnedMarker={pinnedMarker}
            onOpen={handleRowPress}
            onMenu={onMenu}
            swipeGesture={panGesture}
          />
        </Reanimated.View>
      </View>
    </GestureDetector>
  );
}

/* ------------------------------------------------- блок закреплённых */

/**
 * Заголовок блока закреплённых: маленькая uppercase-подпись вторичным цветом.
 * Блок - не карточка: полупрозрачная полоса (pinnedSurface), продолженная вверх
 * под шапку; строки внутри - обычный ChatRow с подложкой и статичным маркером
 * закрепления. Разделителя с обычным списком нет - только полоса и радиусы.
 */
function PinnedSectionHeader({ theme, count }: { theme: ReturnType<typeof useTheme>; count: number }) {
  const surface = pinnedSurface(theme.dark);
  return (
    <View style={[styles.pinnedHeader, { backgroundColor: surface }]}>
      {/* Продолжение полосы вверх под прозрачную шапку: без него между шапкой
          и блоком оставались полосы фона. Абсолютное и высокое с запасом:
          лишнее уходит за верх экрана, а полоса доходит до y=0 при любой
          высоте шапки (в т.ч. когда она автоскрыта) и в широкой раскладке.
          Высота строки не меняется. */}
      <View pointerEvents="none" style={[styles.pinnedHeaderTop, { backgroundColor: surface }]} />
      <Ionicons name="pin" size={11} color={theme.textSecondary} style={styles.pinTilt} />
      <Text style={[styles.pinnedHeaderLabel, { color: theme.textSecondary }]}>Закреплённые</Text>
      <View style={[styles.pinnedHeaderCount, { backgroundColor: theme.surfacePressed }]}>
        <Text style={{ color: theme.textSecondary, fontSize: 10, fontWeight: '800' }}>{count}</Text>
      </View>
    </View>
  );
}

/** Подвал блока: закрывает подложку нижними радиусами. Без линии-разделителя:
 *  граница с обычным списком читается только по полосе и радиусам. */
function PinnedSectionFooter({ theme }: { theme: ReturnType<typeof useTheme> }) {
  return <View style={[styles.pinnedFooter, { backgroundColor: pinnedSurface(theme.dark) }]} />;
}

/** «Ещё N» / «Свернуть»: разворачивает блок, когда закреплённых больше лимита. */
function PinnedMoreRow({
  theme,
  hidden,
  expanded,
  onPress,
}: {
  theme: ReturnType<typeof useTheme>;
  hidden: number;
  expanded: boolean;
  onPress: () => void;
}) {
  const haptics = useHaptics();
  return (
    <Pressable
      onPress={() => {
        haptics.tap();
        onPress();
      }}
      accessibilityRole="button"
      accessibilityLabel={expanded ? 'Свернуть закреплённые чаты' : `Показать ещё ${hidden} закреплённых чатов`}
      accessibilityState={{ expanded }}
      style={({ pressed }) => [
        styles.pinnedMore,
        { backgroundColor: pressed ? theme.surfacePressed : pinnedSurface(theme.dark) },
      ]}
    >
      <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={13} color={theme.textSecondary} />
      <Text style={{ color: theme.textSecondary, fontSize: 12, fontWeight: '700' }}>
        {expanded ? 'Свернуть' : `Ещё ${hidden}`}
      </Text>
    </Pressable>
  );
}

/* --------------------------------------------------------------- экран */

/** Список чатов: на ПК живёт постоянной левой панелью (см. _layout), на телефоне — экран маршрута. */
export function ChatsList() {
  const theme = useTheme();
  const wide = useIsWide();
  const me = useMe();
  const chats = useChats();
  const archivedQ = useArchivedChats();
  const subs = useMySubscriptions();
  const stats = useStats();
  const qc = useQueryClient();
  const haptics = useHaptics();
  const reduced = useEffectiveReduceMotion();
  const insets = useLayoutInsets();
  // Верхний отступ оболочки: список тянется до края экрана, а первый ряд
  // остаётся на месте за счёт paddingTop контента (см. listPane ниже).
  const shell = useShellMetrics();
  // Нужен и прогреву ключей выше, и черновикам/поиску ниже — держим подписку
  // в одном месте в начале экрана.
  const transportOnline = useStore((s) => s.transportOnline);

  /* Ключи серверных чатов кэшируем заранее: иначе KMesh-отправка офлайн
   * падает с chat_key_missing, и сообщение не уходит через модуль. */
  // Зависимость — СОСТАВ списка, а не объекты: WS-патч последнего сообщения
  // меняет chats.data на каждое событие, и эффект ниже заново обходил все чаты
  // (kv.get на каждый direct-чат, а после 60-секундного TTL кэша ключей ещё и
  // сетевой chatKey на каждый чат). Сами данные читаем через ref.
  const chatIdsSignature = useMemo(
    () => (Array.isArray(chats.data) ? chats.data.map((c) => c.id).join('\n') : ''),
    [chats.data],
  );
  const chatsDataRef = useRef(chats.data);
  chatsDataRef.current = chats.data;
  useEffect(() => {
    // Тёплый старт ключей не нужен первому кадру: откладываем до конца перехода
    // (TabSlide/push), иначе сетевые ответы chatKey/userAccountKey и обход kv
    // конкурируют с монтированием списка и анимацией.
    return runAfterFirstFrame(() => {
      const list = chatsDataRef.current ?? [];
      for (const chat of list) {
        if (chat.encryption === 'e2e') continue;
        void (async () => {
          // Сначала локальный кэш: useChats уже мог запросить эти ключи,
          // повторный сетевой запрос на каждый чат не нужен.
          if (await peekServerChatKey(chat.id).catch(() => null)) return;
          await getServerChatKey(chat.id).catch(() => undefined);
        })();
      }
      // Ключи аккаунтов собеседников: из них выводится ключ пары для KMesh без Hub.
      const me = useStore.getState().session?.username;
      if (me && list.length) void cachePeerAccountKeys(list, me).catch(() => undefined);
    }, 600);
    // transportOnline в зависимостях: после офлайн-старта недокачанные ключи
    // повторяются при появлении сети (reconnect сам по себе меняет только
    // содержимое чатов, а состав списка остаётся прежним).
  }, [chatIdsSignature, transportOnline]);

  const [searchHeight, setSearchHeight] = useState(44);
  const chatsListRef = useRef<FlashList<ChatListRow> | null>(null);
  // Ре-тап по активной вкладке «Чаты» в навбаре: как в Telegram, список
  // возвращается к началу. Список сейчас не inverted, но режим учтён:
  // у inverted-списка «верх» — это конец контента.
  useEffect(
    () =>
      onChatsScrollToTop(() => {
        const list = chatsListRef.current;
        chatsListScrollMemory.offset = 0;
        if (!list) return;
        try {
          if (CHATS_LIST_INVERTED) list.scrollToEnd({ animated: !reduced });
          else list.scrollToOffset({ offset: 0, animated: !reduced });
        } catch {
          /* список ещё не смонтирован (скелетон) — прокручивать нечего */
        }
      }),
    [reduced],
  );
  const chatsScrollRestoredRef = useRef(false);
  // Web-only восстановление позиции списка после перемонтирования под диалогом:
  // scrollToOffset повторяем, пока FlashList не смонтируется (скелетон во время
  // загрузки данных) и контент не вырастет до сохранённого offset (страница
  // списка инициализируется из памяти — высота есть сразу после монтирования).
  useEffect(() => {
    if (chatsScrollRestoredRef.current || Platform.OS !== 'web') return undefined;
    chatsScrollRestoredRef.current = true;
    const target = chatsListScrollMemory.offset;
    if (target <= 0) return undefined;
    let cancelled = false;
    let frames = 0;
    let applied = 0;
    const attempt = () => {
      if (cancelled) return;
      frames += 1;
      if (chatsListRef.current && applied < 3) {
        try {
          chatsListRef.current.scrollToOffset({ offset: target, animated: false });
          applied += 1;
        } catch {
          /* список ещё не готов — повторим в следующем кадре */
        }
      }
      if (applied < 3 && frames < 90) requestAnimationFrame(attempt);
    };
    requestAnimationFrame(attempt);
    return () => {
      cancelled = true;
    };
  }, []);

  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [headerBottom, setHeaderBottom] = useState(56);
  /** Высота прозрачного верхнего стека (шапка + капсула + чипсы + тулбар):
   *  список уходит под него, а paddingTop держит первый ряд ниже. */
  const [topChromeH, setTopChromeH] = useState(0);
  /** Слот аудиокапсулы под шапкой: высота от капсулы (onHeightChange); видна — boolean-примитив без тиков позиции. */
  const [audioSlotH, setAudioSlotH] = useState(0);
  const audioVisible = useVoiceCapsuleVisible();
  useEffect(() => {
    setChatSearchActive(Boolean(search.trim()));
    return () => setChatSearchActive(false);
  }, [search]);
  const searchExpanded = searchFocused || Boolean(search.trim());
  // Мобильная стеклянная шапка (<900px): «открыть поиск» — явное состояние
  // (тап по пилюле/лупе), закрывается только явно: кнопка «назад» шапки,
  // Esc (web) или уход в результат. Фокус/клавиатура на него НЕ влияют:
  // dismiss клавиатуры (свайп/Back) или blur после него поиск не сворачивают.
  // Раньше auto-clear «!focused && пустой запрос» закрывал поиск при любом
  // dismiss клавиатуры — эффект убран; широкая раскладка им не пользовалась.
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  // Страховка на время открытого поиска: непустой запрос держит шапку
  // раскрытой, даже если mobileSearchOpen по какой-то причине сброшен.
  const mobileSearchActive = mobileSearchOpen || Boolean(search.trim());
  const searchProgress = useSharedValue(0);
  useEffect(() => {
    searchProgress.value = withTiming(searchExpanded ? 1 : 0, { duration: 200 });
  }, [searchExpanded, searchProgress]);
  const headerTitleStyle = useAnimatedStyle(() => ({
    opacity: 1 - searchProgress.value,
    transform: [{ scale: 1 - searchProgress.value * 0.15 }],
    width: interpolate(searchProgress.value, [0, 1], [88, 0]),
    marginRight: interpolate(searchProgress.value, [0, 1], [8, 0]),
  }));
  // Ширина обёртки «+» = ширине самой кнопки (48): её собственный отступ слева
  // (10 в HeaderCreateMenu) выходит за границу и срезается overflow: hidden.
  // Так зазор между поиском и «+» равен gap строки (8) — как и слева от поиска.
  // Без marginLeft: любой margin обёртки сдвигал бы «+» и ломал симметрию.
  const headerCreateStyle = useAnimatedStyle(() => ({
    opacity: 1 - searchProgress.value,
    transform: [{ scale: 1 - searchProgress.value * 0.15 }],
    width: interpolate(searchProgress.value, [0, 1], [48, 0]),
  }));
  const [filter, setFilter] = useState<SearchFilter>('all');
  // Фильтры сообщений (от/тип/дата/чат) живут рядом с категорией поиска.
  const [messageFilters, setMessageFilters] = useState<MessageFilterState>(EMPTY_MESSAGE_FILTERS);
  // Папки чатов: конфигурация в store (локальное зеркало + синхронизация /me),
  // активная пилюля — локальное состояние экрана.
  const chatFolders = useStore((s) => s.chatFolders);
  const setChatFolders = useStore((s) => s.setChatFolders);
  const [activeFolderId, setActiveFolderId] = useState<string>(ALL_FOLDER_ID);
  const [foldersSheet, setFoldersSheet] = useState<{
    open: boolean;
    initialFolderId: string | null;
    anchor: OverlayFrame | null;
    /** Код папки из deep link: лист откроется сразу на импорте. */
    importCode: string | null;
  }>({
    open: false,
    initialFolderId: null,
    anchor: null,
    importCode: null,
  });
  const openFoldersSheet = useCallback(
    (folderId: string | null = null, anchor: OverlayFrame | null = null, importCode: string | null = null) => {
      setFoldersSheet({ open: true, initialFolderId: folderId, anchor, importCode });
    },
    [],
  );
  // klinto://chats?folder=<код> открывает импорт папки: ссылку из шаринга
  // можно вставить вручную или открыть как deep link.
  const folderLinkParam = useLocalSearchParams<{ folder?: string | string[] }>().folder;
  const handledFolderLinkRef = useRef<string | null>(null);
  useEffect(() => {
    const code = Array.isArray(folderLinkParam) ? folderLinkParam[0] : folderLinkParam;
    if (!code || handledFolderLinkRef.current === code) return;
    handledFolderLinkRef.current = code;
    openFoldersSheet(null, null, code);
  }, [folderLinkParam, openFoldersSheet]);
  // Строка пилюль папок: якорь для редактора при удержании пилюли (сам узел занят
  // ref'ом тура, поэтому меряем вложенную обёртку).
  const chipsAnchorRef = useRef<View>(null);
  const openFoldersFromChips = useCallback((id: string) => {
    const node = chipsAnchorRef.current;
    if (!node) {
      openFoldersSheet(id);
      return;
    }
    // measureInWindow может не вызвать колбэк (вью вне окна/в скрываемом
    // Modal) — тогда через короткую паузу открываем без якоря, а не молчим.
    let opened = false;
    const go = (anchor: OverlayFrame | null) => {
      if (opened) return;
      opened = true;
      openFoldersSheet(id, anchor);
    };
    try {
      node.measureInWindow((x, y, width, height) => go({ x, y, width, height }));
    } catch {
      go(null);
    }
    setTimeout(() => go(null), 250);
  }, [openFoldersSheet]);
  // Активная папка скрылась/удалилась или мастер выключен — возвращаемся к «Все».
  useEffect(() => {
    if (activeFolderId === ALL_FOLDER_ID) return;
    const stillVisible = chatFolders.enabled && visibleFolders(chatFolders).some((f) => f.id === activeFolderId);
    if (!stillVisible) setActiveFolderId(ALL_FOLDER_ID);
  }, [chatFolders, activeFolderId]);
  const showListFilterRow = chatFolders.enabled && visibleFolders(chatFolders).length > 1;
  const [meshHits, setMeshHits] = useState<Array<{ entityId: number; type: number; name: string }>>([]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [history, setHistory] = useState<SearchHistoryEntry[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  /** Защита от повторного запуска: состояние обновляется асинхронно, жест - нет. */
  const refreshingRef = useRef(false);
  /** Идёт поиск или обновление через kMesh (ответ Hub приходит через шлюз за несколько секунд). */
  const [meshRefreshing, setMeshRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [busyUser, setBusyUser] = useState('');
  const [pinned, setPinned] = useState<Record<string, boolean>>(loadPinnedSync);
  /** Блок закреплённых развёрнут: показывается, когда их больше PINNED_VISIBLE_LIMIT. */
  const [pinnedExpanded, setPinnedExpanded] = useState(false);
  const [chatPage, setChatPage] = useState(chatsListScrollMemory.page);
  useEffect(() => {
    chatsListScrollMemory.page = chatPage;
  }, [chatPage]);
  const [openRowId, setOpenRowId] = useState<string | null>(null);
  const swipingRef = useRef(false);
  const swipeCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelSwipeClose = useCallback(() => {
    if (swipeCloseTimer.current) {
      clearTimeout(swipeCloseTimer.current);
      swipeCloseTimer.current = null;
    }
  }, []);
  const scheduleSwipeClose = useCallback(() => {
    if (!openRowId) return;
    cancelSwipeClose();
    swipeCloseTimer.current = setTimeout(() => setOpenRowId(null), 300);
  }, [openRowId, cancelSwipeClose]);
  useEffect(() => () => cancelSwipeClose(), [cancelSwipeClose]);
  const onSwipeStartRow = useCallback(() => {
    swipingRef.current = true;
    cancelSwipeClose();
  }, [cancelSwipeClose]);
  const onSwipeEndRow = useCallback(() => {
    swipingRef.current = false;
  }, []);
  const [readingAll, setReadingAll] = useState(false);
  const [menuChat, setMenuChat] = useState<Chat | null>(null);
  // Якорь меню чата: рамка удержанной строки (долгое нажатие/правый клик).
  const [menuAnchor, setMenuAnchor] = useState<OverlayFrame | null>(null);
  const openChatMenu = useCallback((chat: Chat, anchor?: OverlayFrame | null) => {
    setMenuAnchor(anchor ?? null);
    setMenuChat(chat);
  }, []);
  const closeChatMenu = useCallback(() => {
    setMenuChat(null);
    setMenuAnchor(null);
  }, []);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState<{ ids: string[]; title: string; message: string; mode: 'delete' | 'leave' | 'mixed' } | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Умное автоскрытие верхнего стека: вниз ≥300px — спрятать, вверх ≥400px /
  // 5с покоя / верх списка — показать. Поиск и мультивыбор держат шапку открытой.
  const autoHideHeader = useAutoHideHeader({
    headerHeight: topChromeH,
    enabled: !selecting && !searchExpanded && !mobileSearchOpen,
  });

  const mutedChats = useStore((s) => s.mutedChats);
  const toggleMuted = useStore((s) => s.toggleMuted);
  // Поле появится в store от параллельного агента — читаем безопасно.
  const storeHistory = useStore((s) => (s as unknown as { searchHistory?: SearchHistoryEntry[] }).searchHistory);
  const myUsername = useStore((s) => s.me?.username) ?? api.getSession()?.username ?? '';
  /** Открытый сейчас чат: на широком экране список и диалог видны одновременно. */
  const activeChat = useStore((s) => s.activeChat);
  const connectionPhase = useConnectionPhase();
  const mutedSet = useMemo(() => new Set(mutedChats), [mutedChats]);

  const searchRef = useRef<TextInput | null>(null);
  const searchHostRef = useRef<View | null>(null);
  const searchRectRef = useRef({ x: 0, y: 0, w: 999, h: 220 });
  const openRowRef = useRef<(row: SearchRow) => void>(() => undefined);
  const historyRef = useRef<SearchHistoryEntry[]>([]);
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /* Мобильный поиск: зеркала состояния для таймеров вне рендера и ретраи
   * фокуса. Программный focus() сразу после тапа по пилюле на iOS/Android
   * ненадёжен: слой ввода только кроссфейдится (240мс, pointerEvents
   * переключается коммитом), первый rAF может опередить коммит — поле
   * остаётся без клавиатуры. Поэтому фокус повторяем до ~600мс с токеном
   * поколения: закрытие поиска/успешный onFocus инвалидируют попытку. */
  const mobileSearchOpenRef = useRef(false);
  const searchFocusedRef = useRef(false);
  const keyboardVisibleRef = useRef(false);
  const mobileFocusTokenRef = useRef(0);
  const mobileFocusTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const mobileFocusRafRef = useRef<number | null>(null);
  useEffect(() => {
    searchFocusedRef.current = searchFocused;
  }, [searchFocused]);

  const cancelMobileFocusRetries = useCallback(() => {
    mobileFocusTokenRef.current += 1;
    for (const t of mobileFocusTimersRef.current) clearTimeout(t);
    mobileFocusTimersRef.current = [];
    if (mobileFocusRafRef.current !== null) {
      cancelAnimationFrame(mobileFocusRafRef.current);
      mobileFocusRafRef.current = null;
    }
  }, []);

  const scheduleMobileSearchFocus = useCallback(() => {
    for (const t of mobileFocusTimersRef.current) clearTimeout(t);
    mobileFocusTimersRef.current = [];
    if (mobileFocusRafRef.current !== null) cancelAnimationFrame(mobileFocusRafRef.current);
    const token = (mobileFocusTokenRef.current += 1);
    const attempt = () => {
      if (token !== mobileFocusTokenRef.current) return;
      if (!mobileSearchOpenRef.current) return;
      if (searchFocusedRef.current && keyboardVisibleRef.current) return;
      searchRef.current?.focus();
    };
    mobileFocusRafRef.current = requestAnimationFrame(attempt);
    mobileFocusTimersRef.current = [80, 180, 300, 450, 600].map((d) => setTimeout(attempt, d));
  }, []);

  useEffect(() => () => cancelMobileFocusRetries(), [cancelMobileFocusRetries]);

  const handleSearchFocus = useCallback(() => {
    if (blurTimer.current) clearTimeout(blurTimer.current);
    searchFocusedRef.current = true;
    setSearchFocused(true);
    // Фокус получен — ретраи больше не нужны.
    cancelMobileFocusRetries();
  }, [cancelMobileFocusRetries]);

  const handleSearchBlur = useCallback(() => {
    if (blurTimer.current) clearTimeout(blurTimer.current);
    searchFocusedRef.current = false;
    // Таймер лишь чистит внутренний focused-флаг (семантика широкой
    // раскладки). Мобильный поиск от него больше не зависит и не закрывается.
    blurTimer.current = setTimeout(() => setSearchFocused(false), 160);
  }, []);

  // Скрытие клавиатуры (свайп-down / Back) ≠ закрытие поиска: окно и запрос
  // сохраняются. На iOS поле при interactive-dismiss может остаться
  // first-responder при скрытой клавиатуре — тогда повторный тап фокус не
  // вызовет; resign'им, чтобы тап был честным фокусом с клавиатурой.
  useEffect(() => {
    if (wide) return undefined;
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    // iOS: именно DidHide, а не WillHide — interactive dismiss можно отменить
    // (клавиатура возвращается), и resign в этом случае убил бы её зря.
    const hideEvent = 'keyboardDidHide';
    const showSub = Keyboard.addListener(showEvent, () => {
      keyboardVisibleRef.current = true;
    });
    const hideSub = Keyboard.addListener(hideEvent, () => {
      keyboardVisibleRef.current = false;
      if (mobileSearchOpenRef.current && searchFocusedRef.current) searchRef.current?.blur();
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [wide]);

  // Повторный тап по полю при скрытой клавиатуре всегда возвращает клавиатуру
  // и никогда не закрывает поиск. Клавиатура поднята — ничего не трогаем:
  // нативный тап сам ставит каретку (blur+focus сбил бы её в конец).
  const handleMobileFieldPressIn = useCallback(() => {
    if (wide || keyboardVisibleRef.current) return;
    if (searchFocusedRef.current) searchRef.current?.blur();
    scheduleMobileSearchFocus();
  }, [wide, scheduleMobileSearchFocus]);

  const blurSearch = useCallback(() => {
    searchRef.current?.blur();
    Keyboard.dismiss();
    searchFocusedRef.current = false;
    setSearchFocused(false);
  }, []);

  const measureSearch = useCallback(() => {
    searchHostRef.current?.measureInWindow((x, y, w, h) => {
      searchRectRef.current = { x, y, w, h };
    });
  }, []);

  // На native тап вне окна поиска закрывает клавиатуру. Панель истории
  // (пустой запрос, ниже поля) не считается «вне», чтобы выбор не срывался.
  const onScreenTouch = useCallback(
    (event: { nativeEvent?: { pageX?: number; pageY?: number } }) => {
      if (!searchFocused) return;
      const pageX = Number(event?.nativeEvent?.pageX ?? 0);
      const pageY = Number(event?.nativeEvent?.pageY ?? 0);
      if (pageX <= 0 || pageY <= 0) return;
      const { x, y, w, h } = searchRectRef.current;
      const inside = pageX >= x - 4 && pageX <= x + w + 4 && pageY >= y - 4 && pageY <= y + h + 4;
      if (inside) return;
      if (!search.trim() && pageY > y + h) return;
      blurSearch();
    },
    [searchFocused, search, blurSearch],
  );

  // На web надёжнее обычный mousedown: target вне окна поиска.
  useEffect(() => {
    if (Platform.OS !== 'web' || !searchFocused || typeof document === 'undefined') return undefined;
    const onDown = (event: MouseEvent) => {
      const target = event.target as (HTMLElement & { closest?: (s: string) => Element | null }) | null;
      if (target?.closest?.('#sg-chats-search')) return;
      blurSearch();
    };
    document.addEventListener('mousedown', onDown, true);
    return () => document.removeEventListener('mousedown', onDown, true);
  }, [searchFocused, blurSearch]);

  /* ------------------------------------------------------------- загрузка */

  useEffect(() => {
    void (async () => {
      const saved = await dbGet('pinned_chats').catch(() => null);
      if (saved) {
        try {
          // Зеркало syncKv — то же значение, уже в state с первого кадра;
          // db применяем только на установках без зеркала (легаси). Проверка
          // в момент ответа: тоггл во время чтения уже пишет зеркало и не
          // должен откатываться поздним db-ответом.
          if (!hasPinnedSyncMirror()) {
            const parsed: unknown = JSON.parse(saved);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              setPinned(parsed as Record<string, boolean>);
              try {
                syncKv.setJSON(PINNED_SYNC_KEY, parsed);
              } catch {
                /* зеркало не критично */
              }
            }
          }
        } catch {
          /* ignore */
        }
      }
    })().catch(() => undefined);
    setHistory(readLegacyHistory());
    // Native: история лежит в kv (AsyncStorage), читаем асинхронно.
    void kv
      .get(HISTORY_KEY)
      .then((raw) => {
        if (!raw) return;
        try {
          const parsed: unknown = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            const items = parsed.filter(isHistoryEntry).slice(0, HISTORY_LIMIT);
            if (items.length) {
              setHistory(items);
              historyRef.current = items;
            }
          }
        } catch {
          /* ignore */
        }
      })
      .catch(() => undefined);
    return () => {
      if (blurTimer.current) clearTimeout(blurTimer.current);
    };
  }, []);

  useEffect(() => {
    if (me.data) useStore.getState().setMe(me.data);
  }, [me.data?.id]);

  // Серверная история (preferences) приоритетнее локального legacy-кэша.
  useEffect(() => {
    if (Array.isArray(storeHistory) && storeHistory.length) {
      setHistory(storeHistory.slice(0, HISTORY_LIMIT));
    }
  }, [storeHistory]);

  useEffect(() => {
    historyRef.current = history;
  }, [history]);

  // Ctrl/Cmd+K из GlobalHotkeys — фокус на поиск (web).
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const focusSearch = () => {
      try {
        const host = document.getElementById('sg-chats-search');
        const input = host?.querySelector('input') as HTMLInputElement | null;
        input?.focus();
      } catch {
        /* ignore */
      }
    };
    window.addEventListener('sg-focus-search', focusSearch);
    return () => window.removeEventListener('sg-focus-search', focusSearch);
  }, []);

  // Debounce поиска: 280 мс, минимум 2 символа.
  useEffect(() => {
    const q = search.trim();
    if (!q) {
      setDebounced('');
      return;
    }
    const t = setTimeout(() => setDebounced(q), 280);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    setSelectedKey(null);
  }, [debounced, filter]);

  /* --------------------------------------------------------------- данные */

  const activeChats = useMemo(
    () => (Array.isArray(chats.data) ? chats.data : []).filter((c) => !c.archived),
    [chats.data],
  );

  /** Единый список: активные чаты + подписки-каналы, которых нет в listChats. */
  const allChats = useMemo(() => {
    const map = new Map<string, Chat>();
    activeChats.forEach((c) => map.set(c.id, c));
    (asArray<Chat>(subs.data)).forEach((c) => {
      if (!c.archived && !map.has(c.id)) map.set(c.id, c);
    });
    // Пустой direct-чат, созданный собеседником, не показываем: он появится,
    // как только тот напишет первое сообщение.
    return [...map.values()].filter((c) => {
      if (c.type !== 'direct') return true;
      if (c.lastMessage || (c.lastSeq ?? 0) > 0) return true;
      if (!c.ownerUsername) return true;
      return c.ownerUsername === myUsername;
    });
  }, [activeChats, subs.data, myUsername]);

  // Стабильный «состав» списка для фоновых эффектов: WS-патч последнего
  // сообщения/непрочитанных меняет массив на каждое событие, и эффекты ниже
  // (прогрев лент, черновики, kMesh-подписки) перезапускались без нужды.
  // Данные читаются через ref, зависимости — только состав списка.
  const allChatsRef = useRef(allChats);
  allChatsRef.current = allChats;
  const allChatsSignature = useMemo(() => allChats.map((c) => c.id).join('\n'), [allChats]);

  /* ------------- фоновый прогрев: 8 прочитанных + 8 непрочитанных -------- */
  const preloadedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        // Список читаем в момент срабатывания: за 5с ожидания могли прийти
        // новые сообщения, а эффект по составу списка больше не перевзводится.
        const targets = allChatsRef.current
          .filter((chat) => chat.lastMessage && !preloadedRef.current.has(chat.id))
          .slice(0, Math.min(8, Math.max(4, chatPage)));
        for (const chat of targets) {
          if (cancelled) return;
          // Открытый диалог важнее фонового прогрева: его первая страница
          // сейчас расшифровывается и пишется в БД — не конкурируем за
          // JS-поток. Эффект перевзведётся при следующем изменении списка.
          if (useStore.getState().activeChat) return;
          preloadedRef.current.add(chat.id);
          try {
            // 24 последних сообщений достаточно, чтобы получить 8 read + 8 unread.
            const list = await loadChatMessages(chat, myUsername, 24);
            if (cancelled) return;
            const lastRead = Number(chat.lastReadSeq ?? 0);
            const read = list.filter((m) => Number(m.seq) > 0 && Number(m.seq) <= lastRead).slice(-8);
            const unread = list.filter((m) => Number(m.seq) > lastRead).slice(-8);
            const keep = [...read, ...unread];
            if (keep.length) {
              saveMessages(chat.id, keep);
              const last = keep[keep.length - 1];
              if (last) {
                useStore.getState().setChatPreview(chat.id, {
                  id: last.id,
                  text: previewTextOf(last),
                  kind: last.kind,
                  mine: Boolean(last.mine),
                  at: last.createdAt,
                });
              }
            }
          } catch {
            /* прогрев не критичен: кэш останется прежним */
          }
          if (!cancelled) await new Promise((resolve) => setTimeout(resolve, 300));
        }
      })();
    }, 5000);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // Состав списка, а не объекты: иначе таймер 5с перевзводился на каждое
    // WS-событие и прогрев не выполнялся вовсе. Список читаем из ref.
  }, [allChatsSignature, myUsername, chatPage]);

  /* Черновики: залить накопленные pending с этого устройства и подтянуть
   * зашифрованные черновики с других устройств (превью «Черновик: …» в строках;
   * расшифровка — в draft layer chatState, Hub видит только шифротекст). */
  useEffect(() => {
    const all = allChatsRef.current;
    if (!all.length) return;
    const list = all.map((c) => ({ id: c.id, encryption: c.encryption }));
    void flushAllPendingDrafts(list).catch(() => undefined);
    void refreshMyDrafts(list).catch(() => undefined);
    // Состав списка: обновление последнего сообщения не повод заново обходить
    // syncKv и перезапрашивать черновики (throttle в chatState всё равно 15с).
  }, [allChatsSignature, transportOnline]);

  const activeIds = useMemo(() => new Set(allChats.map((c) => c.id)), [allChats]);

  const archivedChats = useMemo(() => {
    const list = asArray<Chat>(archivedQ.data).filter((c) => !activeIds.has(c.id));
    return [...list].sort((a, b) => activityOf(b) - activityOf(a));
  }, [archivedQ.data, activeIds]);

  const searchableChats = useMemo(() => {
    const map = new Map<string, Chat>();
    [...activeChats, ...archivedChats].forEach((c) => map.set(c.id, c));
    return [...map.values()];
  }, [activeChats, archivedChats]);

  /** Все известные чаты (включая архив) — для массовых действий. */
  const everyChat = useMemo(() => {
    const map = new Map<string, Chat>();
    [...allChats, ...archivedChats].forEach((c) => map.set(c.id, c));
    return [...map.values()];
  }, [allChats, archivedChats]);

  const isPinned = useCallback((id: string) => Boolean(pinned[id]), [pinned]);

  /* --------------------------------------------------------------- поиск */

  const activeQuery = debounced.length >= 2 ? debounced : '';
  // Пользователь может искать «@username» — сервер ждёт имя без собаки.
  const needle = activeQuery.replace(/^@+/, '');
  const usersQ = useSearchUsers(needle);
  const groupsSafe = useSearchGroupsSafe(needle);
  // Глобальный поиск каналов на Hub (pg_trgm по названию/описанию): та же
  // вкладка «Каналы», но с фрагментом совпадения в описании.
  const channelsQ = useChannelSearch(needle);
  // Без интернета те же запросы поиска идут туннелем через kMesh (несколько секунд) — показываем это.
  const meshSearching = !transportOnline && Boolean(activeQuery) && (usersQ.isFetching || channelsQ.isFetching);
  const messageFiltersQuery = useMemo(
    () => messageFiltersToQuery(messageFilters, activeChat?.id),
    [messageFilters, activeChat?.id],
  );
  // Поиск по сообщениям включается вкладкой «Сообщения» или активными
  // фильтрами (тогда результаты видны и в «Все»).
  const messageSearchEnabled =
    filter === 'messages' || (filter === 'all' && messageFiltersCount(messageFilters) > 0);
  const messageSearch = useMessageSearch(
    searchableChats,
    needle,
    myUsername,
    messageSearchEnabled,
    messageFiltersQuery,
  );

  const localIds = useMemo(() => new Set(searchableChats.map((c) => c.id)), [searchableChats]);

  const localChatHits = useMemo(() => {
    if (!activeQuery || !needle) return [];
    const q = needle.toLowerCase();
    return [...searchableChats]
      .filter((c) => {
        if (titleOf(c, myUsername).toLowerCase().includes(q)) return true;
        if (c.type !== 'direct' && c.title.toLowerCase().includes(q)) return true;
        return c.members.some(
          (m) => m.username.toLowerCase().includes(q) || m.displayName.toLowerCase().includes(q),
        );
      })
      .sort((a, b) => activityOf(b) - activityOf(a));
  }, [activeQuery, needle, searchableChats, myUsername]);

  const users = useMemo(
    () => asArray<SearchUser>(usersQ.data).filter((u) => u.username !== myUsername),
    [usersQ.data, myUsername],
  );

  // Пользователи, видимые напрямую через mesh (presence), — работают без сервера.
  const meshPeers = useStore((s) => s.meshPeers);
  const meshUsers = useMemo<SearchUser[]>(() => {
    if (!activeQuery || !needle) return [];
    const q = needle.toLowerCase();
    const known = new Set(users.map((u) => u.username.toLowerCase()));
    return Object.values(meshPeers)
      .filter((peer) => peer.username && !known.has(peer.username.toLowerCase()))
      .filter((peer) => peer.username.toLowerCase().includes(q))
      .map((peer) => ({
        id: peer.userId,
        username: peer.username,
        displayName: peer.username,
        avatar: null,
        moduleOnline: true,
      }));
  }, [activeQuery, needle, meshPeers, users]);
  const people = useMemo(() => [...users, ...meshUsers], [users, meshUsers]);

  const groupHits = useMemo(() => {
    if (!activeQuery || !needle) return [];
    return groupsSafe.groups.filter((g) => g.type === 'group' && !localIds.has(g.id));
  }, [activeQuery, needle, groupsSafe.groups, localIds]);

  const channelHits = useMemo<GroupSearchItem[]>(() => {
    if (!activeQuery || !needle) return [];
    const q = needle.toLowerCase();
    const map = new Map<string, GroupSearchItem>();
    // Серверный поиск групп может вернуть и каналы.
    groupsSafe.groups
      .filter((g) => g.type === 'channel' && g.title.toLowerCase().includes(q) && !localIds.has(g.id))
      .forEach((g) => map.set(g.id, g));
    (asArray<ChannelSearchHit>(channelsQ.data))
      .filter(
        (c) =>
          (c.title.toLowerCase().includes(q) || (c.snippet ?? c.description ?? '').toLowerCase().includes(q)) &&
          !localIds.has(c.id) &&
          !map.has(c.id),
      )
      .forEach((c) =>
        map.set(c.id, {
          id: c.id,
          title: c.title,
          type: 'channel',
          visibility: normalizeVisibility(c.visibility),
          description: c.snippet ?? c.description ?? '',
          membersCount: c.subscribers ?? 0,
          joined: Boolean(c.subscribed),
        }),
      );
    return [...map.values()];
  }, [activeQuery, needle, groupsSafe.groups, channelsQ.data, localIds]);

  const messageHits = messageSearch.hits;

  const counts = useMemo(
    () => ({
      people: people.length,
      chats: localChatHits.length,
      groups: groupHits.length,
      channels: channelHits.length,
      messages: messageHits.length,
    }),
    [people.length, localChatHits.length, groupHits.length, channelHits.length, messageHits.length],
  );

  const total = counts.people + counts.chats + counts.groups + counts.channels + counts.messages;

  // Ошибки поисковых запросов показываем рядом со строкой поиска.
  const queryError = usersQ.error
    ? humanError(usersQ.error)
    : channelsQ.error
      ? humanError(channelsQ.error)
      : chats.error
        ? humanError(chats.error)
        : '';

  const pendingDebounce = search.trim().length >= 2 && debounced !== search.trim();
  const searching =
    pendingDebounce ||
    Boolean(activeQuery && (usersQ.isLoading || usersQ.isFetching || groupsSafe.loading || channelsQ.isLoading || channelsQ.isFetching)) ||
    messageSearch.loading;

  /** Секции результатов с учётом активного фильтра. */
  const searchRows = useMemo<SearchRow[]>(() => {
    const rows: SearchRow[] = [];
    const allow = (f: SearchFilter) => filter === 'all' || filter === f;

    if (allow('chats') && localChatHits.length) {
      rows.push({ kind: 'section', title: 'Мои чаты', count: localChatHits.length });
      localChatHits.forEach((chat) => rows.push({ kind: 'chat', chat }));
    }
    if (allow('people') && people.length) {
      rows.push({ kind: 'section', title: 'Люди', count: people.length });
      people.forEach((user) => {
        const mutual = searchableChats.filter(
          (c) => c.type !== 'direct' && c.members.some((m) => m.username === user.username),
        ).length;
        rows.push({ kind: 'user', user, mutual });
      });
    }
    if (allow('groups') && groupHits.length) {
      rows.push({ kind: 'section', title: 'Группы', count: groupHits.length });
      groupHits.forEach((group) => rows.push({ kind: 'group', group }));
    }
    if (allow('channels') && channelHits.length) {
      rows.push({ kind: 'section', title: 'Каналы', count: channelHits.length });
      channelHits.forEach((group) => rows.push({ kind: 'group', group }));
    }
    if (allow('people') && meshHits.some((hit) => hit.type === 1)) {
      const meshPeople = meshHits
        .filter((hit) => hit.type === 1)
        .map((hit) => ({
          id: `mesh-u-${hit.entityId}`,
          username: hit.name.toLowerCase().replace(/[^a-z0-9_]+/g, '_'),
          displayName: hit.name,
        }))
        .filter((user) => !people.some((p) => p.displayName === user.displayName));
      if (meshPeople.length) {
        rows.push({ kind: 'section', title: 'Из модуля', count: meshPeople.length });
        meshPeople.forEach((user) => rows.push({ kind: 'user', user, mutual: 0 }));
      }
    }
    if (
      (allow('groups') || allow('channels')) &&
      meshHits.some((hit) => hit.type === 2 || hit.type === 3)
    ) {
      const meshGroups = meshHits
        .filter((hit) => (allow('groups') && hit.type === 2) || (allow('channels') && hit.type === 3))
        .map((hit) => ({
          id: `mesh-g-${hit.entityId}`,
          title: hit.name,
          type: (hit.type === 3 ? 'channel' : 'group') as 'group' | 'channel',
          visibility: 'public' as const,
          description: '',
          membersCount: 0,
          joined: false,
        }))
        .filter(
          (group) =>
            !groupHits.some((g) => g.title === group.title) &&
            !channelHits.some((g) => g.title === group.title),
        );
      if (meshGroups.length) {
        rows.push({ kind: 'section', title: 'Из модуля', count: meshGroups.length });
        meshGroups.forEach((group) => rows.push({ kind: 'group', group }));
      }
    }
    if (allow('messages') && messageHits.length) {
      rows.push({ kind: 'section', title: 'Сообщения', count: messageHits.length });
      // Группировка по чату: заголовок чата один раз, под ним его сообщения
      // (порядок чатов = свежесть самого нового совпадения).
      const groups = new Map<string, MessageSearchHit[]>();
      for (const hit of messageHits) {
        const list = groups.get(hit.chatId);
        if (list) list.push(hit);
        else groups.set(hit.chatId, [hit]);
      }
      for (const [chatId, list] of groups) {
        rows.push({
          kind: 'section',
          id: `msg:${chatId}`,
          title: list[0]?.chatTitle || 'Чат',
          count: list.length,
          sub: true,
        });
        list.forEach((hit) => rows.push({ kind: 'message', hit }));
      }
    }
    return rows;
  }, [filter, localChatHits, people, groupHits, channelHits, messageHits, searchableChats, meshHits]);

  const selectableRows = useMemo(() => searchRows.filter((r) => r.kind !== 'section'), [searchRows]);

  /* --------------------------------------------------------- действия чата */

  const persistPinned = (next: Record<string, boolean>) => {
    void dbSet('pinned_chats', JSON.stringify(next)).catch(() => undefined);
    try {
      syncKv.setJSON(PINNED_SYNC_KEY, next);
    } catch {
      /* зеркало не критично: db остаётся источником */
    }
  };

  const togglePin = useCallback((id: string) => {
    // «Избранное» по умолчанию нигде не закреплено, но вручную закрепляется
    // как обычный чат (запреты на удаление/архив ниже его не касаются).
    haptics.tap();
    // Закрепление переносит чат в другую секцию — закрываем открытый свайп-ряд,
    // иначе кнопки pin/mute/delete остаются висеть на новом месте.
    setOpenRowId(null);
    setPinned((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      persistPinned(next);
      return next;
    });
  }, [haptics]);

  const openChat = useCallback((c: Chat) => {
    // Тёплый старт ДО навигации: метаданные, ключ и первая страница ленты уже
    // в полёте, когда маршрут диалога монтируется (react-query дедуплицирует
    // запросы по ключу) — диалог открывается с готовыми данными, а не ждёт сеть
    // после первого рендера.
    void prefetchChat(qc, c).catch(() => undefined);
    if (!transportOnline) {
      void requestKmeshHistory(crc16(new TextEncoder().encode(c.id)), 8);
    }
    router.push(chatHref(c, myUsername) as never);
  }, [transportOnline, qc, myUsername]);

  /** Сохранить историю и продублировать в store (серверная синхронизация). */
  const persistHistory = useCallback((next: SearchHistoryEntry[]) => {
    const limited = next.slice(0, HISTORY_LIMIT);
    historyRef.current = limited;
    setHistory(limited);
    writeHistory(limited);
    syncHistoryToStore(limited);
  }, []);

  /** Дедуп по type+id, новые сверху, не больше 8 записей. */
  const rememberEntry = useCallback(
    (entry: SearchHistoryEntry) => {
      const prev = historyRef.current;
      const next = [entry, ...prev.filter((x) => !(x.type === entry.type && x.id === entry.id))];
      persistHistory(next);
    },
    [persistHistory],
  );

  const rememberQuery = useCallback(
    (raw: string) => {
      const q = raw.trim();
      if (q.length < 2) return;
      rememberEntry({
        type: 'chat',
        id: `query:${q.toLowerCase()}`,
        title: q,
        subtitle: 'Поисковый запрос',
        at: new Date().toISOString(),
      });
    },
    [rememberEntry],
  );

  const openDirect = useCallback(
    async (user: { id: string; username: string; displayName: string; avatar?: api.AvatarInfo | null }) => {
      setError('');
      rememberEntry({
        type: 'user',
        id: user.id,
        title: user.displayName || user.username,
        subtitle: `@${user.username}`,
        username: user.username,
        avatar: user.avatar ?? null,
        at: new Date().toISOString(),
      });
      try {
        const existing = everyChat.find(
          (c) => c.type === 'direct' && c.encryption !== 'e2e' && c.members.some((m) => m.username === user.username),
        );
        if (existing) {
          openChat(existing);
          return;
        }
        setBusyUser(user.id);
        const created = await api.api.createChat({ type: 'direct', username: user.username });
        await qc.invalidateQueries({ queryKey: ['chats'] });
        openChat(created);
      } catch (e) {
        setError(humanError(e));
      } finally {
        setBusyUser('');
      }
    },
    [everyChat, openChat, qc, rememberEntry],
  );

  const openGroup = useCallback(
    (g: GroupSearchItem) => {
      rememberEntry({
        type: g.type === 'channel' ? 'channel' : 'group',
        id: g.id,
        title: g.title,
        subtitle: `${g.type === 'channel' ? 'Канал' : 'Группа'} · ${g.membersCount} участников`,
        at: new Date().toISOString(),
      });
      const joined = g.joined || activeIds.has(g.id);
      if (joined) {
        router.push(`/chat/${g.id}` as never);
        return;
      }
      router.push(infoUrlOf(g) as never);
    },
    [activeIds, rememberEntry],
  );

  const removeChats = useCallback(
    async (ids: string[], scope: 'all' | 'me' = 'all') => {
      setError('');
      try {
        const byId = new Map(everyChat.map((c) => [c.id, c]));
        await Promise.all(
          ids.map((id) => {
            const chat = byId.get(id);
            if (scope === 'me') return api.api.deleteChat(id, 'me');
            const leave = chat && (chat.type === 'group' || chat.type === 'channel') && chat.myRole !== 'owner';
            return leave ? api.api.leaveChat(id) : api.api.deleteChat(id, 'all');
          }),
        );
        setPinned((prev) => {
          if (!ids.some((id) => id in prev)) return prev;
          const next = { ...prev };
          ids.forEach((id) => delete next[id]);
          persistPinned(next);
          return next;
        });
        setOpenRowId((cur) => (cur && ids.includes(cur) ? null : cur));
        await qc.invalidateQueries({ queryKey: ['chats'] });
      } catch (e) {
        setError(humanError(e));
      }
    },
    [everyChat, qc],
  );

  const requestDelete = useCallback((allChats: Chat[], fallbackTitle: string) => {
    // «Поддержка» и «Избранное» не удаляются и не покидаются.
    const chats = allChats.filter((c) => c.type !== 'support' && c.type !== 'saved');
    const ids = chats.map((c) => c.id);
    if (!ids.length) return;
    const mode: 'delete' | 'leave' | 'mixed' = chats.every(
      (c) => (c.type === 'group' || c.type === 'channel') && c.myRole !== 'owner',
    )
      ? 'leave'
      : chats.every((c) => c.type === 'direct' || c.myRole === 'owner')
        ? 'delete'
        : 'mixed';
    const title = chats.length === 1 ? titleOf(chats[0], myUsername) : fallbackTitle;
    const message =
      chats.length > 1
        ? mode === 'leave'
          ? `Выйти из ${chats.length} чатов? Вы перестанете получать сообщения.`
          : `Удалить ${chats.length} чатов? Несколько чатов могут быть покинуты.`
        : mode === 'leave'
          ? `Выйти из чата «${title}»? Вы перестанете получать сообщения.`
          : `Удалить чат «${title}»?
«Удалить у всех» — чат и сообщения удалятся на серверах (хранятся ещё 7 дней на случай обращения в поддержку).
«Удалить только у себя» — чат и сообщения исчезнут только у вас, на сервере они сохранятся.`;
    setConfirm({ ids, title, message, mode });
  }, [myUsername]);

  const markRead = useCallback(
    async (chat: Chat) => {
      setError('');
      try {
        await api.api.markRead(chat.id, chat.lastSeq);
        await qc.invalidateQueries({ queryKey: ['chats'] });
      } catch (e) {
        setError(humanError(e));
      }
    },
    [qc],
  );

  const setArchived = useCallback(
    async (chat: Chat, archived: boolean) => {
      if (chat.type === 'saved') return; // «Избранное» не архивируется: постоянный чат не должен прятаться в архив.
      setError('');
      try {
        await api.api.setChatArchived(chat.id, archived);
        await qc.invalidateQueries({ queryKey: ['chats'] });
        await qc.invalidateQueries({ queryKey: ['chats', 'archived'] });
      } catch (e) {
        setError(humanError(e));
      }
    },
    [qc],
  );

  const leaveSelection = useCallback(() => {
    setSelecting(false);
    setSelected(new Set());
  }, []);

  const startSelect = useCallback((chat: Chat) => {
    setSelecting(true);
    setSelected(new Set([chat.id]));
    setMenuChat(null);
    setMenuAnchor(null);
    setOpenRowId(null);
  }, []);

  const toggleSelect = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const unreadChats = useMemo(() => activeChats.filter((c) => (c.unread ?? 0) > 0), [activeChats]);

  const readAll = useCallback(async () => {
    if (!unreadChats.length || readingAll) return;
    haptics.tap();
    setReadingAll(true);
    setError('');
    try {
      await Promise.all(unreadChats.map((c) => api.api.markRead(c.id, c.lastSeq)));
      await qc.invalidateQueries({ queryKey: ['chats'] });
    } catch (e) {
      setError(humanError(e));
    } finally {
      setReadingAll(false);
    }
  }, [unreadChats, readingAll, haptics, qc]);

  const readAllRef = useRef(readAll);
  readAllRef.current = readAll;
  useEffect(() => onReadAllRequest(() => void readAllRef.current()), []);

  /* ------------------------------------------------------ открытие результата */

  const openSearchRow = useCallback(
    (row: SearchRow) => {
      if (row.kind === 'section') return;
      if (row.kind === 'chat') {
        const peer = peerOf(row.chat, myUsername);
        rememberEntry({
          type: 'chat',
          id: row.chat.id,
          title: titleOf(row.chat, myUsername),
          subtitle: row.chat.type === 'saved' ? 'Избранное' : row.chat.type === 'direct' ? 'Чат' : 'Группа',
          avatar: peer?.avatar ?? null,
          at: new Date().toISOString(),
        });
        openChat(row.chat);
        return;
      }
      if (row.kind === 'user') {
        void openDirect(row.user);
        return;
      }
      if (row.kind === 'group') {
        openGroup(row.group);
        return;
      }
      rememberEntry({
        type: 'message',
        // Составной id: чат + сообщение, чтобы открыть то же место переписки.
        id: `${row.hit.chatId}::${row.hit.message.id}`,
        title: row.hit.chatTitle,
        subtitle: `Сообщение · @${row.hit.message.senderUsername}`,
        at: new Date().toISOString(),
      });
      router.push(`/chat/${row.hit.chatId}?msg=${encodeURIComponent(row.hit.message.id)}` as never);
    },
    [myUsername, openChat, openDirect, openGroup, rememberEntry],
  );
  openRowRef.current = openSearchRow;

  /** Открыть запись из панели истории — тот же экран, что и результат поиска. */
  const openHistoryEntry = useCallback(
    (entry: SearchHistoryEntry) => {
      if (entry.id.startsWith('query:')) {
        setSearch(entry.title);
        setDebounced(entry.title);
        setFilter('all');
        return;
      }
      if (entry.type === 'user' && entry.username) {
        void openDirect({ id: entry.id, username: entry.username, displayName: entry.title, avatar: entry.avatar });
        return;
      }
      if (entry.type === 'message') {
        const [chatId, messageId] = entry.id.split('::');
        if (chatId && messageId) {
          router.push(`/chat/${chatId}?msg=${encodeURIComponent(messageId)}` as never);
        }
        return;
      }
      if (entry.type === 'group' || entry.type === 'channel') {
        if (activeIds.has(entry.id)) {
          router.push(`/chat/${entry.id}` as never);
        } else {
          router.push(`/chat/${entry.id}/info?title=${encodeURIComponent(entry.title)}` as never);
        }
        return;
      }
      router.push(`/chat/${entry.id}` as never);
    },
    [activeIds, openDirect],
  );

  const moveSelection = useCallback(
    (dir: 1 | -1) => {
      if (!selectableRows.length) return;
      const idx = selectableRows.findIndex((r) => rowKey(r) === selectedKey);
      const nextIndex = idx < 0 ? (dir > 0 ? 0 : selectableRows.length - 1) : (idx + dir + selectableRows.length) % selectableRows.length;
      setSelectedKey(rowKey(selectableRows[nextIndex]));
    },
    [selectableRows, selectedKey],
  );

  const clearSearch = useCallback(() => {
    setSearch('');
    setDebounced('');
    setSelectedKey(null);
    setFilter('all');
    setMessageFilters(EMPTY_MESSAGE_FILTERS);
    try {
      const host = document.getElementById('sg-chats-search');
      const input = host?.querySelector('input') as HTMLInputElement | null;
      input?.focus();
    } catch {
      /* native */
    }
  }, []);

  /** Мобильный ✕: только очистка текста. Поиск остаётся открытым, клавиатура
   *  тоже: тап по ✕ мог увести фокус — schedule вернёт его (no-op ретраев,
   *  если фокус и клавиатура на месте). Выход из поиска — кнопка «назад». */
  const clearMobileSearch = useCallback(() => {
    setSearch('');
    setDebounced('');
    setSelectedKey(null);
    setFilter('all');
    scheduleMobileSearchFocus();
  }, [scheduleMobileSearchFocus]);

  const collapseSearch = useCallback(() => {
    setSearch('');
    setDebounced('');
    setSelectedKey(null);
    setFilter('all');
    setSearchFocused(false);
    Keyboard.dismiss();
  }, []);

  /** Мобильная шапка: открыть поиск из капсулы соединения или поисковой пилюли.
   *  Клавиатура: ретраи фокуса до ~600мс (rAF + таймауты поверх кроссфейда
   *  240мс), пока не придёт onFocus с поднятой клавиатурой. */
  const openMobileSearch = useCallback(() => {
    mobileSearchOpenRef.current = true;
    setMobileSearchOpen(true);
    scheduleMobileSearchFocus();
  }, [scheduleMobileSearchFocus]);

  const closeMobileSearch = useCallback(() => {
    // Сначала инвалидируем ретраи: запоздалый focus() не должен поднять
    // клавиатуру после явного закрытия. collapseSearch чистит запрос и
    // клавиатуру (dismiss) — выход полный.
    mobileSearchOpenRef.current = false;
    cancelMobileFocusRetries();
    searchRef.current?.blur();
    setMobileSearchOpen(false);
    collapseSearch();
  }, [cancelMobileFocusRetries, collapseSearch]);

  // Esc из GlobalHotkeys: сворачиваем активный поиск (cancelable-событие —
  // предотвратить его значит «поиск был активен и закрыт», GlobalHotkeys
  // тогда не делает router.back). Ставим после closeMobileSearch: эффект
  // sg-focus-search выше объявлен раньше этих колбэков.
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const closeSearch = (e: Event) => {
      if (!mobileSearchOpen && !searchExpanded) return;
      e.preventDefault();
      closeMobileSearch();
      try {
        const host = document.getElementById('sg-chats-search');
        const input = host?.querySelector('input') as HTMLInputElement | null;
        input?.blur();
      } catch {
        /* ignore */
      }
    };
    window.addEventListener('sg-close-search', closeSearch);
    return () => window.removeEventListener('sg-close-search', closeSearch);
  }, [closeMobileSearch, mobileSearchOpen, searchExpanded]);

  /* -------------------------------------------------------------- клавиатура */

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (menuChat) {
          closeChatMenu();
          return;
        }
        if (confirm) {
          setConfirm(null);
          return;
        }
        if (selecting) {
          leaveSelection();
          return;
        }
        if (searchFocused && search.trim()) {
          e.preventDefault();
          clearSearch();
          return;
        }
        setSelectedKey(null);
        if (searchFocused) searchRef.current?.blur();
        return;
      }
      if (!searchFocused || selecting || menuChat) return;
      if (!search.trim()) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        moveSelection(1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        moveSelection(-1);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (selectedKey) {
          const row = selectableRows.find((r) => rowKey(r) === selectedKey);
          if (row) openRowRef.current(row);
        } else if (selectableRows[0]) {
          openRowRef.current(selectableRows[0]);
        } else {
          rememberQuery(search);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    menuChat,
    confirm,
    selecting,
    leaveSelection,
    searchFocused,
    search,
    clearSearch,
    moveSelection,
    selectedKey,
    selectableRows,
    rememberQuery,
  ]);

  /* ------------------------------------------------------- делегирование UI */

  const onPressChatRow = useCallback(
    (row: ChatListRow) => {
      if (row.kind === 'chat') openChat(row.chat);
    },
    [openChat],
  );

  /* -------------------------------------------------------------- сортировка */

  /**
   * Скролл списка чатов: запоминаем позицию (для возврата из диалога) и
   * закрываем открытую свайп-строку. Прежняя «прячущаяся» панель поиска
   * анимировалась JS-таймингом (useNativeDriver: false), но её значение нигде
   * не читалось — анимация и setState на каждый скролл удалены.
   */
  const onChatsListScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (openRowId) setOpenRowId(null);
      chatsListScrollMemory.offset = Math.max(0, e.nativeEvent.contentOffset.y);
      autoHideHeader.onScroll(e.nativeEvent.contentOffset.y);
    },
    [autoHideHeader.onScroll, openRowId],
  );

  /** Контекст оценки папки: те же поля, что видит matchFolder. */
  const folderContextOf = useCallback(
    (c: Chat): FolderMatchContext => ({
      id: c.id,
      type: c.type as FolderChatType,
      unread: c.unread ?? 0,
      muted: mutedSet.has(c.id),
    }),
    [mutedSet],
  );

  /** Счётчики всех папок (и скрытых): пилюли и редактор показывают одно число. */
  const folderCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    const all: ChatFolder = { id: ALL_FOLDER_ID, kind: 'all' };
    for (const f of [all, ...chatFolders.folders]) {
      counts[f.id] = allChats.filter((c) => matchFolder(f, folderContextOf(c))).length;
    }
    return counts;
  }, [allChats, chatFolders.folders, folderContextOf]);

  const folderPills = useMemo(
    () =>
      visibleFolders(chatFolders)
        // Системная папка без чатов («Непрочитанные» после прочтения) не занимает
        // место в строке пилюль. В самом листе «Папки чатов» она остаётся —
        // там её можно скрыть/показать и увидеть счётчик.
        .filter((f) => f.kind !== 'standard' || (folderCounts[f.id] ?? 0) > 0)
        .map((f) => ({
          id: f.id,
          label: folderLabel(f),
          icon: folderIcon(f),
          count: folderCounts[f.id] ?? 0,
        })),
    [chatFolders, folderCounts],
  );

  // Активная системная папка опустела (все прочитано) — возвращаемся к «Все»,
  // иначе список остаётся пустым без видимой пилюли.
  useEffect(() => {
    if (activeFolderId === ALL_FOLDER_ID) return;
    const folder = chatFolders.folders.find((f) => f.id === activeFolderId);
    if (folder?.kind === 'standard' && (folderCounts[activeFolderId] ?? 0) === 0) {
      setActiveFolderId(ALL_FOLDER_ID);
    }
  }, [folderCounts, activeFolderId, chatFolders.folders]);

  /** Строки для редактора папок: все чаты (включая архив) с готовыми подписями. */
  const folderChatOptions = useMemo(
    () =>
      everyChat.map((c) => ({
        id: c.id,
        title: titleOf(c, myUsername),
        type: c.type as FolderChatType,
        unread: c.unread ?? 0,
        muted: mutedSet.has(c.id),
      })),
    [everyChat, myUsername, mutedSet],
  );

  const activeFolder = useMemo<ChatFolder | null>(() => {
    if (activeFolderId === ALL_FOLDER_ID) return { id: ALL_FOLDER_ID, kind: 'all' };
    return chatFolders.folders.find((f) => f.id === activeFolderId) ?? null;
  }, [activeFolderId, chatFolders.folders]);

  // Переиспользование объектов строк по ключу: FlashList (RLV DataProvider)
  // сравнивает строки по ССЫЛКЕ (rowHasChanged r1 !== r2). Новый объект на
  // каждый пересчёт заставлял перерисовывать все видимые ячейки при любом
  // обновлении списка (WS-патч, инвалидация, разморозка после диалога).
  // Кэш возвращает прежний объект, если чат/секция не изменились.
  const chatRowsCacheRef = useRef<Map<string, ChatListRow>>(new Map());
  const chatRows = useMemo<ChatListRow[]>(() => {
    const filtered =
      activeFolder && activeFolder.id !== ALL_FOLDER_ID
        ? allChats.filter((c) => matchFolder(activeFolder, folderContextOf(c)))
        : allChats;
    // «Избранное» по умолчанию не закреплено: сортируется по активности наравне
    // со всеми и попадает в «Закреплённые» только после ручного закрепления.
    // Фильтры выше оставляют его во «Все» и в «Непрочитанных» при unread>0;
    // в «Группы»/«Каналы» оно не попадает никогда.
    const sorted = [...filtered].sort((a, b) => activityOf(b) - activityOf(a));
    const pinnedList = sorted.filter((c) => isPinned(c.id));
    const restAll = sorted.filter((c) => !isPinned(c.id));
    // Блок закреплённых: свёрнут после PINNED_VISIBLE_LIMIT, пока пользователь
    // не раскрыл его («Ещё N»). Скрытые строки не монтируются вовсе.
    const visiblePinned = pinnedExpanded ? pinnedList : pinnedList.slice(0, PINNED_VISIBLE_LIMIT);
    // Телеграм-подобная пагинация: сначала 30 строк, остальное по скроллу.
    // Считаем видимые закреплённые: свёрнутый блок не должен съедать страницу.
    const rest = restAll.slice(0, Math.max(0, chatPage - visiblePinned.length));
    const raw: ChatListRow[] = [];
    if (pinnedList.length) {
      raw.push({ kind: 'pinnedHeader', count: pinnedList.length });
      visiblePinned.forEach((chat) => raw.push({ kind: 'chat', chat, pinnedBlock: true }));
      if (pinnedList.length > PINNED_VISIBLE_LIMIT) {
        raw.push({
          kind: 'pinnedMore',
          hidden: pinnedList.length - visiblePinned.length,
          expanded: pinnedExpanded,
        });
      }
      raw.push({ kind: 'pinnedFooter' });
    }
    if (rest.length) {
      rest.forEach((chat) => raw.push({ kind: 'chat', chat }));
    }
    const prevCache = chatRowsCacheRef.current;
    const nextCache = new Map<string, ChatListRow>();
    const rows = raw.map((row): ChatListRow => {
      const key = chatListKey(row);
      const prev = prevCache.get(key);
      let kept: ChatListRow = row;
      if (prev && prev.kind === row.kind) {
        if (row.kind === 'pinnedHeader' && prev.kind === 'pinnedHeader') {
          if (prev.count === row.count) kept = prev;
        } else if (row.kind === 'pinnedMore' && prev.kind === 'pinnedMore') {
          if (prev.hidden === row.hidden && prev.expanded === row.expanded) kept = prev;
        } else if (row.kind === 'chat' && prev.kind === 'chat') {
          if (prev.chat === row.chat && prev.pinnedBlock === row.pinnedBlock) kept = prev;
        } else if (row.kind === 'pinnedFooter' && prev.kind === 'pinnedFooter') {
          kept = prev;
        }
      }
      nextCache.set(key, kept);
      return kept;
    });
    chatRowsCacheRef.current = nextCache;
    return rows;
  }, [allChats, isPinned, chatPage, activeFolder, folderContextOf, pinnedExpanded]);

  // Layout-переход ячеек списка снят: анимации появления строк и переезда
  // соседей при вставке/закреплении перезапускались на каждый рециклинг
  // FlashList и тормозили список на iPhone. Остаётся один переход на навигацию
  // экрана, список рисуется статично.

  // Ремонт превью: прежняя версия перетирала текст последнего сообщения пустым превью из ленты
  // kMesh («Сообщение»). Восстанавливаем текст из кэша сообщений чата.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const previews = useStore.getState().chatPreviews;
      for (const chat of allChats.slice(0, 60)) {
        const p = previews[chat.id];
        if (!p || p.text) continue;
        const rows = (await loadCachedMessages(chat.id).catch(() => null)) as
          | Array<{ id?: string; text?: string; kind?: string; mine?: boolean; createdAt?: string }>
          | null;
        if (cancelled) return;
        const lastText = rows?.slice().reverse().find((m) => typeof m?.text === 'string' && m.text);
        if (!lastText) continue;
        useStore.getState().setChatPreview(chat.id, {
          id: String(lastText.id ?? p.id),
          text: String(lastText.text),
          kind: lastText.kind ?? 'text',
          mine: Boolean(lastText.mine),
          at: p.at,
        });
      }
    })();
    return () => {
      cancelled = true;
    };
    // Один проход на набор чатов.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allChats.length]);

  useEffect(() => {
    if (transportOnline) return undefined;
    const un = onKmeshFeed((event) => {
      for (const entry of event.entries) {
        const chat = allChatsRef.current.find((c) => crc16(new TextEncoder().encode(c.id)) === entry.chatRef);
        if (!chat || !entry.timestamp) continue;
        const at = entry.timestamp * 1000;
        const known = useStore.getState().chatPreviews[chat.id];
        const knownAt = Math.max(activityOf(chat), known?.at ? new Date(known.at).getTime() || 0 : 0);
        if (entry.preview && at > knownAt + 1000) {
          useStore.getState().setChatPreview(chat.id, {
            id: entry.lastMsgUuid,
            text: entry.preview,
            kind: 'text',
            mine: false,
            at: new Date(at).toISOString(),
          });
        }
        // Счётчик непрочитанных и seq — из ответа Hub, а не из локального кэша.
        qc.setQueriesData<any[]>({ queryKey: ['chats'] }, (prev) =>
          Array.isArray(prev)
            ? prev.map((c) =>
                c?.id === chat.id
                  ? {
                      ...c,
                      unread: entry.unreadCount,
                      ...(entry.lastSeq ? { lastSeq: Math.max(Number(c.lastSeq) || 0, entry.lastSeq) } : {}),
                    }
                  : c,
              )
            : prev,
        );
        // Подтягиваем сами непрочитанные сообщения (Hub отдаёт текст для серверных чатов).
        if (entry.unreadCount > 0) {
          void requestKmeshHistory(entry.chatRef, Math.min(3, entry.unreadCount));
        }
      }
    });
    const sync = () => void requestKmeshFeed(Math.floor(Date.now() / 1000) - 86_400);
    sync();
    const timer = setInterval(sync, 60_000);
    return () => {
      un();
      clearInterval(timer);
    };
    // Список читаем через ref: пересоздание подписки на каждый WS-патч заново
    // слало requestKmeshFeed (sync() при подписке) — шторм запросов в офлайне.
  }, [transportOnline, qc]);

  useEffect(() => {
    if (transportOnline) return undefined;
    return onKmeshHistory((event) => {
      const chat = allChatsRef.current.find((c) => crc16(new TextEncoder().encode(c.id)) === event.chatRef);
      if (!chat) return;
      // Hub отдаёт по kMesh только метаданные (текст зашифрован и в пакет не влезает).
      // Подставляем текст из уже сохранённой локальной ленты, а пустые заглушки не показываем.
      const rowsNow = (qc.getQueryData<Array<Record<string, unknown>>>(['messages', chat.id]) ?? []) as Array<
        Record<string, unknown>
      >;
      const textByUuid = new Map<string, string>();
      for (const row of rowsNow) {
        const id = typeof row?.id === 'string' ? row.id : '';
        if (!id) continue;
        if (typeof row.text === 'string' && row.text) textByUuid.set(id.replace(/^mesh-/, ''), row.text);
      }
      const incoming = event.messages
        .map((message) => {
          const text = message.text || textByUuid.get(message.msgUuid) || '';
          return {
            id: `mesh-${message.msgUuid}`,
            msgUuid: message.msgUuid,
            chatId: chat.id,
            seq: 0,
            kind: 'text',
            text,
            createdAt: new Date((message.timestamp || 0) * 1000).toISOString(),
            mine: false,
            senderNodeId: message.senderId,
          };
        })
        .filter((row) => row.text);
      if (!incoming.length) return;
      qc.setQueryData<unknown[]>(['messages', chat.id], (prev) => {
        const rows = Array.isArray(prev) ? prev : [];
        const seen = new Set<string>();
        for (const row of rows) {
          const m = row as { id?: string; msgUuid?: string };
          if (m.id) seen.add(m.id);
          if (m.msgUuid) seen.add(m.msgUuid);
        }
        const merged = [
          ...rows,
          ...incoming.filter((row) => !seen.has(row.id) && !seen.has(row.msgUuid)),
        ];
        return merged.sort(
          (a, b) =>
            new Date((a as { createdAt?: string })?.createdAt ?? 0).getTime() -
            new Date((b as { createdAt?: string })?.createdAt ?? 0).getTime(),
        );
      });
    });
  }, [qc, transportOnline]);


  const noChats = allChats.length === 0 && archivedChats.length === 0;
  const filteredEmpty = !chats.isLoading && !noChats && activeFolderId !== ALL_FOLDER_ID && chatRows.length === 0;
  const queryTooShort = Boolean(search.trim()) && search.trim().replace(/^@+/, '').length < 2;
  const queryActive = search.trim().length >= 2;
  const noResults = Boolean(activeQuery) && !searching && total === 0;

  /** Pull-to-refresh: принудительно обновляем всё, что влияет на список и поиск. */
  const refreshAll = useCallback(async () => {
    // Ref, а не state: два быстрых нажатия в одном кадре видели refreshing=false.
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    // Новая попытка: старый текст ошибки не висит поверх неё до ответа.
    setError('');
    try {
      // Подпись «через kMesh» — только когда mesh-путь реально есть: нет
      // интернет-транспорта, подключён модуль (то же условие, что у req) и
      // доступен туннель. Подключённый модуль сам по себе не повод говорить,
      // что обновление идёт по радио.
      const transport = useStore.getState();
      if (!transport.transportOnline && transport.transportModule && meshHttpAvailable()) {
        setMeshRefreshing(true);
        try {
          // Обновление по просьбе пользователя: по радио идут пять последних чатов, прочие остаются сохранёнными.
          invalidateMeshCache();
          await chats.refetch().catch(() => undefined);
        } finally {
          setMeshRefreshing(false);
        }
        return;
      }
      const results = await Promise.allSettled([
        chats.refetch(),
        archivedQ.refetch(),
        subs.refetch(),
        me.refetch(),
        stats.refetch(),
        qc.invalidateQueries({ queryKey: ['groups'] }),
        qc.invalidateQueries({ queryKey: ['users'] }),
        qc.invalidateQueries({ queryKey: ['channels'] }),
      ]);
      // Раньше неудачи глотались молча: жест заканчивался без ответа. Теперь
      // первая причина видна в баннере с «Повторить» (список при этом остаётся).
      const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
      if (failed) setError(humanError(failed.reason));
    } finally {
      refreshingRef.current = false;
      setRefreshing(false);
    }
  }, [archivedQ, chats, me, qc, stats, subs]);

  // Панель истории — при пустой строке. На широкой раскладке только в фокусе;
  // на мобильной — пока открыт поиск: скрытая клавиатура историю не сворачивает.
  const historyOpen = !search.trim() && history.length > 0 && (wide ? searchFocused : mobileSearchActive);
  // Слой результатов/истории: широкая — от фокуса/запроса (как раньше),
  // мобильная — от явного mobileSearchActive, не от фокуса.
  const searchLayerVisible = wide ? searchExpanded : mobileSearchActive;

  /* ------------------------------------------------------------------ рендер */

  // Стабильный renderItem: строки не пересоздаются на каждый рендер экрана.
  const chatListExtraData = useMemo(
    () => ({ wide, selecting, selected, openRowId, pinned, mutedSet, myUsername, theme, reduced }),
    [wide, selecting, selected, openRowId, pinned, mutedSet, myUsername, theme, reduced],
  );
  // Прогрев лент верхних чатов: по составу, а не по объектам — иначе каждый
  // WS-патч заново читал кэш из IndexedDB на 5 чатов.
  const topChatIdsSignature = useMemo(
    () => allChats.slice(0, 5).map((chat) => chat.id).filter(Boolean).join('\n'),
    [allChats],
  );
  useEffect(() => {
    const ids = topChatIdsSignature ? topChatIdsSignature.split('\n') : [];
    if (ids.length) void prefetchTopChats(ids);
  }, [topChatIdsSignature]);

  const renderChatRowRef = useRef<(info: { item: ChatListRow; index: number }) => React.ReactElement | null>(() => null);
  // Без анимаций появления: строки и секции рисуются сразу (см. выше).
  renderChatRowRef.current = ({ item }) => {
              if (item.kind === 'pinnedHeader') {
                return <PinnedSectionHeader theme={theme} count={item.count} />;
              }
              if (item.kind === 'pinnedMore') {
                return (
                  <PinnedMoreRow
                    theme={theme}
                    hidden={item.hidden}
                    expanded={item.expanded}
                    onPress={() => setPinnedExpanded((v) => !v)}
                  />
                );
              }
              if (item.kind === 'pinnedFooter') {
                return <PinnedSectionFooter theme={theme} />;
              }
              const chat = item.chat;
              // Справа у строк блока закреплённых - статичный маркер булавки:
              // он больше не открепляет чат по тапу (открепление - свайп/меню).
              // В мультивыборе маркера нет: место занимает чекбокс.
              const pinnedMarker = Boolean(item.pinnedBlock) && !selecting;
              const content = wide || selecting ? (
                <View style={styles.staticRow}>
                  <ChatRow
                    chat={chat}
                    title={titleOf(chat, myUsername)}
                    myUsername={myUsername}
                    unread={chat.unread}
                    pinned={isPinned(chat.id)}
                    muted={mutedSet.has(chat.id)}
                    selecting={selecting}
                    selected={selected.has(chat.id)}
                    pinnedBlock={item.pinnedBlock}
                    pinnedMarker={pinnedMarker}
                    onToggleSelect={() => toggleSelect(chat.id)}
                    onMenu={(frame) => openChatMenu(chat, frame)}
                    onOpen={() => {
                      if (selecting) toggleSelect(chat.id);
                      else void onPressChatRow(item);
                    }}
                  />
                </View>
              ) : (
                <SwipeChatRow
                  chat={chat}
                  title={titleOf(chat, myUsername)}
                  myUsername={myUsername}
                  unread={chat.unread}
                  pinned={isPinned(chat.id)}
                  muted={mutedSet.has(chat.id)}
                  open={openRowId === chat.id}
                  pinnedBlock={item.pinnedBlock}
                  pinnedMarker={pinnedMarker}
                  onOpenChange={setOpenRowId}
                  onTogglePin={() => togglePin(chat.id)}
                  onToggleMute={() => toggleMuted(chat.id)}
                  onMarkRead={() => void markRead(chat)}
                  onArchive={() => void setArchived(chat, true)}
                  onDelete={() => requestDelete([chat], titleOf(chat, myUsername))}
                  onOpen={() => void onPressChatRow(item)}
                  onMenu={(frame) => openChatMenu(chat, frame)}
                  onSwipeStart={onSwipeStartRow}
                  onSwipeEnd={onSwipeEndRow}
                />
              );

              return chat.type === 'saved' ? (
                <View ref={tourAnchorRef('saved')} onLayout={tourAnchorLayout('saved')}>
                  {content}
                </View>
              ) : (
                content
              );
  };
  const renderChatRow = useCallback(
    (info: { item: ChatListRow; index: number }) => renderChatRowRef.current(info),
    [],
  );
  return (
    // Телефон: въезжаем на 6px в отступ оболочки (AppShell SCREEN_X=16), чтобы
    // боковой инсет страницы чатов был 10px без изменения глобального токена.
    // Шапка и строки сдвигаются одинаково — колонка аватаров остаётся общей.
    // Корень прозрачен: под всеми строками виден общий фон оболочки
    // (theme.background + NEON-градиент AppShell), второй сплошной подложки
    // у списка нет.
    <View style={{ flex: 1, ...(wide ? null : { marginHorizontal: -6 }) }} onTouchStart={onScreenTouch}>
      {/* Прозрачный верхний стек: шапка, аудиокапсула, чипсы, тулбар выбора и
          строки ошибок/сети. Он рисуется НАД списком (zIndex), а список
          поднимается под него ровно на измеренную высоту: paddingTop контента
          держит первый ряд ниже шапки, при скролле строки уезжают под неё. */}
      <Animated.View
        style={[styles.topChrome, autoHideHeader.animatedStyle]}
        pointerEvents={autoHideHeader.hidden ? 'none' : 'auto'}
        onLayout={(e) => {
          const h = e.nativeEvent.layout.height;
          setTopChromeH((prev) => (Math.abs(prev - h) > 0.5 ? h : prev));
        }}
      >
      <View style={wide ? styles.header : [styles.header, styles.mobileHeader]} onLayout={(e) => setHeaderBottom(e.nativeEvent.layout.y + e.nativeEvent.layout.height)}>
        {wide ? (
          // Полупрозрачная стеклянная полоса на весь ряд управления: ⋯, поиск и «+»
          // сгруппированы, а строки чатов видны под ней при скролле. Не сплошная
          // подложка шапки: чипсы папок и капсула соединения остаются снаружи.
          <Glass radius={26} fill={GLASS_FILL_DOCK} intensity={72} style={styles.headerGlass}>
        {/* ПК-шапка как на телефоне: меню ⋯ слева, поиск в центре, «+» справа. */}
        <ChatsHeaderMenu onOpenFolders={(anchor) => openFoldersSheet(null, anchor)} />
        <View
          ref={searchHostRef}
          nativeID="sg-chats-search"
          style={styles.searchHost}
          onLayout={(e) => {
            const h = e.nativeEvent?.layout?.height ?? 0;
            if (h > 0 && Math.abs(h - searchHeight) > 0.5) setSearchHeight(h);
            measureSearch();
            registerAnchorNode('search', searchHostRef.current);
          }}
        >
          {connectionPhase === 'connecting' || connectionPhase === 'updating' ? (
            <MotiView
              key={`conn-${connectionPhase}`}
              from={{ opacity: 0, translateY: 2 }}
              animate={{ opacity: 1, translateY: 0 }}
              transition={{ type: 'timing', duration: 180 }}
            >
              <Glass radius={16} fill={GLASS_FILL_BUTTON} style={[styles.searchWrap, { justifyContent: 'center' }]}>
                <ConnectionIndicator phase={connectionPhase} />
              </Glass>
            </MotiView>
          ) : (
          <SearchField
            ref={searchRef}
            value={search}
            expanded={searchExpanded}
            leftAligned={wide}
            onChange={(t) => {
              setSearch(t);
              setFilter('all');
            }}
            onClear={clearSearch}
            onClose={collapseSearch}
            onFocus={handleSearchFocus}
            onBlur={handleSearchBlur}
            onSubmit={() => {
              if (selectedKey) {
                const row = selectableRows.find((r) => rowKey(r) === selectedKey);
                if (row) openSearchRow(row);
              } else {
                rememberQuery(search);
              }
            }}
            placeholder="Поиск"
          />
          )}
        </View>
        <Reanimated.View style={[styles.headerCreate, headerCreateStyle]}>
          <HeaderCreateMenu />
        </Reanimated.View>
          </Glass>
        ) : (
          <MobileChatHeader
            phase={connectionPhase}
            searchOpen={mobileSearchActive}
            onOpenSearch={openMobileSearch}
            onCloseSearch={closeMobileSearch}
            searchField={
              <SearchField
                ref={searchRef}
                value={search}
                expanded
                compact
                onChange={(t) => {
                  setSearch(t);
                  setFilter('all');
                }}
                onClear={clearMobileSearch}
                onFieldPressIn={handleMobileFieldPressIn}
                onFocus={handleSearchFocus}
                onBlur={handleSearchBlur}
                onSubmit={() => {
                  if (selectedKey) {
                    const row = selectableRows.find((r) => rowKey(r) === selectedKey);
                    if (row) openSearchRow(row);
                  } else {
                    rememberQuery(search);
                  }
                }}
                placeholder="Поиск"
              />
            }
            searchHostRef={searchHostRef}
            onSearchHostLayout={(e) => {
              const h = e.nativeEvent?.layout?.height ?? 0;
              if (h > 0 && Math.abs(h - searchHeight) > 0.5) setSearchHeight(h);
              measureSearch();
              registerAnchorNode('search', searchHostRef.current);
            }}
            chips={
              !selecting && showListFilterRow ? (
                <View ref={tourAnchorRef('chips')} onLayout={tourAnchorLayout('chips')}>
                  <View ref={chipsAnchorRef} collapsable={false}>
                    <ListFilterChips
                      theme={theme}
                      variant="mobile"
                      folders={folderPills}
                      value={activeFolderId}
                      onChange={setActiveFolderId}
                      onLongPress={openFoldersFromChips}
                    />
                  </View>
                </View>
              ) : null
            }
            onOpenFolders={(anchor) => openFoldersSheet(null, anchor)}
          />
        )}
      </View>

      {/* Аудиокапсула под шапкой и поиском (в потоке: её высота и есть резерв —
          список ниже сдвигается один раз при старте воспроизведения). */}
      <AudioCapsule onHeightChange={setAudioSlotH} />

      {wide && !selecting && showListFilterRow ? (
        <View ref={tourAnchorRef('chips')} onLayout={tourAnchorLayout('chips')}>
          <View ref={chipsAnchorRef} collapsable={false}>
            <ListFilterChips
              theme={theme}
              folders={folderPills}
              value={activeFolderId}
              onChange={setActiveFolderId}
              onLongPress={openFoldersFromChips}
            />
          </View>
        </View>
      ) : null}

      {selecting ? (
        <View style={{ marginBottom: 10 }}>
          <SelectionToolbar
            count={selected.size}
            onCancel={leaveSelection}
            onRead={() => {
              haptics.tap();
              void (async () => {
                const list = everyChat.filter((c) => selected.has(c.id));
                await Promise.all(list.map((c) => api.api.markRead(c.id, c.lastSeq))).catch((e) => setError(humanError(e)));
                await qc.invalidateQueries({ queryKey: ['chats'] });
                leaveSelection();
              })();
            }}
            onMute={() => {
              haptics.tap();
              selected.forEach((id) => {
                if (!mutedSet.has(id)) toggleMuted(id);
              });
              leaveSelection();
            }}
            onArchive={() => {
              haptics.tap();
              void (async () => {
                // «Избранное» не архивируется (как в setArchived) — постоянный чат.
                const list = everyChat.filter((c) => selected.has(c.id) && c.type !== 'saved');
                try {
                  await Promise.all(list.map((c) => api.api.setChatArchived(c.id, true)));
                  await qc.invalidateQueries({ queryKey: ['chats'] });
                  await qc.invalidateQueries({ queryKey: ['chats', 'archived'] });
                } catch (e) {
                  setError(humanError(e));
                }
                leaveSelection();
              })();
            }}
            onDelete={() => {
              const ids = [...selected];
              if (ids.length) requestDelete(ids.map((id) => everyChat.find((c) => c.id === id)).filter((c): c is Chat => Boolean(c)), '');
            }}
          />
        </View>
      ) : null}

      {/* Без интернета HTTP-ошибки ожидаемы: данные идут через kMesh, красную ошибку не показываем. */}
      {(error || queryError) && transportOnline ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 8 }}>
          <Text style={{ color: theme.danger, fontSize: 13, flexShrink: 1 }}>{error || queryError}</Text>
          <Pressable
            onPress={() => void refreshAll()}
            accessibilityRole="button"
            accessibilityLabel="Повторить загрузку"
            hitSlop={8}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 32 }}
          >
            <Ionicons name="refresh-outline" size={14} color={theme.accent} />
            <Text style={{ color: theme.accent, fontSize: 13, fontWeight: '700' }}>Повторить</Text>
          </Pressable>
        </View>
      ) : null}
      </Animated.View>

      {chats.isLoading ? (
        // Скелетон без въезда: появление списка больше не анимируется.
        <SkeletonChatList rows={8} />
      ) : noChats ? (
        <View style={{ flex: 1 }}>
          <EmptyState
            icon="chatbubbles-outline"
            title="Пока нет чатов"
            subtitle="Найдите человека или канал через поиск либо создайте первый чат."
            actionLabel="Создать чат"
            onAction={() => router.push('/compose?mode=direct' as never)}
          />
          <OnboardingCard />
        </View>
      ) : filteredEmpty ? (
        <EmptyState
          icon={folderIcon(activeFolder ?? { id: ALL_FOLDER_ID, kind: 'all' }) as keyof typeof Ionicons.glyphMap}
          title={`В папке «${folderLabel(activeFolder ?? { id: ALL_FOLDER_ID, kind: 'all' })}» пусто`}
          subtitle="Ни один чат не подходит под эту папку. Измените папку или покажите все чаты."
          actionLabel="Показать все чаты"
          onAction={() => setActiveFolderId(ALL_FOLDER_ID)}
        />
      ) : (
        // Список поднимается под прозрачную шапку: отрицательный marginTop
        // компенсирует её высоту, а paddingTop контента возвращает первый ряд
        // на прежнее место (при скролле строки видны под шапкой).
        // Второй marginTop — отступ оболочки: viewport списка доходит до края
        // экрана (строки уходят под статус-бар, а не обрываются на рамке
        // контентной колонки). Первый ряд при этом не двигается: тот же отступ
        // возвращается в paddingTop контента ниже.
        <View style={[styles.listPane, { marginTop: -(topChromeH + shell.paddingTop) }]}>
          <FlashList
            ref={chatsListRef}
            data={chatRows}
            keyExtractor={chatListKey}
            showsVerticalScrollIndicator={false}
            onEndReached={() => setChatPage((n) => n + 30)}
            onEndReachedThreshold={0.6}
            keyboardShouldPersistTaps="handled"
            // Жест обновления остаётся нативным, но индикатор - фирменный Lottie
            // поверх списка (RefreshLottieOverlay ниже): системный спиннер прозрачный.
            refreshControl={
              <LottieRefreshControl
                refreshing={refreshing}
                onRefresh={() => void refreshAll()}
                // Спиннер pull-to-refresh — ниже прозрачной шапки, а не под ней.
                progressViewOffset={topChromeH + shell.paddingTop}
              />
            }
            onScrollBeginDrag={() => {
              if (!swipingRef.current) setOpenRowId(null);
            }}
            onScroll={onChatsListScroll}
            scrollEventThrottle={32}
            estimatedItemSize={86}
            // 600px (~7 строк) упреждающего рендера вместо 900 (~10): каждая
            // строка — SwipeChatRow с двумя GestureDetector, шестью reanimated-
            // стилями, Avatar и подпиской на черновики. Стартовый кадр и рециклинг
            // дешевле; 600 всё ещё 2.4× дефолта FlashList (250).
            drawDistance={600}
            // Секции и строки чатов переиспользуются в своих пулах: без этого
            // ячейка секции могла переехать в строку чата (и наоборот) и
            // пересобрать всё поддерево вместо смены пропсов.
            getItemType={(r) => r.kind}
            contentContainerStyle={{
              paddingTop: topChromeH + shell.paddingTop,
              // Док плавающий. ПК — прежний резерв из layout-токенов (inset+108).
              // Телефон: док закрывает inset+76 (64 высота + 12 зазор), поэтому
              // только здесь inset+92 — запас 16px; общий listBottomReserve не трогаем.
              paddingBottom: wide ? listBottomReserve(insets.bottom) : insets.bottom + 92,
            }}
            ListFooterComponent={
              activeFolderId === ALL_FOLDER_ID && archivedChats.length ? (
                <ArchiveSection
                  theme={theme}
                  reduced={reduced}
                  open={archiveOpen}
                  onToggle={() => setArchiveOpen((v) => !v)}
                  chats={archivedChats}
                  myUsername={myUsername}
                  mutedSet={mutedSet}
                  pinned={pinned}
                  onOpen={(chat) => openChat(chat)}
                  onMenu={(chat, frame) => openChatMenu(chat, frame)}
                />
              ) : null
            }
            extraData={chatListExtraData}
            renderItem={renderChatRow}

          />
        </View>
      )}
      <RefreshLottieOverlay
        visible={refreshing}
        top={topChromeH + shell.paddingTop + 6}
        // Один индикатор на все случаи; kMesh отличается только подписью
        // для скринридера (видимой второй анимации больше нет).
        accessibilityLabel={meshRefreshing ? 'Обновление чатов через kMesh' : 'Обновление чатов'}
      />

      {/* Поиск поверх списка чатов: история и результаты. Под входом подложки
          нет — только прозрачный слой, который на мобильной по тапу прячет
          клавиатуру; само поле поиска остаётся в шапке. Подложку получают
          только результаты (см. ниже). */}
      {searchLayerVisible ? (
        <View style={[styles.searchLayer, wide ? null : styles.mobileSearchLayer, { top: headerBottom + (audioVisible ? Math.max(audioSlotH, AUDIO_CAPSULE_COLLAPSED_H) : 0) }]}>
          {/* На мобильной тап по подложке лишь прячет клавиатуру — окно поиска не закрывает (выход — кнопка «назад»). */}
          <Pressable style={StyleSheet.absoluteFill} onPress={blurSearch} accessibilityRole="button" accessibilityLabel={wide ? 'Закрыть поиск' : 'Скрыть клавиатуру'} />
          {search.trim() ? (
        <MotiView
          from={reduced ? { opacity: 0 } : { opacity: 0, translateY: -10, scale: 0.99 }}
          animate={{ opacity: 1, translateY: 0, scale: 1 }}
          transition={reduced ? { type: 'timing', duration: 0 } : motion.quick}
          style={{ flex: 1 }}
        >
        {/* Подложка результатов: раньше слой был прозрачным и чаты просвечивали
            сквозь строки. Плотный фон темы (тёмная — затемнение, светлая —
            осветление), как в поиске Telegram; поле поиска в шапке остаётся
            без «плиты» — подложка начинается ниже неё, а по бокам выходит за
            поля слоя, чтобы закрыть и боковые полосы списка. */}
        <View
          pointerEvents="none"
          style={[
            styles.searchResultsBackdrop,
            wide ? null : styles.searchResultsBackdropMobile,
            { backgroundColor: theme.background, opacity: theme.dark ? 0.95 : 0.97 },
          ]}
        />
        <SearchResults
          theme={theme}
          reduced={reduced}
          search={search}
          activeQuery={activeQuery}
          queryTooShort={queryTooShort}
          searching={searching}
          noResults={noResults}
          total={total}
          rows={searchRows}
          counts={counts}
          filter={filter}
          onFilter={setFilter}
          messageFilters={messageFilters}
          onMessageFilters={setMessageFilters}
          activeChatTitle={activeChat ? titleOf(activeChat, myUsername) : ''}
          selectedKey={selectedKey}
          onOpenRow={openSearchRow}
          onOpenChat={(chat) => {
            const peer = peerOf(chat, myUsername);
            rememberEntry({
              type: 'chat',
              id: chat.id,
              title: titleOf(chat, myUsername),
              subtitle: chat.type === 'saved' ? 'Избранное' : chat.type === 'direct' ? 'Чат' : 'Группа',
              avatar: peer?.avatar ?? null,
              at: new Date().toISOString(),
            });
            openChat(chat);
          }}
          myUsername={myUsername}
          pinned={pinned}
          mutedSet={mutedSet}
          busyUser={busyUser}
          messageLoading={messageSearch.loading}
          messageProgress={messageSearch.progress}
          meshSearching={meshSearching}
          onCreate={() => router.push('/compose?mode=direct' as never)}
          onMenuChat={(chat, frame) => openChatMenu(chat, frame)}
          onTogglePin={togglePin}
          onToggleMute={toggleMuted}
        />
        </MotiView>
          ) : historyOpen ? (
            <View>

              <SearchHistoryPanel
                theme={theme}
                wide={wide}
                history={history}
                onOpen={(entry) => {
                  setSearchFocused(false);
                  openHistoryEntry(entry);
                }}
                onRemove={(entry) => {
                  persistHistory(historyRef.current.filter((x) => !(x.type === entry.type && x.id === entry.id)));
                }}
                onClear={() => persistHistory([])}
              />
            </View>
          ) : null}
        </View>
      ) : null}

      <ChatFoldersSheet
        visible={foldersSheet.open}
        anchor={foldersSheet.anchor}
        config={chatFolders}
        chats={folderChatOptions}
        counts={folderCounts}
        initialFolderId={foldersSheet.initialFolderId}
        initialImport={foldersSheet.importCode}
        onChange={setChatFolders}
        onClose={() => setFoldersSheet((s) => ({ ...s, open: false, importCode: null }))}
      />

      <ChatContextMenu
        visible={Boolean(menuChat)}
        anchor={menuAnchor}
        title={menuChat ? titleOf(menuChat, myUsername) : ''}
        pinned={menuChat ? isPinned(menuChat.id) : false}
        muted={menuChat ? mutedSet.has(menuChat.id) : false}
        archived={Boolean(menuChat?.archived)}
        unread={menuChat?.unread ?? 0}
        canMarkRead={Boolean(menuChat && (menuChat.unread ?? 0) > 0)}
        onClose={closeChatMenu}
        onTogglePin={() => menuChat && togglePin(menuChat.id)}
        onToggleMute={() => menuChat && toggleMuted(menuChat.id)}
        onMarkRead={() => menuChat && void markRead(menuChat)}
        onArchive={() => menuChat && void setArchived(menuChat, !menuChat.archived)}
        onSelect={() => menuChat && startSelect(menuChat)}
        canDelete={menuChat?.type !== 'support' && menuChat?.type !== 'saved'}
        onDelete={() => {
          if (!menuChat) return;
          requestDelete([menuChat], titleOf(menuChat, myUsername));
        }}
      />

      <ConfirmDialog
        visible={Boolean(confirm)}
        title={
          confirm
            ? confirm.ids.length > 1
              ? confirm.mode === 'leave' ? 'Выйти из чатов?' : 'Удалить/покинуть чаты?'
              : confirm.mode === 'leave' ? 'Выйти из чата?' : 'Удалить чат?'
            : ''
        }
        message={confirm?.message ?? ''}
        confirmLabel={confirm?.mode === 'leave' ? 'Выйти' : 'Удалить у всех'}
        secondaryLabel="Удалить только у себя"
        onSecondary={() => {
          if (!confirm) return;
          const ids = confirm.ids;
          setDeleting(true);
          void (async () => {
            await removeChats(ids, 'me');
            setDeleting(false);
            setConfirm(null);
            if (selecting) leaveSelection();
          })();
        }}
        busy={deleting}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          if (!confirm) return;
          const ids = confirm.ids;
          setDeleting(true);
          void (async () => {
            await removeChats(ids);
            setDeleting(false);
            setConfirm(null);
            if (selecting) leaveSelection();
          })();
        }}
      />
    </View>
  );
}

/* ----------------------------------------------------------- поле поиска */

const SearchField = React.forwardRef<
  TextInput,
  {
    value: string;
    onChange: (t: string) => void;
    onClear: () => void;
    onFocus: () => void;
    onBlur: () => void;
    onSubmit: () => void;
    placeholder: string;
    expanded?: boolean;
    leftAligned?: boolean;
    /** Мобильная шапка: иконка и текст слева при стандартной высоте 42 (без 48 у leftAligned). */
    compact?: boolean;
    onClose?: () => void;
    /** Только mobile compact: тап по полю (повторный подъём клавиатуры). */
    onFieldPressIn?: () => void;
  }
>(function SearchField({ value, onChange, onClear, onFocus, onBlur, onSubmit, placeholder, expanded, leftAligned, compact, onClose, onFieldPressIn }, ref) {
  const theme = useTheme();
  return (
    <Glass
      radius={16}
      fill={GLASS_FILL_BUTTON}
      style={[styles.searchWrap, leftAligned ? { height: 48 } : null]}
    >
      {expanded || leftAligned || compact ? <Ionicons name="search" size={20} color={theme.textSecondary} /> : null}
      {!expanded && !value && !leftAligned && !compact ? (
        <View pointerEvents="none" style={[StyleSheet.absoluteFillObject, { alignItems: 'center', justifyContent: 'center' }]}>
          <Text style={{ textAlign: 'center', color: theme.textSecondary, fontSize: 15 }}>
            {placeholder}
          </Text>
        </View>
      ) : null}
      <TextInput
        ref={ref}
        value={value}
        onChangeText={onChange}
        onPressIn={onFieldPressIn}
        onFocus={onFocus}
        onBlur={onBlur}
        onSubmitEditing={onSubmit}
        placeholder={expanded || value || leftAligned || compact ? placeholder : undefined}
        placeholderTextColor={theme.textDisabled}
        accessibilityLabel="Поиск людей, чатов, групп, каналов и сообщений"
        returnKeyType="search"
        autoCapitalize="none"
        autoCorrect={false}
        style={[styles.searchInput, { color: theme.textPrimary, textAlign: value || leftAligned || compact ? 'left' : 'center', fontSize: leftAligned ? 18 : 15 }]}
      />
      {compact && value ? (
        // Mobile compact: ✕ только чистит текст (поиск и клавиатура остаются);
        // явный выход из поиска — кнопка «назад» в шапке, не эта кнопка.
        <Pressable onPress={onClear} accessibilityRole="button" accessibilityLabel="Очистить поиск" hitSlop={8} style={styles.searchClear}>
          <Ionicons name="close-circle" size={18} color={theme.textDisabled} />
        </Pressable>
      ) : expanded && onClose && !compact ? (
        <Pressable
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Закрыть поиск"
          hitSlop={8}
          style={{ width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.surfacePressed }}
        >
          <Ionicons name="close" size={13} color={theme.textPrimary} />
        </Pressable>
      ) : value ? (
        <Pressable onPress={onClear} accessibilityRole="button" accessibilityLabel="Очистить поиск" hitSlop={8} style={styles.searchClear}>
          <Ionicons name="close-circle" size={18} color={theme.textDisabled} />
        </Pressable>
      ) : null}
    </Glass>
  );
});

/* ------------------------------------------------------- история/подсказки */

/**
 * Выпадающая стеклянная панель истории под строкой поиска.
 * Показывается только при пустом запросе и фокусе на инпуте.
 */
function SearchHistoryPanel({
  theme,
  wide,
  history,
  onOpen,
  onRemove,
  onClear,
}: {
  theme: ReturnType<typeof useTheme>;
  wide: boolean;
  history: SearchHistoryEntry[];
  onOpen: (entry: SearchHistoryEntry) => void;
  onRemove: (entry: SearchHistoryEntry) => void;
  onClear: () => void;
}) {
  const reduced = useEffectiveReduceMotion();
  return (
    <MotiView
      from={reduced ? { opacity: 0 } : { opacity: 0, translateY: -6, scale: 0.99 }}
      animate={{ opacity: 1, translateY: 0, scale: 1 }}
      transition={reduced ? { type: 'timing', duration: 0 } : motion.quick}
      style={[
        styles.historyPanel,
        {
          maxHeight: wide ? 380 : 300,
          backgroundColor: theme.glass,
          borderColor: theme.glassBorder,
          ...(Platform.OS === 'web'
            ? ({ backdropFilter: 'blur(18px) saturate(1.4)', WebkitBackdropFilter: 'blur(18px) saturate(1.4)' } as object)
            : null),
        },
        theme.shadow,
      ]}
    >
      <View style={styles.historyHead}>
        <Ionicons name="time-outline" size={13} color={theme.textSecondary} />
        <Text style={{ color: theme.textSecondary, fontSize: 11, fontWeight: '800', letterSpacing: 0.6, flex: 1 }}>
          ИСТОРИЯ ПОИСКА
        </Text>
        <Pressable onPress={onClear} accessibilityRole="button" accessibilityLabel="Очистить всё историю поиска" hitSlop={6}>
          <Text style={{ color: theme.accent, fontSize: 11.5, fontWeight: '700' }}>Очистить всё</Text>
        </Pressable>
      </View>
      <ScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled showsVerticalScrollIndicator={false}>
        {history.map((entry) => {
          const at = entryTime(entry.at);
          const subtitle = entry.subtitle || historyTypeLabel[entry.type] || '';
          return (
            <Pressable
              key={`${entry.type}:${entry.id}`}
              onPress={() => onOpen(entry)}
              accessibilityRole="button"
              accessibilityLabel={`Открыть ${entry.title}`}
              style={({ pressed }) => [
                styles.historyRow,
                { backgroundColor: pressed ? theme.surfacePressed : 'transparent' },
              ]}
            >
              <Avatar name={entry.title} size={34} avatar={entry.avatar ?? null} hasModule={false} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '600' }} numberOfLines={1}>
                  {entry.title}
                </Text>
                <Text style={{ color: theme.textSecondary, fontSize: 11.5 }} numberOfLines={1}>
                  {subtitle}
                </Text>
              </View>
              <Text style={{ color: theme.textDisabled, fontSize: 10.5, fontVariant: ['tabular-nums'] as never }}>
                {at > 0 ? timeAgo(new Date(at).toISOString()) : ''}
              </Text>
              <Pressable
                onPress={() => onRemove(entry)}
                accessibilityRole="button"
                accessibilityLabel={`Удалить «${entry.title}» из истории`}
                hitSlop={8}
                style={({ pressed }) => [styles.historyRemove, { opacity: pressed ? 0.55 : 1 }]}
              >
                <Ionicons name="close" size={13} color={theme.textDisabled} />
              </Pressable>
            </Pressable>
          );
        })}
      </ScrollView>
    </MotiView>
  );
}

/* ------------------------------------------------------- результаты поиска */

/** Полоса загрузки для запросов через kMesh: бегущий индикатор и подпись. */
function MeshLoadingBar({ theme, label }: { theme: ReturnType<typeof useTheme>; label: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 6, paddingVertical: 8 }}>
      <LottieLoader size={28} />
      <Text style={{ color: theme.textSecondary, fontSize: 13, fontWeight: '600' }}>{label}</Text>
      <MotiView
        from={{ opacity: 0.35 }}
        animate={{ opacity: 1 }}
        transition={{ type: 'timing', duration: 700, loop: true }}
        style={{ flex: 1, height: 3, borderRadius: 2, backgroundColor: theme.accentSoft }}
      />
    </View>
  );
}

/** Чипсы-фильтр основного списка чатов: принадлежность считается из загруженного списка. */
function ListFilterChips({
  theme,
  value,
  folders,
  onChange,
  onLongPress,
  variant,
}: {
  theme: ReturnType<typeof useTheme>;
  value: string;
  /** Видимые папки с готовыми подписями, иконками и счётчиками. */
  folders: { id: string; label: string; icon: string; count: number }[];
  onChange: (id: string) => void;
  /** Удержание пилюли: настройка папки (как в Telegram). */
  onLongPress?: (id: string) => void;
  /** mobile — стеклянная шапка <900px: активный чип светлее, бейдж в акцентном мягком тоне. */
  variant?: 'mobile';
}) {
  const mobile = variant === 'mobile';
  const haptics = useHaptics();
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={{ flexGrow: 0, flexShrink: 0 }}
      contentContainerStyle={{ gap: 6, paddingVertical: 4, paddingBottom: 6 }}
      keyboardShouldPersistTaps="handled"
    >
      {folders.map((f) => {
        const active = value === f.id;
        const count = f.count;
        return (
          <PressableScale
            key={f.id}
            // Сжатие вместо точечной подмены цвета: удержание заметно и не ломает
            // горизонтальную прокрутку (transform не влияет на layout).
            pressedScale={0.95}
            // Haptic нужен именно на срабатывании удержания, а не на коротком тапе.
            haptic={false}
            onPress={() => onChange(f.id)}
            onLongPress={
              onLongPress
                ? () => {
                    // Удержание ощутимее тапа: receive() на native даёт medium impact.
                    haptics.receive();
                    onLongPress(f.id);
                  }
                : undefined
            }
            delayLongPress={320}
            accessibilityRole="button"
            accessibilityLabel={`${f.label}: ${count}`}
            accessibilityHint={onLongPress ? 'Удерживайте, чтобы настроить папку' : undefined}
            accessibilityState={{ selected: active }}
            style={({ pressed }) => [
              styles.filterTab,
              {
                backgroundColor: active
                  ? mobile
                    ? theme.surfacePressed
                    : theme.accent
                  : pressed
                    ? theme.surfacePressed
                    : mobile
                      ? 'transparent'
                      : Platform.OS === 'web'
                        ? theme.glass
                        : theme.surface,
                borderColor: active ? (mobile ? theme.accentSoft : theme.accent) : theme.glassBorder,
              },
            ]}
          >
            <Ionicons name={f.icon as keyof typeof Ionicons.glyphMap} size={14} color={active ? (mobile ? theme.accent : theme.onAccent) : theme.textSecondary} />
            <Text style={{ color: active ? (mobile ? theme.textPrimary : theme.onAccent) : theme.textSecondary, fontSize: 12.5, fontWeight: '700' }}>
              {f.label}
            </Text>
            {count > 0 ? (
              <View style={[styles.filterCount, { backgroundColor: active ? (mobile ? theme.accentSoft : 'rgba(0,0,0,0.16)') : theme.accentSoft }]}>
                <Text style={{ color: active ? (mobile ? theme.accent : theme.onAccent) : theme.accent, fontSize: 10, fontWeight: '800' }}>{count}</Text>
              </View>
            ) : null}
          </PressableScale>
        );
      })}
    </ScrollView>
  );
}

function FilterTabs({
  theme,
  filter,
  counts,
  total,
  onFilter,
  messageFilters,
  onMessageFilters,
  activeChatTitle,
}: {
  theme: ReturnType<typeof useTheme>;
  filter: SearchFilter;
  counts: Record<string, number>;
  total: number;
  onFilter: (f: SearchFilter) => void;
  messageFilters: MessageFilterState;
  onMessageFilters: React.Dispatch<React.SetStateAction<MessageFilterState>>;
  activeChatTitle: string;
}) {
  const reduced = useEffectiveReduceMotion();
  return (
    <View>
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      // На web ScrollView растягивается по высоте (flexGrow:1) и уводит
      // результаты поиска вниз — фиксируем высоту ленты фильтров.
      style={{ flexGrow: 0, flexShrink: 0 }}
      contentContainerStyle={{ gap: 6, paddingVertical: 6 }}
      keyboardShouldPersistTaps="handled"
    >
      {FILTERS.map((f) => {
        const count = f.key === 'all' ? total : counts[f.key] ?? 0;
        const active = filter === f.key;
        return (
          <MotiView
            key={f.key}
            animate={{ scale: active && !reduced ? 1.02 : 1 }}
            transition={reduced ? { type: 'timing', duration: 0 } : motion.pressSpring}
          >
            <Pressable
              onPress={() => onFilter(f.key)}
              accessibilityRole="button"
              accessibilityLabel={`${f.label}: ${count} результатов`}
              accessibilityState={{ selected: active }}
              style={({ pressed }) => [
                styles.filterTab,
                {
                  backgroundColor: active
                    ? theme.accent
                    : pressed
                      ? theme.surfacePressed
                      : Platform.OS === 'web'
                        ? theme.glass
                        : theme.surface,
                  borderColor: active ? theme.accent : theme.glassBorder,
                  ...(Platform.OS === 'web' && !active
                    ? ({ backdropFilter: 'blur(12px)' } as object)
                    : null),
                },
              ]}
            >
              <Ionicons name={f.icon} size={13} color={active ? theme.onAccent : theme.textSecondary} />
              <Text style={{ color: active ? theme.onAccent : theme.textSecondary, fontSize: 11.5, fontWeight: '700' }}>
                {f.label}
              </Text>
              {count > 0 ? (
                <View
                  style={[
                    styles.filterCount,
                    { backgroundColor: active ? 'rgba(0,0,0,0.16)' : theme.accentSoft },
                  ]}
                >
                  <Text style={{ color: active ? theme.onAccent : theme.accent, fontSize: 10, fontWeight: '800' }}>{count}</Text>
                </View>
              ) : null}
            </Pressable>
          </MotiView>
        );
      })}
    </ScrollView>
    {filter === 'messages' || (filter === 'all' && messageFiltersCount(messageFilters) > 0) ? (
      <MessageFilterChips
        theme={theme}
        filters={messageFilters}
        onChange={onMessageFilters}
        activeChatTitle={activeChatTitle}
      />
    ) : null}
    </View>
  );
}

/* ------------------------------------------- панель фильтров сообщений --- */

/**
 * Чипы фильтров поиска сообщений: свёрнутая строка-сводка + раскрывающаяся
 * панель (от, тип, дата, чат). Все изменения мгновенно перезапускают поиск
 * через состояние родителя.
 */
function MessageFilterChips({
  theme,
  filters,
  onChange,
  activeChatTitle,
}: {
  theme: ReturnType<typeof useTheme>;
  filters: MessageFilterState;
  onChange: React.Dispatch<React.SetStateAction<MessageFilterState>>;
  activeChatTitle: string;
}) {
  const [open, setOpen] = useState(false);
  const count = messageFiltersCount(filters);
  const kindLabel = MESSAGE_KIND_OPTIONS.find((o) => o.key === filters.kind)?.label ?? 'Любой';
  const dateLabel = MESSAGE_DATE_OPTIONS.find((o) => o.key === filters.date)?.label ?? 'Любая дата';

  const chip = (
    key: string,
    label: string,
    icon: keyof typeof Ionicons.glyphMap,
    active: boolean,
    onPress: () => void,
    onClear?: () => void,
  ) => (
    <Pressable
      key={key}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      style={({ pressed }) => [
        styles.messageFilterChip,
        {
          borderColor: active ? theme.accent : theme.glassBorder,
          backgroundColor: active ? theme.accentSoft : pressed ? theme.surfacePressed : 'transparent',
        },
      ]}
    >
      <Ionicons name={icon} size={12} color={active ? theme.accent : theme.textSecondary} />
      <Text numberOfLines={1} style={{ color: active ? theme.accent : theme.textSecondary, fontSize: 11.5, fontWeight: '700' }}>
        {label}
      </Text>
      {onClear ? (
        <Pressable onPress={onClear} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Сбросить: ${label}`}>
          <Ionicons name="close" size={12} color={active ? theme.accent : theme.textDisabled} />
        </Pressable>
      ) : null}
    </Pressable>
  );

  const optionChip = (
    key: string,
    label: string,
    icon: keyof typeof Ionicons.glyphMap,
    active: boolean,
    onPress: () => void,
  ) => (
    <Pressable
      key={key}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      style={({ pressed }) => [
        styles.messageFilterOption,
        {
          borderColor: active ? theme.accent : theme.line,
          backgroundColor: active ? theme.accentSoft : pressed ? theme.surfacePressed : theme.surface,
        },
      ]}
    >
      <Ionicons name={icon} size={13} color={active ? theme.accent : theme.textSecondary} />
      <Text style={{ color: active ? theme.accent : theme.textSecondary, fontSize: 12, fontWeight: '600' }}>{label}</Text>
    </Pressable>
  );

  return (
    <View style={{ paddingBottom: 4 }}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={{ flexGrow: 0, flexShrink: 0 }}
        contentContainerStyle={{ gap: 6, paddingVertical: 4 }}
        keyboardShouldPersistTaps="handled"
      >
        {chip('toggle', count ? `Фильтры · ${count}` : 'Фильтры', 'options-outline', open || count > 0, () => setOpen((v) => !v), count ? () => onChange(EMPTY_MESSAGE_FILTERS) : undefined)}
        {filters.from.trim() ? chip('from', `От: @${filters.from.trim().replace(/^@+/, '')}`, 'at-outline', true, () => setOpen(true), () => onChange((f) => ({ ...f, from: '' }))) : null}
        {filters.kind ? chip('kind', `Тип: ${kindLabel}`, 'funnel-outline', true, () => setOpen(true), () => onChange((f) => ({ ...f, kind: '' }))) : null}
        {filters.date !== 'any' ? chip('date', dateLabel, 'calendar-outline', true, () => setOpen(true), () => onChange((f) => ({ ...f, date: 'any' }))) : null}
        {filters.onlyActiveChat && activeChatTitle ? chip('chat', 'В этом чате', 'chatbubble-ellipses-outline', true, () => setOpen(true), () => onChange((f) => ({ ...f, onlyActiveChat: false }))) : null}
      </ScrollView>

      {open ? (
        <View style={[styles.messageFilterPanel, { borderColor: theme.line, backgroundColor: theme.surface }]}>
          <View style={[styles.messageFilterFrom, { borderColor: theme.line, backgroundColor: theme.background }]}>
            <Ionicons name="at-outline" size={14} color={theme.textSecondary} />
            <TextInput
              value={filters.from}
              onChangeText={(from) => onChange((f) => ({ ...f, from }))}
              placeholder="От: @username"
              placeholderTextColor={theme.textDisabled}
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel="Фильтр по отправителю"
              style={{ flex: 1, color: theme.textPrimary, fontSize: 13, paddingVertical: 6 }}
            />
            {filters.from ? (
              <Pressable onPress={() => onChange((f) => ({ ...f, from: '' }))} hitSlop={8} accessibilityRole="button" accessibilityLabel="Очистить отправителя">
                <Ionicons name="close-circle" size={15} color={theme.textDisabled} />
              </Pressable>
            ) : null}
          </View>

          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }} style={{ flexGrow: 0 }}>
            {MESSAGE_KIND_OPTIONS.map((o) =>
              optionChip(o.key || 'any', o.label, o.icon, filters.kind === o.key, () => onChange((f) => ({ ...f, kind: o.key }))),
            )}
          </ScrollView>

          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }} style={{ flexGrow: 0 }}>
            {MESSAGE_DATE_OPTIONS.map((o) =>
              optionChip(`date-${o.key}`, o.label, 'calendar-outline', filters.date === o.key, () => onChange((f) => ({ ...f, date: o.key }))),
            )}
            {activeChatTitle
              ? optionChip(
                  'scope-chat',
                  filters.onlyActiveChat ? 'Только этот чат' : 'Все чаты',
                  'chatbubble-ellipses-outline',
                  filters.onlyActiveChat,
                  () => onChange((f) => ({ ...f, onlyActiveChat: !f.onlyActiveChat })),
                )
              : null}
          </ScrollView>

          {filters.onlyActiveChat && activeChatTitle ? (
            <Text numberOfLines={1} style={{ color: theme.textSecondary, fontSize: 11.5 }}>
              Ищем в: {activeChatTitle}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function SearchResults({
  theme,
  reduced,
  search,
  activeQuery,
  queryTooShort,
  searching,
  noResults,
  total,
  rows,
  counts,
  filter,
  onFilter,
  messageFilters,
  onMessageFilters,
  activeChatTitle,
  selectedKey,
  onOpenRow,
  onOpenChat,
  myUsername,
  pinned,
  mutedSet,
  busyUser,
  messageLoading,
  messageProgress,
  meshSearching,
  onCreate,
  onMenuChat,
  onTogglePin,
  onToggleMute,
}: {
  theme: ReturnType<typeof useTheme>;
  reduced: boolean;
  search: string;
  activeQuery: string;
  queryTooShort: boolean;
  searching: boolean;
  noResults: boolean;
  total: number;
  rows: SearchRow[];
  counts: Record<string, number>;
  filter: SearchFilter;
  onFilter: (f: SearchFilter) => void;
  messageFilters: MessageFilterState;
  onMessageFilters: React.Dispatch<React.SetStateAction<MessageFilterState>>;
  /** Название открытого чата: чип «в этом чате» показываем только когда он есть. */
  activeChatTitle: string;
  selectedKey: string | null;
  onOpenRow: (row: SearchRow) => void;
  onOpenChat: (chat: Chat) => void;
  myUsername: string;
  pinned: Record<string, boolean>;
  mutedSet: Set<string>;
  busyUser: string;
  messageLoading: boolean;
  messageProgress: number;
  meshSearching: boolean;
  onCreate: () => void;
  onMenuChat: (chat: Chat, frame?: OverlayFrame) => void;
  onTogglePin: (id: string) => void;
  onToggleMute: (id: string) => void;
}) {
  // Нижний safe-area: список результатов уходит под док и home indicator.
  const insets = useLayoutInsets();
  if (queryTooShort) {
    return (
      <View style={{ flex: 1 }}>
        <View style={[styles.hintCard, { backgroundColor: theme.surface, borderColor: theme.line }]}>
          <Ionicons name="text-outline" size={18} color={theme.accent} />
          <Text style={{ color: theme.textSecondary, fontSize: 13 }}>
            Введите минимум 2 символа — иначе результатов слишком много.
          </Text>
        </View>
      </View>
    );
  }

  if (searching && total === 0) {
    return (
      <View style={{ flex: 1 }}>
        <FilterTabs
          theme={theme}
          filter={filter}
          counts={counts}
          total={total}
          onFilter={onFilter}
          messageFilters={messageFilters}
          onMessageFilters={onMessageFilters}
          activeChatTitle={activeChatTitle}
        />
        <SearchSkeleton theme={theme} />
      </View>
    );
  }

  if (noResults) {
    const canSearchMessages = filter === 'all';
    return (
      <View style={{ flex: 1 }}>
        <FilterTabs
          theme={theme}
          filter={filter}
          counts={counts}
          total={total}
          onFilter={onFilter}
          messageFilters={messageFilters}
          onMessageFilters={onMessageFilters}
          activeChatTitle={activeChatTitle}
        />
        <EmptyState
          icon="search-outline"
          title={canSearchMessages ? 'Среди чатов и людей не найдено' : 'Ничего не найдено'}
          subtitle={
            canSearchMessages
              ? `«${search.trim()}» может встречаться в сообщениях. Запустите поиск по тексту переписки.`
              : `По запросу «${search.trim()}» совпадений нет. Попробуйте @username или создайте чат.`
          }
          actionLabel={canSearchMessages ? 'Искать в сообщениях' : 'Создать чат'}
          onAction={canSearchMessages ? () => onFilter('messages') : onCreate}
        />
      </View>
    );
  }

  // В выбранной категории пусто, но в других есть совпадения.
  if (rows.length === 0) {
    return (
      <View style={{ flex: 1 }}>
        <FilterTabs
          theme={theme}
          filter={filter}
          counts={counts}
          total={total}
          onFilter={onFilter}
          messageFilters={messageFilters}
          onMessageFilters={onMessageFilters}
          activeChatTitle={activeChatTitle}
        />
        {searching ? (
          <SearchSkeleton theme={theme} />
        ) : (
          <View style={{ flex: 1 }}>
            <View style={[styles.hintCard, { backgroundColor: theme.surface, borderColor: theme.line }]}>
              <Ionicons name="filter-outline" size={18} color={theme.accent} />
              <Text style={{ color: theme.textSecondary, fontSize: 13, flex: 1 }}>
                В этой категории совпадений нет.
              </Text>
            </View>
            <Pressable
              onPress={() => onFilter('all')}
              accessibilityRole="button"
              accessibilityLabel="Показать все результаты"
              style={({ pressed }) => [
                styles.hintCard,
                { backgroundColor: pressed ? theme.surfacePressed : theme.accentSoft, borderColor: theme.accent },
              ]}
            >
              <Ionicons name="albums-outline" size={18} color={theme.accent} />
              <Text style={{ color: theme.accent, fontSize: 13, fontWeight: '700' }}>
                Показать все результаты ({total})
              </Text>
            </Pressable>
          </View>
        )}
      </View>
    );
  }

  return (
    <View style={{ flex: 1 }}>
      <FilterTabs
          theme={theme}
          filter={filter}
          counts={counts}
          total={total}
          onFilter={onFilter}
          messageFilters={messageFilters}
          onMessageFilters={onMessageFilters}
          activeChatTitle={activeChatTitle}
        />
      {meshSearching ? <MeshLoadingBar theme={theme} label="Поиск через kMesh…" /> : null}
      <FlashList
        data={rows}
        keyExtractor={(r, i) => `${rowKey(r)}-${i}`}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        estimatedItemSize={72}
        contentContainerStyle={{ paddingBottom: CONTENT_BOTTOM_PAD + insets.bottom }}
        renderItem={({ item }) => {
          if (item.kind === 'section') {
            return (
              <View>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 6, marginLeft: item.sub ? 10 : 0, marginTop: item.sub ? 4 : 0 }}>
                  <Text style={[styles.sectionTitle, item.sub ? { fontSize: 11, letterSpacing: 0.4 } : null, { color: theme.textSecondary }]}>
                    {item.sub ? `# ${item.title}` : item.title} · {item.count}
                  </Text>
                  {!item.sub && item.title === 'Сообщения' && messageLoading ? (
                    <Text style={{ color: theme.accent, fontSize: 10.5, fontWeight: '700' }}>
                      ищем… {Math.round(messageProgress * 100)}%
                    </Text>
                  ) : null}
                </View>
                {!item.sub && item.title === 'Сообщения' && messageLoading ? (
                  <View style={[styles.progressTrack, { backgroundColor: theme.accentSoft }]}>
                    <View
                      style={[
                        styles.progressFill,
                        { backgroundColor: theme.accent, width: `${Math.max(4, Math.round(messageProgress * 100))}%` },
                      ]}
                    />
                  </View>
                ) : null}
              </View>
            );
          }

          let content: React.ReactNode;
          if (item.kind === 'chat') {
            content = (
              <ChatRow
                chat={item.chat}
                title={titleOf(item.chat, myUsername)}
                myUsername={myUsername}
                unread={item.chat.unread}
                pinned={Boolean(pinned[item.chat.id])}
                muted={mutedSet.has(item.chat.id)}
                onOpen={() => onOpenChat(item.chat)}
                onMenu={(frame) => onMenuChat(item.chat, frame)}
              />
            );
          } else if (item.kind === 'user') {
            content = (
              <UserRow
                user={item.user}
                mutual={item.mutual}
                busy={busyUser === item.user.id}
                onPress={() => onOpenRow(item)}
              />
            );
          } else if (item.kind === 'group') {
            content = <GroupRow group={item.group} onPress={() => onOpenRow(item)} />;
          } else {
            content = (
              <MessageRow
                hit={item.hit}
                query={search.replace(/^@+/, '')}
                theme={theme}
                onPress={() => onOpenRow(item)}
              />
            );
          }

          const key = rowKey(item);
          const selected = selectedKey === key;
          return (
            <View
              style={[
                styles.searchRowWrap,
                selected
                  ? { backgroundColor: theme.accentSoft, borderColor: theme.accent }
                  : { backgroundColor: 'transparent', borderColor: 'transparent' },
              ]}
            >
              {content}
            </View>
          );
        }}
      />
    </View>
  );
}

function SearchSkeleton({ theme }: { theme: ReturnType<typeof useTheme> }) {
  return (
    <View style={{ gap: 8, marginTop: 6 }} accessibilityLabel="Загрузка результатов">
      {[0, 1, 2, 3, 4].map((i) => (
        <View
          key={i}
          style={[styles.skeletonRow, { backgroundColor: theme.surface, borderColor: theme.line }]}
        >
          <View style={[styles.skeletonAvatar, { backgroundColor: theme.surfacePressed }]} />
          <View style={{ flex: 1, gap: 7 }}>
            <View style={{ height: 11, width: `${58 + (i % 3) * 10}%`, borderRadius: 6, backgroundColor: theme.surfacePressed }} />
            <View style={{ height: 9, width: `${34 + (i % 2) * 16}%`, borderRadius: 6, backgroundColor: theme.line }} />
          </View>
        </View>
      ))}
    </View>
  );
}

/* ---------------------------------------------------------------- ряды */

export function ChatRow({
  chat,
  title,
  myUsername,
  unread,
  pinned,
  muted,
  selecting = false,
  selected = false,
  noWarmUp = false,
  pinnedBlock = false,
  onToggleSelect,
  onMenu,
  onOpen,
  pinnedMarker,
  swipeGesture,
}: {
  chat: Chat;
  title: string;
  myUsername: string;
  unread: number;
  pinned: boolean;
  muted: boolean;
  selecting?: boolean;
  selected?: boolean;
  /** Не подгружать чат при наведении (админка поддержки: наведение не должно вводить администратора в чат). */
  noWarmUp?: boolean;
  /** Строка блока закреплённых: мягкая подложка блока вместо прозрачного фона. */
  pinnedBlock?: boolean;
  onToggleSelect?: () => void;
  /** Меню чата; рамка строки в координатах окна приходит из долгого нажатия/правого клика. */
  onMenu?: (frame?: OverlayFrame) => void;
  onOpen: () => void;
  /**
   * Строка блока закреплённых: рисует справа статичный маркер закрепления
   * (перечёркнутая булавка). Это индикатор, а не кнопка: он не принимает тапы,
   * скрыт от скринридеров, а открепление живёт в свайпе и меню чата.
   */
  pinnedMarker?: boolean;
  /**
   * Пан-жест свайпа родителя (SwipeChatRow): тап/лонгпресс строки объявляются
   * simultaneous с ним, иначе внутренний распознаватель блокировал бы начало
   * свайпа. Без родителя-свайпа (wide/selecting/архив/поиск) — undefined.
   */
  swipeGesture?: GestureType;
}) {
  const theme = useTheme();
  const qc = useQueryClient();
  // Мобильная плотность (Telegram): squircle-аватарка и компактная строка.
  // На широком экране — прежние метрики и радиус 14, пиксель-в-пиксель.
  const wide = useIsWide();
  const mobileCompact = !wide;
  // Тот же squircle-пропорциональный радиус для собственных плиток saved/support:
  // 54px × 0.33 ≈ 18 (как у Avatar при squircle), на ПК — прежние 14.
  const tileRadius = mobileCompact ? Math.round(54 * 0.33) : 14;
  // Открытый сейчас чат подсвечивается (ПК: список остаётся рядом с диалогом).
  const pathname = usePathname();
  const href = chatHref(chat, myUsername);
  const active = !selecting && Boolean(pathname) && (pathname === href || pathname.startsWith(`${href}/`));
  // Рамка строки для меню удержания: карточка растёт от строки, а не по центру экрана.
  const rowRef = useRef<View>(null);
  // Тёплый старт: наведение/нажатие заранее подтягивает метаданные и историю.
  const warmUp = React.useCallback(() => {
    if (noWarmUp) return;
    void prefetchChat(qc, chat);
  }, [qc, chat, noWarmUp]);
  // Стабильная обёртка для ворклета жеста: сам warmUp меняется вместе с чатом,
  // а жест не должен пересоздаваться на каждый рендер строки.
  const warmUpRef = useRef(warmUp);
  warmUpRef.current = warmUp;
  const warmUpOnPress = React.useCallback(() => {
    warmUpRef.current();
  }, []);
  const peer = peerOf(chat, myUsername);
  const openingRef = React.useRef(false);
  const localPreview = useStore((s) => s.chatPreviews[chat.id]);
  // Черновик (> превью последнего сообщения, как в Telegram): локальный pending
  // или синхронизированный с другого устройства; нет ключа — «голое» «Черновик».
  const draftVersion = React.useSyncExternalStore(
    subscribeDraftPreviews,
    getDraftPreviewVersion,
    getDraftPreviewVersion,
  );
  void draftVersion;
  const draftPreview = getDraftPreview(chat.id);
  const last = chat.lastMessage as
    | (NonNullable<Chat['lastMessage']> & { text?: string; delivered?: boolean; read?: boolean })
    | null;
  // Расшифрованный текст последнего сообщения берём из локального превью:
  // сервер отдаёт только метаданные (kind/sender/time).
  const freshPreview =
    localPreview &&
    (!last ||
      localPreview.id === last.id ||
      new Date(localPreview.at).getTime() >= new Date(last.createdAt).getTime())
      ? localPreview
      : null;
  const mineLast = Boolean(freshPreview?.mine || last?.senderUsername === myUsername);
  const rawPreview = freshPreview?.text || (typeof last?.text === 'string' ? last.text : '');
  const mediaKind = freshPreview?.kind ?? last?.kind ?? '';
  // Тип последнего сообщения для иконки превью. MIME/имени файла в превью и
  // lastMessage нет, поэтому «медиа» остаётся обобщённым — точнее не врём.
  let previewIcon: keyof typeof Ionicons.glyphMap | null = null;
  let body: string;
  if (parseStickerText(rawPreview) || mediaKind === 'sticker') {
    previewIcon = 'happy-outline';
    body = stickerFallback(rawPreview) || 'Стикер';
  } else if (rawPreview.trim() === VOICE_LABEL || mediaKind === 'voice') {
    previewIcon = 'mic-outline';
    body = VOICE_LABEL;
  } else if (rawPreview.trim()) {
    body = stickerFallback(rawPreview);
  } else if (last || freshPreview) {
    if (mediaKind === 'media') {
      previewIcon = 'image-outline';
      body = 'Медиа';
    } else if (mediaKind === 'photo' || mediaKind === 'image') {
      previewIcon = 'image-outline';
      body = 'Фото';
    } else if (mediaKind === 'gif') {
      previewIcon = 'images-outline';
      body = 'GIF';
    } else if (mediaKind === 'file') {
      previewIcon = 'document-outline';
      body = 'Файл';
    } else {
      body = 'Сообщение';
    }
  } else if (chat.type === 'channel') {
    body = 'нет постов';
  } else if (chat.type === 'support') {
    body = 'Напишите нам, если у вас есть вопросы';
  } else {
    body = 'нет сообщений';
  }
  // В группах показываем отправителя, но только когда превью точно от lastMessage.
  const groupSender =
    !mineLast && chat.type === 'group' && last && (!freshPreview || freshPreview.id === last.id)
      ? chat.members?.find((m) => m.username === last.senderUsername)?.displayName || last.senderUsername
      : '';
  const preview = `${mineLast ? 'Вы: ' : groupSender ? `${groupSender}: ` : ''}${body}`;
  // Черновик приоритетнее последнего сообщения и не зависит от его давности:
  // отправка с любого устройства удаляет черновик на Hub, поэтому живой
  // черновик по определению ещё не отправлен.
  if (draftPreview) previewIcon = null;
  const draftBody = draftPreview?.text ? draftPreview.text.replace(/\s+/g, ' ').trim() : '';
  const timeStr = last ? timeAgo(last.createdAt) : '';
  const pendingRequests = chat.pendingRequests ?? 0;
  const showRequests = pendingRequests > 0 && hasRight(chat, myUsername, 'manageRequests');
  const peerIsBot = chat.type === 'direct' && api.isBotFlag(peer);
  const online = !peerIsBot && Boolean(peer?.moduleOnline);
  const showChecks =
    Boolean(last && last.senderUsername === myUsername) &&
    (typeof last?.delivered === 'boolean' || typeof last?.read === 'boolean');
  // Telegram: в группе при непрочитанном @упоминании вместо счётчика — "@".
  // В личных чатах упоминание не отделяем: там и так всё адресовано тебе.
  const hasMention = unread > 0 && chat.type !== 'direct' && Number(chat.unreadMentions ?? 0) > 0;

  const handleOpen = () => {
    // FLIP-переход аватарки строки в шапку диалога убран: аватарка «прыгала»
    // при открытии, а двойная анимация (переход экрана + полёт аватарки)
    // только усиливала ощущение рванья. Открытие чата анимирует стек.
    onOpen();
  };

  const webMenu =
    Platform.OS === 'web' && onMenu
      ? ({
          onContextMenu: (e: { preventDefault?: () => void }) => {
            e.preventDefault?.();
            const node = rowRef.current;
            if (node) node.measureInWindow((x, y, width, height) => onMenu?.({ x, y, width, height }));
            else onMenu?.();
          },
        } as object)
      : {};

  /* Жесты строки (RNGH) вместо Pressable onPress/onLongPress: тап открывается
   * по отпусканию (maxDistance 10 — уехал палец/скролл листа, тап отменён),
   * лонгпресс (320мс, как прежний delayLongPress) — меню; Exclusive: что первым
   * активировалось, то и работает. simultaneousWithExternalGesture(swipePan):
   * внешний свайп родителя стартует свободно, а внутренний тап при горизонтальном
   * уводе отменяется по maxDistance. Подсветка — shared value: Began/Start → 1,
   * Finalize (End/Cancel/Fail) → 0, поэтому скролл FlashList больше не оставляет
   * строку подсвеченной «нажатой», как прежний Pressable pressed. Pressable ниже —
   * только хост доступности/ховера (pressed-состояние не используется). */
  const haptics = useHaptics();
  const hapticsRef = useRef(haptics);
  hapticsRef.current = haptics;
  const rowActionRef = useRef({ selecting, onToggleSelect, onMenu, handleOpen });
  rowActionRef.current = { selecting, onToggleSelect, onMenu, handleOpen };
  const runRowTap = useCallback(() => {
    hapticsRef.current.tap();
    const a = rowActionRef.current;
    if (a.selecting) a.onToggleSelect?.();
    else a.handleOpen();
  }, []);
  const runRowLongPress = useCallback(() => {
    const a = rowActionRef.current;
    if (a.selecting) {
      a.onToggleSelect?.();
      return;
    }
    const node = rowRef.current;
    if (node) node.measureInWindow((x, y, width, height) => a.onMenu?.({ x, y, width, height }));
    else a.onMenu?.();
  }, []);
  const pressSV = useSharedValue(0);
  // Переиспользование ячейки FlashList: подсветка чужой строки не наследуется.
  // pathname — смена маршрута (открылся/закрылся диалог): гасим подсветку сразу,
  // не дожидаясь, пока размонтированный/отложенный onFinalize её догонит.
  useEffect(() => {
    pressSV.value = 0;
  }, [chat.id, pathname, pressSV]);
  const rowGesture = useMemo(() => {
    const tap = Gesture.Tap()
      .maxDistance(10)
      .shouldCancelWhenOutside(true)
      .onBegin(() => {
        pressSV.value = withTiming(1, { duration: 90 });
        // Префетч уже на касании, а не после router.push: к монтированию
        // диалога данные и ключ в полёте (native).
        runOnJS(warmUpOnPress)();
      })
      .onEnd((_event, success) => {
        if (!success) return;
        // Сброс ДО навигации: onEnd выполняется на UI-потоке в тот же кадр,
        // а runOnJS(runRowTap) запускает measureInWindow/router.push, после
        // которых JS-поток занят монтированием диалога. Раньше затухание
        // 130мс стартовало из onFinalize уже после этой занятости, и при
        // возврате строка ещё ~0.5с выглядела нажатой.
        pressSV.value = 0;
        runOnJS(runRowTap)();
      })
      .onFinalize(() => {
        // Плавное затухание — только для отменённого/незавершённого жеста.
        if (pressSV.value > 0) pressSV.value = withTiming(0, { duration: 130 });
      });
    const longPress = Gesture.LongPress()
      .minDuration(320)
      .maxDistance(12)
      .shouldCancelWhenOutside(true)
      .onStart(() => {
        pressSV.value = withTiming(1, { duration: 90 });
        runOnJS(runRowLongPress)();
      })
      .onFinalize(() => {
        pressSV.value = withTiming(0, { duration: 130 });
      });
    // simultaneousWithExternalGesture — на обоих жестах до Exclusive (у ExclusiveGesture метода нет):
    // свайп родителя не блокируется ни тапом, ни лонгпрессом; увод >maxDistance отменяет их сам.
    const tapExt = swipeGesture ? tap.simultaneousWithExternalGesture(swipeGesture) : tap;
    const longPressExt = swipeGesture ? longPress.simultaneousWithExternalGesture(swipeGesture) : longPress;
    return Gesture.Exclusive(longPressExt, tapExt);
  }, [pressSV, runRowTap, runRowLongPress, warmUpOnPress, swipeGesture]);
  const pressOverlayStyle = useAnimatedStyle(() => ({ opacity: pressSV.value }));

  return (
    // Оболочка: строка и кнопка открепления - соседи. Кнопка не вложена в
    // доступный Pressable строки (иначе VoiceOver на iOS не увидел бы её).
    <View>
    <Pressable
      onHoverIn={warmUp}
      accessibilityRole="button"
      accessibilityLabel={`${selecting ? (selected ? 'Снять выбор с ' : 'Выбрать ') : 'Открыть '}${title}${
        hasMention ? ', непрочитанное упоминание' : unread ? `, непрочитанных ${unread}` : ''
      }${muted ? ', без звука' : ''}${pinned ? ', закреплён' : ''}`}
      accessibilityHint={selecting ? 'Долгое нажатие — выбрать чат' : onMenu ? 'Долгое нажатие — меню чата' : undefined}
      {...(webMenu as {})}
    >
      {({ hovered }) => (
        <GestureDetector gesture={rowGesture}>
          <View
            ref={rowRef}
            collapsable={false}
            style={[
              styles.row,
              {
                backgroundColor: selected || active
                  ? theme.accentSoft
                  : hovered
                    ? theme.surface
                    : pinnedBlock
                      ? pinnedSurface(theme.dark)
                      : 'transparent',
                // Граница всегда 1px (прозрачная у неактивных): переключение подсветки
                // не двигает содержимое строки.
                borderWidth: 1,
                borderColor: active || selected ? theme.accent : 'transparent',
                borderRadius: active || selected ? 16 : 0,
                overflow: active || selected ? 'hidden' : undefined,
                // Компактно только на мобильном: 54px аватар + 2×7 padding = 68px строка
                // (было 74px при minHeight 74 и paddingVertical 10 из styles.row).
                ...(mobileCompact ? { paddingVertical: 7, minHeight: 68 } : null),
                // Место под статичный маркер закрепления (30px + отступы) в блоке закреплённых.
                ...(pinnedMarker ? { paddingRight: 46 } : null),
                ...(Platform.OS === 'web' ? ({ cursor: 'pointer' } as object) : null),
              },
            ]}
          >
            {/* Жестовая подсветка нажатия: тёмная тема — осветление белым 5%, светлая — затемнение чёрным 4%. */}
            <Reanimated.View
              pointerEvents="none"
              style={[
                styles.pressOverlay,
                {
                  backgroundColor: theme.dark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.04)',
                  borderRadius: active || selected ? 16 : 0,
                },
                pressOverlayStyle,
              ]}
            />
      {selecting ? (
        <View
          style={[
            styles.checkbox,
            {
              backgroundColor: selected ? theme.accent : 'transparent',
              borderColor: selected ? theme.accent : theme.textDisabled,
            },
          ]}
        >
          {selected ? <Ionicons name="checkmark" size={14} color={theme.onAccent} /> : null}
        </View>
      ) : null}

      <View style={{ width: 54, height: 54 }}>
        <View>
          {chat.type === 'support' ? (
            <SupportAvatar size={54} radius={tileRadius} />
          ) : chat.type === 'saved' ? (
            <View
              style={{
                width: 54,
                height: 54,
                borderRadius: tileRadius,
                backgroundColor: theme.accentSoft,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Ionicons name="bookmark" size={24} color={theme.accent} />
            </View>
          ) : (
            <Avatar
              name={title}
              size={54}
              radius={mobileCompact ? undefined : 14}
              squircle={mobileCompact}
              hasModule={false}
              moduleOnline={peerIsBot ? undefined : peer?.moduleOnline}
              avatar={peer?.avatar ?? chat.avatar ?? null}
            />
          )}
        </View>
        {chat.type === 'support' || chat.type === 'saved' ? null : chat.type !== 'direct' ? (
          <View style={[styles.typeBadge, { backgroundColor: theme.surfacePressed, borderColor: theme.background }]}>
            <Ionicons name={chat.type === 'channel' ? 'megaphone' : 'people'} size={12} color={theme.textPrimary} />
          </View>
        ) : online ? (
          <View style={[styles.onlineDot, { backgroundColor: theme.success, borderColor: theme.background }]} />
        ) : null}
      </View>

      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 1, minWidth: 0 }}>
            <Text
              style={{
                color: muted && !unread ? theme.textSecondary : theme.textPrimary,
                fontWeight: unread ? '700' : '600',
                fontSize: 17,
                flexShrink: 1,
              }}
              numberOfLines={1}
              ellipsizeMode="tail"
            >
              {title}
            </Text>
            {peerIsBot ? <BotBadge /> : null}
            {muted ? <Ionicons name="notifications-off" size={12} color={theme.textDisabled} /> : null}
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3, flexShrink: 0 }}>
            {showChecks ? (
              <Ionicons
                name={last?.read ? 'checkmark-done' : 'checkmark'}
                size={13}
                color={last?.read ? theme.success : theme.textDisabled}
              />
            ) : null}
            <Text
              style={{
                color: muted ? theme.textDisabled : unread ? theme.accent : theme.textSecondary,
                fontSize: 13,
                fontVariant: ['tabular-nums'] as never,
                minWidth: 38,
                textAlign: 'right',
              }}
              numberOfLines={1}
            >
              {timeStr}
            </Text>
          </View>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 3 }}>
          {previewIcon ? (
            <Ionicons name={previewIcon} size={14} color={theme.textSecondary} style={{ flexShrink: 0 }} />
          ) : null}
          <Text
            style={{
              color: muted ? theme.textDisabled : unread ? theme.textPrimary : theme.textSecondary,
              fontSize: 14,
              fontWeight: unread ? '600' : '400',
              flex: 1,
              minWidth: 0,
            }}
            numberOfLines={1}
            ellipsizeMode="tail"
          >
            {draftPreview ? (
              <>
                <Text style={{ color: theme.accent, fontWeight: '600' }}>
                  {draftBody ? 'Черновик:' : 'Черновик'}
                </Text>
                {draftBody ? ` ${draftBody}` : ''}
              </>
            ) : (
              preview
            )}
          </Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            {showRequests ? (
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 3,
                  backgroundColor: theme.surfacePressed,
                  borderRadius: 11,
                  paddingHorizontal: 7,
                  height: 22,
                }}
              >
                <Ionicons name="mail-unread" size={10} color={theme.warning} />
                <Text style={{ color: theme.warning, fontSize: 10.5, fontWeight: '700' }}>{pendingRequests}</Text>
              </View>
            ) : null}
            {unread > 0 ? (
              <View
                style={{
                  backgroundColor: muted ? theme.surfacePressed : theme.accent,
                  borderRadius: 11,
                  minWidth: 22,
                  height: 22,
                  paddingHorizontal: 6,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Text style={{ color: muted ? theme.textSecondary : theme.onAccent, fontSize: 12, fontWeight: '700' }}>
                  {hasMention ? '@' : unread > 99 ? '99+' : unread}
                </Text>
              </View>
            ) : null}
            {/* В блоке закреплённых булавку заменяет статичный маркер справа. */}
            {pinned && !pinnedMarker ? (
              <Ionicons name="pin" size={15} color={theme.textSecondary} style={styles.pinTilt} />
            ) : null}
          </View>
        </View>
      </View>
      {/* Волосяная линия между строками: на мобильном — отступ от левого края аватарки
          (padding 12 + аватарка 54 + gap 12 = 78; в мультивыборе аватарку сдвигает
          чекбокс 22 + gap 12 → 112). На ПК left остаётся базовым (78) из rowDivider.
          В блоке закреплённых линий нет: блок отделён только полосой и радиусами. */}
      {pinnedBlock ? null : (
        <View
          pointerEvents="none"
          style={[
            styles.rowDivider,
            { backgroundColor: theme.line },
            ...(mobileCompact ? [{ left: selecting ? 112 : 78 }] : []),
          ]}
        />
      )}
          </View>
        </GestureDetector>
      )}
    </Pressable>
    {/* Статичный маркер закрепления - сосед доступного Pressable строки.
        Это индикатор, а не действие: тапы не принимает (pointerEvents none),
        скрыт от скринридеров; место под него зарезервировано paddingRight
        строки (pinnedMarker выше). Открепление - свайп или меню чата. */}
    {pinnedMarker ? (
      <View
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={styles.pinMarkerHost}
      >
        <View style={styles.pinMarker}>
          <Ionicons name="pin" size={15} color={theme.textSecondary} style={styles.pinTilt} />
          <View style={[styles.pinMarkerSlash, { backgroundColor: theme.textSecondary }]} />
        </View>
      </View>
    ) : null}
    </View>
  );
}

function GroupRow({ group, onPress }: { group: GroupSearchItem; onPress: () => void }) {
  const theme = useTheme();
  const vis = normalizeVisibility(group.visibility);
  const isChannel = group.type === 'channel';
  return (
    <PressableScale
      pressedScale={0.985}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${isChannel ? 'Канал' : 'Группа'} ${group.title}, ${visibilityLabel(vis, isChannel ? 'channel' : 'group')}, ${group.membersCount} участников`}
      style={({ pressed }) => [
        styles.row,
        { backgroundColor: pressed ? theme.surfacePressed : theme.surface, borderColor: theme.line },
      ]}
    >
      <Avatar name={group.title} size={48} hasModule={false} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ color: theme.textPrimary, fontWeight: '600', fontSize: 15 }} numberOfLines={1}>
          {group.title}
        </Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 2 }}>
          <Ionicons
            name={vis === 'private' ? 'key-outline' : vis === 'closed' ? 'shield-half-outline' : 'globe-outline'}
            size={11}
            color={theme.textSecondary}
          />
          <Text style={{ color: theme.textSecondary, fontSize: 12 }} numberOfLines={1}>
            {visibilityLabel(vis, isChannel ? 'channel' : 'group')} · {group.membersCount} участников
          </Text>
        </View>
      </View>
      <View
        style={{
          backgroundColor: group.joined ? theme.accentSoft : theme.surfacePressed,
          borderRadius: 999,
          paddingHorizontal: 9,
          paddingVertical: 4,
        }}
      >
        <Text style={{ color: group.joined ? theme.accent : theme.textSecondary, fontSize: 10.5, fontWeight: '700' }}>
          {group.joined ? 'Открыть' : isChannel ? 'Подписаться' : 'Вступить'}
        </Text>
      </View>
      <Ionicons name="chevron-forward" size={16} color={theme.textDisabled} />
    </PressableScale>
  );
}

function UserRow({
  user,
  mutual,
  busy,
  onPress,
}: {
  user: SearchUser;
  mutual: number;
  busy: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  const userIsBot = api.isBotFlag(user);
  const online = !userIsBot && Boolean(user.moduleOnline);
  return (
    <PressableScale
      pressedScale={0.985}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`Написать ${user.displayName}, @${user.username}${userIsBot ? ', бот' : ''}`}
      style={({ pressed }) => [
        styles.row,
        { backgroundColor: pressed ? theme.surfacePressed : theme.surface, borderColor: theme.line },
      ]}
    >
      <View style={{ width: 48, height: 48 }}>
        <Avatar
          name={user.displayName || user.username}
          size={48}
          hasModule={false}
          moduleOnline={userIsBot ? undefined : user.moduleOnline}
          avatar={user.avatar}
        />
        {online ? <View style={[styles.onlineDot, { backgroundColor: theme.success, borderColor: theme.background }]} /> : null}
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Text style={{ color: theme.textPrimary, fontWeight: '600', fontSize: 15, flexShrink: 1 }} numberOfLines={1}>
            {user.displayName || user.username}
          </Text>
          {userIsBot ? <BotBadge /> : null}
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 }}>
          <Text style={{ color: theme.textSecondary, fontSize: 12.5 }} numberOfLines={1}>
            @{user.username}
          </Text>
          {online ? <Text style={{ color: theme.success, fontSize: 11, fontWeight: '700' }}>онлайн</Text> : null}
          {mutual > 0 ? (
            <Text style={{ color: theme.textDisabled, fontSize: 11.5 }} numberOfLines={1}>
              · {mutual} общих групп
            </Text>
          ) : null}
        </View>
      </View>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 4,
          backgroundColor: theme.accentSoft,
          borderRadius: 999,
          paddingHorizontal: 10,
          paddingVertical: 5,
          opacity: busy ? 0.5 : 1,
        }}
      >
        <Ionicons name={busy ? 'time-outline' : 'chatbubble-outline'} size={12} color={theme.accent} />
        <Text style={{ color: theme.accent, fontSize: 11, fontWeight: '700' }}>{busy ? 'Открываем' : 'Написать'}</Text>
      </View>
    </PressableScale>
  );
}

function MessageRow({
  hit,
  query,
  theme,
  onPress,
}: {
  hit: MessageSearchHit;
  query: string;
  theme: ReturnType<typeof useTheme>;
  onPress: () => void;
}) {
  const message = hit.message;
  const text = previewTextOf(message) || (message.file?.name ? `Файл: ${message.file.name}` : 'Медиа-сообщение');
  return (
    <PressableScale
      pressedScale={0.985}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`Сообщение в ${hit.chatTitle} от ${message.senderUsername}`}
      style={({ pressed }) => [
        styles.row,
        { backgroundColor: pressed ? theme.surfacePressed : theme.surface, borderColor: theme.line },
      ]}
    >
      <Avatar name={hit.chatTitle} size={48} hasModule={false} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <Text style={{ color: theme.textPrimary, fontWeight: '600', fontSize: 14 }} numberOfLines={1}>
            {hit.chatTitle}
          </Text>
          <Text style={{ color: theme.textDisabled, fontSize: 11 }}>{timeAgo(message.createdAt)}</Text>
        </View>
        <Text style={{ color: theme.textSecondary, fontSize: 11.5, marginTop: 1 }} numberOfLines={1}>
          {message.mine ? 'Вы' : `@${message.senderUsername}`}
        </Text>
        <Highlight
          text={text}
          query={query}
          color={theme.textSecondary}
          accent={theme.accent}
          accentSoft={theme.accentSoft}
          numberOfLines={2}
        />
      </View>
    </PressableScale>
  );
}

/* --------------------------------------------------------------- архив */

function ArchiveSection({
  theme,
  reduced,
  open,
  onToggle,
  chats,
  myUsername,
  mutedSet,
  pinned,
  onOpen,
  onMenu,
}: {
  theme: ReturnType<typeof useTheme>;
  reduced: boolean;
  open: boolean;
  onToggle: () => void;
  chats: Chat[];
  myUsername: string;
  mutedSet: Set<string>;
  pinned: Record<string, boolean>;
  onOpen: (chat: Chat) => void;
  onMenu: (chat: Chat, frame?: OverlayFrame) => void;
}) {
  return (
    <View style={{ marginTop: 16 }}>
      <Pressable
        onPress={onToggle}
        accessibilityRole="button"
        accessibilityLabel={`${open ? 'Свернуть' : 'Развернуть'} архив, ${chats.length} чатов`}
        style={({ pressed }) => [
          styles.archiveHead,
          { backgroundColor: pressed ? theme.surfacePressed : theme.surface, borderColor: theme.line },
        ]}
      >
        <Ionicons name="archive-outline" size={17} color={theme.textSecondary} />
        <Text style={{ color: theme.textSecondary, fontSize: 12, fontWeight: '800', letterSpacing: 0.6, flex: 1 }}>
          АРХИВ · {chats.length}
        </Text>
        <MotiView animate={{ rotate: open ? '90deg' : '0deg' }} transition={reduced ? { type: 'timing', duration: 0 } : motion.quick}>
          <Ionicons name="chevron-forward" size={16} color={theme.textDisabled} />
        </MotiView>
      </Pressable>
      {open ? (
        <View style={{ gap: 6, marginTop: 6 }}>
          {chats.map((chat) => (
            <ChatRow
              key={chat.id}
              chat={chat}
              title={titleOf(chat, myUsername)}
              myUsername={myUsername}
              unread={chat.unread}
              pinned={Boolean(pinned[chat.id])}
              muted={mutedSet.has(chat.id)}
              onOpen={() => onOpen(chat)}
              onMenu={(frame) => onMenu(chat, frame)}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

/* ---------------------------------------------------------- онбординг */

function OnboardingCard() {
  const theme = useTheme();
  const reduced = useEffectiveReduceMotion();
  const allItems = [
    { key: 'chat', icon: 'chatbubbles-outline' as const, title: 'Чат', text: 'Начните переписку', href: '/compose?mode=direct' },
    { key: 'module', icon: 'hardware-chip-outline' as const, title: 'Модуль', text: 'ESP32 по BLE', href: '/modules' },
  ];
  const items = allItems;
  return (
    <MotiView
      from={reduced ? { opacity: 0 } : { opacity: 0, translateY: 12 }}
      animate={{ opacity: 1, translateY: 0 }}
      transition={{ type: 'timing', duration: reduced ? 0 : 240, delay: reduced ? 0 : 80 }}
      style={[
        styles.onboarding,
        {
          backgroundColor: theme.glass,
          borderColor: theme.glassBorder,
          ...(Platform.OS === 'web' ? ({ backdropFilter: 'blur(14px)' } as object) : null),
        },
      ]}
    >
      <Text style={{ color: theme.textPrimary, fontWeight: '700', fontSize: 13.5, marginBottom: 8 }}>С чего начать</Text>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {items.map((item) => (
          <Pressable
            key={item.key}
            onPress={() => router.push(item.href as never)}
            accessibilityRole="button"
            accessibilityLabel={`${item.title}: ${item.text}`}
            style={({ pressed }) => [
              styles.onboardingTile,
              { backgroundColor: theme.surface, borderColor: theme.line, opacity: pressed ? 0.75 : 1 },
            ]}
          >
            <Ionicons name={item.icon} size={18} color={theme.accent} />
            <Text style={{ color: theme.textPrimary, fontSize: 12, fontWeight: '600', marginTop: 4 }}>{item.title}</Text>
            <Text style={{ color: theme.textSecondary, fontSize: 10.5, marginTop: 1, textAlign: 'center' }}>{item.text}</Text>
          </Pressable>
        ))}
      </View>
    </MotiView>
  );
}

/* --------------------------------------------------------------- стили */

const styles = StyleSheet.create({
  // Верхний стек — прозрачный оверлей над списком. zIndex/elevation выше
  // строк: шапка остаётся кликабельной, а список уезжает под неё.
  topChrome: { position: 'relative', zIndex: 70, elevation: 70, flexShrink: 0 },
  listPane: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', marginBottom: 10, minHeight: 44, position: 'relative', backgroundColor: 'transparent', zIndex: 70, elevation: 70 },
  // Стеклянная полоса группирует ⋯, поиск и «+»; низкая заливка (6% белого)
  // оставляет строки списка читаемыми под размытием.
  headerGlass: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 6, paddingVertical: 4, minWidth: 0 },
  mobileHeader: { flexDirection: 'column', alignItems: 'stretch', marginBottom: 4 },
  searchLayer: { position: 'absolute', left: -16, right: -16, bottom: -200, zIndex: 65, elevation: 65, paddingHorizontal: 16, paddingTop: 2 },
  // Телефон: корень уже выдвинут на 6px (инсет 10), поэтому слой поиска доходит
  // ровно до краёв экрана, а его контент садится на те же 10px, что шапка/строки.
  mobileSearchLayer: { left: -10, right: -10, paddingHorizontal: 10 },
  // Подложка результатов поиска: full-bleed по горизонтали в пределах слоя
  // (слой уже вынесен за поля на 16/10px, см. searchLayer), вертикально — вся
  // высота слоя (доходит до низа экрана и под док). Цвет и прозрачность
  // задаются на месте: theme.background, 0.95 в тёмной / 0.97 в светлой теме.
  searchResultsBackdrop: { position: 'absolute', top: 0, bottom: 0, left: -16, right: -16 },
  searchResultsBackdropMobile: { left: -10, right: -10 },
  headerTitle: { height: 44, justifyContent: 'center', overflow: 'hidden' },
  headerTitleText: { fontSize: 28, fontWeight: '700', letterSpacing: -0.6 },
  // Ширина = ширине кнопки «+» (48): внутренний отступ кнопки не участвует в
  // раскладке ряда, поэтому зазоры слева и справа от поиска одинаковые (gap: 8).
  headerCreate: { width: 48, height: 48, justifyContent: 'center', overflow: 'hidden', alignItems: 'flex-end' },
  searchHost: { flex: 1, position: 'relative', zIndex: 40 },
  headerHistory: { position: 'absolute', top: 46, left: 0, right: 0, zIndex: 50 },
  searchOverlay: {
    position: 'absolute',
    left: -16,
    right: -16,
    top: 56,
    bottom: -160,
    zIndex: 60,
    paddingHorizontal: 16,
    paddingTop: 2,
  },
  bottomFade: {
    position: 'absolute',
    left: -16,
    right: -16,
    bottom: -160,
    height: 230,
    zIndex: 40,
  },
  sectionTitle: {
    fontSize: 11,
    marginTop: 14,
    marginBottom: 6,
    paddingHorizontal: 6,
    fontWeight: '700',
    letterSpacing: 0.7,
    textTransform: 'uppercase',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 0,
    borderWidth: 0,
    minHeight: 74,
    position: 'relative',
  },
  rowDivider: {
    position: 'absolute',
    left: 78,
    right: 12,
    bottom: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(255,255,255,0.08)',
  },
  pressOverlay: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  staticRow: { marginBottom: 0 },
  swipeWrap: { marginBottom: 0, borderRadius: 0, overflow: 'hidden', position: 'relative' },
  // Прозрачная зона: кнопки центрированы по высоте, прижаты вправо с отступом
  // 10px и зазорами 8px — между сквирклами виден фон списка.
  swipeActions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: SWIPE_BUTTON_GAP,
    paddingRight: SWIPE_RIGHT_PAD,
    height: '100%',
  },
  swipeActionSlot: { width: SWIPE_BUTTON_W, height: SWIPE_BUTTON_H },
  swipeAction: {
    width: SWIPE_BUTTON_W,
    height: SWIPE_BUTTON_H,
    borderRadius: SWIPE_BUTTON_RADIUS,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
    overflow: 'hidden',
  },
  swipePinGlow: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, borderRadius: SWIPE_BUTTON_RADIUS },
  onboarding: { marginHorizontal: 24, marginBottom: 24, padding: 14, borderRadius: 18, borderWidth: 1 },
  onboardingTile: { flex: 1, alignItems: 'center', paddingVertical: 10, paddingHorizontal: 6, borderRadius: 14, borderWidth: 1, minHeight: 76 },
  typeBadge: {
    position: 'absolute',
    left: -2,
    bottom: -2,
    width: 18,
    height: 18,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
  },
  onlineDot: {
    position: 'absolute',
    right: 1,
    bottom: 1,
    width: 12,
    height: 12,
    borderRadius: 999,
    borderWidth: 2,
  },
  checkbox: { width: 22, height: 22, borderRadius: 999, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 12,
    height: 42,
    gap: 7,
  },
  searchInput: { flex: 1, paddingVertical: 0, fontSize: 15 },
  searchClear: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  historyChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 4,
    maxWidth: 180,
  },
  historyPanel: {
    position: 'absolute',
    top: 50,
    left: 0,
    right: 0,
    borderWidth: 1,
    borderRadius: 16,
    padding: 6,
    zIndex: 60,
    elevation: 12,
    overflow: 'hidden',
  },
  historyHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 6,
    paddingTop: 3,
    paddingBottom: 5,
  },
  historyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    borderRadius: 12,
    paddingHorizontal: 6,
    paddingVertical: 7,
    minHeight: 46,
  },
  historyRemove: { width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  filterTab: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
    minHeight: 36,
  },
  filterCount: { borderRadius: 999, paddingHorizontal: 4, minWidth: 15, alignItems: 'center' },
  messageFilterChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 4,
    maxWidth: 220,
  },
  messageFilterOption: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  messageFilterPanel: {
    borderWidth: 1,
    borderRadius: 14,
    padding: 10,
    gap: 8,
    marginTop: 2,
    marginBottom: 4,
  },
  messageFilterFrom: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 9,
  },
  hintCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    marginTop: 6,
  },
  progressTrack: { height: 3, borderRadius: 999, marginHorizontal: 6, marginBottom: 6, overflow: 'hidden' },
  progressFill: { height: 3, borderRadius: 999 },
  searchRowWrap: { borderWidth: 1, borderRadius: 17, marginBottom: 6, padding: 1 },
  skeletonRow: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: 16, borderWidth: 1, minHeight: 68 },
  skeletonAvatar: { width: 48, height: 48, borderRadius: 999 },
  archiveHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    minHeight: 42,
  },
  /* ----- блок закреплённых: мягкая полоса, а не карточка ----- */
  pinnedHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 4,
    // Якорь для продолжения полосы вверх (pinnedHeaderTop).
    position: 'relative',
  },
  // Продолжение полосы блока вверх под шапку: выше любой шапки, лишнее
  // обрезается краем экрана. Полоса доходит до y=0 без разрывов.
  pinnedHeaderTop: { position: 'absolute', left: 0, right: 0, bottom: '100%', height: 900 },
  pinnedHeaderLabel: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.9,
    textTransform: 'uppercase',
    flexShrink: 1,
  },
  pinnedHeaderCount: {
    minWidth: 17,
    height: 17,
    borderRadius: 999,
    paddingHorizontal: 5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pinnedMore: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    minHeight: 34,
  },
  pinnedFooter: {
    height: 12,
    marginBottom: 8,
    borderBottomLeftRadius: 14,
    borderBottomRightRadius: 14,
  },
  // Единый наклон булавки Telegram: залитый pin под 45°.
  pinTilt: { transform: [{ rotate: '45deg' }] },
  // Статичный маркер закрепления: не перехватывает тапы (pointerEvents none на
  // хосте), тач-цель больше не нужна, ширина сохранена под paddingRight строки.
  pinMarkerHost: {
    position: 'absolute',
    right: 0,
    top: 0,
    bottom: 0,
    width: 46,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pinMarker: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  // Перечёркнутая булавка: диагональная черта поверх наклонённого pin.
  pinMarkerSlash: { position: 'absolute', width: 17, height: 1.5, borderRadius: 1, transform: [{ rotate: '-45deg' }] },
});

/** Маршрут /chats: на телефоне — список, на ПК список уже в левой панели, справа заглушка. */
export default function ChatsRoute() {
  const wide = useIsWide();
  const theme = useTheme();
  if (!wide) return <TabSlide><ChatsList /></TabSlide>;
  return (
    <TabSlide><View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ color: theme.textDisabled, fontSize: 15 }}>Выберите чат, чтобы начать общение</Text>
    </View></TabSlide>
  );
}
