import { useCallStore } from '../../../src/call/callStore';
import { DirectChatResolver, chatHref, directPeerFromParam } from '../../../src/components/chat/DirectChatResolver';
import { safeBack } from '../../../src/navigation/safeBack';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Animated,
  Keyboard,
  Modal,
  KeyboardAvoidingView as RNKeyboardAvoidingView,
  StatusBar,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  StyleSheet,
  useWindowDimensions,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { BlurView } from '../../../src/components/AppBlur';
import { MotiView } from 'moti';
import { FlashList } from '@shopify/flash-list';
import { SIDEBAR_WIDTH } from '../../../src/components/AppNavbar';
import { LIST_PANE_WIDTH } from '../../../src/components/AppShell';
import { setVisibleMessageIds } from '../../../src/state/visibleMessages';
import { KeyboardAvoidingView as KCKeyboardAvoidingView } from 'react-native-keyboard-controller';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useLayoutInsets } from '../../../src/theme/useLayoutInsets';
import { useShellMetrics } from '../../../src/components/AppShell';
import { contentWidth, listBottomReserve, spacing } from '../../../src/theme/layout';
import { Wallpaper } from '../../../src/components/Wallpaper';
import { EdgeSwipeBack } from '../../../src/components/EdgeSwipeBack';
import { ActiveCallBanner } from '../../../src/components/chat/ActiveCallBanner';
import { TopicsBar } from '../../../src/components/chat/TopicsBar';
import { HoldOverlay } from '../../../src/components/chat/HoldOverlay';
import { hasRight } from '../../../src/components/chatinfo/ManageTypes';
import { setSendTopic } from '../../../src/data/topicContext';
import { ProgressiveBlur } from '../../../src/components/chat/ProgressiveBlur';
import { Glass, GLASS_FILL_BUTTON } from '../../../src/components/Glass';
import { ScreenTransition } from '../../../src/components/transitions/ScreenTransition';
import { captureOrigin } from '../../../src/components/transitions/transitionState';
import { setComposerHandlers } from '../../../src/state/composerBus';
import { EmojiPanel } from '../../../src/components/stickers/EmojiPanel';
import { makeStickerText, parseStickerText, loadStickerInfo, checkGifBlocked } from '../../../src/data/stickers';
import { BLOCKED_TEXT } from '../../../src/components/stickers/BlockedMark';
import { ForwardPicker, type ForwardTarget } from '../../../src/components/chat/ForwardPicker';
import { ForwardBar } from '../../../src/components/chat/ForwardBar';
import { useForwardDraft } from '../../../src/state/forwardDraft';
import { useTheme } from '../../../src/theme/useTheme';
import { copyText } from '../../../src/utils/clipboard';
import { bytesToDataUri, isGifFile } from '../../../src/components/chat/MediaMessage';
import { useIsWide } from '../../../src/theme/useIsWide';
import { MessageBubble, SystemMessage, type BubbleGroup, type QuotedMessage } from '../../../src/components/MessageBubble';
import type { PickedFile } from '../../../src/components/file';
import { SkeletonMessages } from '../../../src/components/skeletons/Skeleton';
import { EmptyState } from '../../../src/components/EmptyState';
import { motion } from '../../../src/theme/motion';
import { useReducedMotion } from '../../../src/components/useReducedMotion';
import { ChatHeader, type ChatChannel } from '../../../src/components/chat/ChatHeader';
import { ChatMenu } from '../../../src/components/chat/ChatMenu';
import { ChatSearchBar } from '../../../src/components/chat/ChatSearchBar';
import { PinnedBanner } from '../../../src/components/chat/PinnedBanner';
import { ReplyBar } from '../../../src/components/chat/ReplyBar';
import { ScrollToBottom } from '../../../src/components/chat/ScrollToBottom';
import { ensureLong } from '../../../src/data/longText';
import { findCachedChat, getCachedMessages, loadCachedMessages, saveMessages } from '../../../src/data/cache';
import { clearPersistedBytes, kmeshV1List, kmeshV1Remove, removeOutbox } from '../../../src/data/db';
import { cancelMeshText } from '../../../src/modules/meshLink';
import { crc16 } from '../../../src/kmesh/v1/protocol';
import { sendKmeshReadReceipt } from '../../../src/kmesh/v1/runtime';
import { MessageActionSheet } from '../../../src/components/chat/MessageActionSheet';
import { ReactionPicker } from '../../../src/components/chat/ReactionPicker';
import { AttachmentsGallery } from '../../../src/components/chat/AttachmentsGallery';
import { CommentsSheet, type CommentsPost } from '../../../src/components/chat/CommentsSheet';
import { HistorySheet } from '../../../src/components/chat/HistorySheet';
import { ReactorsSheet } from '../../../src/components/chat/ReactorsSheet';
import { MediaAlbum } from '../../../src/components/chat/MediaAlbum';
import { AttachmentMenu } from '../../../src/components/chat/AttachmentMenu';
import type { PollDraft } from '../../../src/components/chat/PollMessage';
import { VoiceDraftChip, VoiceRecorder } from '../../../src/components/chat/VoiceRecorder';
import { useChatMessages, humanError, useDeleteMessage, useSendChatMessage } from '../../../src/data/queries';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  attachManyAndSendWithProgress,
  cancelScheduledMessage,
  decryptEnvelopeAuto,
  decryptMany,
  loadScheduledMessages,
  noteReceiptViewableSeq,
  resetReceiptViewableSeq,
  retryOutboxItem,
  scheduleMessage,
  sendMessage,
  type ViewMessage,
} from '../../../src/data/messaging';
import { SchedulePicker, formatScheduledBadge, formatScheduledFull } from '../../../src/components/chat/SchedulePicker';

/** Уже подгруженные старые страницы по чатам: повторный вход и прокрутка вверх — без сети. */
const olderCache = new Map<string, ViewMessage[]>();
import { getServerChatKey, loadChatKey, topUpAllKeys } from '../../../src/data/chatkit';
import { storage } from '../../../src/crypto/core';
import * as api from '../../../src/data/api';
import { useStore } from '../../../src/state/useStore';
import { useSounds } from '../../../src/components/useSounds';
import { useHaptics } from '../../../src/components/useHaptics';
import { useConnectionPhase } from '../../../src/components/ConnectionStatus';
import {
  applyFetchedDraft,
  fetchSyncedDraft,
  flushSyncedDraft,
  getDraft,
  getLastReadMessageId,
  getSavedScroll,
  queueSyncedDraft,
  setDraft,
  setLastReadMessageId,
  setSavedScroll,
} from '../../../src/storage/chatState';
import { onVoicePlayed, setVoiceQueue, stopVoice } from '../../../src/components/chat/voicePlayback';
import { previewTextOf } from '../../../src/data/voiceLabel';

/** Chat + новые поля контракта (data-слой реализует параллельно). */
type ChatExt = api.Chat & {
  encryption?: 'server' | 'e2e';
  pinnedMessage?: { id: string; senderUsername: string; createdAt: string; kind: string } | null;
};

type ViewMessageExt = ViewMessage & {
  replyTo?: string | null;
  edited?: boolean;
  reactions?: { emoji: string; count: number; mine: boolean }[];
  scheme?: 'server' | 'e2e';
  /** Число комментариев под постом канала (контракт data-слоя). */
  commentsCount?: number;
  /** Просмотры поста канала (контракт data-слоя). */
  viewsCount?: number;
  /** Пост опубликован от имени канала. */
  asChannel?: boolean;
};

/** Строка ленты: одиночное сообщение или альбом из подряд идущих фото. */
type Row = { m: ViewMessage; group: BubbleGroup; album?: ViewMessage[]; /** Фото одного сообщения (общий альбом), плитки — виртуальные копии. */ albumFiles?: ViewMessage[]; divider?: boolean };

/** Активная/неудачная загрузка медиа: отмена и повтор из состояния экрана. */
type UploadHandle = { controller: AbortController; retry: () => void };

const LOC_CLIENT_PREFIX = 'loc-';
function makeClientId(): string {
  return `${LOC_CLIENT_PREFIX}${Math.random().toString(16).slice(2, 10)}-${Date.now()}`;
}

/** Стабильный ключ строки ленты: не создаём новую функцию на каждый рендер. */
function chatRowKey(r: Row): string {
  return r.album ? `album:${r.album.map((m) => m.clientId ?? m.id).join(',')}` : r.m.clientId ?? r.m.id;
}

/**
 * Порядок ленты: подтверждённые сообщения — по серверному seq (без перестановок от
 * расхождения часов), неподтверждённые (pending/optimistic/scheduled с seq=MAX) — после
 * последнего подтверждённого, по клиентскому createdAt. При подтверждении пузырь один раз
 * перепрыгивает на seq-позицию — это дешевле постоянных свапов подтверждённых между собой.
 */
function compareChatMessages(a: ViewMessage, b: ViewMessage): number {
  const confirmed = (m: ViewMessage) =>
    Number(m.seq) > 0 && Number(m.seq) !== Number.MAX_SAFE_INTEGER && !String(m.id).startsWith(LOC_CLIENT_PREFIX);
  const ac = confirmed(a);
  const bc = confirmed(b);
  if (ac && bc) {
    const bySeq = Number(a.seq) - Number(b.seq);
    if (bySeq) return bySeq;
  } else if (ac !== bc) {
    return ac ? -1 : 1;
  }
  const byTime = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
  if (byTime) return byTime;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

const sleepMs = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** Пагинация целевого перехода (?msg/пин/цитата): страница и общий потолок прогрузки. */
const SEEK_PAGE_LIMIT = 40;
const SEEK_MAX_PAGES = 20;

/** Максимальная высота многострочного ввода. */
const INPUT_MAX = 120;
/** Одна строка: такая же высота, как у кнопок по краям поля ввода. */
const INPUT_MIN = 52;
/**
 * Потолок фоновой догрузки при поиске: сколько страниц по 40 более старых
 * сообщений подгружаем, пока не исчерпаем совпадения (12×40 ≈ 480 сообщений
 * помимо уже загруженных). Дальше поиск честно останавливается, чтобы не
 * качать историю целиком на каждый запрос.
 */
const SEARCH_MAX_OLDER_PAGES = 12;

export default function ChatScreenRoute() {
  const routeParams = useLocalSearchParams<{ id: string }>();
  const wideScreen = useIsWide();
  const peer = directPeerFromParam(String(routeParams.id ?? ''));
  // Телефон — слайд справа, ПК — появление в правой колонке. Каждая смена диалога проигрывает вход заново.
  return (
    <ScreenTransition key={String(routeParams.id ?? '')} kind={wideScreen ? 'pane' : 'slide'} webOnly>
      {peer ? <DirectChatResolver username={peer} render={(id) => <ChatScreen forcedId={id} />} /> : <ChatScreen />}
    </ScreenTransition>
  );
}

/** Экспортируется для встраивания диалога в админку поддержки (SupportPanel). */
export function ChatScreen({ forcedId }: { forcedId?: string } = {}) {
  const router = useRouter();
  const theme = useTheme();
  const wide = useIsWide();
  const reduced = useReducedMotion();
  const insets = useLayoutInsets();
  const shell = useShellMetrics();
  const contentLeft = shell.wide ? Math.max(0, shell.paddingLeft - 12) : 0;
  // Размытие сверху/снизу доходит до самого левого края фона диалога (правая граница списка чатов).
  const blurLeftShift = shell.wide ? (shell.insets.left || 0) + SIDEBAR_WIDTH + LIST_PANE_WIDTH - contentLeft : 0;
  const [topH, setTopH] = useState(0);
  const [bottomH, setBottomH] = useState(0);
  useEffect(() => {
    bottomHRef.current = bottomH;
    if (bottomH <= 0) return undefined;
    // Высота поля ввода изменилась: пока пользователь не листал и мы у конца — встаём на последнее сообщение заново.
    const t = setTimeout(() => {
      if (!userScrolledRef.current && atBottomRef.current !== false && !restoreTargetRef.current && !seekingRef.current) scrollToEndRef.current?.();
      requestAnimationFrame(() => setListShown(true));
    }, 60);
    return () => clearTimeout(t);
  }, [bottomH]);
  /* ВАЖНО: queryClient должен быть объявлен до useCallback(commitToCache),
   * иначе на веб-сборке возникает TDZ ReferenceError при открытии чата. */
  const qc = useQueryClient();
  const params = useLocalSearchParams<{ id: string; search?: string; msg?: string }>();
  const { id } = params;
  const chatId = forcedId ?? String(id);

  // Прослушанное голосовое: квитанция отправителю (≥90% — плеер зовёт один раз за сессию).
  useEffect(() => {
    return onVoicePlayed((_key, item) => {
      const mid = item?.id;
      if (mid && /^[0-9a-f-]{36}$/i.test(mid)) {
        void api.api.markPlayed(chatId, mid).catch(() => undefined);
      }
    });
  }, [chatId]);

  const session = useStore((s) => s.session);
  const myUsername = session?.username ?? '';
  const transportOnline = useStore((s) => s.transportOnline);
  const transportGateway = useStore((s) => s.transportGateway);
  const transportModule = useStore((s) => s.transportModule);
  const transportDirect = useStore((s) => s.transportDirectPeer);
  const pushEvent = useStore((s) => s.pushEvent);
  const pushToast = useStore((s) => s.pushToast);
  const sounds = useSounds();
  const haptics = useHaptics();
  const connectionPhase = useConnectionPhase();
  const typingEntry = useStore((s) => s.typingByChat[chatId]);

  // Чат сразу берём из локального кэша (личный/группа/канал), чтобы экран
  // открывался из памяти, а серверное обновление шло в фоне.
  const [chat, setChat] = useState<ChatExt | null>(
    () => (findCachedChat(myUsername, chatId) as ChatExt | null) ?? null,
  );
  const [cachedMessages, setCachedMessages] = useState<ViewMessage[]>(
    () => (getCachedMessages(chatId) as ViewMessage[] | null) ?? [],
  );
  const [rawKey, setRawKey] = useState<Uint8Array | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [text, setText] = useState(() => (chatId ? getDraft(chatId) : ''));
  const [inputHeight, setInputHeight] = useState(INPUT_MIN);
  const [replyTo, setReplyTo] = useState<ViewMessage | null>(null);
  /** Пересылка: исходное сообщение в окне выбора получателя и черновик для этого чата. */
  const [forwardSource, setForwardSource] = useState<ViewMessage | null>(null);
  const fwdDraft = useForwardDraft((s) => (s.draft && s.draft.targetChatId === chatId ? s.draft : null));
  const [editing, setEditing] = useState<ViewMessage | null>(null);
  const [deleteChoice, setDeleteChoice] = useState<{ message: ViewMessage; buttons: Array<{ text: string; onPress: () => void }> } | null>(null);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduledCancelTarget, setScheduledCancelTarget] = useState<ViewMessage | null>(null);
  const [sheetMessage, setSheetMessage] = useState<ViewMessage | null>(null);
  const [reactionTarget, setReactionTarget] = useState<ViewMessage | null>(null);
  const [menuAnchor, setMenuAnchor] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const closeHoldMenu = React.useCallback(() => {
    setReactionTarget(null);
    setSheetMessage(null);
    setMenuAnchor(null);
  }, []);
  const [menuOpen, setMenuOpen] = useState(false);
  const [activeCall, setActiveCall] = useState<{
    id: string; startedAt: number; durationMs: number; participants: number;
  } | null>(null);
  const [callTick, setCallTick] = useState(0);

  useEffect(() => {
    if (!chatId) return undefined;
    let alive = true;
    const load = () => {
      void api.api.callActive(chatId).then((r) => {
        if (alive) setActiveCall(r.call ? {
          id: r.call.id, startedAt: r.call.startedAt,
          durationMs: r.call.durationMs, participants: r.call.participants,
        } : null);
      }).catch(() => undefined);
    };
    load();
    const t = setInterval(load, 3000);
    const timer = setInterval(() => setCallTick((v) => v + 1), 1000);
    return () => { alive = false; clearInterval(t); clearInterval(timer); };
  }, [chatId]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [matchIndex, setMatchIndex] = useState(-1);
  /** Сообщение с временной рамкой-подсветкой после перехода к совпадению (~1,5 с). */
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  /** Сколько строк списка ниже последнего видимого — бейдж кнопки «вниз». */
  const [belowCount, setBelowCount] = useState(0);
  /** Догрузка старых страниц для текущего запроса завершена (исчерпано или потолок). */
  const [searchDone, setSearchDone] = useState(false);

  // Черновик хранится синхронно: возврат в чат не теряет ввод даже офлайн.
  // Поверх — кросс-девайсная синхронизация (draft layer в chatState): текст
  // шифруется ключом чата, Hub хранит только шифротекст; вложения и editing
  // не синхронизируются, только текст + replyTo.
  const textRef = useRef(text);
  const remoteDraftMarkerRef = useRef('');
  const draftEncryption = chat?.encryption === 'e2e' ? 'e2e' : 'server';
  const draftChatReady = chat !== null;
  useEffect(() => {
    textRef.current = text;
    if (chatId) setDraft(chatId, text, replyTo?.id ?? null);
  }, [chatId, text, replyTo?.id]);
  // Залить черновик на Hub (debounce ~800 мс в chatState); офлайн — pending до reconnect.
  // Очистка композера после отправки сюда же: пустой текст → DELETE (через ~800 мс,
  // к тому моменту optimistic-сообщение уже в очереди отправки).
  useEffect(() => {
    if (chatId && draftChatReady) queueSyncedDraft(chatId, draftEncryption);
  }, [chatId, draftChatReady, draftEncryption, text, replyTo?.id, transportOnline]);
  // Reconnect: сразу залить накопленный pending-черновик этого чата и разрешить
  // повторную загрузку remote-черновика (предыдущая попытка могла не дойти).
  useEffect(() => {
    if (chatId && draftChatReady && transportOnline) {
      remoteDraftMarkerRef.current = '';
      void flushSyncedDraft(chatId, draftEncryption).catch(() => undefined);
    }
  }, [chatId, draftChatReady, draftEncryption, transportOnline]);
  // Открытие чата: забрать черновик с другого устройства. Применяем ТОЛЬКО в пустой
  // композер — печатающийся текст не затираем (last-write-wins: локальный ввод
  // следующим debounce перезапишет remote).
  useEffect(() => {
    if (!chatId || !draftChatReady || !transportOnline) return;
    const marker = `${chatId}:online`;
    if (remoteDraftMarkerRef.current === marker) return;
    remoteDraftMarkerRef.current = marker;
    void (async () => {
      const remote = await fetchSyncedDraft(chatId, draftEncryption).catch(() => null);
      if (!remote) return;
      if (!applyFetchedDraft(chatId, remote, textRef.current.trim().length === 0)) return;
      setText(remote.text);
      if (remote.replyToId) {
        const list = qc.getQueryData<ViewMessage[]>(['messages', chatId]) ?? cachedMessages;
        const target = [...list].reverse().find((m) => m.id === remote.replyToId);
        if (target) setReplyTo(target);
      }
    })();
  }, [chatId, draftChatReady, draftEncryption, transportOnline, qc, cachedMessages]);
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [commentsPost, setCommentsPost] = useState<CommentsPost | null>(null);
  // Листы прозрачности: история правок (своё сообщение) и кто отреагировал.
  const [historyMessage, setHistoryMessage] = useState<{ id: string; text?: string; kind?: string } | null>(null);
  const [reactorsTarget, setReactorsTarget] = useState<{ messageId: string; emoji?: string } | null>(null);
  const [creatingSecret, setCreatingSecret] = useState(false);
  const [newCount, setNewCount] = useState(0);
  const [atBottom, setAtBottom] = useState(true);
  const [unreadCount, setUnreadCount] = useState(0);
  const [unreadReady, setUnreadReady] = useState(false);
  const [flashIds, setFlashIds] = useState<Record<string, true>>({});
  const [typingTick, setTypingTick] = useState(0);
  /** Идёт переход к сообщению вне загруженного окна (пагинация к цели). */
  const [seeking, setSeeking] = useState(false);
  /** Разрешённые превью цитат/пина, которых нет в загруженной ленте (GET по id). */
  const [quotePreviews, setQuotePreviews] = useState<Record<string, { username: string; text: string }>>({});
  const [dragActive, setDragActive] = useState(false);
  const [dropBusy, setDropBusy] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  /** Вложения прикрепляются к черновику и уходят одним сообщением при Send. */
  const [pendingFiles, setPendingFiles] = useState<PickedFile[]>([]);
  /** Прерванная запись голосового: живёт только в этой сессии экрана, чипом над композером. */
  const [voiceDraft, setVoiceDraft] = useState<PickedFile | null>(null);
  useEffect(() => setVoiceDraft(null), [chatId]);
  const [panelOpen, setPanelOpen] = useState(false);
  const titleRef = useRef<View | null>(null);
  /** Локально учтённые просмотры (после markMessageView). */
  const [viewCounts, setViewCounts] = useState<Record<string, number>>({});
  /** Оверлей приватности секретного чата. */
  /** Клавиатура открыта: композер не должен добивать safe-area снизу. */
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [keyboardHeight, setKeyboardHeight] = useState(0);

  /* ---------------- оптимистичные сообщения и пагинация истории ---------------- */
  const [optimistic, setOptimistic] = useState<Record<string, ViewMessage>>({});
  const [older, setOlder] = useState<ViewMessage[]>([]);
  const [hasMore, setHasMore] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);

  const uploadsRef = useRef(new Map<string, UploadHandle>());
  const uploadCleanupRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const loadingOlderRef = useRef(false);
  const contentHeightRef = useRef(0);
  const prependAnchorRef = useRef<{ height: number; offset: number } | null>(null);
  const initialPagedRef = useRef(false);
  /**
   * Скролл к концу нужен только когда он действительно запрошен
   * (первое открытие, отправка, новое входящее), а не на каждый layout.
   */
  const pendingScrollRef = useRef(false);
  /** Позиция при открытии выставляется один раз — иначе лента дёргается. */
  const initialScrollDoneRef = useRef(false);
  // Лента скрыта (opacity 0), пока не встала на нужное место: диалог открывается сразу на новых сообщениях без «прыжка».
  const myActiveCallId = useCallStore((st) => st.activeCallId);
  // Топики группы (выключены по умолчанию): текстовые фильтруют ленту, голосовые — каналы звонков.
  const [activeTopicId, setActiveTopicId] = useState<string | null>(null);
  const [listShown, setListShown] = useState(false);
  // Первые секунды после открытия держимся у конца ленты: оценка высот FlashList уточняется по мере отрисовки.
  const stickEndUntilRef = useRef(Date.now() + 15000);
  const bottomHRef = useRef(0);
  const scrollToEndRef = useRef<(() => void) | null>(null);
  // Показываем ленту только когда известна высота поля ввода: иначе последнее сообщение оказывается под ним.
  const revealList = useCallback(() => { requestAnimationFrame(() => { if (bottomHRef.current > 0) setListShown(true); }); }, []);
  const initialIndexRef = useRef<number | undefined>(undefined);
  const lastReadReceiptRef = useRef('');
  const initialWindowRef = useRef(0);
  const userScrolledRef = useRef(false);
  const firstUnreadIndexRef = useRef(0);
  /** id первого непрочитанного — разделитель ищем по строкам (индекс в allMessages≠индексу строк при топиках/альбомах). */
  const firstUnreadIdRef = useRef<string | null>(null);
  const unreadSeenRef = useRef<Set<string>>(new Set());
  // Рефы для стабильных колбэков списка: свежие строки/поиск без пересоздания обработчиков.
  const visibleRowsRef = useRef<Row[]>([]);
  const matchedRowsRef = useRef<Row[]>([]);
  const searchActiveRef = useRef(false);
  const loadOlderRef = useRef<() => Promise<boolean>>(async () => false);
  const belowCountRef = useRef(0);
  /** Прогрессивная догрузка при поиске: страниц загружено / история для запроса исчерпана. */
  const searchPagesRef = useRef(0);
  const searchExhaustedRef = useRef(false);
  /** Позиция ленты до открытия поиска — восстанавливаем при закрытии. */
  const searchRestoreRef = useRef<{ offset: number; atBottom: boolean } | null>(null);
  const prevSearchOpenRef = useRef(false);
  const messageIndexRef = useRef<Map<string, number>>(new Map());
  const unreadCountRef = useRef(0);
  unreadCountRef.current = unreadCount;

  const Avoider: React.ComponentType<any> = Platform.OS === 'web' ? RNKeyboardAvoidingView : KCKeyboardAvoidingView;
  const listRef = useRef<FlashList<Row> | null>(null);
  const inputRef = useRef<TextInput | null>(null);
  const avatarRef = useRef<View | null>(null);
  const dragRootRef = useRef<View | null>(null);

  const scrollY = useRef(new Animated.Value(0)).current;
  const headerCollapse = useRef(new Animated.Value(0)).current;
  const sendScale = useRef(new Animated.Value(1)).current;
  const headerCollapsedRef = useRef(false);
  const lastScrollYRef = useRef(0);
  const lastScrollSaveRef = useRef(0);
  const atBottomRef = useRef(true);
  const prevIdsRef = useRef<Set<string> | null>(null);
  const initialScrollRef = useRef(false);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const typingSentAtRef = useRef(0);
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Сообщения, по которым просмотр уже отправлен — защита от спама. */
  const viewMarkedRef = useRef<Set<string>>(new Set());
  /* ---- переход к сообщению / восстановление скролла / квитанции по видимости ---- */
  const allMessagesRef = useRef<ViewMessage[]>([]);
  const dataRef = useRef<ViewMessage[]>([]);
  const chatRef = useRef<ChatExt | null>(null);
  const queryFetchedRef = useRef(false);
  const msgTargetRef = useRef('');
  const seekTokenRef = useRef(0);
  const seekingRef = useRef(false);
  /** Сохранённый якорь открытия: ставим ленту на него, а не в конец (нет unread и нет ?msg=). */
  const restoreTargetRef = useRef<{ anchorId: string; offset: number } | null>(null);
  const restoreDoneRef = useRef(false);
  /** Верхнее фактически видимое подтверждённое сообщение — якорь для сохранения позиции. */
  const topVisibleIdRef = useRef<string | null>(null);
  /** Максимальный seq чужих сообщений, реально побывавших на экране в этой сессии чата. */
  const maxViewedSeqRef = useRef(0);
  const receiptPostedRef = useRef<Set<string>>(new Set());
  const receiptQueueRef = useRef<string[]>([]);
  const receiptFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const quoteFetchingRef = useRef<Set<string>>(new Set());
  const quoteAttemptedRef = useRef<Set<string>>(new Set());
  const settleRef = useRef<() => Promise<void>>(async () => undefined);
  const seekToMessageRef = useRef<(messageId: string) => Promise<void>>(async () => undefined);
  chatRef.current = chat;
  msgTargetRef.current = String(params.msg ?? '');

  /* ------------------------------------- открытие поиска из /chat/<id>?search=1 */
  useEffect(() => {
    if (String(params.search ?? '') === '1') setSearchOpen(true);
  }, [params.search]);

  // Позиция ленты в момент открытия поиска — закрытие поиска вернёт пользователя туда же.
  useEffect(() => {
    if (searchOpen && !prevSearchOpenRef.current) {
      searchRestoreRef.current = { offset: lastScrollYRef.current, atBottom: atBottomRef.current };
    }
    prevSearchOpenRef.current = searchOpen;
  }, [searchOpen]);

  /* --------------------------------------------------------- данные чата */
  const placeholderChat = useMemo(
    () =>
      ({
        id: chatId,
        type: 'direct',
        title: '',
        encryption: 'server',
        pinnedMessage: null,
        createdAt: '',
        updatedAt: '',
        lastSeq: 0,
        unread: 0,
        members: [],
        lastMessage: null,
      }) as unknown as api.Chat,
    [chatId],
  );
  const chatQuery = useChatMessages(chatId ? (chat ?? placeholderChat) : null);
  const sendMutation = useSendChatMessage(chatId);
  const deleteMsg = useDeleteMessage(chatId);

  const queryMessages = chatQuery.data as ViewMessage[] | undefined;
  // Пока сети нет/идёт запрос — показываем сохранённую ленту, а не скелетон.
  const data = useMemo<ViewMessage[]>(() => {
    if (queryMessages && queryMessages.length > 0) {
      // Без сервера в запросе бывают только сообщения, пришедшие через kMesh до открытия чата:
      // дополняем их сохранённой историей, иначе лента «теряла» всё, кроме новых.
      if (!chatQuery.isFetchedAfterMount && cachedMessages.length > 0) {
        const seen = new Set<string>();
        for (const m of queryMessages) {
          seen.add(m.id);
          if (m.clientId) seen.add(m.clientId);
        }
        const older = cachedMessages.filter((m) => !seen.has(m.id) && !(m.clientId && seen.has(m.clientId)));
        if (older.length) {
          return [...older, ...queryMessages].sort(compareChatMessages);
        }
      }
      return queryMessages;
    }
    if (chatQuery.isFetchedAfterMount && queryMessages) return [];
    return cachedMessages;
  }, [queryMessages, cachedMessages, chatQuery.isFetchedAfterMount]);
  dataRef.current = data;
  queryFetchedRef.current = chatQuery.isFetchedAfterMount;

  // Недогруженные по kMesh длинные сообщения (например, после перезапуска) забираем снова.
  useEffect(() => {
    for (const m of data) if (m.longRef) ensureLong(m.longRef, null);
  }, [data]);

  /* ---------------------------------------------- оптимистичные сообщения */
  const upsertOptimistic = useCallback((message: ViewMessage) => {
    setOptimistic((prev) => {
      const key = message.clientId ?? message.id;
      const current = prev[key] ?? prev[message.id];
      // Не теряем локальное превью при замене оптимистичного сообщения серверным.
      const merged =
        current?.localPreview && !message.localPreview
          ? { ...message, localPreview: current.localPreview }
          : message;
      const next = { ...prev };
      if (key !== message.id) delete next[message.id];
      next[key] = merged;
      return next;
    });
  }, []);

  const patchOptimistic = useCallback((id: string, patch: Partial<ViewMessage>) => {
    setOptimistic((prev) => (prev[id] ? { ...prev, [id]: { ...prev[id], ...patch } } : prev));
  }, []);

  const removeOptimistic = useCallback((id: string) => {
    setOptimistic((prev) => {
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  // Отложенные свои сообщения: при входе в чат тянем с Hub и держим как optimistic пузыри
  // (при доставке серверная копия с тем же clientId их заменит — см. эффект arrived ниже).
  const scheduledLoadedForRef = useRef<string | null>(null);
  useEffect(() => {
    if (!chatId || !chat || !myUsername || !transportOnline) return;
    const key = `${chatId}:${myUsername}`;
    if (scheduledLoadedForRef.current === key) return;
    scheduledLoadedForRef.current = key;
    let alive = true;
    void loadScheduledMessages(chat, myUsername)
      .then((list) => {
        if (alive) list.forEach((m) => upsertOptimistic(m));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [chatId, chat, myUsername, transportOnline, upsertOptimistic]);

  /**
   * Склейка истории: older (пагинация) + серверные data + локальные optimistic.
   * Дубликаты убираются по clientId (сервер вернул то же сообщение) и по id.
   */
  const allMessages = useMemo<ViewMessage[]>(() => {
    const seen = new Set<string>();
    const out: ViewMessage[] = [];
    for (const m of [...older, ...data]) {
      const key = m.clientId ? `c:${m.clientId}` : m.msgUuid ? `u:${m.msgUuid}` : `i:${m.id}`;
      if (seen.has(key) || seen.has(`i:${m.id}`) || (m.msgUuid && seen.has(`u:${m.msgUuid}`))) continue;
      seen.add(key);
      seen.add(`i:${m.id}`);
      if (m.clientId) seen.add(`c:${m.clientId}`);
      if (m.msgUuid) seen.add(`u:${m.msgUuid}`);
      out.push(m);
    }
    const pending = Object.values(optimistic)
      .filter((m) => {
        const key = m.clientId ? `c:${m.clientId}` : `i:${m.id}`;
        return !seen.has(key) && !seen.has(`i:${m.id}`) && !(m.clientId && seen.has(`c:${m.clientId}`));
      })
      .sort(compareChatMessages);
    // Подтверждённые — по seq, pending — после них по createdAt (см. compareChatMessages):
    // kMesh-сообщение встаёт на серверное место, а не по локальным часам.
    return [...out, ...pending].sort(compareChatMessages);
  }, [older, data, optimistic]);
  allMessagesRef.current = allMessages;

  /**
   * Сразу кладём подтверждённое Hub сообщение в кэш ленты и на диск.
   * Refetch после отправки — лишь догон: даже если он вернёт устаревшую
   * страницу, сообщение не исчезнет при повторном входе в чат.
   */
  const commitToCache = useCallback(
    (message: ViewMessage) => {
      const key = message.clientId ?? message.id;
      const merged = allMessages.filter(
        (m) => m.id !== message.id && (!message.clientId || m.clientId !== message.clientId) && m.id !== key,
      );
      const next = [...merged, message].sort(compareChatMessages);
      qc.setQueryData<ViewMessage[]>(['messages', chatId], next);
      saveMessages(chatId, next);
      setOptimistic((prev) => {
        if (!prev[key] && !prev[message.id]) return prev;
        const copy = { ...prev };
        delete copy[key];
        delete copy[message.id];
        return copy;
      });
    },
    [allMessages, chatId, qc],
  );

  // Сохраняем ленту на диск: 40 прочитанных + 40 непрочитанных, не больше.
  // Отложенные пузыри в кэш/превью не кладём: их берём с Hub при входе (loadScheduledMessages).
  useEffect(() => {    if (!chatId || !allMessages.length) return;
    const lastRead = Number(chat?.lastReadSeq ?? 0);
    const visible = allMessages.filter((m) => !m.scheduledId);
    const read = visible.filter((m) => Number(m.seq) > 0 && Number(m.seq) <= lastRead).slice(-40);
    const unread = visible.filter((m) => Number(m.seq) > lastRead).slice(-40);
    const keep = read.length || unread.length ? [...read, ...unread] : visible.slice(-80);
    saveMessages(chatId, keep);
    const last = visible[visible.length - 1];
    if (last && (last.text || last.kind !== 'text')) {
      useStore.getState().setChatPreview(chatId, {
        id: last.id,
        text: previewTextOf(last),
        kind: last.kind,
        mine: Boolean(last.mine),
        at: last.createdAt,
      });
    }
  }, [chatId, allMessages, chat?.lastReadSeq]);

  useEffect(() => setVoiceQueue(allMessages), [allMessages]);
  useEffect(() => () => stopVoice(), [chatId]);

  useEffect(() => {
    messageIndexRef.current = new Map(allMessages.map((m, index) => [m.id, index]));
  }, [allMessages]);

  // Сервер подтвердил сообщение (появился clientId) — убираем оптимистичную копию.
  // Важно: только реально сохранённые сервером сообщения (seq>0), иначе
  // локальный кэш/очередь ошибочно считались бы подтверждением.
  useEffect(() => {
    const arrived = new Set<string>();
    for (const m of queryMessages ?? []) {
      if (!m || m.pending || m.failed || !(Number(m.seq) > 0)) continue;
      if (String(m.id).startsWith('loc-')) continue;
      if (m.clientId) arrived.add(m.clientId);
      arrived.add(m.id);
    }
    if (!arrived.size) return;
    setOptimistic((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const key of Object.keys(next)) {
        const m = next[key];
        if (arrived.has(key) || arrived.has(m.id) || (m.clientId ? arrived.has(m.clientId) : false)) {
          delete next[key];
          changed = true;
          const timer = uploadCleanupRef.current.get(key);
          if (timer) {
            clearTimeout(timer);
            uploadCleanupRef.current.delete(key);
          }
          uploadsRef.current.delete(key);
        }
      }
      return changed ? next : prev;
    });
  }, [queryMessages]);

  // Смена чата: чистим локальные сообщения, пагинацию и незавершённые загрузки.
  useEffect(() => {
    setOptimistic({});
    setOlder(olderCache.get(chatId) ?? []);
    setHasMore(true);
    setLoadingOlder(false);
    loadingOlderRef.current = false;
    initialPagedRef.current = false;
    initialScrollRef.current = false;
    userScrolledRef.current = false;
    initialWindowRef.current = Date.now() + 2500;
    pendingScrollRef.current = false;
    prevIdsRef.current = null;
    prependAnchorRef.current = null;
    lastScrollYRef.current = 0;
    atBottomRef.current = true;
    setAtBottom(true);
    setNewCount(0);
    setUnreadCount(0);
    setUnreadReady(false);
    firstUnreadIndexRef.current = 0;
    firstUnreadIdRef.current = null;
    unreadSeenRef.current = new Set();
    setHighlightedId(null);
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    setBelowCount(0);
    belowCountRef.current = 0;
    searchPagesRef.current = 0;
    searchExhaustedRef.current = false;
    setSearchDone(false);
    searchRestoreRef.current = null;
    headerCollapsedRef.current = false;
    headerCollapse.setValue(0);
    scrollY.setValue(0);
    for (const timer of uploadCleanupRef.current.values()) clearTimeout(timer);
    uploadCleanupRef.current.clear();
    for (const handle of uploadsRef.current.values()) handle.controller.abort();
    uploadsRef.current.clear();
    viewMarkedRef.current.clear();
    setViewCounts({});
    setPendingFiles([]);
    // Переход/восстановление/квитанции: новый чат — с чистого листа и своим якорем.
    seekTokenRef.current += 1;
    seekingRef.current = false;
    setSeeking(false);
    restoreDoneRef.current = false;
    const savedScroll = getSavedScroll(chatId);
    restoreTargetRef.current = savedScroll?.anchorId ? { anchorId: savedScroll.anchorId, offset: savedScroll.offset } : null;
    topVisibleIdRef.current = null;
    maxViewedSeqRef.current = 0;
    receiptPostedRef.current.clear();
    receiptQueueRef.current.length = 0;
    if (receiptFlushTimerRef.current) {
      clearTimeout(receiptFlushTimerRef.current);
      receiptFlushTimerRef.current = null;
    }
    resetReceiptViewableSeq(chatId);
    quoteFetchingRef.current.clear();
    quoteAttemptedRef.current.clear();
    setQuotePreviews({});
    // Лента из кэша для нового чата: память + постоянное хранилище.
    setCachedMessages((getCachedMessages(chatId) as ViewMessage[] | null) ?? []);
    let alive = true;
    void loadCachedMessages(chatId).then((list) => {
      if (alive && Array.isArray(list) && list.length) setCachedMessages(list as ViewMessage[]);
    });
    return () => {
      alive = false;
    };
  }, [chatId, headerCollapse, scrollY]);

  // Активный чат: по нему не показываем in-app уведомления и не растим unread.
  useEffect(() => {
    if (chat) useStore.getState().setActiveChat(chat);
    return () => {
      if (useStore.getState().activeChat?.id === chatId) useStore.getState().setActiveChat(null);
    };
  }, [chat?.id, chatId]);

  // Клавиатура: следим, чтобы композер не уезжал под неё и не «прыгал».
  useEffect(() => {
    if (Platform.OS === 'web') return undefined;
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSub = Keyboard.addListener(showEvent, (event) => {
      setKeyboardOpen(true);
      setKeyboardHeight(Platform.OS === 'ios' ? Math.max(0, event.endCoordinates?.height ?? 0) : 0);
      // Лента поднимается вместе с клавиатурой: если читали конец переписки, он остаётся над полем ввода.
      if (atBottomRef.current) for (const ms of [60, 300]) setTimeout(() => scrollToEndRef.current?.(), ms);
    });
    const hideSub = Keyboard.addListener(hideEvent, () => {
      setKeyboardOpen(false);
      setKeyboardHeight(0);
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  // Первая загрузка отдаёт 60 сообщений: если их меньше — старше уже нет.
  useEffect(() => {
    if (initialPagedRef.current || chatQuery.isLoading || !chat) return;
    initialPagedRef.current = true;
    setHasMore(data.length >= 60);
  }, [chatQuery.isLoading, chat, data.length]);

  const scheduleOptimisticCleanup = useCallback((clientId: string, delay = 30_000) => {
    const existing = uploadCleanupRef.current.get(clientId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      uploadCleanupRef.current.delete(clientId);
      uploadsRef.current.delete(clientId);
      removeOptimistic(clientId);
    }, delay);
    uploadCleanupRef.current.set(clientId, timer);
  }, [removeOptimistic]);

  // Отмечаем чат прочитанным при просмотре/после отправки: иначе счётчик
  // непрочитанных в списке и доке включает собственные сообщения.
  const lastSeq = data.length ? data[data.length - 1]?.seq ?? 0 : 0;
  useEffect(() => {
    if (!chat || !unreadReady) return;
    // В группах/каналах не отмечаем всё прочитанным сразу: ждём, пока
    // пользователь доскроллит и счётчик непрочитанных обнулится. В личном чате
    // открытие = прочтение, в том числе без интернета (квитанция уйдёт по kMesh).
    if (unreadCount > 0 && chat.type !== 'direct') return;
    const meshEntries = allMessages
      .filter((m) => !m.mine && m.msgUuid)
      .slice(-6)
      .map((m) => ({ msgUuid: m.msgUuid as string, read: true }));
    const receiptKey = `${chatId}:${lastSeq}:${meshEntries.map((e) => e.msgUuid).join(',')}`;
    if (lastReadReceiptRef.current === receiptKey) return;
    lastReadReceiptRef.current = receiptKey;
    if (meshEntries.length) {
      // Даже без интернета: короткая квитанция уйдёт через kMesh/шлюз/соседей.
      sendKmeshReadReceipt(chatId, crc16(new TextEncoder().encode(chatId)) || 1, meshEntries);
    }
    if (lastSeq > 0) {
      void api.api
        .markRead(chatId, lastSeq)
        .then(() => {
          void qc.invalidateQueries({ queryKey: ['chats'] });
        })
        .catch(() => undefined);
    }
  }, [chat, unreadReady, unreadCount, chatId, lastSeq, qc, allMessages]);

  useEffect(() => {
    let alive = true;
    void api.api
      .getChat(chatId)
      .then((c) => {
        if (!alive) return;
        setChat(c as ChatExt);
        // Кэшируем ключ серверного чата, чтобы KMesh-отправка работала офлайн
        // (в офлайне ключ с Hub уже не получить).
        if ((c as { encryption?: string }).encryption !== 'e2e') {
          void getServerChatKey(chatId).catch(() => undefined);
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [chatId]);

  // Подписка на кэш чата: realtime 'chat_updated' (смена фона, названия, прав) обновляет открытый экран без перезахода.
  const liveChat = useQuery({ queryKey: ['chat', chatId], queryFn: () => api.api.getChat(chatId), staleTime: 30_000, enabled: Boolean(chatId) });
  useEffect(() => {
    if (liveChat.data && liveChat.dataUpdatedAt) setChat(liveChat.data as ChatExt);
  }, [liveChat.data, liveChat.dataUpdatedAt]);

  const peer = chat?.members.find((m) => m.username !== myUsername);
  const title = chat
    ? chat.type === 'direct'
      ? peer?.displayName || peer?.username || chat.title
      : chat.title
    : '';
  const isE2e = (chat as ChatExt | null)?.encryption === 'e2e';
  /** Канал: под постами доступно обсуждение. */
  const isChannel = chat?.type === 'channel';
  const secret = isE2e;
  const pinned = (chat as ChatExt | null)?.pinnedMessage ?? null;
  /** Серверный чат не требует локального ключа; E2E — требует. */
  /** Роли участников: цвет имени в пузыре и права на посты от имени канала. */
  const rolesByUsername = useMemo(() => {
    const map = new Map<string, string>();
    for (const member of chat?.members ?? []) map.set(member.username, member.role);
    return map;
  }, [chat]);

  const myRole = useMemo(() => {
    if (!chat) return null;
    return chat.myRole ?? rolesByUsername.get(myUsername) ?? null;
  }, [chat, rolesByUsername, myUsername]);

  /* ------------------------------------------------------------- топики */
  const topicsQuery = useQuery({
    queryKey: ['topics', chatId],
    queryFn: () => api.api.getTopics(chatId),
    enabled: Boolean(chatId) && chat?.type === 'group',
    staleTime: 15_000,
  });
  const topicsEnabled = topicsQuery.data?.enabled === true;
  const topics = topicsQuery.data?.topics ?? [];
  const canManageTopics = topicsQuery.data?.canManage === true;
  const refreshTopics = useCallback(() => void topicsQuery.refetch(), [topicsQuery]);
  useEffect(() => {
    // Текущий топик попадает в header отправляемых сообщений (topicId); «Общий» — без него.
    setSendTopic(chatId, topicsEnabled ? activeTopicId : null);
    return () => setSendTopic(chatId, null);
  }, [chatId, activeTopicId, topicsEnabled]);

  /** Owner/admin/mod с правом publish могут писать в канал от его имени. */
  const canPostAsChannel = useMemo(() => {
    if (!chat) return false;
    // В сообществе публикация «от имени сообщества» — переключаемая опция.
    if (chat.type === 'group') return true;
    if (chat.type !== 'channel') return false;
    if (myRole === 'owner') return true;
    if (myRole === 'admin') return chat.permissions?.admin?.publish !== false;
    if (myRole === 'moderator') return Boolean(chat.permissions?.moderator?.publish);
    return false;
  }, [chat, myRole]);

  /** В канале писать можно только владельцу/админу с правом publish. */
  const canCompose = Boolean(chat) && (!isE2e || Boolean(rawKey)) && (!isChannel || canPostAsChannel);

  // Для stable onViewableItemsChanged (ref, чтобы не пересоздавать колбэк).
  const isChannelRef = useRef(isChannel);
  isChannelRef.current = isChannel;
  const chatIdRef = useRef(chatId);
  chatIdRef.current = chatId;

  /* --------------------------------------- квитанции только по факту просмотра */
  // Ставим в очередь квитанции чужих подтверждённых сообщений с seq <= maxViewableSeq:
  // fetch/post сами по себе «доставлено» отправителю больше не рисуют.
  function queueReceiptsUpTo(maxSeq: number) {
    if (!(maxSeq > 0)) return;
    if (maxSeq > maxViewedSeqRef.current) maxViewedSeqRef.current = maxSeq;
    noteReceiptViewableSeq(chatIdRef.current, maxViewedSeqRef.current);
    let queued = false;
    for (const m of allMessagesRef.current) {
      const seq = Number(m.seq);
      if (!m.id || m.mine || m.pending || !(seq > 0) || seq > maxViewedSeqRef.current) continue;
      if (m.id.startsWith(LOC_CLIENT_PREFIX) || receiptPostedRef.current.has(m.id)) continue;
      receiptPostedRef.current.add(m.id);
      receiptQueueRef.current.push(m.id);
      queued = true;
    }
    if (!queued) return;
    if (receiptFlushTimerRef.current) clearTimeout(receiptFlushTimerRef.current);
    receiptFlushTimerRef.current = setTimeout(() => {
      receiptFlushTimerRef.current = null;
      const ids = receiptQueueRef.current.splice(0, receiptQueueRef.current.length);
      const cid = chatIdRef.current;
      void (async () => {
        for (const id of ids) {
          try {
            await api.api.postReceipt(cid, id);
          } catch {
            receiptPostedRef.current.delete(id);
          }
        }
      })();
    }, 350);
  }

  /* --------------------------------------- просмотры постов канала */
  const viewabilityConfig = useRef({ itemVisiblePercentThreshold: 50 }).current;
  const onViewableItemsChanged = useRef((info: { viewableItems: Array<{ item: Row; index?: number | null }> }) => {
    // Анимированные стикеры играют только у видимых сообщений.
    setVisibleMessageIds(info.viewableItems.flatMap((v) => (v.item ? (v.item.album ?? [v.item.m]).map((m) => m?.id) : [])));
    // Бейдж кнопки «вниз»: сколько строк ниже последнего видимого. setState — только при смене целого числа.
    const totalRows = visibleRowsRef.current.length;
    if (totalRows > 0 && info.viewableItems.length > 0) {
      let maxVisibleIndex = -1;
      for (const v of info.viewableItems) {
        if (typeof v.index === 'number') maxVisibleIndex = Math.max(maxVisibleIndex, v.index);
      }
      if (maxVisibleIndex >= 0) {
        const below = Math.max(0, totalRows - 1 - maxVisibleIndex);
        if (below !== belowCountRef.current) {
          belowCountRef.current = below;
          setBelowCount(below);
        }
      }
    }
    // Непрочитанные: уменьшаем счётчик по мере появления сообщений на экране.
    if (unreadCountRef.current > 0) {
      let readNow = 0;
      for (const viewable of info.viewableItems) {
        const row = viewable.item;
        if (!row) continue;
        const messages = row.album ?? [row.m];
        for (const m of messages) {
          if (!m?.id || m.mine || m.pending) continue;
          const index = messageIndexRef.current.get(m.id);
          if (index == null || index < firstUnreadIndexRef.current) continue;
          if (unreadSeenRef.current.has(m.id)) continue;
          unreadSeenRef.current.add(m.id);
          readNow += 1;
        }
      }
      if (readNow > 0) {
        setUnreadCount((current) => Math.max(0, current - readNow));
      }
    }
    // Верхнее видимое подтверждённое сообщение — якорь сохранения позиции (открытие в следующий раз).
    let topVisibleIndex = Infinity;
    for (const v of info.viewableItems) {
      if (typeof v.index !== 'number' || v.index >= topVisibleIndex || !v.item) continue;
      const row = v.item;
      const top = (row.album ?? [row.m]).find((m) => m?.id && !m.pending && Number(m.seq) > 0 && !m.id.startsWith(LOC_CLIENT_PREFIX));
      if (top?.id) {
        topVisibleIndex = v.index;
        topVisibleIdRef.current = top.id;
      }
    }
    // Квитанции доставки: только фактически увиденные чужие сообщения (seq <= max viewable).
    // Открытие на границе unread помечает их по мере появления на экране — инкрементально.
    let maxViewedSeq = 0;
    for (const viewable of info.viewableItems) {
      const row = viewable.item;
      if (!row) continue;
      for (const m of row.album ?? [row.m]) {
        if (!m?.id || m.mine || m.pending || !(Number(m.seq) > 0)) continue;
        if (Number(m.seq) > maxViewedSeq) maxViewedSeq = Number(m.seq);
      }
    }
    if (maxViewedSeq > 0) queueReceiptsUpTo(maxViewedSeq);
    // Синхронно запоминаем последнее видимое сообщение для мгновенного
    // открытия чата в следующий раз (MMKV/localStorage).
    for (let i = info.viewableItems.length - 1; i >= 0; i -= 1) {
      const row = info.viewableItems[i]?.item;
      const messages = row?.album ?? (row?.m ? [row.m] : []);
      const last = [...messages].reverse().find((m) => m?.id && !m.pending);
      if (last?.id) {
        setLastReadMessageId(chatIdRef.current, last.id);
        break;
      }
    }
    if (!isChannelRef.current) return;
    for (const viewable of info.viewableItems) {
      const row = viewable.item;
      if (!row) continue;
      const messages = row.album ?? [row.m];
      for (const m of messages) {
        if (!m?.id || m.mine || m.pending || m.id.startsWith(LOC_CLIENT_PREFIX)) continue;
        if (viewMarkedRef.current.has(m.id)) continue;
        const mark = (api.api as unknown as {
          markMessageView?: (chatId: string, messageId: string) => Promise<unknown>;
        }).markMessageView;
        if (typeof mark !== 'function') continue;
        // Один просмотр на сообщение за сессию — без спама запросами.
        viewMarkedRef.current.add(m.id);
        const base = Number((m as ViewMessageExt).viewsCount ?? 0);
        Promise.resolve(mark(chatIdRef.current, m.id))
          .then(() => {
            setViewCounts((prev) => ({ ...prev, [m.id]: prev[m.id] ?? base + 1 }));
          })
          .catch(() => undefined);
      }
    }
  }).current;

  // Экран приватности удалён вместе со специальным видом секретного чата:
  // он выглядит и ведёт себя как обычный личный чат.

  // «kMesh» — Hub достижим через шлюз модулей; «kMesh offline» — через модуль или соседа без выхода к Hub.
  const channel: ChatChannel = transportOnline
    ? 'internet'
    : transportModule && transportGateway
      ? 'kmesh'
      : transportModule || transportDirect
        ? 'kmeshOffline'
        : 'waiting';

  // Счётчик попыток переподключения больше не нужен: статус показывает
  // ConnectionIndicator («Соединение»/«Обновление») без лишних подробностей.

  /* ----------------------------------------------------------- ключи чата */
  useEffect(() => {
    // Ждём загрузки чата: для серверного шифрования локальный ключ не нужен.
    if (!chat) return undefined;
    if (chat.encryption !== 'e2e') {
      setRawKey(null);
      setStatus('');
      return undefined;
    }
    let cancelled = false;
    void (async () => {
      const keys = await storage.loadKeys();
      if (!keys || cancelled) return;
      let key: Uint8Array | null = null;
      for (let attempt = 0; !key && attempt < 4 && !cancelled; attempt += 1) {
        key = await loadChatKey(chatId, keys);
        if (!key) await new Promise((r) => setTimeout(r, 2500));
      }
      if (cancelled) return;
      if (key) setRawKey(key);
      else setStatus('Ключ чата ещё не получен — собеседник должен передать его.');
    })().catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [chatId, chat?.encryption]);

  useEffect(() => {
    if (!rawKey) return;
    const t = setInterval(() => void topUpAllKeys(chatId, rawKey), 20_000);
    void topUpAllKeys(chatId, rawKey);
    return () => clearInterval(t);
  }, [chatId, rawKey]);

  /* ----------------------------------------------- пуш о новом сообщении */
  useEffect(() => {
    if (!pushEvent || pushEvent.kind !== 'message') return;
    const env = pushEvent.payload as api.Envelope;
    if (env.chatId !== chatId) return;
    void (async () => {
      // Схему расшифровки выбирает data-слой (server/e2e) — здесь просто обновляем.
      await chatQuery.refetch();
      if (env.senderUserId && env.senderUserId !== session?.userId) {
        // Звук и вибрацию входящих играет RealtimeBridge (глобально, с учётом mute).
        // Квитанцию не постим сразу: только когда сообщение реально попадёт на экран
        // (viewability → queueReceiptsUpTo), иначе «доставлено» врёт прочитанному вверх.
        if (Number(env.seq) > 0 && Number(env.seq) <= maxViewedSeqRef.current) queueReceiptsUpTo(Number(env.seq));
      }
    })().catch(() => undefined);
  }, [(pushEvent?.payload as unknown as { id?: string })?.id]);

  /* -------------------------------------------------- группировка строк */
  // Лента выбранного текстового топика; «Общий» (без выбора) показывает сообщения всех топиков.
  const topicMessages = useMemo(
    () => (activeTopicId ? allMessages.filter((m) => m.topicId === activeTopicId) : allMessages),
    [allMessages, activeTopicId],
  );
  const rows = useMemo<Row[]>(() => {
    const near = (a?: ViewMessage, b?: ViewMessage) =>
      !!a &&
      !!b &&
      a.kind !== 'system' &&
      b.kind !== 'system' &&
      a.senderUsername === b.senderUsername &&
      Math.abs(new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()) < 5 * 60_000;
    // Альбом — ТОЛЬКО фото, отправленные одним сообщением (≥2 изображений в message.files).
    // Соседние одиночные сообщения (по времени/отправителю) не склеиваются.
    const albumFilesOf = (m: ViewMessage): ViewMessage[] | null => {
      if (m.kind !== 'media' || m.text || m.forward) return null;
      const files = m.files ?? [];
      if (files.length < 2) return null;
      if (!files.every((f) => (f.mime ?? '').toLowerCase().startsWith('image/') && !isGifFile(f))) return null;
      return files.map((f, idx) => ({
        ...m,
        id: `${m.id}#${idx}`,
        file: f,
        files: undefined,
        localPreview: idx === 0 ? m.localPreview : undefined,
        reactions: idx === 0 ? m.reactions : [],
      }));
    };
    const out: Row[] = [];
    let i = 0;
    while (i < topicMessages.length) {
      const m = topicMessages[i];
      const albumFiles = albumFilesOf(m);
      if (albumFiles) {
        out.push({ m, group: 'single', albumFiles });
        i += 1;
        continue;
      }
      const first = !near(topicMessages[i - 1], m);
      const last = !near(topicMessages[i + 1], m);
      const group: BubbleGroup = first && last ? 'single' : first ? 'first' : last ? 'last' : 'middle';
      out.push({ m, group });
      i += 1;
    }
    return out;
  }, [topicMessages]);

  /* ------------------------------------------- пагинация истории вверх */
  const oldestSeq = useMemo(() => {
    const seqs = [...older, ...data]
      .map((m) => m.seq)
      .filter((seq) => Number.isFinite(seq) && seq > 0);
    return seqs.length ? Math.min(...seqs) : 0;
  }, [older, data]);

  const loadOlder = useCallback(async (): Promise<boolean> => {
    if (!chat || loadingOlderRef.current || !hasMore) return false;
    if (!oldestSeq || oldestSeq <= 1) {
      setHasMore(false);
      return false;
    }
    loadingOlderRef.current = true;
    setLoadingOlder(true);
    // Якорь для сохранения позиции: высота и offset до подстановки старых сообщений.
    const anchor = { height: contentHeightRef.current, offset: lastScrollYRef.current };
    let addedCount = 0;
    try {
      const envs = await api.api.listMessages(chatId, { before: oldestSeq, limit: 40 });
      // Без квитанций и topUp: пагинация не должна менять состояние чата. Расшифровка — параллельно.
      const decrypted: ViewMessage[] = await decryptMany(envs, chat, myUsername).catch(() => []);
      decrypted.sort((a, b) => a.seq - b.seq);
      if (decrypted.length < 40) setHasMore(false);
      const existing = new Set([...data, ...older].map((m) => m.id));
      const add = decrypted.filter((m) => !existing.has(m.id));
      addedCount = add.length;
      if (add.length) {
        // В поиске список отфильтрован: якорь полной ленты только уведёт от совпадения.
        if (!searchActiveRef.current) prependAnchorRef.current = anchor;
        setOlder((prev) => {
          const seen = new Set([...data, ...prev].map((m) => m.id));
          const fresh = decrypted.filter((m) => !seen.has(m.id));
          const next = fresh.length ? [...fresh, ...prev] : prev;
          olderCache.set(chatId, next);
          return next;
        });
      } else if (decrypted.length) {
        // Сервер вернул только уже известные сообщения — старше двигаться некуда.
        setHasMore(false);
      }
    } catch {
      /* сеть/узел недоступны: попробуем при следующем скролле к верху */
      return false;
    } finally {
      loadingOlderRef.current = false;
      setLoadingOlder(false);
    }
    return addedCount > 0;
  }, [chat, chatId, myUsername, hasMore, oldestSeq, data, older]);
  loadOlderRef.current = loadOlder;

  /* ------------------------------------------------------------- поиск */
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const searchActive = searchOpen && normalizedQuery.length > 0;
  searchActiveRef.current = searchActive;
  // Серверного поиска по чату нет (только listMessages пагинацией) — ищем по загруженным
  // расшифрованным сообщениям; эффект ниже догружает старые страницы, пока есть совпадения.
  const matchedRows = useMemo(
    () =>
      normalizedQuery
        ? allMessages
            .filter((m) => {
              if ((m.text ?? '').toLowerCase().includes(normalizedQuery)) return true;
              const names = [m.file?.name, ...(m.files ?? []).map((f) => f.name)].filter(Boolean);
              return names.some((n) => String(n).toLowerCase().includes(normalizedQuery));
            })
            .map((m): Row => ({ m, group: 'single' }))
        : [],
    [allMessages, normalizedQuery],
  );
  matchedRowsRef.current = matchedRows;
  // Индекс подсветленного совпадения по id: догрузка старых страниц вставляет совпадения
  // в начало и сдвигает числовые индексы — счётчик ведём по id, а не по позиции.
  const highlightedIndex = highlightedId ? matchedRows.findIndex((r) => r.m.id === highlightedId) : -1;
  const currentMatchIndex = highlightedIndex >= 0 ? highlightedIndex : matchIndex;
  const visibleRows = useMemo<Row[]>(() => {
    if (searchActive) return matchedRows.map((r) => ({ m: r.m, group: 'single' as BubbleGroup }));
    if (unreadCount <= 0 || !unreadReady) return rows;
    // Разделитель — перед строкой первого непрочитанного (по id; индекс allMessages
    // не совпадает со строками при фильтре топика).
    const byId = firstUnreadIdRef.current
      ? rows.findIndex((r) => r.m.id === firstUnreadIdRef.current || Boolean(r.album?.some((a) => a.id === firstUnreadIdRef.current)))
      : -1;
    const boundary = byId >= 0 ? byId : firstUnreadIndexRef.current;
    if (boundary <= 0 || boundary >= rows.length) return rows;
    return [
      ...rows.slice(0, boundary),
      { m: rows[boundary].m, group: 'single' as BubbleGroup, divider: true },
      ...rows.slice(boundary),
    ];
  }, [searchActive, matchedRows, rows, unreadCount, unreadReady]);
  visibleRowsRef.current = visibleRows;
  // Первый кадр ленты сразу у последнего сообщения (а не у самого старого), если сообщения уже есть.
  if (initialIndexRef.current === undefined && visibleRows.length > 0) initialIndexRef.current = visibleRows.length - 1;

  useEffect(() => {
    setMatchIndex(normalizedQuery ? 0 : -1);
    setHighlightedId(null);
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
  }, [normalizedQuery]);

  // Счётчик после догрузки старых совпадений: matchIndex догоняет подсветленное сообщение.
  useEffect(() => {
    if (highlightedIndex >= 0 && highlightedIndex !== matchIndex) setMatchIndex(highlightedIndex);
  }, [highlightedIndex, matchIndex]);

  // Новый запрос — новый бюджет догрузки старых страниц.
  useEffect(() => {
    searchPagesRef.current = 0;
    searchExhaustedRef.current = false;
    setSearchDone(false);
  }, [normalizedQuery, chatId]);

  // Прогрессивная догрузка истории при поиске: страницы по 40, пока совпадения не
  // исчерпаны (hasMore=false / страница без новых), сеть не перестанет отвечать
  // или не упрёмся в SEARCH_MAX_OLDER_PAGES. Одна страница без прогресса = стоп,
  // чтобы офлайн не долбил сервер в цикле.
  useEffect(() => {
    if (!searchActive) return undefined;
    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        while (!cancelled && !searchExhaustedRef.current && searchPagesRef.current < SEARCH_MAX_OLDER_PAGES) {
          const progressed = await loadOlderRef.current();
          if (cancelled) return;
          if (!progressed) {
            searchExhaustedRef.current = true;
            break;
          }
          searchPagesRef.current += 1;
        }
        // Финиш (исчерпано/потолок): state нужен, чтобы подсказка переключилась
        // с «ищем дальше» на финальную даже без последующих рендеров от данных.
        if (!cancelled) setSearchDone(true);
      })();
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchActive, normalizedQuery]);

  /* --------------------------------------------------- таймер «печатает» */
  // Несколько печатающих в группе: запись чата — Map username→at (легаси {username, at} тоже читаем).
  // Тик раз в секунду пере-вычисляет свежесть (<4 с) без записи в стор на каждый чих.
  useEffect(() => {
    setTypingTick(0);
    if (!typingEntry) return undefined;
    const t = setInterval(() => setTypingTick((v) => v + 1), 1000);
    return () => clearInterval(t);
  }, [typingEntry]);
  const typingNames = useMemo<string[]>(() => {
    void typingTick;
    const pairs: Array<[string, number]> = [];
    const raw = typingEntry as unknown;
    if (raw instanceof Map) {
      for (const [name, at] of raw as Map<string, number>) pairs.push([name, Number(at) || 0]);
    } else if (raw && typeof raw === 'object') {
      const legacy = raw as { username?: unknown; at?: unknown };
      if (typeof legacy.username === 'string' && legacy.username) pairs.push([legacy.username, Number(legacy.at) || 0]);
    }
    if (!pairs.length) return [];
    const displayByUsername = new Map<string, string>();
    for (const member of chat?.members ?? []) displayByUsername.set(member.username, member.displayName || member.username);
    const now = Date.now();
    const seen = new Set<string>();
    return pairs
      .filter(([name, at]) => Boolean(name) && name !== myUsername && now - at < 4000)
      .sort((a, b) => b[1] - a[1])
      .map(([name]) => displayByUsername.get(name) ?? name)
      .filter((name) => {
        if (seen.has(name)) return false;
        seen.add(name);
        return true;
      });
  }, [typingEntry, typingTick, chat?.members, myUsername]);
  const typingUsername = typingNames[0] ?? null;

  /* ------------------------------------------------------- вспышка новых */
  useEffect(() => {
    const ids = new Set(data.map((m) => m.id));
    if (prevIdsRef.current && data.length) {
      const added = data.filter((m) => !prevIdsRef.current?.has(m.id));
      const incoming = added.filter((m) => !m.mine);
      if (incoming.length) {
        setFlashIds((prev) => {
          const next = { ...prev };
          for (const m of incoming) next[m.id] = true;
          return next;
        });
        if (!atBottomRef.current) setNewCount((c) => c + incoming.length);
        // Скролл к концу выполнит onContentSizeChange после раскладки —
        // без таймеров и без «прыжка» на промежуточных рендерах.
        else pendingScrollRef.current = true;
        if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
        flashTimerRef.current = setTimeout(() => setFlashIds({}), 1600);
      }
    }
    prevIdsRef.current = ids;
  }, [chatQuery.data]);

  useEffect(() => () => {
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    // Не оставляем «висящие» загрузки и таймеры очистки при уходе с экрана.
    for (const timer of uploadCleanupRef.current.values()) clearTimeout(timer);
    uploadCleanupRef.current.clear();
    for (const handle of uploadsRef.current.values()) handle.controller.abort();
    uploadsRef.current.clear();
  }, []);

  /* --------------------------------------------------------- автоскролл */
  const scrollToEnd = useCallback((animated = true) => {
    listRef.current?.scrollToEnd({ animated });
  }, []);
  scrollToEndRef.current = () => listRef.current?.scrollToEnd({ animated: false });

  const initialScrollToRead = useCallback(() => {
    if (userScrolledRef.current || initialScrollDoneRef.current || Date.now() > initialWindowRef.current) return;
    // Позиционирование при открытии ведёт единый settle-проход ниже; этот быстрый путь
    // нужен только до его старта и никогда — поверх якоря восстановления.
    if (restoreTargetRef.current || initialScrollRef.current) return;
    initialScrollDoneRef.current = true;
    const unread = Math.max(0, Math.min(Number(chat?.unread ?? 0), allMessages.length));
    if (unread > 0) {
      const index = Math.max(0, allMessages.length - unread - 1);
      listRef.current?.scrollToIndex({ index, animated: false, viewPosition: 0.85 });
    } else {
      listRef.current?.scrollToEnd({ animated: false });
    }
  }, [chat?.unread, allMessages.length]);

  /**
   * Единый проход начального позиционирования (заменяет прежние конкурирующие таймеры).
   * Приоритет: ?msg= (ведёт seek) → unread>0 (как раньше: после последнего прочитанного /
   * перед первым непрочитанным) → сохранённый якорь скролла (догружая окно при необходимости)
   * → конец ленты. Лента скрыта до revealList(), поэтому прыжки не видны.
   */
  async function settleInitialPosition() {
    if (restoreDoneRef.current) return;
    const chatSnap = chatRef.current;
    if (!chatSnap) return;
    // Кэш мог дать лишь часть окна: ждём серверный фетч максимум ~900 мс (дальше — что есть).
    for (let i = 0; i < 9 && !queryFetchedRef.current; i += 1) {
      if (userScrolledRef.current) break;
      await sleepMs(100);
    }
    if (chatIdRef.current !== chatId) return;
    restoreDoneRef.current = true;
    initialScrollDoneRef.current = true;
    const explicitScroll = pendingScrollRef.current;
    pendingScrollRef.current = false;
    const msgs = allMessagesRef.current;
    if (!msgs.length) {
      revealList();
      return;
    }
    const totalUnread = Math.max(0, Math.min(Number(chatSnap.unread ?? 0), msgs.length));
    const firstUnread = Math.max(0, msgs.length - totalUnread);
    firstUnreadIndexRef.current = firstUnread;
    firstUnreadIdRef.current = totalUnread > 0 ? msgs[firstUnread]?.id ?? null : null;
    unreadSeenRef.current = new Set();
    setUnreadCount(totalUnread);
    setUnreadReady(true);
    if (userScrolledRef.current || msgTargetRef.current) {
      revealList();
      return;
    }
    if (totalUnread > 0) {
      const cachedReadId = getLastReadMessageId(chatId);
      const cachedReadIndex = cachedReadId ? msgs.findIndex((m) => m.id === cachedReadId) : -1;
      const targetId =
        cachedReadIndex >= 0
          ? msgs[Math.min(msgs.length - 1, cachedReadIndex + 1)]?.id
          : msgs[Math.max(0, firstUnread - 1)]?.id;
      const visibleIndex = targetId
        ? visibleRowsRef.current.findIndex((r) => r.m.id === targetId || Boolean(r.album?.some((a) => a.id === targetId)))
        : -1;
      if (visibleIndex >= 0) {
        // Разделитель «Новые сообщения» ещё не вставлен (unreadReady только что подняли):
        // строки с границы недочитаны сдвинутся на 1 после перерендера — учитываем, как раньше.
        const hasDivider = visibleRowsRef.current.some((r) => r.divider);
        const boundary = !hasDivider && firstUnreadIdRef.current
          ? visibleRowsRef.current.findIndex((r) => r.m.id === firstUnreadIdRef.current)
          : -1;
        const adjusted = boundary >= 0 && visibleIndex >= boundary ? visibleIndex + 1 : visibleIndex;
        listRef.current?.scrollToIndex({ index: adjusted, animated: false, viewPosition: 0.85 });
      }
      else {
        // visibleRows ещё без разделителя/строки цели — прежняя оценка по allMessages.
        const fallbackIndex = Math.max(0, msgs.length - totalUnread - 1);
        listRef.current?.scrollToIndex({ index: fallbackIndex, animated: false, viewPosition: 0.85 });
      }
      revealList();
      return;
    }
    const anchor = restoreTargetRef.current;
    if (anchor?.anchorId && !explicitScroll) {
      const loaded = await ensureMessageLoaded(anchor.anchorId).catch(() => false);
      if (userScrolledRef.current) {
        revealList();
        return;
      }
      let aligned = false;
      for (let i = 0; i < 25; i += 1) {
        const idx = visibleRowsRef.current.findIndex(
          (r) => r.m.id === anchor.anchorId || Boolean(r.album?.some((a) => a.id === anchor.anchorId)),
        );
        if (idx >= 0) {
          listRef.current?.scrollToIndex({ index: idx, animated: false, viewPosition: 0 });
          aligned = true;
          break;
        }
        if (userScrolledRef.current) break;
        await sleepMs(80);
      }
      if (!aligned && !loaded && !userScrolledRef.current) {
        // Якорь не догрузился — эвристика по последнему прочитанному, если он в окне.
        const lastReadId = getLastReadMessageId(chatId);
        const lastReadIndex = lastReadId
          ? visibleRowsRef.current.findIndex((r) => r.m.id === lastReadId)
          : -1;
        if (lastReadIndex >= 0 && lastReadIndex < visibleRowsRef.current.length - 1) {
          listRef.current?.scrollToIndex({ index: lastReadIndex, animated: false, viewPosition: 0.85 });
        } else {
          listRef.current?.scrollToEnd({ animated: false });
        }
      }
      revealList();
      return;
    }
    listRef.current?.scrollToEnd({ animated: false });
    revealList();
  }
  settleRef.current = settleInitialPosition;

  useEffect(() => {
    if (!chat || initialScrollRef.current || allMessages.length === 0) return;
    initialScrollRef.current = true;
    void settleRef.current();
  }, [chat, allMessages.length]);

  // Пустой чат или долгая раскладка: показываем ленту в любом случае, чтобы она не оставалась скрытой.
  // Пустой кэш: ждём ответ сервера, иначе лента успевает отрисоваться с начала и «перепрыгнуть» к концу.
  useEffect(() => {
    if (allMessages.length === 0 && chatQuery.isFetchedAfterMount) setListShown(true);
    const t = setTimeout(() => setListShown(true), 2500);
    return () => clearTimeout(t);
  }, [chatId, allMessages.length === 0, chatQuery.isFetchedAfterMount]);

  // Второй корректирующий проход после серверного фетча удалён: settleInitialPosition
  // ждёт fetched-окно сам и позиционирует ленту ровно один раз.

  function setHeaderCollapsed(next: boolean) {
    if (headerCollapsedRef.current === next) return;
    headerCollapsedRef.current = next;
    if (reduced) {
      headerCollapse.setValue(next ? 1 : 0);
      return;
    }
    Animated.spring(headerCollapse, {
      toValue: next ? 1 : 0,
      damping: motion.softSpring.damping,
      stiffness: motion.softSpring.stiffness,
      mass: motion.softSpring.mass,
      useNativeDriver: false,
    }).start();
  }

  function onScroll(e: NativeSyntheticEvent<NativeScrollEvent>) {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    const y = contentOffset.y;
    scrollY.setValue(y);
    const bottom = contentSize.height - (y + layoutMeasurement.height) < 90;
    // Сохраняем позицию с якорем (верхнее видимое сообщение); у самого низа якорь не нужен —
    // открытие в таком случае честно встаёт в конец, а не на сообщение у верхнего края.
    // До завершения settle не сохраняем: программные скроллы открытия — не выбор пользователя.
    if (Date.now() - lastScrollSaveRef.current > 700 && chatId && restoreDoneRef.current) {
      lastScrollSaveRef.current = Date.now();
      const anchorRaw = bottom ? null : topVisibleIdRef.current ?? getLastReadMessageId(chatId);
      setSavedScroll(chatId, {
        offset: y,
        anchorId: anchorRaw && !anchorRaw.startsWith(LOC_CLIENT_PREFIX) ? anchorRaw : null,
        ts: Date.now(),
      });
    }

    // Направление скролла: вниз — компактная шапка, вверх — полная (Telegram-style).
    // У самого низа шапку не схлопываем: её анимация меняет высоту списка и
    // вызывает «качели» при мелких колебаниях offset.
    const prevY = lastScrollYRef.current;
    lastScrollYRef.current = y;
    if (bottom) {
      if (headerCollapsedRef.current) setHeaderCollapsed(false);
    } else if (y <= 4) setHeaderCollapsed(false);
    else if (y > prevY + 0.5 && y > 24) setHeaderCollapsed(true);
    else if (y < prevY - 0.5) setHeaderCollapsed(false);

    if (bottom !== atBottomRef.current) {
      atBottomRef.current = bottom;
      setAtBottom(bottom);
      if (bottom) {
        setNewCount(0);
        setUnreadCount(0);
        // Сброс только на переходе через порог — без setState на каждый scroll-кадр.
        if (belowCountRef.current !== 0) {
          belowCountRef.current = 0;
          setBelowCount(0);
        }
      }
    }

    // Список не inverted: верх = старые сообщения, догружаем историю заранее.
    if (!searchActive && y < 1600 && !bottom) void loadOlder();
  }

  /* ------------------------------------------- прокрутка к сообщению/индексу */
  const scrollToIndexSafe = useCallback(
    (index: number) => {
      if (index < 0 || index >= visibleRows.length) return;
      listRef.current?.scrollToIndex({ index, animated: true, viewPosition: 0.45 });
    },
    [visibleRows.length],
  );

  /** Временная рамка вокруг совпадения (~1,5 с): существующие props пузыря (highlightActive). */
  const flashHighlight = useCallback((messageId: string) => {
    setHighlightedId(messageId);
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = setTimeout(() => setHighlightedId(null), 1500);
  }, []);

  /** Подсветка цели перехода: рамка поиска + вспышка пузыря (существующие механизмы). */
  const flashMessage = useCallback(
    (messageId: string) => {
      flashHighlight(messageId);
      setFlashIds((prev) => (prev[messageId] ? prev : { ...prev, [messageId]: true }));
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
      flashTimerRef.current = setTimeout(() => setFlashIds({}), 1600);
    },
    [flashHighlight],
  );

  /**
   * Закрытие поиска. С восстановлением — возвращаемся к позиции ленты до поиска
   * (offset или у конца) после перерендера полной ленты; без — вызывающий сам
   * скроллит к нужному сообщению (цитата/закреп из результатов поиска).
   */
  function closeSearch(restore: boolean) {
    setHighlightedId(null);
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    setSearchOpen(false);
    setSearchQuery('');
    if (!restore) return;
    const saved = searchRestoreRef.current;
    searchRestoreRef.current = null;
    if (!saved) return;
    setTimeout(() => {
      if (saved.atBottom) listRef.current?.scrollToEnd({ animated: false });
      else listRef.current?.scrollToOffset({ offset: Math.max(0, saved.offset), animated: false });
    }, 180);
  }

  /**
   * Догрузка окна вокруг сообщения вне загруженной ленты (пин/цитата/?msg=/якорь восстановления).
   * Сначала одно сообщение по id (hub GET /messages/:id): узнаём seq цели. Дальше — пагинация
   * от загруженного окна к цели (before= вниз страницами по 40, кап SEEK_MAX_PAGES; newer —
   * after=, но hub отдаёт новейшую страницу DESC, поэтому при большом гэпе добираем окно
   * before=targetSeq+1). Если GET недоступен — слепая пагинация вверх по id. Курсор локальный:
   * замыкания loadOlder здесь не годятся (стейт ещё не перерендерился между страницами).
   */
  async function ensureMessageLoaded(messageId: string): Promise<boolean> {
    const chatSnap = chatRef.current;
    if (!messageId || !chatSnap) return false;
    const hasTarget = (id: string) => allMessagesRef.current.some((m) => m.id === id || m.clientId === id);
    if (hasTarget(messageId)) return true;
    const token = ++seekTokenRef.current;
    seekingRef.current = true;
    setSeeking(true);
    const targetChatId = chatId;
    const alive = () => token === seekTokenRef.current && chatIdRef.current === targetChatId;
    const confirmedSeqs = (list: ViewMessage[]) =>
      list.map((m) => Number(m.seq)).filter((s) => s > 0 && s !== Number.MAX_SAFE_INTEGER);
    const bounds = () => {
      const seqs = confirmedSeqs(allMessagesRef.current);
      return seqs.length ? { min: Math.min(...seqs), max: Math.max(...seqs) } : { min: 0, max: 0 };
    };
    const commitOlderPage = (page: ViewMessage[]) => {
      if (!page.length) return;
      setOlder((prev) => {
        const seen = new Set<string>();
        const uniq: ViewMessage[] = [];
        for (const m of [...page, ...prev]) {
          const key = m.clientId ? `c:${m.clientId}` : `i:${m.id}`;
          if (seen.has(key) || seen.has(`i:${m.id}`)) continue;
          seen.add(key);
          seen.add(`i:${m.id}`);
          if (m.clientId) seen.add(`c:${m.clientId}`);
          uniq.push(m);
        }
        uniq.sort(compareChatMessages);
        olderCache.set(targetChatId, uniq);
        return uniq;
      });
    };
    const commitLoaded = (incoming: ViewMessage[]) => {
      if (!incoming.length) return;
      const dataSeqs = confirmedSeqs(dataRef.current);
      const dataMin = dataSeqs.length ? Math.min(...dataSeqs) : 0;
      const toOlder = incoming.filter((m) => dataMin > 0 && Number(m.seq) > 0 && Number(m.seq) < dataMin);
      const toQuery = incoming.filter((m) => !toOlder.includes(m));
      if (toOlder.length) commitOlderPage(toOlder);
      if (toQuery.length) {
        qc.setQueryData<ViewMessage[]>(['messages', targetChatId], (prev) => {
          const base = Array.isArray(prev) ? prev : [];
          const seen = new Set<string>();
          const uniq: ViewMessage[] = [];
          for (const m of [...base, ...toQuery]) {
            if (!m || seen.has(`i:${m.id}`) || (m.clientId && seen.has(`c:${m.clientId}`))) continue;
            seen.add(`i:${m.id}`);
            if (m.clientId) seen.add(`c:${m.clientId}`);
            uniq.push(m);
          }
          uniq.sort(compareChatMessages);
          return uniq;
        });
      }
    };
    const fetchDecrypt = async (params: { before?: number; after?: number }): Promise<ViewMessage[]> => {
      const envs = await api.api.listMessages(targetChatId, { ...params, limit: SEEK_PAGE_LIMIT }).catch(() => null);
      if (!envs?.length) return [];
      const decrypted = await decryptMany(envs, chatSnap, myUsername).catch(() => [] as ViewMessage[]);
      decrypted.sort(compareChatMessages);
      return decrypted;
    };
    const pageContains = (page: ViewMessage[], seq: number, id: string) =>
      page.some((m) => Number(m.seq) === seq || m.id === id || m.clientId === id);
    try {
      // 1) Цель по id: seq одним запросом, дальше идём пагинацией от окна к цели.
      let targetSeq = 0;
      let targetMsg: ViewMessage | null = null;
      try {
        const env = await api.api.getMessage(targetChatId, messageId);
        targetMsg = await decryptEnvelopeAuto(env, chatSnap, myUsername).catch(() => null);
        if (targetMsg) targetSeq = Number(targetMsg.seq) || Number(env.seq) || 0;
      } catch {
        /* одно сообщение недоступно (офлайн/mesh) — ниже слепая пагинация по id */
      }
      if (!alive()) return false;
      if (targetMsg && targetSeq > 0) {
        const targetId = targetMsg.id;
        const { min, max } = bounds();
        if (!min) {
          commitLoaded([targetMsg]);
          return true;
        }
        if (targetSeq >= min && targetSeq <= max) {
          // seq внутри окна, но строки нет (гэп/удалённое) — вставляем саму цель.
          commitLoaded([targetMsg]);
          return true;
        }
        if (targetSeq < min) {
          let cursor = min;
          let found = false;
          for (let p = 0; p < SEEK_MAX_PAGES; p += 1) {
            if (!alive()) return false;
            const page = await fetchDecrypt({ before: cursor });
            if (!alive()) return false;
            if (!page.length) break;
            commitOlderPage(page);
            if (pageContains(page, targetSeq, targetId)) {
              found = true;
              break;
            }
            const pageSeqs = confirmedSeqs(page);
            if (!pageSeqs.length) break;
            cursor = Math.min(...pageSeqs);
            if (!(cursor > targetSeq) || page.length < SEEK_PAGE_LIMIT) break;
          }
          if (!found) {
            // Цель дальше капа/за гэпом: окно, заканчивающееся целью, + сама цель.
            const tail = await fetchDecrypt({ before: targetSeq + 1 });
            if (!alive()) return false;
            if (tail.length) commitOlderPage(tail);
            if (!pageContains(tail, targetSeq, targetId)) commitLoaded([targetMsg]);
          }
          return true;
        }
        // targetSeq > max: after= отдаёт новейшую страницу — при гэпе >40 она цель перепрыгнет.
        const forward = await fetchDecrypt({ after: max });
        if (!alive()) return false;
        if (!forward.length) {
          const tail = await fetchDecrypt({ before: targetSeq + 1 });
          if (tail.length) commitLoaded(tail);
          else commitLoaded([targetMsg]);
          return true;
        }
        commitLoaded(forward);
        if (!pageContains(forward, targetSeq, targetId)) {
          const forwardSeqs = confirmedSeqs(forward);
          const forwardMin = forwardSeqs.length ? Math.min(...forwardSeqs) : 0;
          if (forwardMin > targetSeq) {
            const tail = await fetchDecrypt({ before: targetSeq + 1 });
            if (tail.length) commitLoaded(tail);
            else commitLoaded([targetMsg]);
          } else {
            let cursor = forwardSeqs.length ? Math.max(...forwardSeqs) : max;
            for (let p = 0; p < SEEK_MAX_PAGES && cursor < targetSeq; p += 1) {
              if (!alive()) return false;
              const page = await fetchDecrypt({ after: cursor });
              if (!alive()) return false;
              if (!page.length) break;
              commitLoaded(page);
              if (pageContains(page, targetSeq, targetId)) break;
              const pageSeqs = confirmedSeqs(page);
              if (!pageSeqs.length) break;
              const nextCursor = Math.max(...pageSeqs);
              if (!(nextCursor > cursor)) break;
              cursor = nextCursor;
            }
            if (!hasTarget(messageId) && !hasTarget(targetId)) commitLoaded([targetMsg]);
          }
        }
        return true;
      }
      // 2) GET не ответил: слепая пагинация вверх по загруженным границам в поисках id.
      const initial = bounds();
      if (!initial.min) return false;
      let cursor = initial.min;
      for (let p = 0; p < SEEK_MAX_PAGES; p += 1) {
        if (!alive()) return false;
        const page = await fetchDecrypt({ before: cursor });
        if (!alive()) return false;
        if (!page.length) break;
        commitOlderPage(page);
        if (page.some((m) => m.id === messageId || m.clientId === messageId)) return true;
        const pageSeqs = confirmedSeqs(page);
        if (!pageSeqs.length || page.length < SEEK_PAGE_LIMIT) break;
        cursor = Math.min(...pageSeqs);
      }
      return hasTarget(messageId);
    } finally {
      if (token === seekTokenRef.current) {
        seekingRef.current = false;
        setSeeking(false);
      }
    }
  }

  /** Догрузить цель (ensureMessageLoaded) и проскроллить с подсветкой; ручной скролл во время seek отменяет финальный прыжок. */
  async function seekToMessage(messageId: string, opts: { highlight?: boolean } = {}) {
    const highlight = opts.highlight !== false;
    const seekChatId = chatId;
    const ok = await ensureMessageLoaded(messageId).catch(() => false);
    const target = allMessagesRef.current.find((m) => m.id === messageId || m.clientId === messageId);
    const resolvedId = target?.id ?? messageId;
    if (target?.topicId && activeTopicId && target.topicId !== activeTopicId) setActiveTopicId(null);
    if (searchActiveRef.current) closeSearch(false);
    const wasScrolled = userScrolledRef.current;
    for (let i = 0; i < 40; i += 1) {
      if (chatIdRef.current !== seekChatId) return;
      const idx = visibleRowsRef.current.findIndex(
        (r) =>
          r.m.id === resolvedId ||
          r.m.id === messageId ||
          Boolean(r.album?.some((a) => a.id === resolvedId || a.id === messageId)),
      );
      if (idx >= 0) {
        listRef.current?.scrollToIndex({ index: idx, animated: true, viewPosition: 0.45 });
        if (highlight) flashMessage(resolvedId);
        return;
      }
      if (userScrolledRef.current && !wasScrolled) return;
      await sleepMs(80);
    }
    if (highlight && !ok) pushToast({ kind: 'info', message: 'Сообщение не загружено — проверьте соединение' });
  }
  seekToMessageRef.current = seekToMessage;

  function scrollToMessage(messageId: string) {
    const index = visibleRows.findIndex((r) => r.m.id === messageId || Boolean(r.album?.some((a) => a.id === messageId)));
    if (index >= 0) {
      scrollToIndexSafe(index);
      flashMessage(messageId);
      return;
    }
    void seekToMessage(messageId);
  }

  function goMatch(delta: number) {
    if (!matchedRows.length) return;
    const base = highlightedIndex >= 0 ? highlightedIndex : matchIndex < 0 ? 0 : matchIndex;
    const next = (base + delta + matchedRows.length) % matchedRows.length;
    setMatchIndex(next);
    const targetId = matchedRows[next]?.m.id;
    if (targetId) flashHighlight(targetId);
    scrollToIndexSafe(next);
  }

  // Первый кадр по новому запросу — к первому совпадению. Список читаем через ref:
  // иначе догрузка старых страниц (visibleRows.length) перезапускала бы эффект
  // и утягивала ленту наверх при каждом новом совпадении.
  useEffect(() => {
    if (!searchActive) return undefined;
    const t = setTimeout(() => {
      const first = matchedRowsRef.current[0];
      if (!first) return;
      flashHighlight(first.m.id);
      listRef.current?.scrollToIndex({ index: 0, animated: true, viewPosition: 0.45 });
    }, 120);
    return () => clearTimeout(t);
  }, [normalizedQuery, searchActive, flashHighlight]);

  /* ---------------- переход к сообщению из in-app уведомления (?msg=id) --- */
  const targetMsgId = String(params.msg ?? '');
  const msgJumpRef = useRef('');
  useEffect(() => {
    if (!targetMsgId || msgJumpRef.current === targetMsgId || !chat) return;
    msgJumpRef.current = targetMsgId;
    // Цель может быть вне загруженного окна — seek догружает страницы к ней сам.
    void seekToMessageRef.current(targetMsgId);
  }, [targetMsgId, chat?.id]);

  /* ------------------------------------------------------------- отправка */

  /** Пружинное нажатие кнопки отправки: сжатие 0.9 с лёгким overshoot. */
  function pressSend(pressed: boolean) {
    if (reduced) {
      sendScale.setValue(pressed ? 0.9 : 1);
      return;
    }
    Animated.spring(sendScale, {
      toValue: pressed ? 0.9 : 1,
      damping: motion.pressSpring.damping,
      stiffness: motion.pressSpring.stiffness,
      mass: motion.pressSpring.mass,
      useNativeDriver: true,
    }).start();
  }

  /** Принудительная очистка: автозамена (T9) на iOS/Android может дописать исправленное слово уже
   * после clear(), поэтому повторяем очистку после того, как клавиатура применит правку. */
  function hardClearInput() {
    setText('');
    inputRef.current?.clear();
    setInputHeight(INPUT_MIN);
    for (const ms of [30, 120, 300]) {
      setTimeout(() => {
        inputRef.current?.clear();
        setText('');
      }, ms);
    }
  }
  const body0Ref = useRef('');

  async function onSend() {
    body0Ref.current = text.trim();
    const body = text.trim();
    // Текст не блокируем на время чужой медиа-загрузки: оптимистичное
    // сообщение уходит в кэш сразу, а транспорт решает HTTP/mesh.
    if (!body && pendingFiles.length === 0 && !fwdDraft) return;
    if (!canCompose) {
      setError(
        !chat
          ? 'Чат ещё загружается. Подождите пару секунд.'
          : 'Ключ чата ещё не получен. Подключитесь к Hub или модулю и повторите.',
      );
      return;
    }
    if (editing && sending) return;
    stopTypingSignal();

    if (editing) {
      setSending(true);
      setError('');
      try {
        const mod = (await import('../../../src/data/messaging')) as unknown as {
          editMessage?: (chatId: string, messageId: string, payload: { text: string }, myUsername: string) => Promise<unknown>;
        };
        if (typeof mod.editMessage !== 'function') throw new Error('Редактирование пока недоступно');
        await mod.editMessage(chatId, editing.id, { text: body }, myUsername);
        setEditing(null);
        setText('');
        inputRef.current?.clear();
        setInputHeight(INPUT_MIN);
        await chatQuery.refetch();
        pushToast({ kind: 'success', message: 'Сообщение изменено' });
      } catch (e: unknown) {
        const editHint = e instanceof Error && e.message.includes('edit_window_expired')
          ? 'Редактирование доступно 48 часов с момента отправки.'
          : humanError(e);
        setError(editHint);
        pushToast({ kind: 'error', message: editHint });
      } finally {
        setSending(false);
      }
      return;
    }

    // Пересылка уходит первым сообщением. Набранный текст — подпись внутри этого же сообщения (caption).
    // Если к черновику прикреплены свои файлы, текст остаётся подписью к ним (как обычно), а пересылка идёт
    // отдельным сообщением без подписи: свои вложения с пересылкой не смешиваем.
    if (fwdDraft) {
      const withFiles = pendingFiles.length > 0;
      void sendForward(fwdDraft, replyTo?.id, withFiles ? '' : body);
      if (!withFiles) {
        hardClearInput();
        setReplyTo(null);
        return;
      }
    }
    if (!body && pendingFiles.length === 0) {
      setReplyTo(null);
      return;
    }

    /* --- текст: optimistic update через useMutation --- */
    const clientId = makeClientId();
    const replyId = replyTo?.id;
    const prevReply = replyTo;
    const postAsChannel = isChannel;
    hardClearInput();
    setReplyTo(null);
    atBottomRef.current = true;
    setAtBottom(true);
    setNewCount(0);
    pendingScrollRef.current = true;
    try {
      sounds.send();
      haptics.send();
    } catch {
      /* звук не критичен */
    }
    setError('');
    const attached = pendingFiles;
    setPendingFiles([]);
    const proceed = () => {
      if (attached.length) {
        // Одно сообщение: текст + до 10 вложений (данный слой уже умеет это).
        startMediaUpload(attached, replyId, body);
      } else {
        sendMutation.mutate(
          { body, clientId, myUsername, replyId, asChannel: postAsChannel, scheme: isE2e ? 'e2e' : 'server' },
          {
            onError: () => {
              // Мутация откатила оптимистичный пузырь — возвращаем текст (и черновик) в композер, а не теряем ввод.
              setText(body);
              setTimeout(() => setText(body), 320);
              if (prevReply) setReplyTo(prevReply);
              haptics.error();
              sounds.error();
            },
          },
        );
      }
    };
    if (attached.length && channel !== 'internet' && !attached.every((a) => a.mime === 'audio/codec2')) {
      Alert.alert('Медиа только через интернет', 'Сообщение с вложениями будет отправлено, когда появится интернет. Продолжить?', [
        { text: 'Отмена', style: 'cancel' },
        { text: 'Продолжить', onPress: proceed },
      ]);
      return;
    }
    proceed();
  }

  /* --- отложенная отправка: только онлайн, без локальной очереди --- */
  function scheduledErrorText(e: unknown): string {
    const code = (e as { code?: string }).code;
    if (code === 'send_at_in_past') return 'Время отправки уже прошло — выберите другое.';
    if (code === 'send_at_too_far') return 'Нельзя запланировать дальше чем на год.';
    if (code === 'invalid_send_at') return 'Некорректное время отправки.';
    if (code === 'too_many_scheduled') return 'Слишком много отложенных сообщений.';
    if (e instanceof Error && e.message && e.message !== 'device_keys_missing') return e.message;
    return humanError(e);
  }

  function openSchedulePicker() {
    if (editing) {
      pushToast({ kind: 'error', message: 'Отредактированное сообщение нельзя запланировать — отправьте как есть или отмените правку.' });
      return;
    }
    if (fwdDraft) {
      pushToast({ kind: 'error', message: 'Отложенная пересылка пока недоступна.' });
      return;
    }
    if (!text.trim() && pendingFiles.length === 0) return;
    if (!canCompose) {
      setError(!chat ? 'Чат ещё загружается. Подождите пару секунд.' : 'Ключ чата ещё не получен. Подключитесь к Hub или модулю и повторите.');
      return;
    }
    if (!transportOnline) {
      pushToast({
        kind: 'error',
        message: 'Отложенные сообщения требуют интернет-соединения. Сейчас нет связи с сервером — сообщение не запланировано.',
      });
      return;
    }
    setScheduleOpen(true);
  }

  async function onScheduleConfirm(date: Date) {
    setScheduleOpen(false);
    if (!transportOnline) {
      pushToast({
        kind: 'error',
        message: 'Отложенные сообщения требуют интернет-соединения. Сейчас нет связи с сервером — сообщение не запланировано.',
      });
      return;
    }
    const sendAt = date.toISOString();
    const body = text.trim();
    const attached = pendingFiles;
    const clientId = makeClientId();
    const replyId = replyTo?.id;
    const prevReply = replyTo;
    const postAsChannel = isChannel;
    setSending(true);
    setError('');
    atBottomRef.current = true;
    setAtBottom(true);
    setNewCount(0);
    pendingScrollRef.current = true;
    try {
      sounds.send();
      haptics.send();
    } catch {
      /* звук не критичен */
    }

    if (attached.length) {
      const attachments = attached.map((f) => ({
        id: '',
        key: '',
        name: f.name,
        mime: f.mime,
        size: f.bytes.length,
        duration: f.duration,
        ...(f.gif ? { gif: true } : {}),
      }));
      const firstImg = attached.find((f) => f.mime.toLowerCase().startsWith('image/'));
      upsertOptimistic({
        id: clientId,
        clientId,
        seq: Number.MAX_SAFE_INTEGER,
        senderUsername: myUsername,
        mine: true,
        createdAt: new Date().toISOString(),
        kind: 'media',
        text: body || undefined,
        file: attachments[0],
        files: attachments,
        replyTo: replyId ?? null,
        scheme: isE2e ? 'e2e' : 'server',
        reactions: [],
        delivered: false,
        failed: false,
        pending: true,
        asChannel: postAsChannel,
        scheduledAt: sendAt,
        uploadStage: 'compress',
        uploadProgress: 0,
        localPreview: firstImg ? bytesToDataUri(firstImg.bytes, firstImg.mime) : undefined,
      });
      hardClearInput();
      setPendingFiles([]);
      setReplyTo(null);
      try {
        const vm = await attachManyAndSendWithProgress(chatId, attached, body, myUsername, {
          clientId,
          replyTo: replyId,
          asChannel: postAsChannel,
          scheduledAt: sendAt,
        }, {
          onPreview: (dataUri) => patchOptimistic(clientId, { localPreview: dataUri }),
          onStage: (stage) => patchOptimistic(clientId, { uploadStage: stage, pending: true, failed: false }),
          onProgress: (progress) => patchOptimistic(clientId, { uploadProgress: progress }),
        });
        upsertOptimistic({ ...vm, clientId: vm.clientId ?? clientId, uploadStage: null, uploadProgress: 1 });
        pushToast({ kind: 'success', message: `Запланировано на ${formatScheduledFull(sendAt)}` });
      } catch (e: unknown) {
        removeOptimistic(clientId);
        setPendingFiles(attached);
        setText(body);
        setTimeout(() => setText(body), 320);
        if (prevReply) setReplyTo(prevReply);
        pushToast({ kind: 'error', message: scheduledErrorText(e) });
        haptics.error();
        sounds.error();
      }
      setSending(false);
      return;
    }

    upsertOptimistic({
      id: clientId,
      clientId,
      seq: Number.MAX_SAFE_INTEGER,
      senderUsername: myUsername,
      mine: true,
      createdAt: new Date().toISOString(),
      kind: 'text',
      text: body,
      replyTo: replyId ?? null,
      scheme: isE2e ? 'e2e' : 'server',
      reactions: [],
      delivered: false,
      failed: false,
      pending: true,
      asChannel: postAsChannel,
      scheduledAt: sendAt,
    });
    hardClearInput();
    setReplyTo(null);
    try {
      const vm = await scheduleMessage(chatId, { text: body }, 'text', myUsername, {
        sendAt,
        replyTo: replyId,
        clientId,
        asChannel: postAsChannel,
      });
      upsertOptimistic(vm);
      pushToast({ kind: 'success', message: `Запланировано на ${formatScheduledFull(sendAt)}` });
    } catch (e: unknown) {
      removeOptimistic(clientId);
      setText(body);
      setTimeout(() => setText(body), 320);
      if (prevReply) setReplyTo(prevReply);
      pushToast({ kind: 'error', message: scheduledErrorText(e) });
      haptics.error();
      sounds.error();
    }
    setSending(false);
  }

  async function confirmCancelScheduled() {
    const m = scheduledCancelTarget;
    setScheduledCancelTarget(null);
    if (!m) return;
    const key = m.clientId ?? m.id;
    if (!m.scheduledId) {
      removeOptimistic(key);
      return;
    }
    try {
      await cancelScheduledMessage(m.scheduledId);
      removeOptimistic(key);
      pushToast({ kind: 'success', message: 'Отложенная отправка отменена' });
    } catch (e: unknown) {
      if ((e as { status?: number }).status === 404) {
        removeOptimistic(key);
        pushToast({ kind: 'error', message: 'Сообщение уже отправлено или отменено' });
        void chatQuery.refetch().catch(() => undefined);
        return;
      }
      pushToast({ kind: 'error', message: scheduledErrorText(e) });
    }
  }

  // Панель эмодзи/стикеров/GIF (на ПК она в оболочке и общается с диалогом через шину).
  // Поле пусто — стикер/эмодзи/GIF уходят сразу и без фона; в поле есть текст — вставляются в него.
  const panelRef = useRef<{
    emoji: (e: string) => void;
    sticker: (s: { id: string; emoji: string }) => void;
    gif: (g: { mime: string }, bytes: Uint8Array) => void;
  }>({ emoji: () => undefined, sticker: () => undefined, gif: () => undefined });
  useEffect(() => {
    if (!wide) return undefined;
    setComposerHandlers({
      emoji: (e) => panelRef.current.emoji(e),
      sticker: (st) => panelRef.current.sticker(st as never),
      gif: (g, bytes) => panelRef.current.gif(g, bytes),
    });
    return () => setComposerHandlers(null);
  }, [wide]);

  /** Сообщение без вложений напрямую, минуя поле ввода (стикер-маркер или одиночный эмодзи). */
  function sendPlain(body: string) {
    if (!canCompose) return;
    stopTypingSignal();
    const clientId = makeClientId();
    const postAsChannel = isChannel;
    const replyId = replyTo?.id;
    setReplyTo(null);
    atBottomRef.current = true;
    setAtBottom(true);
    pendingScrollRef.current = true;
    sendMutation.mutate({ body, clientId, myUsername, replyId, asChannel: postAsChannel, scheme: isE2e ? 'e2e' : 'server' });
  }

  const fieldEmpty = !text.trim() && !editing && pendingFiles.length === 0 && !fwdDraft;
  panelRef.current = {
    // Эмодзи: в пустом поле уходит сразу, иначе встаёт в текст одним символом.
    emoji: (e) => (fieldEmpty ? sendPlain(e) : setText((t) => t + e)),
    // Стикер: в пустом поле уходит сразу (без фона), иначе в текст встаёт его эмодзи — один символ.
    sticker: (st) => (fieldEmpty ? sendPlain(makeStickerText(st)) : setText((t) => t + st.emoji)),
    // GIF: в пустом поле уходит сразу, иначе прикрепляется к набранному тексту подписью.
    gif: (g, bytes) => {
      const ext = g.mime === 'image/webp' ? 'webp' : 'gif';
      const file = { name: `kinto-gif.${ext}`, mime: g.mime, bytes, gif: true };
      // Перед отправкой сверяем с Hub: GIF могли заблокировать после того, как список панели был загружен.
      const gi = g as { objectId?: string; key?: string };
      if (gi.objectId || gi.key) {
        void checkGifBlocked({ id: gi.objectId, key: gi.key }).then((reason) => {
          if (reason !== null) pushToast({ kind: 'error', message: BLOCKED_TEXT });
          else sendGifFile(file);
        });
        return;
      }
      sendGifFile(file);
    },
  };
  function sendGifFile(file: PickedFile) {
    if (fieldEmpty) {
      if (!canCompose) return;
      startMediaUpload([file], replyTo?.id);
      setReplyTo(null);
      setPanelOpen(false);
    } else {
      setPendingFiles((cur) => [...cur, file].slice(0, 10));
    }
  }

  /* --- медиа: превью → сжатие → шифрование → загрузка с прогрессом --- */
  function performMediaUpload(
    clientId: string,
    files: PickedFile[],
    text: string,
    replyId: string | undefined,
    controller: AbortController,
    postAsChannel: boolean,
  ) {
    setSending(true);
    setError('');
    void (async () => {
      try {
        const vm = await attachManyAndSendWithProgress(
          chatId,
          files,
          text,
          myUsername,
          { clientId, replyTo: replyId, signal: controller.signal, asChannel: postAsChannel },
          {
            onPreview: (dataUri) => patchOptimistic(clientId, { localPreview: dataUri }),
            onStage: (stage) => patchOptimistic(clientId, { uploadStage: stage, pending: true, failed: false }),
            onProgress: (progress) => patchOptimistic(clientId, { uploadProgress: progress }),
          },
        );
        upsertOptimistic({ ...vm, clientId: vm.clientId ?? clientId, uploadStage: null, uploadProgress: 1 });
        if (vm.delivered && !String(vm.id).startsWith('loc-')) {
          commitToCache({ ...vm, clientId: vm.clientId ?? clientId, uploadStage: null, uploadProgress: 1 });
        }
        atBottomRef.current = true;
        setAtBottom(true);
        setNewCount(0);
        pendingScrollRef.current = true;
        if (!vm.failed) {
          try {
            sounds.send();
            haptics.send();
          } catch {
            /* звук не критичен */
          }
          await chatQuery.refetch().catch(() => undefined);
        } else {
          patchOptimistic(clientId, { pending: false, failed: true, uploadStage: null, uploadProgress: 0 });
          haptics.error();
          sounds.error();
        }
        if (vm.delivered) scheduleOptimisticCleanup(clientId);
      } catch (e: unknown) {
        if (controller.signal.aborted) {
          removeOptimistic(clientId);
          uploadsRef.current.delete(clientId);
          return;
        }
        const msg = humanError(e);
        patchOptimistic(clientId, { pending: false, failed: true, uploadStage: null, uploadProgress: 0 });
        setError(msg);
        haptics.error();
        sounds.error();
        pushToast({ kind: 'error', message: msg });
      } finally {
        setSending(false);
        setDropBusy(false);
      }
    })();
  }

  function startMediaUpload(input: PickedFile | PickedFile[], replyId?: string, text = '') {
    const files = (Array.isArray(input) ? input : [input]).slice(0, 10);
    if (!files.length) return;
    const clientId = makeClientId();
    const postAsChannel = isChannel;
    const attachments = files.map((f) => ({
      id: f.id ?? '',
      key: '',
      name: f.name,
      mime: f.mime,
      size: f.bytes.length,
      duration: f.duration,
      ...(f.gif ? { gif: true } : {}),
    }));
    const optimisticMessage: ViewMessage = {
      id: clientId,
      clientId,
      seq: Number.MAX_SAFE_INTEGER,
      senderUsername: myUsername,
      mine: true,
      createdAt: new Date().toISOString(),
      kind: 'media',
      text: text || undefined,
      file: attachments[0],
      files: attachments,
      replyTo: replyId ?? null,
      scheme: isE2e ? 'e2e' : 'server',
      reactions: [],
      uploadStage: 'compress',
      uploadProgress: 0,
      delivered: false,
      failed: false,
      pending: true,
      asChannel: postAsChannel,
    };
    upsertOptimistic(optimisticMessage);
    setReplyTo(null);
    atBottomRef.current = true;
    setAtBottom(true);
    setNewCount(0);
    pendingScrollRef.current = true;

    const controller = new AbortController();
    const retry = () => {
      const next = new AbortController();
      uploadsRef.current.set(clientId, { controller: next, retry });
      patchOptimistic(clientId, { pending: true, failed: false, uploadStage: 'compress', uploadProgress: 0 });
      performMediaUpload(clientId, files, text, replyId, next, postAsChannel);
    };
    uploadsRef.current.set(clientId, { controller, retry });
    performMediaUpload(clientId, files, text, replyId, controller, postAsChannel);
  }

  function retryUpload(clientId: string) {
    uploadsRef.current.get(clientId)?.retry();
  }

  function cancelUpload(clientId: string) {
    uploadsRef.current.get(clientId)?.controller.abort();
    uploadsRef.current.delete(clientId);
    const timer = uploadCleanupRef.current.get(clientId);
    if (timer) {
      clearTimeout(timer);
      uploadCleanupRef.current.delete(clientId);
    }
    // Отмена по-настоящему: ни конверта в outbox, ни сохранённых байтов не оставляем — иначе «отменённое» воскресает после перезапуска.
    void removeOutbox(clientId).catch(() => undefined);
    void clearPersistedBytes(clientId).catch(() => undefined);
    removeOptimistic(clientId);
  }

  function onAttach(picked: PickedFile | PickedFile[]) {
    if (!canCompose) {
      setError(isE2e ? 'Ключ чата ещё не получен — медиа отправить нельзя.' : 'Чат ещё загружается — попробуйте через мгновение.');
      return;
    }
    const files = (Array.isArray(picked) ? picked : [picked]).slice(0, 10);
    if (!files.length) return;
    // Только кладём в черновик: отправка happens по кнопке Send вместе с текстом.
    setPendingFiles((prev) => [...prev, ...files].slice(0, 10));
    setError('');
    setTimeout(() => inputRef.current?.focus(), 60);
  }

  /** Опрос: kind='poll', text=вопрос, метаданные — в header.poll (только серверные чаты). */
  async function sendPoll(draft: PollDraft) {
    if (isE2e) {
      pushToast({ kind: 'error', message: 'Опросы недоступны в секретных чатах' });
      return;
    }
    if (!canCompose) {
      pushToast({ kind: 'error', message: 'Чат ещё загружается — попробуйте через мгновение.' });
      return;
    }
    const clientId = makeClientId();
    const postAsChannel = isChannel;
    const poll = { question: draft.question, options: draft.options, multiple: draft.multiple, anonymous: draft.anonymous };
    const optimistic: ViewMessage = {
      id: clientId,
      clientId,
      seq: Number.MAX_SAFE_INTEGER,
      senderUsername: myUsername,
      mine: true,
      createdAt: new Date().toISOString(),
      kind: 'poll',
      text: draft.question,
      poll: { ...poll, closed: false, results: { counts: draft.options.map(() => 0), voters: 0, myChoices: null, closed: false } },
      replyTo: replyTo?.id ?? null,
      scheme: 'server',
      reactions: [],
      delivered: false,
      failed: false,
      pending: true,
      asChannel: postAsChannel,
    };
    upsertOptimistic(optimistic);
    setReplyTo(null);
    atBottomRef.current = true;
    setAtBottom(true);
    pendingScrollRef.current = true;
    try {
      const vm = await sendMessage(chatId, { text: draft.question }, 'poll', myUsername, {
        clientId,
        replyTo: optimistic.replyTo ?? undefined,
        asChannel: postAsChannel,
        scheme: 'server',
        poll,
      });
      upsertOptimistic({ ...vm, poll: vm.poll ?? optimistic.poll, clientId: vm.clientId ?? clientId });
      if (vm.delivered && !String(vm.id).startsWith('loc-')) commitToCache({ ...vm, poll: vm.poll ?? optimistic.poll, clientId: vm.clientId ?? clientId });
      await chatQuery.refetch().catch(() => undefined);
      if (vm.delivered) scheduleOptimisticCleanup(clientId);
    } catch (e: unknown) {
      patchOptimistic(clientId, { pending: false, failed: true });
      pushToast({ kind: 'error', message: humanError(e) });
    }
  }

  /** Голосовое уходит сразу по окончании записи, без черновика. */
  function sendVoice(file: PickedFile) {
    if (!canCompose) {
      setError(isE2e ? 'Ключ чата ещё не получен — голосовое отправить нельзя.' : 'Чат ещё загружается — попробуйте через мгновение.');
      return;
    }
    setError('');
    try {
      sounds.send();
      haptics.send();
    } catch {
      /* звук не критичен */
    }
    // Без подтверждений: по kMesh голосовое уходит сразу (запись ограничена 60 с), иначе ждёт интернета в очереди.
    startMediaUpload(file, replyTo?.id);
  }

  /* -------------------------------------------- drag&drop файлов (только web) */
  const onAttachRef = useRef(onAttach);
  onAttachRef.current = onAttach;

  useEffect(() => {
    if (Platform.OS !== 'web') return undefined;
    const node = dragRootRef.current as unknown as HTMLElement | null;
    if (!node || typeof node.addEventListener !== 'function') return undefined;

    let depth = 0;
    const onDragEnter = (e: DragEvent) => {
      e.preventDefault();
      depth += 1;
      setDragActive(true);
    };
    const onDragOver = (e: DragEvent) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const onDragLeave = (e: DragEvent) => {
      e.preventDefault();
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragActive(false);
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      depth = 0;
      setDragActive(false);
      const files = Array.from(e.dataTransfer?.files ?? []).slice(0, 10);
      if (!files.length) return;
      void (async () => {
        try {
          setDropBusy(true);
          const picked = await Promise.all(files.map(async (file) => ({
            name: file.name || 'file',
            mime: file.type || 'application/octet-stream',
            bytes: new Uint8Array(await file.arrayBuffer()),
          })));
          onAttachRef.current(picked);
        } catch {
          pushToast({ kind: 'error', message: 'Не удалось прочитать перетаскиваемый файл' });
        }
      })();
    };

    node.addEventListener('dragenter', onDragEnter);
    node.addEventListener('dragover', onDragOver);
    node.addEventListener('dragleave', onDragLeave);
    node.addEventListener('drop', onDrop);
    return () => {
      node.removeEventListener('dragenter', onDragEnter);
      node.removeEventListener('dragover', onDragOver);
      node.removeEventListener('dragleave', onDragLeave);
      node.removeEventListener('drop', onDrop);
    };
  }, [pushToast]);

  // Индикатор загрузки перетаскиваемого файла гаснет, когда отправка завершилась.
  useEffect(() => {
    if (!dropBusy || sending) return undefined;
    const t = setTimeout(() => setDropBusy(false), 600);
    return () => clearTimeout(t);
  }, [dropBusy, sending]);

  /* --------------------------------------------------------------- typing */
  /** Свой typing снят: отправка/пустой текст/blur. Серверного stop-сигнала нет — получатели
   *  протухнут сами за 4 с, здесь гасим только свою отправку и локальную запись. */
  function stopTypingSignal() {
    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    typingSentAtRef.current = 0;
    useStore.getState().clearTyping(chatId, myUsername);
  }
  useEffect(() => {
    if (!text.trim() || editing || !canCompose) {
      stopTypingSignal();
      return undefined;
    }
    const nowMs = Date.now();
    const wait = Math.max(1500, 3000 - (nowMs - typingSentAtRef.current));
    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    typingTimerRef.current = setTimeout(() => {
      typingSentAtRef.current = Date.now();
      const p = (api.api as unknown as { typing?: (id: string) => Promise<unknown> }).typing?.(chatId);
      if (p && typeof p.catch === 'function') p.catch(() => undefined);
    }, wait);
    return () => {
      if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    };
  }, [text, chatId, editing, canCompose]);

  /* ------------------------------------------------------------- действия */
  async function copyMessageText(value: string) {
    setSheetMessage(null);
    const ok = await copyText(value);
    pushToast({ kind: ok ? 'success' : 'error', message: ok ? 'Скопировано' : 'Не удалось скопировать' });
  }

  function startReply(m: ViewMessage) {
    setSheetMessage(null);
    setEditing(null);
    setReplyTo(m);
    setTimeout(() => inputRef.current?.focus(), 60);
  }

  /** Проверка и подготовка пересылки: открывает выбор получателя. */
  async function startForward(m: ViewMessage) {
    setSheetMessage(null);
    if (m.kind === 'system') return void pushToast({ kind: 'error', message: 'Системные сообщения пересылать нельзя' });
    if (m.failed || m.pending || String(m.id).startsWith('loc-')) {
      return void pushToast({ kind: 'error', message: 'Это сообщение ещё не доставлено или не расшифровано — переслать нельзя' });
    }
    if (m.longRef) return void pushToast({ kind: 'error', message: 'Длинное сообщение ещё загружается — переслать нельзя' });
    if (m.kind !== 'text' && m.kind !== 'media') {
      return void pushToast({ kind: 'error', message: 'Этот тип сообщений пересылать нельзя' });
    }
    if (m.kind === 'media' && !(m.file ?? m.files?.[0])) {
      return void pushToast({ kind: 'error', message: 'Вложение недоступно — переслать нельзя' });
    }
    const st = m.kind === 'text' ? parseStickerText(m.text) : null;
    if (st) {
      try {
        const info = await loadStickerInfo(st.id);
        if (info.blocked) return void pushToast({ kind: 'error', message: BLOCKED_TEXT });
      } catch {
        return void pushToast({ kind: 'error', message: 'Не удалось проверить стикер — переслать нельзя' });
      }
    }
    // GIF: блокировка хранится на Hub по файлу — проверяем перед пересылкой.
    if (m.kind === 'media') {
      const f = m.file ?? m.files?.[0];
      if (isGifFile(f) && (await checkGifBlocked(f as { id?: string; key?: string })) !== null) {
        return void pushToast({ kind: 'error', message: BLOCKED_TEXT });
      }
    }
    setForwardSource(m);
  }

  async function onForwardPick(target: ForwardTarget) {
    const m = forwardSource;
    if (!m) return;
    try {
      let targetChat: api.Chat;
      if (target.kind === 'chat') targetChat = target.chat;
      else targetChat = await api.api.createChat({ type: 'direct', username: target.user.username } as never);
      const e = m as ViewMessageExt;
      const inChannel = chat?.type === 'channel';
      // Канал: только название канала, автор поста (админ/модератор) не раскрывается.
      const orig = m.forward;
      const fromName = inChannel ? chat?.title ?? 'Канал' : orig?.from_name || m.senderUsername || myUsername;
      const fromId = inChannel ? chatId : orig?.from_id;
      const file = m.file ?? m.files?.[0];
      const st = m.kind === 'text' ? parseStickerText(m.text) : null;
      const preview = st
        ? `${st.emoji} Стикер`
        : m.kind === 'media'
          ? m.text || (isGifFile(file) ? 'GIF' : (file?.mime ?? '').startsWith('image/') ? 'Фото' : file?.name || 'Вложение')
          : m.text || '';
      void e;
      useForwardDraft.getState().setDraft({
        targetChatId: targetChat.id,
        kind: m.kind === 'media' ? 'media' : 'text',
        payload: { text: m.text, file: m.file, files: m.files },
        fromName,
        fromId,
        hidden: inChannel ? false : Boolean(orig?.hidden),
        preview: preview.slice(0, 120),
      });
      setForwardSource(null);
      if (targetChat.id !== chatId) router.push(chatHref(targetChat, myUsername) as never);
      else setTimeout(() => inputRef.current?.focus(), 60);
    } catch (err: unknown) {
      pushToast({ kind: 'error', message: humanError(err) });
    }
  }

  /** Отправка пересланного сообщения: контент оригинала (те же файлы и ключи) + шапка forward. */
  async function sendForward(d: NonNullable<typeof fwdDraft>, replyId?: string, caption = '') {
    useForwardDraft.getState().setDraft(null);
    const clientId = makeClientId();
    const postAsChannel = isChannel;
    const forward = { from_name: d.fromName, ...(d.fromId ? { from_id: d.fromId } : {}), hidden: d.hidden };
    const cap = caption.trim();
    const payload = {
      text: d.payload.text,
      file: d.payload.file,
      files: d.payload.files,
      forward,
      ...(cap ? { caption: cap } : {}),
    };
    upsertOptimistic({
      id: clientId,
      clientId,
      seq: Number.MAX_SAFE_INTEGER,
      senderUsername: myUsername,
      mine: true,
      createdAt: new Date().toISOString(),
      kind: d.kind,
      text: payload.text,
      file: payload.file,
      files: payload.files,
      forward,
      caption: payload.caption,
      replyTo: replyId ?? null,
      scheme: isE2e ? 'e2e' : 'server',
      reactions: [],
      delivered: false,
      failed: false,
      pending: true,
      asChannel: postAsChannel,
    } as ViewMessage);
    atBottomRef.current = true;
    setAtBottom(true);
    pendingScrollRef.current = true;
    try {
      const vm = await sendMessage(chatId, payload, d.kind, myUsername, {
        clientId,
        replyTo: replyId,
        asChannel: postAsChannel,
        scheme: isE2e ? 'e2e' : 'server',
      });
      upsertOptimistic({ ...vm, clientId: vm.clientId ?? clientId });
      if (vm.delivered && !String(vm.id).startsWith('loc-')) commitToCache({ ...vm, clientId: vm.clientId ?? clientId });
      await chatQuery.refetch().catch(() => undefined);
      if (vm.delivered) scheduleOptimisticCleanup(clientId);
    } catch (err: unknown) {
      patchOptimistic(clientId, { pending: false, failed: true });
      pushToast({ kind: 'error', message: humanError(err) });
    }
  }

  function startEdit(m: ViewMessage) {
    setSheetMessage(null);
    setReplyTo(null);
    setEditing(m);
    setText(m.text ?? '');
    setInputHeight(INPUT_MIN);
    setTimeout(() => inputRef.current?.focus(), 60);
  }

  function cancelReplyOrEdit() {
    setReplyTo(null);
    if (editing) {
      setEditing(null);
      setText('');
      setInputHeight(INPUT_MIN);
    }
  }

  async function reactTo(m: ViewMessage, emoji: string) {
    setSheetMessage(null);
    try {
      const action = (api.api as unknown as { setReaction?: (chatId: string, messageId: string, emoji: string) => Promise<unknown> }).setReaction;
      if (!action) throw new Error('Реакции пока недоступны');
      await action(chatId, m.id, emoji);
      await chatQuery.refetch();
    } catch (e: unknown) {
      pushToast({ kind: 'error', message: humanError(e) });
    }
  }

  async function pinMessage(m: ViewMessage | null) {
    setSheetMessage(null);
    try {
      const action = (api.api as unknown as { pinMessage?: (chatId: string, messageId: string | null) => Promise<unknown> }).pinMessage;
      if (!action) throw new Error('Закрепление пока недоступно');
      const wasPinned = m === null || pinned?.id === m.id;
      await action(chatId, wasPinned ? null : m.id);
      const fresh = await api.api.getChat(chatId).catch(() => null);
      if (fresh) setChat(fresh as ChatExt);
      pushToast({ kind: 'success', message: wasPinned ? 'Сообщение откреплено' : 'Сообщение закреплено' });
    } catch (e: unknown) {
      pushToast({ kind: 'error', message: humanError(e) });
    }
  }

  async function retryMessage(m: ViewMessage) {
    setSheetMessage(null);
    const clientId = m.clientId ?? m.id;
    // Живая загрузка в этой сессии: байты в RAM — повторяем из неё же.
    const ram = uploadsRef.current.get(clientId) ?? uploadsRef.current.get(m.id);
    if (ram) {
      patchOptimistic(clientId, { pending: true, failed: false, uploadStage: 'compress', uploadProgress: 0 });
      if (m.id !== clientId) patchOptimistic(m.id, { pending: true, failed: false, uploadStage: 'compress', uploadProgress: 0 });
      ram.retry();
      return;
    }
    patchOptimistic(clientId, { pending: true, failed: false });
    // Сначала конверт из outbox (без повторной загрузки, если objectId известен)
    // или медиа с сохранёнными байтами после перезапуска — вместо тупика «прикрепите заново».
    const fromOutbox = await retryOutboxItem(clientId).catch(() => false);
    if (fromOutbox) {
      pushToast({ kind: 'success', message: 'Отправлено' });
      void chatQuery.refetch();
      return;
    }
    if (m.kind === 'text' && m.text) {
      // Интернет есть — досылаем в Hub по HTTP (очередь дедуплицируется по clientId).
      if (useStore.getState().transportOnline) {
        // Сообщение шло через mesh и не попало в outbox — отправляем текст напрямую.
        try {
          await sendMessage(
            chatId,
            { text: m.text },
            'text',
            useStore.getState().me?.username ?? '',
            { clientId, httpOnly: true },
          );
        } catch {
          patchOptimistic(clientId, { pending: false, failed: true });
          pushToast({ kind: 'error', message: 'Не удалось отправить — проверим связь и повторим' });
          return;
        }
        pushToast({ kind: 'success', message: 'Отправлено' });
        void chatQuery.refetch();
        return;
      }
      // Офлайн — повторно через модуль kMesh.
      const { sendTextViaMesh } = await import('../../../src/modules/meshLink');
      const sent = await sendTextViaMesh(chatId, m.text, clientId).catch(() => false);
      if (!sent) patchOptimistic(clientId, { pending: false, failed: true });
      pushToast({
        kind: sent ? 'info' : 'error',
        message: sent ? 'Отправлено через модуль' : 'Нет связи — сообщение останется в очереди',
      });
      return;
    }
    patchOptimistic(clientId, { pending: false, failed: true });
    pushToast({
      kind: 'error',
      message: m.kind === 'media'
        ? 'Не удалось отправить файл — сохранённых байтов нет, прикрепите заново'
        : 'Не удалось отправить — сообщение останется в очереди',
    });
  }

  function removeLocalMessage(m: ViewMessage) {
    const key = m.clientId ?? m.id;
    removeOptimistic(key);
    removeOptimistic(m.id);
    qc.setQueryData<any[]>(['messages', chatId], (prev) =>
      Array.isArray(prev) ? prev.filter((row) => row?.id !== m.id && row?.clientId !== m.clientId) : prev,
    );
    void (async () => {
      const cached = await loadCachedMessages(chatId).catch(() => null);
      if (Array.isArray(cached)) {
        saveMessages(chatId, cached.filter((row: any) => row?.id !== m.id && row?.clientId !== m.clientId));
      }
    })();
  }

  async function cancelPendingSend(m: ViewMessage) {
    const item = (await kmeshV1List().catch(() => [])).find(
      (row) => (m.clientId && row.clientId === m.clientId) || (!m.clientId && row.msgUuid === m.id),
    );
    cancelMeshText({ clientId: m.clientId, chatId, text: m.text });
    if (item) await kmeshV1Remove(item.msgUuid).catch(() => undefined);
    // Восстановленное после перезапуска: чистим конверт очереди и сохранённые байты медиа.
    const oid = m.clientId ?? m.id;
    await removeOutbox(oid).catch(() => undefined);
    await clearPersistedBytes(oid).catch(() => undefined);
    const upload = m.clientId ? uploadsRef.current.get(m.clientId) : undefined;
    upload?.controller.abort();
    if (m.clientId) uploadsRef.current.delete(m.clientId);
    removeLocalMessage(m);
    pushToast({ kind: 'info', message: 'Отправка отменена' });
  }

  /** Можно ли удалить сообщение у всех: своё, либо есть право «Удаление сообщений» (владелец/админ/модератор по матрице). */
  function canDeleteForAll(m: ViewMessage): boolean {
    if (m.mine) return true;
    if (chat?.myRole === 'owner') return true;
    return Boolean(chat && hasRight(chat as never, myUsername, 'deleteMessages'));
  }

  /** «Удалить у меня»: сообщение пропадает только у этого аккаунта — на всех его устройствах. */
  async function deleteForMe(m: ViewMessage) {
    removeLocalMessage(m);
    try {
      await deleteMsg.mutateAsync({ messageId: m.id, scope: 'me' });
    } catch (e: unknown) {
      // Мутация сама восстановила локальный снимок (onError в useDeleteMessage).
      pushToast({ kind: 'error', message: humanError(e) });
      return;
    }
    // Undo: тост с действием (5 с) снимает message_hidden через /unhide и перечитывает ленту.
    let undone = false;
    pushToast({
      kind: 'info',
      message: 'Удалено у вас',
      actionLabel: 'Отменить',
      durationMs: 5000,
      action: () => {
        if (undone) return;
        undone = true;
        void (async () => {
          try {
            await api.api.unhideMessage(chatId, m.id);
            await chatQuery.refetch();
          } catch (e: unknown) {
            pushToast({ kind: 'error', message: humanError(e) });
          }
        })();
      },
    });
  }

  function deleteForAll(m: ViewMessage) {
    void deleteMsg
      .mutateAsync({ messageId: m.id, scope: 'all' })
      .then(() => chatQuery.refetch())
      .catch((e: unknown) => pushToast({ kind: 'error', message: humanError(e) }));
  }

  function confirmDelete(m: ViewMessage) {
    setSheetMessage(null);
    // Только реально не ушедшее (локальный id) отменяем без вопросов; доставленное через
    // kMesh, но ещё «ждущее подтверждения», удаляем как обычное сообщение.
    if (String(m.id).startsWith('loc-') || (m.failed && !m.seq)) {
      void cancelPendingSend(m);
      return;
    }
    const canDeleteAll = canDeleteForAll(m);
    const buttons: Array<{ text: string; style?: 'cancel' | 'destructive'; onPress?: () => void }> = [];
    if (canDeleteAll) {
      buttons.push({
        text: 'Удалить у всех',
        style: 'destructive',
        onPress: () => {
          void deleteMsg
            .mutateAsync({ messageId: m.id, scope: 'all' })
            .then(() => chatQuery.refetch())
            .catch((e: unknown) => pushToast({ kind: 'error', message: humanError(e) }));
        },
      });
    }
    buttons.push({
      text: 'Удалить у себя',
      style: 'destructive',
      onPress: () => void deleteForMe(m),
    });
    // Своё окно вместо Alert: на web Alert не показывает больше одной кнопки.
    setDeleteChoice({ message: m, buttons: buttons.map((b) => ({ text: b.text, onPress: b.onPress ?? (() => undefined) })) });
  }

  async function createSecretChat() {
    if (!chat || chat.type !== 'direct') return;
    const other = chat.members.find((m) => m.username !== myUsername);
    if (!other) {
      pushToast({ kind: 'error', message: 'Не удалось определить собеседника' });
      return;
    }
    setMenuOpen(false);
    setCreatingSecret(true);
    try {
      const create = (api.api as unknown as {
        createChat: (input: { type: 'direct'; username: string; encryption: 'e2e' }) => Promise<api.Chat>;
      }).createChat;
      const created = await create({ type: 'direct', username: other.username, encryption: 'e2e' });
      // Для E2E-чата сразу создаём ключ чата и раскладываем его по устройствам
      // участников, иначе новый чат был бы «пустым» до ручного запроса ключа.
      try {
        const core = await import('../../../src/crypto/core');
        const keys = await core.storage.loadKeys();
        if (keys) {
          const bundle = await api.api.getBundle(other.username).catch(() => ({ devices: [] as { deviceId: string; ecdhPub: string }[] }));
          const { createAndShareChatKey } = await import('../../../src/data/chatkit');
          await createAndShareChatKey(
            created.id,
            [
              { deviceId: keys.deviceId, ecdhPub: JSON.stringify(core.publicJwkOf(keys.ecdhPriv)) },
              ...bundle.devices.map((d) => ({ deviceId: d.deviceId, ecdhPub: d.ecdhPub })),
            ],
            keys,
          );
          const { refreshKeyBackup } = await import('../../../src/data/auth');
          void refreshKeyBackup();
        }
      } catch {
        /* ключ можно будет дослать позже: чат уже создан */
      }
      pushToast({ kind: 'success', message: 'Секретный чат создан — история не синхронизируется' });
      router.push(`/chat/${created.id}` as never);
    } catch (e: unknown) {
      pushToast({ kind: 'error', message: humanError(e) });
    } finally {
      setCreatingSecret(false);
    }
  }

  /* ------------------------------------------------------- цитата/пин-текст */
  const quotedFor = useCallback(
    (m: ViewMessage): QuotedMessage | null => {
      const replyId = (m as ViewMessageExt).replyTo;
      if (!replyId) return null;
      const target = allMessages.find((x) => x.id === replyId || x.clientId === replyId);
      if (!target) {
        const preview = quotePreviews[replyId];
        if (preview) return { id: replyId, username: preview.username, text: preview.text };
        return { id: replyId, username: 'Сообщение', text: 'Не загружено' };
      }
      return {
        id: target.id,
        username: target.senderUsername,
        text: target.text || target.file?.name || 'Вложение',
      };
    },
    [allMessages, quotePreviews],
  );

  /** Одно сообщение по id — превью цитаты/пина вне загруженного окна (hub GET есть). Один раз на id. */
  function resolveQuotePreview(id: string) {
    if (!id || quoteAttemptedRef.current.has(id) || quoteFetchingRef.current.has(id)) return;
    if (id.startsWith(LOC_CLIENT_PREFIX)) return;
    if (!/^[0-9a-fA-F-]{36}$/.test(id)) {
      quoteAttemptedRef.current.add(id);
      return;
    }
    const chatSnap = chatRef.current;
    if (!chatSnap) return;
    quoteFetchingRef.current.add(id);
    quoteAttemptedRef.current.add(id);
    void api.api
      .getMessage(chatId, id)
      .then((env) => decryptEnvelopeAuto(env, chatSnap, myUsername))
      .then((m) => {
        setQuotePreviews((prev) =>
          prev[id] ? prev : { ...prev, [id]: { username: m.senderUsername || 'Сообщение', text: m.text || m.file?.name || 'Вложение' } },
        );
      })
      .catch(() => undefined)
      .finally(() => {
        quoteFetchingRef.current.delete(id);
      });
  }

  useEffect(() => {
    if (!chat) return;
    for (const m of allMessages) {
      const replyId = (m as ViewMessageExt).replyTo;
      if (!replyId || quotePreviews[replyId]) continue;
      if (allMessages.some((x) => x.id === replyId || x.clientId === replyId)) continue;
      resolveQuotePreview(replyId);
    }
    if (pinned && !quotePreviews[pinned.id] && !allMessages.some((m) => m.id === pinned.id)) {
      resolveQuotePreview(pinned.id);
    }
    // resolveQuotePreview читает refs — намеренно не в deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allMessages, pinned?.id, chat, quotePreviews]);

  /** Поиск ещё догружает старые страницы — «ничего не найдено» показывать рано. */
  const searchingOlder = searchActive && !searchDone && (loadingOlder || hasMore);

  const pinnedMessage = pinned ? allMessages.find((m) => m.id === pinned.id) ?? null : null;
  const pinnedPreview = pinned ? quotePreviews[pinned.id] : undefined;
  const pinnedText = pinnedMessage
    ? pinnedMessage.text || pinnedMessage.file?.name || 'Вложение'
    : pinnedPreview
      ? pinnedPreview.text
      : pinned
        ? 'Закреплённое сообщение'
        : '';
  const pinnedUsername = pinnedMessage?.senderUsername ?? pinnedPreview?.username ?? pinned?.senderUsername;

  const canCreateSecret = Boolean(chat && chat.type === 'direct' && (chat as ChatExt).encryption === 'server');

  /* ---------------------- онлайн-статусы участников для обводок аватаров */
  const memberPresence = useMemo(() => {
    const map = new Map<string, { nodeOnline?: boolean; moduleOnline?: boolean; avatar?: { objectId: string; key: string; mime: string } | null }>();
    for (const member of chat?.members ?? []) {
      map.set(member.username, { nodeOnline: member.nodeOnline, moduleOnline: member.moduleOnline, avatar: member.avatar });
    }
    return map;
  }, [chat]);
  const peerPresence = chat?.type === 'direct' && peer ? memberPresence.get(peer.username) : undefined;

  // Стабильные renderItem/keyExtractor: FlatList не пересоздаёт все ячейки
  // на каждый рендер экрана. Свежие значения читаются через ref.
  const listExtraData = useMemo(
    () => ({ flashIds, viewCounts, searchActive, searchQuery, highlightedId, secret, canPostAsChannel, isChannel, chatTitle: chat?.title ?? '', myRole, rolesByUsername, memberPresence, theme }),
    [flashIds, viewCounts, searchActive, searchQuery, highlightedId, secret, canPostAsChannel, isChannel, chat?.title, myRole, rolesByUsername, memberPresence, theme],
  );
  const renderRowRef = useRef<(info: { item: Row; index: number }) => React.ReactElement | null>(() => null);
  // Бейдж отложенного пузыря: тап открывает лист отмены (long-press пузыря — тоже).
  const renderScheduledBadge = (m: ViewMessage) => {
    if (!m.scheduledId || !m.scheduledAt) return null;
    return (
      <Pressable
        onPress={() => setScheduledCancelTarget(m)}
        accessibilityRole="button"
        accessibilityLabel={`Запланировано на ${formatScheduledFull(m.scheduledAt)}. Нажмите, чтобы отменить отправку`}
        style={({ pressed }) => ({
          alignSelf: m.mine ? 'flex-end' : 'flex-start',
          flexDirection: 'row',
          alignItems: 'center',
          gap: 5,
          marginTop: 4,
          marginRight: m.mine ? 12 : 0,
          marginLeft: m.mine ? 0 : 12,
          paddingHorizontal: 9,
          paddingVertical: 4,
          borderRadius: 12,
          backgroundColor: theme.accentSoft,
          opacity: pressed ? 0.75 : 1,
        })}
      >
        <Ionicons name="time-outline" size={12} color={theme.accent} />
        <Text style={{ color: theme.accent, fontSize: 11.5, fontWeight: '700' }}>
          {`Отправка в ${formatScheduledBadge(m.scheduledAt)}`}
        </Text>
      </Pressable>
    );
  };
  renderRowRef.current = ({ item: row, index }) => {
    if (row.divider) {
      return (
        <View style={{ alignItems: 'center', paddingVertical: 10 }}>
          <View
            style={{
              backgroundColor: theme.bubbleOther,
              borderRadius: 12,
              paddingHorizontal: 12,
              paddingVertical: 5,
            }}
          >
            <Text style={{ color: theme.accent, fontSize: 11.5, fontWeight: '700' }}>
              Новые сообщения
            </Text>
          </View>
        </View>
      );
    }
    return (
                <View>
                  {row.m.kind === 'system' ? (
                    <SystemMessage
                      item={row.m}
                      onOpenMenu={() => setSheetMessage(row.m)}
                      onUsernamePress={(username) => void captureOrigin(avatarRef as never).then(() => router.push(`/user/${username}` as never))}
                    />
                  ) : row.albumFiles ? (
                    <>
                    <MediaAlbum
                      messages={row.albumFiles}
                      onOpenMenu={(frame) => {
                        if (row.m.scheduledId) {
                          setScheduledCancelTarget(row.m);
                          return;
                        }
                        setMenuAnchor(frame);
                        setReactionTarget(row.m);
                        setSheetMessage(row.m);
                      }}
                      mine={row.m.mine}
                      post={isChannel}
                      role={row.m.mine ? myRole : rolesByUsername.get(row.m.senderUsername)}
                      channelTitle={
                        (row.m as ViewMessageExt).asChannel || (row.m.mine && isChannel && canPostAsChannel)
                          ? chat?.title ?? null
                          : null
                      }
                      viewsCount={
                        isChannel ? viewCounts[row.m.id] ?? (row.m as ViewMessageExt).viewsCount ?? 0 : undefined
                      }
                      onReactionPress={(emoji) => setReactorsTarget({ messageId: row.m.id, emoji })}
                      avatar={memberPresence.get(row.m.senderUsername)?.avatar}
                      nodeOnline={memberPresence.get(row.m.senderUsername)?.nodeOnline}
                      moduleOnline={memberPresence.get(row.m.senderUsername)?.moduleOnline}
                      onOpenComments={
                        isChannel
                          ? () => {
                              setCommentsPost({
                                id: row.m.id,
                                text: row.m.text,
                                senderUsername: row.m.senderUsername,
                                createdAt: row.m.createdAt,
                                kind: row.m.kind,
                              });
                            }
                          : undefined
                      }
                      commentsCount={
                        isChannel
                          ? (row.m as ViewMessageExt).commentsCount ?? 0
                          : undefined
                      }
                    />
                    {renderScheduledBadge(row.m)}
                    </>
                  ) : (
                    <>
                    <MessageBubble
                      item={row.m}
                      chatId={chatId}
                      group={row.group}
                      plate={chat?.type === 'direct'}
                      post={isChannel}
                      onCopy={(t) => void copyMessageText(t)}
                      onReply={() => startReply(row.m)}
                      onDelete={() => confirmDelete(row.m)}
                      onOpenMenu={(frame) => {
                        if (row.m.scheduledId) {
                          setScheduledCancelTarget(row.m);
                          return;
                        }
                        if (Platform.OS === 'web') (globalThis as { getSelection?: () => Selection | null }).getSelection?.()?.removeAllRanges();
                        setMenuAnchor(frame);
                        // Оба меню открываются ОДНОВРЕМЕННО: реакции над
                        // сообщением, действия под ним (как в Telegram).
                        setReactionTarget(row.m);
                        setSheetMessage(row.m);
                      }}
                      quoted={quotedFor(row.m)}
                      onQuotePress={() => {
                        const q = quotedFor(row.m);
                        if (q) scrollToMessage(q.id);
                      }}
                      highlight={searchActive ? searchQuery : ''}
                      highlightActive={searchActive && highlightedId !== null && row.m.id === highlightedId}
                      flash={Boolean(flashIds[row.m.id])}
                      onReactionPress={(emoji) => setReactorsTarget({ messageId: row.m.id, emoji })}
                      onEditedPress={() => setHistoryMessage({ id: row.m.id, text: row.m.text, kind: row.m.kind })}
                      onDoubleTap={() => void reactTo(row.m, '❤️')}
                      nodeOnline={memberPresence.get(row.m.senderUsername)?.nodeOnline}
                      moduleOnline={memberPresence.get(row.m.senderUsername)?.moduleOnline}
                      avatar={memberPresence.get(row.m.senderUsername)?.avatar}
                      role={row.m.mine ? myRole : rolesByUsername.get(row.m.senderUsername)}
                      asChannelTitle={
                        (row.m as ViewMessageExt).asChannel || (row.m.mine && isChannel && canPostAsChannel)
                          ? chat?.title ?? null
                          : null
                      }
                      secret={secret}
                      viewsCount={
                        isChannel
                          ? viewCounts[row.m.id] ?? (row.m as ViewMessageExt).viewsCount
                          : undefined
                      }
                      onAvatarPress={
                        row.m.mine || !row.m.senderUsername || (row.m as ViewMessageExt).asChannel
                          ? undefined
                          : () => void captureOrigin(avatarRef as never).then(() => router.push(`/user/${row.m.senderUsername}` as never))
                      }
                      onOpenComments={
                        isChannel
                          ? () =>
                              setCommentsPost({
                                id: row.m.id,
                                text: row.m.text,
                                senderUsername: row.m.senderUsername,
                                createdAt: row.m.createdAt,
                                kind: row.m.kind,
                              })
                          : undefined
                      }
                      commentsCount={isChannel ? (row.m as ViewMessageExt).commentsCount ?? 0 : undefined}
                      uploadProgress={row.m.uploadProgress}
                      uploadStage={row.m.uploadStage ?? null}
                      localPreview={row.m.localPreview}
                      failed={row.m.failed}
                      onRetryUpload={uploadsRef.current.has(row.m.id) ? () => retryUpload(row.m.id) : row.m.failed && row.m.mine ? () => void retryMessage(row.m) : undefined}
                      onCancelUpload={uploadsRef.current.has(row.m.id) ? () => cancelUpload(row.m.id) : row.m.failed && row.m.mine ? () => void cancelPendingSend(row.m) : undefined}
                    />
                    {renderScheduledBadge(row.m)}
                    </>
                  )}
                </View>

  );
  };
  const renderRow = useCallback(
    (info: { item: Row; index: number }) => renderRowRef.current(info),
    [],
  );
  return (
    <Avoider
      style={{
        flex: 1,
        backgroundColor: 'transparent', // фон рисует AppShell/обои — шапка и ввод прозрачные
      }}
      // Один контроллер клавиатуры: KAV. KeyboardProvider отключает системный resize, поэтому на Android тоже отступ.
      behavior={Platform.OS === 'web' ? undefined : 'padding'}
      // Avoider лежит ниже верхнего отступа оболочки и сам этого не видит: без поправки поле ввода наполовину под клавиатурой.
      // На Android окно может начинаться под статус-баром (insets.top = 0): тогда поправка — вся его высота.
      keyboardVerticalOffset={Platform.OS === 'web' ? 0 : Platform.OS === 'android' ? Math.max(shell.paddingTop, StatusBar.currentHeight ?? 0) : shell.paddingTop}
    >
      <View
        ref={dragRootRef}
        style={{
          flex: 1,
          backgroundColor: 'transparent',
          // Full-bleed: компенсируем ровно те значения, которые задала
          // оболочка — без магических чисел и без привязки к pathname.
          marginTop: -shell.paddingTop,
          // На широком экране диалог остаётся правее боковой панели (12 px зазор), а не уходит под неё.
          // Фон заходит под боковое меню; сам диалог (шапка/список/ввод) остаётся правее него (contentLeft).
          marginLeft: -shell.paddingLeft,
          marginRight: -(shell.paddingRight - shell.rightPaneWidth),
          // Акцентная рамка вокруг экрана секретного чата.
          borderWidth: secret ? 1.5 : 0,
          borderColor: 'transparent',
        }}
      >
        <Wallpaper image={chat?.background ?? null} bleed />
        <EdgeSwipeBack />
        {/* Шапка и всё, что под ней, — прозрачный оверлей: история уходит под него и плавно размывается к краю. */}
        <View
          pointerEvents="box-none"
          onLayout={(e) => setTopH(Math.round(e.nativeEvent.layout.height))}
          style={{ position: 'absolute', top: 0, left: contentLeft, right: 0, zIndex: 20 }}
        >
          <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: blurLeftShift, right: 0, height: topH }}><ProgressiveBlur edge="top" height={topH} /></View>
        <View style={{ paddingTop: shell.wide ? 0 : shell.insets.top }} pointerEvents="box-none">
        <ChatHeader
          title={title || 'Диалог'}
          chatId={chatId}
          channel={channel}
          statusPhase={connectionPhase}
          typingUsername={typingUsername}
          typingNames={typingNames}
          scrollY={scrollY}
          collapse={headerCollapse}
          onBack={() => safeBack(router, '/chats')}
          onMenu={() => setMenuOpen((v) => !v)}
          titleRef={titleRef}
          onOpenInfo={() => {
            setMenuOpen(false);
            if (chat?.type === 'support') return; // у чата поддержки нет страницы информации
            void captureOrigin(titleRef as never).then(() => router.push(chatHref(chat ?? { id: chatId }, myUsername, '/info') as never));
          }}
          searchOpen={searchOpen}
          onSearch={() => {
            setMenuOpen(false);
            if (searchOpen) closeSearch(true);
            else setSearchOpen(true);
          }}
          onAvatarPress={() => {
            setMenuOpen(false);
            if (chat?.type === 'support') return;
            void captureOrigin(avatarRef as never).then(() => router.push(chatHref(chat ?? { id: chatId }, myUsername, '/info') as never));
          }}
          avatarRef={avatarRef}
          nodeOnline={peerPresence?.nodeOnline}
          moduleOnline={peerPresence?.moduleOnline}
          avatar={chat?.type === 'direct' ? peerPresence?.avatar ?? null : chat?.avatar ?? null}
          chatType={chat?.type}
          membersCount={chat?.membersCount}
        />

        {topicsEnabled && chat?.type === 'group' ? (
          <TopicsBar
            topics={topics}
            activeId={activeTopicId}
            canManage={canManageTopics}
            voiceActiveId={myActiveCallId?.startsWith('topic:') ? myActiveCallId.slice(6) : myActiveCallId}
            onSelectText={(id) => setActiveTopicId(id)}
            onJoinVoice={(t) =>
              useCallStore.getState().openCall({ chatId, chatType: 'group', joinId: '', title: t.title, mesh: false, topicId: t.id })
            }
            onCreate={(kind, title) => void api.api.createTopic(chatId, kind, title).then(refreshTopics).catch(() => pushToast({ kind: 'error', message: 'Не удалось создать топик' }))}
            onRename={(t, title) => void api.api.renameTopic(t.id, title).then(refreshTopics).catch(() => pushToast({ kind: 'error', message: 'Не удалось переименовать' }))}
            onDelete={(t) => {
              if (activeTopicId === t.id) setActiveTopicId(null);
              void api.api.deleteTopic(t.id).then(refreshTopics).catch(() => pushToast({ kind: 'error', message: 'Не удалось удалить' }));
            }}
          />
        ) : null}
        {activeCall && !topicsEnabled ? (
          <ActiveCallBanner
            startedAt={activeCall.startedAt}
            participants={activeCall.participants}
            inCall={myActiveCallId === activeCall.id}
            onPress={() =>
              useCallStore.getState().openCall({ chatId, chatType: String(chat?.type ?? ''), joinId: activeCall.id, title: title || 'Звонок', mesh: false })
            }
          />
        ) : null}


        {pinned ? (
          <PinnedBanner
            text={pinnedText}
            username={pinnedUsername}
            onPress={() => {
              // Пин вне загруженного окна: seek догрузит страницы к нему сам.
              if (pinned) scrollToMessage(pinned.id);
            }}
            onUnpin={() => void pinMessage(null)}
          />
        ) : null}

        {searchOpen ? (
          <ChatSearchBar
            value={searchQuery}
            onChange={setSearchQuery}
            count={matchedRows.length}
            currentIndex={currentMatchIndex}
            searchingOlder={searchingOlder}
            onPrev={() => goMatch(-1)}
            onNext={() => goMatch(1)}
            onClose={() => closeSearch(true)}
          />
        ) : null}

        {seeking ? (
          <View style={[styles.seekPill, { backgroundColor: theme.surfaceElevated, borderColor: theme.accent }]} accessibilityLabel="Переход к сообщению">
            <ActivityIndicator size="small" color={theme.accent} />
            <Text style={{ color: theme.textPrimary, fontSize: 12.5, fontWeight: '600' }}>Переход к сообщению…</Text>
          </View>
        ) : null}

        {error ? (
          <Text style={{ color: theme.danger, paddingHorizontal: 14, paddingVertical: 6, fontSize: 13 }} numberOfLines={2}>
            {error}
          </Text>
        ) : null}
        {status ? (
          <Text style={{ color: theme.warning, paddingHorizontal: 14, paddingVertical: 6, fontSize: 12.5 }} numberOfLines={2}>
            {status}
          </Text>
        ) : null}

        </View>
        </View>

        <View style={{ position: 'absolute', top: 0, bottom: 0, right: 0, left: contentLeft }}>
          {(chatQuery.isLoading || !chat) && allMessages.length === 0 ? (
            <MotiView
              from={{ opacity: 0, translateY: 6 }}
              animate={{ opacity: 1, translateY: 0 }}
              transition={reduced ? { type: 'timing', duration: 0 } : motion.quick}
            >
              <SkeletonMessages count={8} />
            </MotiView>
          ) : allMessages.length === 0 ? (
            canCompose ? (
              <EmptyState title="Пустой чат" subtitle="Сообщений нет — напишите первым" />
            ) : (
              <EmptyState
                title="Ключ чата недоступен"
                subtitle="История этого чата была зашифрована ключом, которого нет на устройстве. Новые сообщения будут расшифровываться автоматически."
              />
            )
          ) : searchActive && matchedRows.length === 0 ? (
            <EmptyState
              title="Ничего не найдено"
              subtitle={
                searchingOlder || loadingOlder
                  ? 'Совпадений пока нет — проверяем более старые сообщения…'
                  : `По запросу «${searchQuery.trim()}» совпадений нет`
              }
            />
          ) : (
            <View style={{ flex: 1, opacity: listShown ? 1 : 0 }}>
            <FlashList
              ref={listRef}
              initialScrollIndex={initialIndexRef.current}
              onLayout={() => setTimeout(initialScrollToRead, 120)}
              data={visibleRows}
              keyExtractor={chatRowKey}
              estimatedItemSize={72}
              drawDistance={1000}
              getItemType={(row) => (row.divider ? 'unread_divider' : row.m.kind)}
              ListHeaderComponent={
                loadingOlder ? (
                  <View style={styles.olderSpinner} accessibilityLabel="Загружаем историю">
                    <ActivityIndicator size="small" color={theme.textSecondary} />
                  </View>
                ) : null
              }
              contentContainerStyle={{
                padding: wide ? 24 : 10,
                // Историю не прячем: сверху/снизу резерв под оверлеи (новейшее сообщение не оказывается под полем ввода).
                paddingTop: topH + 12,
                paddingBottom: bottomH + 12,
                ...({ maxWidth: contentWidth.chat, width: '100%', alignSelf: 'center' } as object),
              }}
              extraData={listExtraData}
              renderItem={renderRow}
              onScroll={onScroll}
              scrollEventThrottle={16}
              onViewableItemsChanged={onViewableItemsChanged}
              viewabilityConfig={viewabilityConfig}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
              maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
              onScrollBeginDrag={() => {
                userScrolledRef.current = true;
              }}
              onContentSizeChange={(_w, h) => {
                contentHeightRef.current = h;
                if (!userScrolledRef.current && !searchActive && Date.now() < stickEndUntilRef.current && Number(chat?.unread ?? 0) === 0 && !prependAnchorRef.current && !restoreTargetRef.current && !seekingRef.current) {
                  setTimeout(() => listRef.current?.scrollToEnd({ animated: false }), 0);
                }
                // После подгрузки старой истории компенсируем рост контента,
                // чтобы список не «прыгал» вверх.
                const anchor = prependAnchorRef.current;
                if (anchor) {
                  prependAnchorRef.current = null;
                  const delta = h - anchor.height;
                  if (delta > 0) {
                    setTimeout(() => listRef.current?.scrollToOffset({ offset: anchor.offset + delta, animated: false }), 0);
                  }
                  return;
                }
                // Автоскролл только по явному запросу (открытие/отправка/новое),
                // иначе каждый layout дёргал ленту.
                if (pendingScrollRef.current && !searchActive) {
                  pendingScrollRef.current = false;
                  scrollToEnd(false);
                }
                initialScrollToRead();
              }}
              {...({ onScrollToIndexFailed: (info: { index: number; averageItemLength: number }) => {
                // Индекс ещё не измерен: грубая оценка уводит примерно к цели,
                // затем ретраи — FlashList дозамеряет строки по пути (до 5 кадров×~120 мс).
                listRef.current?.scrollToOffset({
                  offset: Math.max(0, info.averageItemLength * info.index),
                  animated: true,
                });
                let attempts = 0;
                const retry = () => {
                  attempts += 1;
                  const maxIndex = Math.max(0, visibleRowsRef.current.length - 1);
                  listRef.current?.scrollToIndex({
                    index: Math.min(info.index, maxIndex),
                    animated: true,
                    viewPosition: 0.45,
                  });
                  if (attempts < 5) setTimeout(retry, 120);
                };
                setTimeout(retry, 160);
              } } as object)}
            />
            </View>
          )}

          <ScrollToBottom
            bottomOffset={bottomH}
            visible={!searchActive && (!atBottom || unreadCount > 0 || newCount > 0 || belowCount > 0)}
            count={Math.max(belowCount, unreadCount, newCount)}
            onPress={() => {
              atBottomRef.current = true;
              setAtBottom(true);
              setNewCount(0);
              setUnreadCount(0);
              belowCountRef.current = 0;
              setBelowCount(0);
              scrollToEnd(true);
            }}
          />
        </View>

        <View
          pointerEvents="box-none"
          onLayout={(e) => setBottomH(Math.round(e.nativeEvent.layout.height))}
          style={{ position: 'absolute', bottom: 0, left: contentLeft, right: 0, zIndex: 20 }}
        >
        <View pointerEvents="none" style={{ position: 'absolute', bottom: 0, left: blurLeftShift, right: 0, height: bottomH }}><ProgressiveBlur edge="bottom" height={bottomH} /></View>
        {/* «печатает» показываем только в шапке чата — дубль над композером убран. */}

        {dropBusy ? (
          <MotiView
            from={{ opacity: 0, translateY: 8 }}
            animate={{ opacity: 1, translateY: 0 }}
            transition={{ type: 'timing', duration: 180 }}
            style={[styles.uploadPill, { backgroundColor: theme.accentSoft, borderColor: theme.accent }]}
          >
            <Ionicons name="cloud-upload-outline" size={15} color={theme.accent} />
            <Text style={{ color: theme.accent, fontSize: 12.5, fontWeight: '600', flex: 1 }}>
              Отправляем файл — шифруем и раскладываем по узлам…
            </Text>
          </MotiView>
        ) : null}

        {replyTo ? <ReplyBar mode="reply" username={replyTo.senderUsername} text={replyTo.text || replyTo.file?.name || 'Вложение'} onClose={cancelReplyOrEdit} /> : null}
        {fwdDraft ? (
          <ForwardBar
            fromName={fwdDraft.fromName}
            preview={fwdDraft.preview}
            hidden={fwdDraft.hidden}
            onSetHidden={(h) => useForwardDraft.getState().setHidden(h)}
            onClose={() => useForwardDraft.getState().setDraft(null)}
          />
        ) : null}
        {editing ? <ReplyBar mode="edit" text={editing.text || ''} onClose={cancelReplyOrEdit} /> : null}


        {pendingFiles.length ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingBottom: 6 }}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
              {pendingFiles.map((f, idx) => (
                <View key={`${f.name}-${idx}`} style={{ alignItems: 'center', gap: 3 }}>
                  {f.mime.startsWith('image/') ? (
                    <Image
                      source={{ uri: bytesToDataUri(f.bytes, f.mime) ?? '' }}
                      style={{ width: 54, height: 54, borderRadius: 10 }}
                    />
                  ) : (
                    <View style={{ width: 54, height: 54, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.surfaceElevated }}>
                      <Ionicons name="document-outline" size={22} color={theme.textSecondary} />
                    </View>
                  )}
                  <Pressable
                    hitSlop={6}
                    onPress={() => setPendingFiles((prev) => prev.filter((_, j) => j !== idx))}
                    accessibilityRole="button"
                    accessibilityLabel="Убрать вложение"
                  >
                    <Ionicons name="close-circle" size={16} color={theme.danger} />
                  </Pressable>
                </View>
              ))}
            </ScrollView>
            <Text style={{ color: theme.textDisabled, fontSize: 11 }}>{pendingFiles.length}/10</Text>
          </View>
        ) : null}

        {voiceDraft ? (
          <VoiceDraftChip
            file={voiceDraft}
            onSend={() => {
              const f = voiceDraft;
              setVoiceDraft(null);
              sendVoice(f);
            }}
            onDelete={() => setVoiceDraft(null)}
          />
        ) : null}

        <View
          style={[
            styles.composer,
            {
              // Поле ввода прозрачное, без подложки и линии: фон чата просвечивает, историю размывает ProgressiveBlur.
              borderTopColor: 'transparent',
              backgroundColor: 'transparent',
              opacity: canCompose ? 1 : 0.65,
              // Safe-area снизу только при закрытой клавиатуре: иначе KAV уже
              // поднял композер, и лишний отступ даёт «пузырь» над клавиатурой.
              paddingBottom: keyboardOpen ? 10 : Math.max(12, insets.bottom + 6),
            },
          ]}
        >
          <Pressable
            onPress={() => setAttachOpen((v) => !v)}
            accessibilityRole="button"
            accessibilityLabel="Вложения"
            accessibilityState={{ expanded: attachOpen }}
            hitSlop={6}
            style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
          >
            <Glass radius={26} fill={GLASS_FILL_BUTTON} intensity={72} style={styles.attach}>
              <MotiView
                animate={{ rotate: attachOpen ? '45deg' : '0deg' }}
                transition={reduced ? { type: 'timing', duration: 0 } : motion.softSpring}
              >
                <Ionicons name="attach" size={27} color={theme.textPrimary} />
              </MotiView>
            </Glass>
          </Pressable>
          <Glass radius={26} fill={GLASS_FILL_BUTTON} intensity={72} style={{ flex: 1, maxWidth: contentWidth.chat }}>
          <TextInput
            ref={inputRef}
            value={text}
            onChangeText={setText}
            onBlur={() => stopTypingSignal()}
            multiline
            numberOfLines={1}
            {...(Platform.OS === 'web' ? ({ rows: 1 } as object) : null)}
            editable={canCompose}
            placeholder={
              !chat
                ? 'Загружаем чат…'
                : editing
                  ? 'Изменить сообщение'
                  : canCompose
                    ? 'Сообщение'
                    : 'Ожидаем ключ чата…'
            }
            placeholderTextColor={theme.textSecondary}
            accessibilityLabel="Поле ввода сообщения"
            onContentSizeChange={(e) => {
              const h = e.nativeEvent.contentSize.height;
              // на web contentSize уже включает padding — не добавляем лишние 20px
              setInputHeight(Math.min(INPUT_MAX, Math.max(INPUT_MIN, Platform.OS === 'web' ? h : h + 28)));
            }}
            onKeyPress={(e) => {
              // Enter отправляет, Shift+Enter переносит строку (web).
              if (Platform.OS !== 'web') return;
              const ne = e.nativeEvent as unknown as { key?: string; shiftKey?: boolean };
              if (ne.key === 'Enter' && !ne.shiftKey) {
                (e as unknown as { preventDefault?: () => void }).preventDefault?.();
                void onSend();
              }
            }}
            style={[
              styles.input,
              {
                // Плотная подложка: на светлых обоях и пузырях под полем текст сливался с фоном.
                backgroundColor: theme.surfaceElevated,
                color: theme.textPrimary,
                borderWidth: 0,
                maxWidth: contentWidth.chat,
                height: inputHeight,
                paddingRight: wide ? 18 : 48,
              },
            ]}
          />
          {wide ? null : (
            <Pressable
              onPress={() => setPanelOpen((v) => !v)}
              accessibilityRole="button"
              accessibilityLabel="Эмодзи, стикеры и GIF"
              accessibilityState={{ expanded: panelOpen }}
              hitSlop={8}
              style={{ position: 'absolute', right: 14, bottom: 13, width: 26, height: 26, alignItems: 'center', justifyContent: 'center' }}
            >
              <Ionicons name={panelOpen ? 'keypad-outline' : 'happy-outline'} size={24} color={theme.textSecondary} />
            </Pressable>
          )}
          </Glass>
          {!text.trim() && !editing && pendingFiles.length === 0 && !fwdDraft ? (
            <VoiceRecorder
              onSend={(file) => sendVoice(file)}
              onDraft={(file) => setVoiceDraft(file)}
              onError={(message) => pushToast({ kind: 'error', message })}
              disabled={!canCompose}
              mesh={channel !== 'internet'}
              maxSeconds={channel === 'internet' ? 3600 : 60}
            />
          ) : null}
          {(text.trim() || pendingFiles.length > 0) && !editing && !fwdDraft ? (
            <Pressable
              onPress={openSchedulePicker}
              accessibilityRole="button"
              accessibilityLabel="Запланировать отправку"
              hitSlop={6}
              style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
            >
              <Glass radius={26} fill={GLASS_FILL_BUTTON} intensity={72} style={styles.attach}>
                <Ionicons name="time-outline" size={25} color={theme.accent} />
              </Glass>
            </Pressable>
          ) : null}
          {text.trim() || editing || pendingFiles.length || fwdDraft ? (
          <Animated.View style={{ transform: [{ scale: sendScale }] }}>
            <Pressable
              onPress={() => void onSend()}
              onLongPress={() => {
                if (!editing && !fwdDraft) openSchedulePicker();
              }}
              delayLongPress={450}
              onPressIn={() => pressSend(true)}
              onPressOut={() => pressSend(false)}
              disabled={(!text.trim() && pendingFiles.length === 0 && !fwdDraft) || (sending && Boolean(editing))}
              accessibilityRole="button"
              accessibilityLabel={editing ? 'Сохранить изменения' : 'Отправить. Долгое нажатие — запланировать отправку'}
              style={({ pressed }) => [
                {
                  opacity: !canCompose || (!text.trim() && pendingFiles.length === 0 && !fwdDraft) || (sending && Boolean(editing)) ? 0.45 : pressed ? 0.85 : 1,
                },
              ]}
            >
              <Glass radius={26} fill={theme.accent} borderColor={theme.accent} intensity={72} style={styles.send}>
              {editing ? (
                <Ionicons name="checkmark" size={25} color={theme.onAccent} />
              ) : (
                <Ionicons name="arrow-up" size={26} color={theme.onAccent} />
              )}
              </Glass>
            </Pressable>
          </Animated.View>
          ) : null}
        </View>
        {panelOpen && !wide ? (
          <EmojiPanel
            variant="phone"
            onClose={() => setPanelOpen(false)}
            onEmoji={(e) => panelRef.current.emoji(e)}
            onSticker={(st) => panelRef.current.sticker(st)}
            onGif={(g, bytes) => panelRef.current.gif(g, bytes)}
          />
        ) : null}
        </View>

        <ForwardPicker
          visible={Boolean(forwardSource)}
          myUsername={myUsername}
          onClose={() => setForwardSource(null)}
          onPick={(t) => void onForwardPick(t)}
        />

        <AttachmentMenu
          visible={attachOpen}
          onClose={() => setAttachOpen(false)}
          onPicked={onAttach}
          onError={(message) => pushToast({ kind: 'error', message })}
          onPollCreate={(draft) => void sendPoll(draft)}
          pollDisabled={isE2e || !transportOnline}
          pollDisabledHint={isE2e ? 'Опросы недоступны в секретных чатах' : 'Опросы доступны только с интернетом'}
        />

        <SchedulePicker
          visible={scheduleOpen}
          onClose={() => setScheduleOpen(false)}
          onConfirm={(d) => void onScheduleConfirm(d)}
        />

        <Modal visible={Boolean(scheduledCancelTarget)} transparent animationType="fade" onRequestClose={() => setScheduledCancelTarget(null)}>
          <Pressable
            style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', alignItems: 'center', padding: 24 }}
            onPress={() => setScheduledCancelTarget(null)}
          >
            <Pressable
              onPress={(e) => e.stopPropagation()}
              style={{ width: '100%', maxWidth: 360, borderRadius: 22, padding: 18, gap: 10, backgroundColor: theme.surfaceElevated, borderWidth: 1, borderColor: theme.line }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Ionicons name="time-outline" size={19} color={theme.accent} />
                <Text style={{ color: theme.textPrimary, fontSize: 17, fontWeight: '800' }}>Отложенное сообщение</Text>
              </View>
              <Text style={{ color: theme.textSecondary, fontSize: 13 }}>
                {scheduledCancelTarget?.scheduledAt
                  ? `Будет отправлено ${formatScheduledFull(scheduledCancelTarget.scheduledAt)}`
                  : 'Запланированная отправка'}
              </Text>
              {scheduledCancelTarget?.text ? (
                <Text style={{ color: theme.textPrimary, fontSize: 14 }} numberOfLines={4}>
                  {scheduledCancelTarget.text}
                </Text>
              ) : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Отменить отправку"
                onPress={() => void confirmCancelScheduled()}
                style={({ pressed }) => ({ paddingVertical: 13, borderRadius: 14, alignItems: 'center', backgroundColor: theme.dangerSoft, opacity: pressed ? 0.8 : 1 })}
              >
                <Text style={{ color: theme.danger, fontSize: 15, fontWeight: '700' }}>Отменить отправку</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Закрыть"
                onPress={() => setScheduledCancelTarget(null)}
                style={({ pressed }) => ({ paddingVertical: 13, borderRadius: 14, alignItems: 'center', backgroundColor: theme.surfaceElevated, opacity: pressed ? 0.8 : 1 })}
              >
                <Text style={{ color: theme.textPrimary, fontSize: 15, fontWeight: '600' }}>Оставить</Text>
              </Pressable>
            </Pressable>
          </Pressable>
        </Modal>

        <ChatMenu
          visible={menuOpen}
          onClose={() => setMenuOpen(false)}
          onSearch={() => {
            setMenuOpen(false);
            setSearchOpen(true);
          }}
          onAttachments={() => {
            setMenuOpen(false);
            setGalleryOpen(true);
          }}
          onSecret={canCreateSecret ? () => void createSecretChat() : null}
          creatingSecret={creatingSecret}
        />

        <Modal
          visible={Boolean(reactionTarget || sheetMessage)}
          transparent
          animationType="none"
          onRequestClose={closeHoldMenu}
        >
          <HoldOverlay
            anchor={menuAnchor}
            mine={Boolean((reactionTarget ?? sheetMessage)?.mine)}
            onClose={closeHoldMenu}
            bubble={
              (reactionTarget ?? sheetMessage) ? (
                <MessageBubble
                  overlay
                  plate={chat?.type === 'direct'}
                  item={(reactionTarget ?? sheetMessage) as ViewMessage}
                  group="single"
                  post={isChannel}
                  onCopy={() => undefined}
                  onReply={() => undefined}
                  onDelete={() => undefined}
                  quoted={quotedFor((reactionTarget ?? sheetMessage) as ViewMessage)}
                  nodeOnline={memberPresence.get((reactionTarget ?? sheetMessage)?.senderUsername ?? '')?.nodeOnline}
                  moduleOnline={memberPresence.get((reactionTarget ?? sheetMessage)?.senderUsername ?? '')?.moduleOnline}
                  avatar={memberPresence.get((reactionTarget ?? sheetMessage)?.senderUsername ?? '')?.avatar}
                  role={(reactionTarget ?? sheetMessage)?.mine ? myRole : rolesByUsername.get((reactionTarget ?? sheetMessage)?.senderUsername ?? '')}
                  secret={secret}
                />
              ) : null
            }
            reactions={(onHeight) => (
              <ReactionPicker
                inline
                visible
                anchor={menuAnchor}
                onClose={closeHoldMenu}
                onLayoutHeight={onHeight}
                onPick={(emoji) => {
                  const target = reactionTarget ?? sheetMessage;
                  if (target) void reactTo(target, emoji);
                  closeHoldMenu();
                }}
                mine={Boolean((reactionTarget ?? sheetMessage)?.mine)}
              />
            )}
            actions={(onHeight) => (
              <MessageActionSheet
                inline
                message={sheetMessage}
                anchor={menuAnchor}
                onLayoutHeight={onHeight}
                pinned={Boolean(sheetMessage && pinned?.id === sheetMessage.id)}
                allowCopy={true}
                onReply={() => { if (sheetMessage) startReply(sheetMessage); closeHoldMenu(); }}
                onForward={secret ? undefined : () => { if (sheetMessage) void startForward(sheetMessage); closeHoldMenu(); }}
                onCopy={() => { if (sheetMessage) void copyMessageText(sheetMessage.text ?? ''); closeHoldMenu(); }}
                onSaveGif={(() => {
                  const f = sheetMessage?.kind === 'media' ? (sheetMessage.file ?? sheetMessage.files?.[0]) : null;
                  if (!f || !f.id || !f.key || !/^image\/(gif|webp)$/.test(f.mime)) return undefined;
                  return () => {
                    closeHoldMenu();
                    const key = String(f.key).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
                    void api.api
                      .gifAdd({ objectId: f.id!, key, mime: f.mime, tags: String(f.name ?? '').replace(/\.[^.]+$/, '') })
                      .then(() => pushToast({ kind: 'success', message: 'GIF добавлен в коллекцию' }))
                      .catch(() => pushToast({ kind: 'error', message: 'Не удалось добавить GIF' }));
                  };
                })()}
                onEdit={() => { if (sheetMessage) startEdit(sheetMessage); closeHoldMenu(); }}
                onDelete={() => { if (sheetMessage) confirmDelete(sheetMessage); closeHoldMenu(); }}
                canDeleteAll={Boolean(sheetMessage && canDeleteForAll(sheetMessage))}
                onDeleteMe={() => { if (sheetMessage) deleteForMe(sheetMessage); closeHoldMenu(); }}
                onDeleteAll={() => { if (sheetMessage) deleteForAll(sheetMessage); closeHoldMenu(); }}
                onPin={() => { void pinMessage(sheetMessage); closeHoldMenu(); }}
                onRetry={() => { if (sheetMessage) void retryMessage(sheetMessage); closeHoldMenu(); }}
                onClose={closeHoldMenu}
              />
            )}
          />
        </Modal>

        <AttachmentsGallery visible={galleryOpen} messages={allMessages} onClose={() => setGalleryOpen(false)} />

        <CommentsSheet
          visible={Boolean(commentsPost)}
          chatId={chatId}
          post={commentsPost}
          encryption={(chat as ChatExt | null)?.encryption === 'e2e' ? 'e2e' : 'server'}
          onClose={() => setCommentsPost(null)}
          onChanged={() => void chatQuery.refetch()}
        />

        <HistorySheet
          visible={Boolean(historyMessage)}
          chatId={chatId}
          messageId={historyMessage?.id ?? ''}
          currentText={historyMessage?.text}
          currentKind={historyMessage?.kind}
          encryption={(chat as ChatExt | null)?.encryption === 'e2e' ? 'e2e' : 'server'}
          onClose={() => setHistoryMessage(null)}
        />

        <ReactorsSheet
          visible={Boolean(reactorsTarget)}
          chatId={chatId}
          messageId={reactorsTarget?.messageId ?? ''}
          emoji={reactorsTarget?.emoji}
          onClose={() => setReactorsTarget(null)}
        />

        {dragActive ? (
          <View pointerEvents="none" style={[StyleSheet.absoluteFillObject, styles.dropOverlay]}>
            <MotiView
              from={{ opacity: 0, scale: 0.94 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ type: 'spring', damping: 22, stiffness: 280 }}
              style={[styles.dropCard, { backgroundColor: theme.surfaceElevated, borderColor: theme.accent }]}
            >
              <Ionicons name="cloud-upload-outline" size={34} color={theme.accent} />
              <Text style={{ color: theme.textPrimary, fontSize: 16, fontWeight: '700' }}>Отпустите файл</Text>
              <Text style={{ color: theme.textSecondary, fontSize: 12.5 }}>Он будет зашифрован и отправлен в чат</Text>
            </MotiView>
          </View>
        ) : null}

      </View>

      <Modal visible={Boolean(deleteChoice)} transparent animationType="fade" onRequestClose={() => setDeleteChoice(null)}>
        <Pressable
          style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', alignItems: 'center', padding: 24 }}
          onPress={() => setDeleteChoice(null)}
        >
          <Pressable
            onPress={(e) => e.stopPropagation()}
            style={{ width: '100%', maxWidth: 360, borderRadius: 22, padding: 18, gap: 10, backgroundColor: theme.surfaceElevated, borderWidth: 1, borderColor: theme.line }}
          >
            <Text style={{ color: theme.textPrimary, fontSize: 17, fontWeight: '800' }}>Удалить сообщение?</Text>
            <Text style={{ color: theme.textSecondary, fontSize: 13 }}>
              {deleteChoice?.buttons.length && deleteChoice.buttons.length > 1 ? '«Удалить у всех» уберёт сообщение у всех участников — восстановить его нельзя. «Удалить у себя» скроет его только у вас — отменить можно сразу после удаления.' : 'Сообщение пропадёт только у вас.'}
            </Text>
            {deleteChoice?.buttons.map((b) => (
              <Pressable
                key={b.text}
                accessibilityRole="button"
                onPress={() => {
                  setDeleteChoice(null);
                  b.onPress();
                }}
                style={({ pressed }) => ({ paddingVertical: 13, borderRadius: 14, alignItems: 'center', backgroundColor: theme.dangerSoft, opacity: pressed ? 0.8 : 1 })}
              >
                <Text style={{ color: theme.danger, fontSize: 15, fontWeight: '700' }}>{b.text}</Text>
              </Pressable>
            ))}
            <Pressable
              accessibilityRole="button"
              onPress={() => setDeleteChoice(null)}
              style={({ pressed }) => ({ paddingVertical: 12, alignItems: 'center', opacity: pressed ? 0.7 : 1 })}
            >
              <Text style={{ color: theme.textSecondary, fontSize: 15, fontWeight: '600' }}>Отмена</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
    </Avoider>
  );
}

/**
 * Фон меню сообщения: размытие + затемнение всего экрана, кроме «окна» вокруг самого сообщения
 * (оно остаётся чётким, как в Telegram). Четыре полосы вокруг якоря; тап по любой — закрыть.
 */
function HoldBackdrop({ anchor, dark, onClose }: { anchor: { x: number; y: number; width: number; height: number } | null; dark: boolean; onClose: () => void }) {
  const { width: W, height: H } = useWindowDimensions();
  const pad = 4;
  const a = anchor
    ? { x: Math.max(0, anchor.x - pad), y: Math.max(0, anchor.y - pad), w: Math.min(W, anchor.width + pad * 2), h: anchor.height + pad * 2 }
    : { x: 0, y: 0, w: 0, h: 0 };
  const strips = [
    { left: 0, top: 0, width: W, height: a.y },
    { left: 0, top: a.y + a.h, width: W, height: Math.max(0, H - a.y - a.h) },
    { left: 0, top: a.y, width: a.x, height: a.h },
    { left: a.x + a.w, top: a.y, width: Math.max(0, W - a.x - a.w), height: a.h },
  ];
  const list = anchor ? strips : [{ left: 0, top: 0, width: W, height: H }];
  // Web: одно размытие на весь экран с маской-«окном» со скруглёнными углами по форме пузыря (а не квадрат).
  if (Platform.OS === 'web' && anchor) {
    const r = Math.min(22, a.w / 2, a.h / 2);
    const { x, y, w, h } = a;
    const d = `M0 0H${W}V${H}H0Z M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`;
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${W}' height='${H}'><path fill-rule='evenodd' d='${d}'/></svg>`;
    const mask = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
    return (
      <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Закрыть меню сообщения" style={StyleSheet.absoluteFill}>
        {React.createElement('div', {
          style: {
            position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, pointerEvents: 'none',
            backdropFilter: 'blur(18px)', WebkitBackdropFilter: 'blur(18px)',
            background: dark ? 'rgba(0,0,0,0.38)' : 'rgba(255,255,255,0.30)',
            maskImage: mask, WebkitMaskImage: mask, maskRepeat: 'no-repeat', WebkitMaskRepeat: 'no-repeat',
            maskSize: '100% 100%', WebkitMaskSize: '100% 100%',
          },
        })}
      </Pressable>
    );
  }
  return (
    <>
      {list.map((r, i) => (
        <Pressable
          key={i}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Закрыть меню сообщения"
          style={{ position: 'absolute', left: r.left, top: r.top, width: r.width, height: r.height }}
        >
          <BlurView intensity={45} tint={dark ? 'dark' : 'light'} style={StyleSheet.absoluteFill} pointerEvents="none" />
          <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: dark ? 'rgba(0,0,0,0.38)' : 'rgba(255,255,255,0.30)' }]} />
        </Pressable>
      ))}
    </>
  );
}

const styles = StyleSheet.create({
  olderSpinner: { paddingVertical: 12, alignItems: 'center', justifyContent: 'center' },
  seekPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    alignSelf: 'center',
    marginHorizontal: 12,
    marginTop: 8,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 999,
    borderWidth: 1,
  },
  noChannelPill: { marginHorizontal: 12, marginBottom: 6, padding: 9, borderRadius: 10, flexDirection: 'row', gap: 8, alignItems: 'center' },
  channelRow: { paddingHorizontal: 12, paddingBottom: 6, maxWidth: contentWidth.chat, width: '100%', alignSelf: 'center' },
  channelChip: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  secretShield: {
    zIndex: 220,
    backgroundColor: 'rgba(10,14,20,0.82)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  secretCard: { width: '100%', maxWidth: 340, borderRadius: 20, borderWidth: 1.5, padding: 20, alignItems: 'center', gap: 9 },
  secretIcon: { width: 54, height: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center', marginBottom: 2 },
  secretShow: {
    marginTop: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 12,
  },
  uploadPill: {
    marginHorizontal: 12,
    marginBottom: 6,
    padding: 9,
    borderRadius: 10,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
  },
  composer: {
    paddingTop: 9,
    borderTopWidth: 1,
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 12,
    paddingBottom: 12,
    alignItems: 'flex-end',
    justifyContent: 'center',
    width: '100%',
    maxWidth: contentWidth.chat,
    alignSelf: 'center',
  },
  input: { flex: 1, borderWidth: 1, borderRadius: 26, paddingHorizontal: 18, paddingVertical: 12, minHeight: 52, textAlignVertical: 'top', fontSize: 17 },
  attach: { width: 52, height: 52, alignItems: 'center', justifyContent: 'center' },
  send: { width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center' },
  dropOverlay: {
    zIndex: 80,
    backgroundColor: 'rgba(5,9,15,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  dropCard: {
    alignItems: 'center',
    gap: 8,
    borderWidth: 2,
    borderStyle: 'dashed',
    borderRadius: 20,
    paddingHorizontal: 34,
    paddingVertical: 28,
  },
});
