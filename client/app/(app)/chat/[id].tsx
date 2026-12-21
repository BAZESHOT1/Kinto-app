import { useCallStore } from '../../../src/call/callStore';
import { DirectChatResolver, chatHref, directPeerFromParam } from '../../../src/components/chat/DirectChatResolver';
import { LottieLoader } from '../../../src/components/lottie/LottieLoader';
import { safeBack } from '../../../src/navigation/safeBack';
import { syncKv } from '../../../src/storage/kv';
import { recordChatReveal } from '../../../src/perf/metrics';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Image,
  Animated,
  AppState,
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
import {
  KeyboardAvoidingView as KCKeyboardAvoidingView,
  KeyboardController,
  useKeyboardHandler,
} from 'react-native-keyboard-controller';
import Reanimated, { runOnJS, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useFocusEffect } from '@react-navigation/native';
import { useLayoutInsets } from '../../../src/theme/useLayoutInsets';
import { useShellMetrics } from '../../../src/components/AppShell';
import { contentWidth, listBottomReserve, spacing } from '../../../src/theme/layout';
import { Wallpaper } from '../../../src/components/Wallpaper';
import { PaneBackdrop } from '../../../src/components/chat/PaneBackdrop';
import { ActiveCallBanner } from '../../../src/components/chat/ActiveCallBanner';
import { TopicsBar } from '../../../src/components/chat/TopicsBar';
import { HoldOverlay } from '../../../src/components/chat/HoldOverlay';
import { hasRight } from '../../../src/components/chatinfo/ManageTypes';
import { setSendTopic } from '../../../src/data/topicContext';
import { Glass, GLASS_FILL_BUTTON } from '../../../src/components/Glass';
import { ScreenTransition } from '../../../src/components/transitions/ScreenTransition';
import { captureOrigin } from '../../../src/components/transitions/transitionState';
import { setComposerHandlers } from '../../../src/state/composerBus';
import { EMOJI_PANEL_SLOT_H, EmojiPanel } from '../../../src/components/stickers/EmojiPanel';
import { isEmojiOnly, makeStickerText, parseStickerText, loadStickerInfo, checkGifBlocked, loadStickerBytes, peekStickerBytes } from '../../../src/data/stickers';
import { makeInlineStickerToken } from '../../../src/data/inlineStickers';
import { openPreview } from '../../../src/state/previewBus';
import { BLOCKED_TEXT } from '../../../src/components/stickers/BlockedMark';
import { ForwardPicker, type ForwardTarget } from '../../../src/components/chat/ForwardPicker';
import { ForwardBar } from '../../../src/components/chat/ForwardBar';
import { useForwardDraft } from '../../../src/state/forwardDraft';
import { useTheme } from '../../../src/theme/useTheme';
import { copyText } from '../../../src/utils/clipboard';
import { bytesToDataUri, isGifFile } from '../../../src/components/chat/MediaMessage';
import { useIsWide } from '../../../src/theme/useIsWide';
import {
  MessageBubble,
  InlineStickerPreview,
  SystemMessage,
  BUBBLE_MEDIA_PAD_V,
  BUBBLE_PAD_TOP_FIRST,
  BUBBLE_PAD_V,
  BUBBLE_ROW_MARGIN_FIRST,
  BUBBLE_ROW_MARGIN_NEXT,
  BUBBLE_STICKER_MARGIN_TOP,
  BUBBLE_SYSTEM_MARGIN_V,
  type BubbleGroup,
  type QuotedMessage,
} from '../../../src/components/MessageBubble';
import { SecretBanner } from '../../../src/components/chat/SecretBanner';
import {
  appendSecretNotice,
  chatKeyFingerprint,
  checkSecretKeyChange,
  createLocalSystemMessage,
  isLocalSecretNotice,
  loadSecretNotices,
  peerKeyFingerprint,
  SECRET_KEY_CHANGED_TEXT,
  SECRET_SCREENSHOT_TEXT,
  setSecretChatActive,
  useSecretCaptureGuard,
  type SecretNoticeTag,
} from '../../../src/security/secretGuard';
import type { PickedFile } from '../../../src/components/file';
import { SkeletonMessages } from '../../../src/components/skeletons/Skeleton';
import { EmptyState } from '../../../src/components/EmptyState';
import { motion } from '../../../src/theme/motion';
import { useReducedMotion } from '../../../src/components/useReducedMotion';
import { ChatHeader, type ChatChannel } from '../../../src/components/chat/ChatHeader';
import { BotCommandsSuggester, type BotCommandGroup } from '../../../src/components/chat/BotCommandsSuggester';
import { MiniAppButton } from '../../../src/components/chat/MiniAppButton';
import { openLinkSafely } from '../../../src/utils/linkify';
import { MentionSuggest, useMentionSuggest } from '../../../src/components/chat/MentionSuggest';
import { clearPendingBotStart, getPendingBotStart, setPendingBotStart, type PendingBotStart } from '../../../src/data/botStart';
import { ChatMenu } from '../../../src/components/chat/ChatMenu';
import { ChatSearchBar } from '../../../src/components/chat/ChatSearchBar';
import { PinnedBanner } from '../../../src/components/chat/PinnedBanner';
import { AUDIO_CAPSULE_COLLAPSED_H, AudioCapsule } from '../../../src/components/chat/AudioCapsule';
import { ReplyBar } from '../../../src/components/chat/ReplyBar';
import { ReplyKeyboard } from '../../../src/components/chat/ReplyKeyboard';
import { Avatar } from '../../../src/components/Avatar';
import { ScrollToBottom } from '../../../src/components/chat/ScrollToBottom';
import { ScrollDatePill } from '../../../src/components/chat/ScrollDatePill';
import { ensureLong } from '../../../src/data/longText';
import { findCachedChat, getCachedMessages, loadCachedMessages, saveMessages } from '../../../src/data/cache';
import { clearPersistedBytes, kmeshV1List, kmeshV1Remove, removeOutbox } from '../../../src/data/db';
import { cancelMeshText } from '../../../src/modules/meshLink';
import { crc16 } from '../../../src/kmesh/v1/protocol';
import { sendKmeshReadReceipt } from '../../../src/kmesh/v1/runtime';
import { MessageActionSheet } from '../../../src/components/chat/MessageActionSheet';
import { ReactionPicker } from '../../../src/components/chat/ReactionPicker';
import { AttachmentsGallery } from '../../../src/components/chat/AttachmentsGallery';
import { HistorySheet } from '../../../src/components/chat/HistorySheet';
import { ReactorsSheet } from '../../../src/components/chat/ReactorsSheet';
import { MediaAlbum } from '../../../src/components/chat/MediaAlbum';
import { MediaViewerHost } from '../../../src/components/media/MediaViewer';
import { AttachmentMenu } from '../../../src/components/chat/AttachmentMenu';
import { pollErrorText, type PollDraft } from '../../../src/components/chat/PollMessage';
import { VoiceDraftChip, VoiceRecorder } from '../../../src/components/chat/VoiceRecorder';
import { CHATS_KEY, useChatMessages, humanError, useDeleteMessage, useSendChatMessage, useUserProfile } from '../../../src/data/queries';
import { flushSendQueue, hydrateQueuedSends, removeQueuedSend, retryQueuedSend } from '../../../src/state/sendQueue';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  attachManyAndSendWithProgress,
  cancelScheduledMessage,
  decryptEnvelopeAuto,
  decryptMany,
  FIRST_PAGE_LIMIT,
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
import { useConnectionPhase, type ConnectionPhase } from '../../../src/components/ConnectionStatus';
import {
  applyFetchedDraft,
  fetchSyncedDraft,
  flushSyncedDraft,
  getDraft,
  getLastReadMessageId,
  queueSyncedDraft,
  setDraft,
  setLastReadMessageId,
} from '../../../src/storage/chatState';
import { onVoicePlayed, setVoiceQueue, stopVoice, useVoiceCapsuleVisible, warmVoiceCache } from '../../../src/components/chat/voicePlayback';
import { getCachedMediaUri, loadMediaUri, warmMediaCache } from '../../../src/components/chat/mediaCache';
import { isDataSaverActive } from '../../../src/data/dataSaver';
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
type Row = { m: ViewMessage; group: BubbleGroup; album?: ViewMessage[]; /** Фото одного сообщения (общий альбом), плитки — виртуальные копии. */ albumFiles?: ViewMessage[]; divider?: boolean; /** Въезд пузыря/альбома: true только у свежеприбывшего хвоста после settle (см. rows-деривацию); иначе сразу финальное состояние, без переигрывания при рециклинге. */ animateEnter?: boolean };

/** Стабильные per-message хендлеры строки (dialog audit §2): создаются один раз на ключ сообщения в Map, делегируют в свежие замыкания через rowActionsRef/messageByIdRef. */
interface RowActionImpls {
  copy: (text: string) => void;
  reply: (m: ViewMessage) => void;
  remove: (m: ViewMessage) => void;
  openMenu: (m: ViewMessage, frame: { x: number; y: number; width: number; height: number }) => void;
  react: (m: ViewMessage, emoji: string) => void;
  retryUpload: (id: string) => void;
  cancelUpload: (id: string) => void;
  retryMessage: (m: ViewMessage) => void;
  cancelPending: (m: ViewMessage) => void;
  quotePress: (m: ViewMessage) => void;
}

interface RowHandlers {
  onCopy: (text: string) => void;
  onReply: () => void;
  onDelete: () => void;
  onOpenMenu: (frame: { x: number; y: number; width: number; height: number }) => void;
  onSystemOpenMenu: () => void;
  onQuotePress: () => void;
  onReactionPress: (emoji: string) => void;
  onEditedPress: () => void;
  onDoubleTap: () => void;
  onAvatarPress: () => void;
  onOpenComments: () => void;
  onRetryUpload: () => void;
  onCancelUpload: () => void;
  onScheduledPress: () => void;
}

/** Активная/неудачная загрузка медиа: отмена и повтор из состояния экрана. */
type UploadHandle = { controller: AbortController; retry: () => void };

const LOC_CLIENT_PREFIX = 'loc-';
function makeClientId(): string {
  return `${LOC_CLIENT_PREFIX}${Math.random().toString(16).slice(2, 10)}-${Date.now()}`;
}

/** Стабильный ключ строки ленты: не создаём новую функцию на каждый рендер. */
function chatRowKey(r: Row): string {
  // Разделитель «Новые сообщения» несёт m первого непрочитанного: без префикса
  // его ключ дублировал ключ следующего сообщения (audit item 5.4).
  if (r.divider) return `divider-${r.m.clientId ?? r.m.id}`;
  return r.album ? `album:${r.album.map((m) => m.clientId ?? m.id).join(',')}` : r.m.clientId ?? r.m.id;
}

/* --- Геометрия строк FlashList (dialog audit items 5+6) --------------------
 * Классификация зеркалит rows builder (albumFilesOf: альбом — только ≥2
 * image/* без gif в одном сообщении без text/forward) и диспетчер
 * MessageBubble (kind → poll/media/base; parseStickerText → StickerBubble;
 * isEmojiOnly без forward → EmojiBubble). Константы высот — числами с
 * источником: MediaMessage MEDIA_W/MEDIA_MAX_H/MEDIA_MIN_H и mediaW,
 * MediaAlbum albumW/gap/columns/tile, PollMessage option/question/footer,
 * MessageBubble bubble/bubbleMedia/metaRow/row marginTop, StickerBubble
 * 160×160, EmojiBubble fontSize 56/lineHeight 70, SystemMessage systemRow.
 * Оценки консервативно завышены на ~0–15%: FlashList уточняет высоту после
 * реального измерения ячейки, а грубая оценка ломает прежде всего точность
 * scrollToIndex/initialScrollIndex. Для текста deliberately берём ширину
 * пузыря 78% и ~8.5px на символ (шрифт 15.5px) — строк получится не меньше.
 * Отдельного типа scheduled нет: бейдж «Отправка в …» — добавочная полоса
 * внутри той же ячейки (renderScheduledBadge), её высота учтена ниже (+28),
 * а отдельный тип лишь фрагментировал бы рециклинг редких строк.
 */
const EST_MEDIA_W = 268; // MediaMessage MEDIA_W
const EST_MEDIA_MAX_H = 360; // MediaMessage MEDIA_MAX_H
const EST_MEDIA_MIN_H = 130; // MediaMessage MEDIA_MIN_H
const EST_VIDEO_H = 190; // MediaMessage videoCard height / web <video> height
const EST_DOC_H = 60; // MediaMessage docCard: padding 9×2 + иконка 38 + рамка
const EST_VOICE_H = 52; // MediaAudio audioCard: кнопка 42 + paddingVertical 4×2
const EST_SCHEDULED_H = 28; // бейдж отложенного: marginTop 4 + padding 4×2 + строка ~16

function estIsVoice(m: ViewMessage): boolean {
  if (m.kind !== 'media') return false;
  if (!m.file && m.longRef) return true; // MediaVoiceIncoming (kMesh-докачка)
  const f = m.file ?? m.files?.[0];
  if (!f) return false;
  const mime = (f.mime ?? '').toLowerCase();
  return mime.startsWith('audio/') && (f.name ?? '').toLowerCase().startsWith('voice-');
}

/** Тип строки для FlashList getItemType: рециклинг только внутри одного визуального класса. */
function chatRowItemType(row: Row): string {
  if (row.divider) return 'divider-unread';
  if (row.albumFiles) return 'album';
  const m = row.m;
  if (m.kind === 'system') return 'system';
  if (m.kind === 'poll') return 'poll';
  if (m.kind !== 'media' && parseStickerText(m.text)) return 'sticker';
  if (m.kind !== 'media' && !(m.forward && !m.forward.hidden) && isEmojiOnly(m.text)) return 'emoji-big';
  if (m.kind === 'media') {
    if (estIsVoice(m)) return 'voice';
    const f = m.file ?? m.files?.[0];
    if (f && isGifFile(f) && (m.files?.length ?? 1) <= 1) return 'gif-animated';
    if ((m.files?.length ?? 0) > 1) return 'media-multi';
    return 'media-single';
  }
  return 'text';
}

function estTextLines(text: string | undefined, widthPx: number, charPx: number): number {
  if (!text) return 1;
  const cpl = Math.max(8, Math.floor(widthPx / charPx));
  let lines = 0;
  for (const para of text.slice(0, 6000).split('\n')) {
    lines += Math.max(1, Math.ceil(para.length / cpl));
    if (lines >= 40) return 40;
  }
  return Math.min(lines, 40);
}

/** Высота одного файла по зеркальной математике MediaMessage/MediaAlbum. */
function estMediaFileHeight(
  f: { mime?: string; name?: string; width?: number; height?: number; gif?: boolean } | undefined,
  mediaW: number,
): number {
  if (!f) return 90; // mediaFrame «Вложение недоступно»
  const mime = (f.mime ?? '').toLowerCase();
  if (mime.startsWith('video/')) return EST_VIDEO_H;
  if (mime.startsWith('audio/') && (f.name ?? '').toLowerCase().startsWith('voice-')) return EST_VOICE_H;
  if (mime.startsWith('image/')) {
    const aspect = f.width && f.height ? f.width / f.height : 4 / 3; // MediaImage: known ?? aspect(4/3)
    return Math.max(EST_MEDIA_MIN_H, Math.min(EST_MEDIA_MAX_H, mediaW / aspect));
  }
  return EST_DOC_H;
}

/**
 * Оценка высоты ячейки для FlashList overrideItemLayout.
 * windowW — ширина окна (MediaMessage/MediaAlbum считают mediaW/albumW именно от неё),
 * paneW — ширина колонки диалога (пузыри в процентах от неё), isChannel — пост.
 * Возвращает 0, когда оценка не нужна (FlashList возьмёт estimatedItemSize).
 */
function estimateChatRowHeight(row: Row, windowW: number, paneW: number, isChannel: boolean): number {
  const m = row.m;
  const type = chatRowItemType(row);
  if (type === 'divider-unread') return 46; // paddingVertical 10×2 + пилюля ~26
  const scheduled = m.scheduledId && m.scheduledAt && type !== 'system' ? EST_SCHEDULED_H : 0;
  const first = row.group === 'single' || row.group === 'first';
  const groupMargin = first ? BUBBLE_ROW_MARGIN_FIRST : BUBBLE_ROW_MARGIN_NEXT; // MessageBubble row marginTop (общие константы ритма)
  // Суммарный вертикальный паддинг текстового пузыря: BUBBLE_PAD_V×2 (+дельта первого — paddingTop BUBBLE_PAD_TOP_FIRST).
  const bubblePadV = BUBBLE_PAD_V * 2 + (first ? BUBBLE_PAD_TOP_FIRST - BUBBLE_PAD_V : 0);
  const win = windowW > 0 ? windowW : 390;
  const listW = Math.max(200, Math.min(paneW > 0 ? paneW : win, 900));
  const who = first && !m.mine && type !== 'system' ? 19 : 0; // whoRow: строка ~16 + marginBottom 3
  const forwardShown = m.forward && !m.forward.hidden ? 19 : 0;
  const quote = m.replyTo ? 43 : 0; // quote: padding 3×2 + 2 строки + marginBottom 5 (оценка)
  const reactions = (m.reactions?.length ?? 0) > 0 ? 27 : 0; // ReactionRow: marginTop 3 + чип ~24
  const comments = isChannel && type !== 'system' ? 25 : 0; // commentsRow под пузырём/альбомом
  const meta = 17; // metaRow: marginTop 3 + строка 10.5px ~14
  const bubbleFactor = isChannel ? 0.96 : m.mine ? 0.86 : 0.78;
  const textLines = (text: string | undefined, padH: number) =>
    estTextLines(text, Math.max(110, listW * bubbleFactor - padH), 8.5) * 21;
  const failed = m.failed && m.mine ? 24 : 0;

  switch (type) {
    case 'system': {
      const w = Math.max(140, Math.min(win, 560) - 56);
      return BUBBLE_SYSTEM_MARGIN_V * 2 + 14 + estTextLines(m.text, w, 7.2) * 17 + 16; // marginVertical + Plate padding + time
    }
    case 'sticker': {
      const caption = m.caption ? 4 + 14 + estTextLines(m.caption, 236, 8) * 21 : 0;
      return BUBBLE_STICKER_MARGIN_TOP + forwardShown + 160 + caption; // StickerBubble: marginTop-ритм, стикер 160
    }
    case 'emoji-big':
      return BUBBLE_STICKER_MARGIN_TOP + 70; // EmojiBubble: marginTop-ритм + lineHeight 70
    case 'album': {
      const files = row.albumFiles ?? [];
      const albumW = Math.min(300, Math.max(190, win - 104)); // MediaAlbum
      const cols = files.length === 2 ? 2 : files.length === 3 ? 3 : files.length === 4 ? 2 : 3;
      const tile = Math.floor((albumW - 3 * (cols - 1)) / cols);
      const gridH = Math.ceil(files.length / cols) * tile + 3 * (Math.ceil(files.length / cols) - 1);
      const albumReactions = files.some((f) => (f.reactions?.length ?? 0) > 0) ? 27 : 0;
      // Пузырь вокруг сетки: паддинг 5×2 + строка автора + мета.
      return 8 + 10 + (!m.mine || isChannel ? 20 : 0) + gridH + 19 + albumReactions + comments + scheduled;
    }
    case 'poll': {
      const options = m.poll?.options ?? [];
      if (!options.length) return groupMargin + bubblePadV + who + forwardShown + quote + textLines(m.text, 24) + meta + reactions + comments + scheduled;
      const closed = Boolean(m.poll?.closed || m.poll?.results?.closed);
      const optH = options.reduce(
        (sum, o) => sum + Math.max(40, Math.min(3, Math.ceil(o.length / 28)) * 19 + 16),
        0,
      ) + Math.max(0, options.length - 1) * 6; // option minHeight 40, gap 6, текст до 3 строк
      const question = (m.poll?.question || m.text) ? estTextLines(m.poll?.question || m.text, 252, 8.4) * 21 + 8 : 0;
      // Кнопку «Завершить» видит автор и админ чата-оригинала (poll.canManage с Hub).
      const closeBtn = (m.mine || m.poll?.canManage) && !closed ? 27 : 0; // closeBtn marginTop 7 + padding 3×2 + строка
      // poll: headRow ~19 + question + options + footer ~23 + closeBtn; пузырь padding — bubblePadV выше
      return groupMargin + bubblePadV + who + forwardShown + quote + 19 + question + optH + 23 + closeBtn + meta + reactions + comments + scheduled;
    }
    case 'voice':
    case 'media-single':
    case 'gif-animated':
    case 'media-multi': {
      const mediaW = Math.min(EST_MEDIA_W, Math.max(190, win - 118)); // MediaMessage mediaW
      const bare = type === 'gif-animated' && !m.text && !m.caption && !forwardShown;
      let body: number;
      if (type === 'media-multi') {
        body = (m.files ?? []).reduce((sum, f) => sum + estMediaFileHeight(f, mediaW), 0);
      } else if (type === 'voice') {
        body = EST_VOICE_H;
      } else {
        body = estMediaFileHeight(m.file ?? m.files?.[0], mediaW);
      }
      const captionText = (m.text ? textLines(m.text, 34) : 0) + (m.caption ? 12 + textLines(m.caption, 34) : 0);
      const mediaMeta = bare ? 0 : meta; // у bare-GIF время — абсолютная MetaPill поверх
      // bubbleMedia перекрывает bubbleFirst (порядок в style-массиве): паддинг медиа одинаков у first/subsequent.
      return groupMargin + BUBBLE_MEDIA_PAD_V * 2 + who + forwardShown + quote + captionText + body + mediaMeta + reactions + comments + failed + scheduled;
    }
    default: {
      // text: пузырь — bubblePadV выше, строки 21px, мета, реакции/обсуждение
      const caption = m.caption ? 12 + textLines(m.caption, 24) : 0;
      return groupMargin + bubblePadV + who + forwardShown + quote + textLines(m.text, 24) + caption + meta + reactions + comments + failed + scheduled;
    }
  }
}

/* --- Резерв под верхний оверлей (dialog audit item 6, модель принята) -----
 * topH — замеренная высота ТОЛЬКО шапочного чанка (ChatHeader + TopicsBar,
 * троттлинг ≥2px в commitTopH). Баннеры остаются в потоке абсолютного
 * верхнего контейнера (визуально без изменений, список листается под ними),
 * а paddingTop списка = inset + topH + слоты баннеров по факту их наличия
 * в данных (pinned из chat, activeCall, seeking, error/status):
 * слот резервируется в том же рендере, где баннер монтируется, поэтому
 * появление пина не двигает ленту. Высоты слотов — щедрые оценки
 * компонентов (PinnedBanner ~50, ActiveCallBanner ~64,
 * seekPill ~44, notice-строка ~32):
 * перерезерв виден лишь как лишние px пустого фона у верха, недорезерв —
 * как пара px сообщения под полупрозрачным баннером в самой верхней
 * позиции скролла; оба приемлемы, покадровых setState нет.
 * Поисковая пилюля (ChatSearchBar) слот НЕ резервирует: она — плавающий
 * оверлей прямо под шапкой поверх пина и верха ленты (открытие/закрытие
 * поиска ленту не двигает; пилюля даты на время поиска скрыта).
 */
const TOP_PINNED_SLOT_H = 50;
const TOP_CALL_SLOT_H = 66;
const TOP_SEEK_SLOT_H = 44;
const TOP_NOTICE_SLOT_H = 32;

/** Ключ локального календарного дня (местный часовой пояс) для пилюли даты скролла. */
function scrollDayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/**
 * Подпись большинства видимых сообщений: «Сегодня» / «Вчера» / «дд.мм.гг».
 * При равенстве голосов выигрывает день среднего (по снимку) сообщения —
 * середина вьюпорта, ближайшее к центру экрана.
 */
function majorityScrollDateLabel(stamps: number[]): string | null {
  if (!stamps.length) return null;
  const counts = new Map<string, { n: number; day: number; month: number; year: number }>();
  for (const ts of stamps) {
    const key = scrollDayKey(ts);
    const hit = counts.get(key);
    if (hit) hit.n += 1;
    else {
      const d = new Date(ts);
      counts.set(key, { n: 1, day: d.getDate(), month: d.getMonth() + 1, year: d.getFullYear() });
    }
  }
  let max = 0;
  for (const e of counts.values()) if (e.n > max) max = e.n;
  const now = Date.now();
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const midKey = scrollDayKey(stamps[Math.floor(stamps.length / 2)]);
  const mid = counts.get(midKey);
  const pickedKey = mid && mid.n === max ? midKey : [...counts.entries()].find(([, e]) => e.n === max)?.[0];
  if (!pickedKey) return null;
  if (pickedKey === scrollDayKey(now)) return 'Сегодня';
  if (pickedKey === scrollDayKey(yesterday.getTime())) return 'Вчера';
  const e = counts.get(pickedKey)!;
  const pad = (v: number) => String(v).padStart(2, '0');
  return `${pad(e.day)}.${pad(e.month)}.${pad(e.year % 100)}`;
}

/**
 * Порядок ленты: подтверждённые сообщения — по серверному seq (без перестановок от
 * расхождения часов), неподтверждённые (pending/optimistic/scheduled с seq=MAX) — после
 * последнего подтверждённого, по клиентскому createdAt. При подтверждении пузырь один раз
 * перепрыгивает на seq-позицию — это дешевле постоянных свапов подтверждённых между собой.
 */
function compareChatMessages(a: ViewMessage, b: ViewMessage, tsCache?: Map<string, number>): number {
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
  // Сортировка большой ленты зовёт компаратор O(n log n) раз: парсинг createdAt
  // предвычисляется один раз на merge в Map (см. buildCreatedAtCache), без кэша — Date.parse.
  const ta = tsCache?.get(a.id) ?? Date.parse(a.createdAt);
  const tb = tsCache?.get(b.id) ?? Date.parse(b.createdAt);
  const byTime = ta - tb;
  if (byTime) return byTime;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Предпарсинг createdAt по id сообщения для compareChatMessages на время одного merge. */
function buildCreatedAtCache(list: Iterable<ViewMessage>): Map<string, number> {
  const cache = new Map<string, number>();
  for (const m of list) if (!cache.has(m.id)) cache.set(m.id, Date.parse(m.createdAt));
  return cache;
}

/**
 * Подпись ленты для пропуска записи на диск: id+seq+kind+флаги pending/failed
 * (+ длина текста, чтобы правка того же сообщения не терялась в кэше).
 * Прогресс загрузки в подпись не входит — progress-only изменения диск не трогают.
 */
function messagesSaveSignature(list: ViewMessage[]): string {
  return list
    .map((m) => `${m.id}|${m.seq}|${m.kind}|${m.pending ? 1 : 0}${m.failed ? 1 : 0}|${m.text?.length ?? 0}`)
    .join(';');
}

/* --- Структурный шаринг строк (dialog audit §2) ---------------------------
 * shallowEqualView: равны ли два ViewMessage ПО ЗНАЧЕНИЮ. Примитивы — ===,
 * reactions/file(s)/poll/forward/longRef — поверхностно по полям (пустые
 * массивы == отсутствующим). Неизвестные объектные поля сравниваем только
 * по референсу (консервативно: лучше новый объект, чем устаревший пузырь).
 * Используется merge-шарингом allMessages/rows: предыдущий объект строки
 * переиспользуется, когда refetch вернул те же значения новыми объектами.
 */
type PollView = NonNullable<ViewMessage['poll']>;

function shallowRecordEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(ra), ...Object.keys(rb)]);
  for (const k of keys) {
    const va = ra[k];
    const vb = rb[k];
    if (va === vb) continue;
    if (k === 'peaks' && Array.isArray(va) && Array.isArray(vb) && va.length === vb.length && va.every((v, i) => v === vb[i])) continue;
    return false;
  }
  return true;
}

function reactionsViewEqual(
  a: { emoji: string; count: number; mine: boolean }[] | undefined,
  b: { emoji: string; count: number; mine: boolean }[] | undefined,
): boolean {
  const aa = a ?? [];
  const bb = b ?? [];
  if (aa === bb) return true;
  if (aa.length !== bb.length) return false;
  return aa.every((r, i) => shallowRecordEqual(r, bb[i]));
}

/**
 * Следующее состояние реакций после тапа - точное зеркало PUT /reactions на Hub:
 * одна реакция на пользователя, новая заменяет прежнюю, повторная снимает.
 * Используется для оптимистичной анимации плашки до ответа сервера.
 */
function toggleReactionView(
  reactions: ViewMessage['reactions'] | undefined,
  emoji: string,
): NonNullable<ViewMessage['reactions']> {
  const current = reactions ?? [];
  const removing = current.some((r) => r.mine && r.emoji === emoji);
  const next = current
    .map((r) => (r.mine ? { ...r, count: r.count - 1, mine: false } : { ...r }))
    .filter((r) => r.count > 0);
  if (!removing) {
    const hit = next.find((r) => r.emoji === emoji);
    if (hit) hit.count += 1;
    else next.push({ emoji, count: 1, mine: true });
    for (const r of next) r.mine = r.emoji === emoji;
  }
  return next;
}

function pollViewEqual(a: PollView | undefined, b: PollView | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.question !== b.question || a.multiple !== b.multiple || a.anonymous !== b.anonymous || a.closed !== b.closed) return false;
  if (a.options.length !== b.options.length || a.options.some((o, i) => o !== b.options[i])) return false;
  const ra = a.results;
  const rb = b.results;
  if (!ra || !rb) return ra === rb;
  const ca = ra.myChoices;
  const cb = rb.myChoices;
  const choicesEq =
    (ca === null && cb === null) ||
    (ca !== null && cb !== null && ca.length === cb.length && ca.every((c, i) => c === cb[i]));
  return (
    ra.voters === rb.voters &&
    ra.closed === rb.closed &&
    ra.counts.length === rb.counts.length &&
    ra.counts.every((c, i) => c === rb.counts[i]) &&
    choicesEq
  );
}

function shallowEqualView(a: ViewMessage, b: ViewMessage): boolean {
  if (a === b) return true;
  const ra = a as unknown as Record<string, unknown>;
  const rb = b as unknown as Record<string, unknown>;
  const keys = new Set([...Object.keys(ra), ...Object.keys(rb)]);
  for (const k of keys) {
    const va = ra[k];
    const vb = rb[k];
    if (va === vb) continue;
    if (k === 'reactions') {
      if (reactionsViewEqual(va as ViewMessage['reactions'], vb as ViewMessage['reactions'])) continue;
      return false;
    }
    if (k === 'file' || k === 'forward' || k === 'longRef') {
      if (shallowRecordEqual(va, vb)) continue;
      return false;
    }
    if (k === 'files') {
      const fa = va as unknown[] | undefined;
      const fb = vb as unknown[] | undefined;
      if (!fa?.length && !fb?.length) continue;
      if (fa && fb && fa.length === fb.length && fa.every((f, i) => shallowRecordEqual(f, fb[i]))) continue;
      return false;
    }
    if (k === 'poll') {
      if (pollViewEqual(va as PollView | undefined, vb as PollView | undefined)) continue;
      return false;
    }
    return false;
  }
  return true;
}

/** Ранг канала доставки: лучшее состояние не ждёт, худшее подтверждается паузой. */
const CHANNEL_RANK: Record<ChatChannel, number> = { waiting: 0, kmeshOffline: 1, kmesh: 2, internet: 3 };
const channelRank = (c: ChatChannel): number => CHANNEL_RANK[c];
/** Ранг фазы соединения: null (всё хорошо) выше updating/mesh/connecting. */
const PHASE_RANK: Record<'connecting' | 'updating' | 'mesh' | 'idle', number> = {
  connecting: 0,
  mesh: 1,
  updating: 2,
  idle: 3,
};
const phaseRank = (p: ConnectionPhase): number => PHASE_RANK[p ?? 'idle'];

/**
 * Придержать «худшее» значение: сеть и модуль дёргаются при реконнекте, и шапка
 * не должна мигать internet → waiting → kMesh на каждый пакет. Улучшение
 * применяется сразу, ухудшение — только если продержалось delayMs.
 */
function useSettled<T>(value: T, rank: (v: T) => number, delayMs = 1500): T {
  const [shown, setShown] = React.useState(value);
  React.useEffect(() => {
    if (value === shown) return undefined;
    if (rank(value) >= rank(shown)) {
      setShown(value);
      return undefined;
    }
    const timer = setTimeout(() => setShown(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, shown, rank, delayMs]);
  return shown;
}

const sleepMs = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/**
 * Кэш высоты нижней зоны (композер + панели): последний замер с прошлого открытия
 * даёт стартовый резерв, чтобы показ ленты не ждал первый layout композера.
 */
const BOTTOM_H_KEY = 'sg:chat-bottom-h';
function readBottomHEstimate(): number {
  try {
    const v = Number(syncKv.getString(BOTTOM_H_KEY));
    return Number.isFinite(v) && v > 0 ? Math.min(v, 200) : 0;
  } catch {
    return 0;
  }
}
/** Пагинация целевого перехода (?msg/пин/цитата): страница и общий потолок прогрузки. */
const SEEK_PAGE_LIMIT = 40;
const SEEK_MAX_PAGES = 20;
/** Размер страницы пагинации истории вверх (loadOlder/seek — listMessages before=). */
const OLDER_PAGE_LIMIT = 40;
/**
 * Порог префетча истории в inverted-координатах: расстояние от вьюпорта до
 * самого старого загруженного конца (data-END; contentSize-(y+viewportH))
 * меньше max(1600px, 2.5×высота вьюпорта) — грузим следующую страницу ДО того,
 * как пользователь упрётся в границу (fling/джамп/сеттл у границы без событий
 * скролла добирает viewable/сеттл-триггеры ниже).
 */
const OLDER_PREFETCH_MIN_PX = 1600;
const OLDER_PREFETCH_VIEWPORT_MULT = 2.5;
/**
 * Кап цепочки префетча: не более 2 страниц за один burst (≤2 page-size loads
 * per burst). После капа раннер ждёт следующего настоящего события скролла/
 * viewable (коммит страницы сам по себе новый burst не открывает) — так
 * цепочка не разгоняется на медленной сети/крошечных сообщениях, а активный
 * скролл вверх всё равно запускает следующий burst на очередном событии.
 */
const OLDER_PREFETCH_MAX_CHAIN_PAGES = 2;
/** Viewable-триггер: индекс самой верхней видимой строки в последних ~15 data-строк. */
const OLDER_PREFETCH_VIEWABLE_NEAR_ITEMS = 15;
/** Пауза после коммита страницы: дать layout/viewable отразить новую высоту перед повторной оценкой порога. */
const OLDER_PREFETCH_SETTLE_MS = 48;
/**
 * Inverted-режим ленты — только native. На web FlashList 1.7.3 inverted ломает
 * направление скролла: контейнер списка и каждая ячейка флипятся scaleY(-1)
 * (FlashList.js getTransform() на StickyHeaderContainer + PlatformHelper.web
 * translate+scaleY(-1) на ячейках), а web-скроллер RLV — обычный div без
 * wheel-обработчика (ScrollViewer слушает только scroll/resize и ставит
 * scrollTop как есть). Браузерное колесо/трекпад/клавиатура/скроллбар двигают
 * scrollTop в НЕфлипнутых координатах дива, флипнутый предок показывает это
 * движение зеркально: колесо вниз уводит ленту вверх по экрану. На native
 * тот же паттерн работает (жест RN ScrollView считается в перевёрнутых
 * координатах слоя), поэтому inverted остаётся там, а web идёт хронологическим
 * путём: все конверсии ниже ветвятся по этому единственному флагу.
 */
const LIST_INVERTED = Platform.OS !== 'web';

/**
 * Зазор между хвостом ленты и нижней зоной (композер + панели) на открытии и
 * при автоскролле к новому. Резерв низа списка = высота нижней зоны + этот
 * зазор: новейшее сообщение должно быть НАД полем ввода, а не под ним.
 */
const OPEN_BOTTOM_GAP = 12;

/** Доля высоты экрана: многострочный ввод растёт не больше чем до половины. */
const INPUT_MAX_RATIO = 0.5;
/** Развёрнутый режим длинного текста: больше половины, но диалог остаётся виден. */
const INPUT_MAX_EXPANDED_RATIO = 0.85;
/** Сколько едет высота поля ввода при росте/сжатии (мс). */
const INPUT_GROW_MS = 120;
/** Одна строка: такая же высота, как у кнопок по краям поля ввода. */
const INPUT_MIN = 52;
/**
 * Потолок фоновой догрузки при поиске: сколько страниц по 40 более старых
 * сообщений подгружаем, пока не исчерпаем совпадения (12×40 ≈ 480 сообщений
 * помимо уже загруженных). Дальше поиск честно останавливается, чтобы не
 * качать историю целиком на каждый запрос.
 */
const SEARCH_MAX_OLDER_PAGES = 12;

/**
 * Круглая плашка "@" над композером: непрочитанное упоминание. Тап плавно
 * ведёт к сообщению (scrollToMessage), плашка гаснет когда оно показано.
 */
function MentionPill({
  visible,
  bottomOffset,
  onPress,
}: {
  visible: boolean;
  bottomOffset: number;
  onPress: () => void;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  return (
    <MotiView
      animate={{
        opacity: visible ? 1 : 0,
        scale: visible || reduced ? 1 : 0.7,
        translateY: visible || reduced ? 0 : 8,
      }}
      transition={reduced ? { type: 'timing', duration: 0 } : { type: 'timing', duration: 160 }}
      pointerEvents={visible ? 'auto' : 'none'}
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
      style={{ position: 'absolute', right: 14, bottom: bottomOffset, zIndex: 21 }}
    >
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel="Непрочитанное упоминание: перейти к сообщению"
        style={({ pressed }) => ({
          width: 42,
          height: 42,
          borderRadius: 21,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: theme.accent,
          opacity: pressed ? 0.8 : 1,
          shadowColor: '#000',
          shadowOpacity: 0.25,
          shadowRadius: 10,
          shadowOffset: { width: 0, height: 4 },
          elevation: 6,
        })}
      >
        <Text style={{ color: theme.onAccent, fontSize: 20, fontWeight: '800' }}>@</Text>
      </Pressable>
    </MotiView>
  );
}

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
  const { width: windowW, height: windowH } = useWindowDimensions();
  // topH — высота шапочного чанка (ChatHeader+TopicsBar); bottomH — вся нижняя
  // зона (reply/pending/composer + слот EmojiPanel). Оба коммитятся в state
  // только при дельте ≥2px от прошлого коммита (audit item 6): layout-читтер
  // анимаций/печать не дёргает paddingTop/paddingBottom списка покадрово.
  // Сырые последние замеры лежат в *RawRef для тех, кому нужно свежее значение.
  const [topH, setTopH] = useState(0);
  // Стартовая высота нижней зоны из прошлого замера: reveal не должен ждать первый
  // layout композера (на медленных устройствах он приходит через секунды после
  // открытия). Реальный замер перезапишет значение (commitBottomH).
  const [bottomH, setBottomH] = useState(readBottomHEstimate);
  // До первого замера композера резерв считаем по консервативному максимуму:
  // лишний зазор над полем ввода безвреден, а скрытый диалог в ожидании layout — нет.
  const BOTTOM_H_FALLBACK = 110 + insets.bottom;
  const effectiveBottomH = bottomH > 0 ? bottomH : BOTTOM_H_FALLBACK;
  const topHRawRef = useRef(0);
  const topHRef = useRef(0); // последний закоммиченный topH (порог троттлинга)
  const bottomHRawRef = useRef(readBottomHEstimate()); // последний сырой замер низа (без порога коммита) + стартовый кэш
  /** Нижняя зона реально замерилась в этой сессии (кэш/фолбэк больше не нужны). */
  const bottomMeasuredRef = useRef(false);
  const bottomHRef = useRef(readBottomHEstimate()); // последний закоммиченный bottomH (порог троттлинга + revealList)
  /** Панель эмодзи открыта: её слот входит в bottomH и не должен попадать в кэш следующего открытия. */
  const panelOpenRef = useRef(false);
  const commitTopH = useCallback((h: number) => {
    const v = Math.round(h);
    topHRawRef.current = v;
    if (Math.abs(v - topHRef.current) >= 2) {
      topHRef.current = v;
      setTopH(v);
    }
  }, []);
  const commitBottomH = useCallback((h: number) => {
    const v = Math.round(h);
    bottomHRawRef.current = v;
    bottomMeasuredRef.current = true;
    if (Math.abs(v - bottomHRef.current) >= 2) {
      bottomHRef.current = v;
      setBottomH(v);
      // Запоминаем для следующего открытия: первый кадр без ожидания layout.
      // С открытой панелью эмодзи высота включает её слот — такое значение
      // нельзя переносить на следующее открытие (лента встала бы с большим зазором).
      if (!panelOpenRef.current) {
        try { syncKv.setString(BOTTOM_H_KEY, String(v)); } catch { /* хранилище недоступно */ }
      }
    }
  }, []);
  useEffect(() => {
    bottomHRef.current = bottomH;
    if (bottomH <= 0) return undefined;
    // Начальное позиционирование уже завершено (settle успел раньше замера
    // композера): показываем ленту на следующем кадре, без 60мс-паузы.
    if (openPositionDoneRef.current) {
      const frame = requestAnimationFrame(() => setListShown(true));
      return () => cancelAnimationFrame(frame);
    }
    // Высота нижней зоны изменилась (панель/черновик/поле ввода): прокрутки НЕТ.
    // Раньше 60мс-таймер дёргал ленту к концу на каждом изменении высоты ввода,
    // включая чтение середины истории, когда userScrolledRef уже сбросился
    // программным скроллом. Визуально позицию держат KAV + inverted-резерв низа
    // (paddingTop списка) и неизменный offset; автоскролл — только по append'у хвоста.
    // Reveal здесь — только если начальное позиционирование уже завершено
    // (openPositionDoneRef ставит settle перед своим revealList): таймер
    // первого замера высоты композера не должен показывать ленту поверх
    // settle/seek — иначе исправление позиции видно как прыжок при открытии.
    const t = setTimeout(() => {
      requestAnimationFrame(() => {
        if (openPositionDoneRef.current) setListShown(true);
      });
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
  const meshGateway = useStore((s) => s.meshGateway);
  const pushEvent = useStore((s) => s.pushEvent);
  const pushToast = useStore((s) => s.pushToast);
  const sounds = useSounds();
  const haptics = useHaptics();
  const connectionPhase = useConnectionPhase();
  // Typing-подписку держит шапка (TypingSubtitle в ChatHeader): экран на тик не подписан.

  // Чат сразу берём из локального кэша (личный/группа/канал) или из react-query
  // (префетч строки списка), чтобы экран открывался из памяти, а серверное
  // обновление шло в фоне.
  const [chat, setChat] = useState<ChatExt | null>(
    () => (findCachedChat(myUsername, chatId) as ChatExt | null) ?? (qc.getQueryData<api.Chat>(['chat', chatId]) as ChatExt | null) ?? null,
  );
  const [cachedMessages, setCachedMessages] = useState<ViewMessage[]>(
    () => (getCachedMessages(chatId) as ViewMessage[] | null) ?? [],
  );
  const [rawKey, setRawKey] = useState<Uint8Array | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  /** Slowmode: обратный отсчёт после 429 slowmode (секунды до следующей отправки). */
  const [slowWaitSec, setSlowWaitSec] = useState(0);
  useEffect(() => {
    if (slowWaitSec <= 0) return;
    const t = setTimeout(() => setSlowWaitSec((s) => Math.max(0, s - 1)), 1000);
    return () => clearTimeout(t);
  }, [slowWaitSec]);
  const [text, setText] = useState(() => (chatId ? getDraft(chatId) : ''));
  const [inputHeight, setInputHeight] = useState(INPUT_MIN);
  /** Длинный текст развёрнут на 85% экрана (кнопка у поля ввода), а не на половину. */
  const [composerExpanded, setComposerExpanded] = useState(false);
  /** Последняя измеренная высота контента TextInput: от неё считаем рост при смене лимита. */
  const lastContentHeightRef = useRef(0);
  // Высота поля анимируется на UI-потоке: рост на строку и сжатие при открытии
  // клавиатуры идут без рывка, сам TextInput внутри скроллится.
  const inputHeightSV = useSharedValue(INPUT_MIN);
  const inputHeightStyle = useAnimatedStyle(() => ({ height: inputHeightSV.value }));
  useEffect(() => {
    inputHeightSV.value = reduced ? inputHeight : withTiming(inputHeight, { duration: INPUT_GROW_MS });
  }, [inputHeight, reduced, inputHeightSV]);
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
  // Активный звонок: опрос на монтировании и при возврате приложения в foreground;
  // интервал 3 с — только пока звонок идёт (или мы сами в звонке). В стейт кладём
  // только при изменении полей — иначе каждый поллинг плодил объект и ре-рендер.
  const loadActiveCall = useCallback(() => {
    if (!chatId) return;
    void api.api.callActive(chatId).then((r) => {
      const next = r.call
        ? { id: r.call.id, startedAt: r.call.startedAt, durationMs: r.call.durationMs, participants: r.call.participants }
        : null;
      setActiveCall((prev) => {
        if (
          prev && next && prev.id === next.id && prev.startedAt === next.startedAt && prev.durationMs === next.durationMs &&
          prev.participants === next.participants
        ) {
          return prev;
        }
        return next;
      });
    }).catch(() => undefined);
  }, [chatId]);

  useEffect(() => {
    if (!chatId) return undefined;
    loadActiveCall();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') loadActiveCall();
    });
    return () => sub.remove();
  }, [chatId, loadActiveCall]);

  useEffect(() => {
    if (!chatId || (!activeCall && !useCallStore.getState().activeCallId)) return undefined;
    loadActiveCall();
    const t = setInterval(loadActiveCall, 3000);
    return () => clearInterval(t);
    // myActiveCallId здесь не подписан: интервал нужен, пока идёт звонок, а его
    // появление/конец ловит опрос выше (activeCall?.id в зависимостях).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId, activeCall?.id, loadActiveCall]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [matchIndex, setMatchIndex] = useState(-1);
  /** Сообщение с временной рамкой-подсветкой после перехода к совпадению (~1,5 с). */
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  /** Бейдж кнопки «вниз»: чужие загруженные сообщения ниже вьюпорта, ещё не виденные в этой сессии и не прочитанные до открытия (см. recomputeBadgeBelow). Серверный unread для бейджа не используется. */
  const [belowCount, setBelowCount] = useState(0);
  /** Догрузка старых страниц для текущего запроса завершена (исчерпано или потолок). */
  const [searchDone, setSearchDone] = useState(false);
  /** Пилюля даты скролла: подпись большинства видимых сообщений и флаг показа
   * (пока виден только во время пользовательского скролла, гаснет через ~1 с
   * после остановки; на кадры скролла setState не дёргается — зеркала в ref). */
  const [scrollDateLabel, setScrollDateLabel] = useState<string | null>(null);
  const [scrollDateVisible, setScrollDateVisible] = useState(false);
  const scrollDateLabelRef = useRef<string | null>(null);
  const scrollDateVisibleRef = useRef(false);
  const scrollDateHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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
  // Листы прозрачности: история правок (своё сообщение) и кто отреагировал.
  const [historyMessage, setHistoryMessage] = useState<{ id: string; text?: string; kind?: string } | null>(null);
  const [reactorsTarget, setReactorsTarget] = useState<{ messageId: string; emoji?: string } | null>(null);
  const [creatingSecret, setCreatingSecret] = useState(false);
  const [newCount, setNewCount] = useState(0);
  const [atBottom, setAtBottom] = useState(true);
  const [unreadCount, setUnreadCount] = useState(0);
  const [unreadReady, setUnreadReady] = useState(false);
  /**
   * Разделитель «Новые сообщения» держится по id первого непрочитанного до низа ленты,
   * а не по счётчику unreadCount: иначе строка исчезала сразу после просмотра
   * непрочитанных и лента сдвигалась на её высоту (прыжок в момент открытия/чтения).
   */
  const [unreadDividerId, setUnreadDividerId] = useState<string | null>(null);
  /**
   * Непрочитанное @упоминание (chatInfo.mentionSeq/mentionMessageId): круглая
   * плашка "@" над композером, тап ведёт к сообщению. Снимается, когда
   * сообщение реально попало во вьюпорт (тогда же уходит квитанция чтения).
   */
  const [mentionTarget, setMentionTarget] = useState<{ chatId: string; id: string; seq: number } | null>(null);
  const mentionTargetRef = useRef<{ chatId: string; id: string; seq: number } | null>(null);
  mentionTargetRef.current = mentionTarget;
  /** Уже просмотренные упоминания: устаревший chatInfo (до invalidate) не воскрешает плашку. */
  const dismissedMentionsRef = useRef<Set<string>>(new Set());
  const [flashIds, setFlashIds] = useState<Record<string, true>>({});
  /** Идёт переход к сообщению вне загруженного окна (пагинация к цели). */
  const [seeking, setSeeking] = useState(false);
  /** Разрешённые превью цитат/пина, которых нет в загруженной ленте (GET по id). */
  const [quotePreviews, setQuotePreviews] = useState<Record<string, { username: string; text: string }>>({});
  const [dragActive, setDragActive] = useState(false);
  const [dropBusy, setDropBusy] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  // ПК: панель вложений раскрывается у кнопки-скрепки, поэтому запоминаем её
  // прямоугольник в координатах окна в момент открытия.
  const attachBtnRef = useRef<View>(null);
  const [attachAnchor, setAttachAnchor] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  /** Вложения прикрепляются к черновику и уходят одним сообщением при Send. */
  const [pendingFiles, setPendingFiles] = useState<PickedFile[]>([]);
  /** Прерванная запись голосового: живёт только в этой сессии экрана, чипом над композером. */
  const [voiceDraft, setVoiceDraft] = useState<PickedFile | null>(null);
  /** Слот аудиокапсулы в резерве верха: высота от капсулы (onHeightChange), пол — константа свёрнутой. */
  const [audioSlotH, setAudioSlotH] = useState(0);
  const audioVisible = useVoiceCapsuleVisible();
  useEffect(() => setVoiceDraft(null), [chatId]);
  const [panelOpen, setPanelOpen] = useState(false);
  panelOpenRef.current = panelOpen;
  const titleRef = useRef<View | null>(null);
  /** Локально учтённые просмотры (после markMessageView). */
  const [viewCounts, setViewCounts] = useState<Record<string, number>>({});
  /** Оверлей приватности секретного чата. */
  /** Клавиатура открыта (источник — KC useKeyboardHandler ниже): композер не должен добивать safe-area снизу. */
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  /** Высота клавиатуры: от неё зависит предел роста поля ввода. */
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const keyboardOpenRef = useRef(false);
  /** Уже закоммиченная высота клавиатуры (см. syncKeyboard). */
  const keyboardHeightRef = useRef(0);
  /**
   * Предел высоты поля ввода: половина экрана, а с открытой клавиатурой —
   * половина оставшейся видимой области, чтобы ввод не закрыл диалог целиком.
   * В развёрнутом режиме длинного текста - 85% видимой области.
   */
  const composerVisibleHeight = windowH - (keyboardOpen ? keyboardHeight : 0);
  const composerBaseMax = Math.max(INPUT_MIN, Math.round(composerVisibleHeight * INPUT_MAX_RATIO));
  const composerMaxHeight = composerExpanded
    ? Math.max(composerBaseMax, Math.round(composerVisibleHeight * INPUT_MAX_EXPANDED_RATIO))
    : composerBaseMax;
  /** Поле уперлось в предел: текст скроллится внутри, показываем кнопку разворота. */
  const inputAtCap = inputHeight >= composerMaxHeight - 1;
  const showExpandControl = composerExpanded || inputAtCap;
  // Клавиатура открылась/повернулся экран/поле развернули: пересчитываем высоту
  // от последнего измеренного контента. Лишнее уходит во внутренний скролл поля
  // (не прыгаем вверх), высота при этом анимируется.
  useEffect(() => {
    const raw = lastContentHeightRef.current;
    if (!raw) {
      setInputHeight((h) => Math.min(h, composerMaxHeight));
      return;
    }
    // на web contentSize уже включает padding; на native его добавляем
    const contentH = Platform.OS === 'web' ? raw : raw + 28;
    setInputHeight(Math.min(composerMaxHeight, Math.max(INPUT_MIN, contentH)));
  }, [composerMaxHeight]);
  // Пустой текст - развёрнутый режим больше не нужен (после отправки/отмены).
  useEffect(() => {
    if (!text) setComposerExpanded(false);
  }, [text]);

  /* ---------------- оптимистичные сообщения и пагинация истории ---------------- */
  const [optimistic, setOptimistic] = useState<Record<string, ViewMessage>>({});
  const [older, setOlder] = useState<ViewMessage[]>([]);
  const [hasMore, setHasMore] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);

  const uploadsRef = useRef(new Map<string, UploadHandle>());
  const uploadCleanupRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  /** Троттлинг чистого прогресса загрузки в patchOptimistic: ≥150 мс, трейлинг — последним значением. */
  const progressThrottleRef = useRef(
    new Map<string, { at: number; pct: number; value: number; trailing: ReturnType<typeof setTimeout> | null; pending: number | null }>(),
  );
  /**
   * Откат оптимистичной реакции: реакции сообщения до первого тапа и номер
   * последнего запроса. Быстрые тапы не должны откатывать более новый результат.
   */
  const reactionRollbackRef = useRef(
    new Map<string, { before: NonNullable<ViewMessage['reactions']>; token: number }>(),
  );
  const loadingOlderRef = useRef(false);
  /** Зеркало hasMore для стабильных колбэков (viewable/раннер префетча): синхронно с setHasMore(false) в loadOlder. */
  const hasMoreRef = useRef(true);
  /** Триггер префетча пришёл во время полёта страницы: коалесцируется сюда, потребляется раннером на коммите, если всё ещё у границы. */
  const pendingPrefetchRef = useRef(false);
  /** Идёт burst префетча (цепочка страниц): single-flight поверх loadingOlderRef. */
  const olderPrefetchRunningRef = useRef(false);
  /** Токен burst'а: смена чата/новый burst инвалидирует устаревший цикл и его finally. */
  const olderPrefetchBurstRef = useRef(0);
  /** Спиннер истории удержан раннером цепочки между страницами (без мигания ListFooter). */
  const olderSpinnerHeldByPrefetchRef = useRef(false);
  /** «У границы старой истории» по геометрии скролла (inverted: малый зазор до contentSize-конца). */
  const nearOldestByScrollRef = useRef(false);
  /** «У границы» по viewable: самая верхняя видимая строка — в последних ~15 data-индексах. */
  const nearOldestByViewableRef = useRef(false);
  /** Последняя высота вьюпорта списка (onScroll layoutMeasurement; фолбэк — высота окна до первого скролла). */
  const viewportHRef = useRef(0);
  const windowHRef = useRef(0);
  const initialPagedRef = useRef(false);
  /**
   * Скролл к концу нужен только когда он действительно запрошен
   * (первое открытие, отправка, новое входящее), а не на каждый layout.
   */
  const pendingScrollRef = useRef(false);
  /** Метка взведения pendingScroll и снимок userScrollSeqRef на тот момент (см. armPendingScrollToEnd). */
  const pendingScrollAtRef = useRef(0);
  const pendingScrollSeqRef = useRef(0);
  // Лента скрыта (opacity 0), пока не встала на нужное место: диалог открывается сразу на новых сообщениях без «прыжка».
  const myActiveCallId = useCallStore((st) => st.activeCallId);
  // Топики группы (выключены по умолчанию): текстовые фильтруют ленту, голосовые — каналы звонков.
  const [activeTopicId, setActiveTopicId] = useState<string | null>(null);
  const [listShown, setListShown] = useState(false);
  const scrollToEndRef = useRef<(() => void) | null>(null);
  /** Метка открытия чата для [perf]-лога показа ленты (logcat: ReactNativeJS). */
  const openedAtRef = useRef(Date.now());
  const revealLoggedRef = useRef(false);
  // Показываем ленту только когда известна высота поля ввода: иначе последнее сообщение оказывается под ним.
  const revealList = useCallback(() => {
    requestAnimationFrame(() => {
      // Резерв под композер есть всегда (замер или консервативный fallback):
      // показываем сразу после settle, не дожидаясь layout нижней зоны. Мягкий
      // fade-in: opacity 0→1 за 120мс, чтобы снятие гейта не было «прыжком».
      if (bottomHRef.current > 0 || openPositionDoneRef.current) {
        setListShown(true);
        if (!revealLoggedRef.current) {
          revealLoggedRef.current = true;
          const ms = Date.now() - openedAtRef.current;
          console.log('[perf]', 'chatReveal', { chatId: chatIdRef.current, ms });
          // Кольцевой буфер для скрытой панели производительности (последние 20).
          recordChatReveal(chatIdRef.current, ms);
        }
      }
    });
  }, []);
  /**
   * Начальное позиционирование завершено (settle встал на цель и только потом
   * зовёт revealList). Единственный легальный момент снять opacity-гейт до
   * revealList/fallback'а — сюда. Раньше первый замер bottomH и слепой
   * 2.5с-таймер показывали ленту поверх settle, и его прыжок был виден.
   */
  const openPositionDoneRef = useRef(false);
  /** Первый индекс ленты для ЭТОГО чата (FlashList initialScrollIndex): считается до первого рендера списка из синхронного кэша. */
  const initialIndexRef = useRef<{ chatId: string; index: number } | null>(null);
  const lastReadReceiptRef = useRef('');
  const userScrolledRef = useRef(false);
  const firstUnreadIndexRef = useRef(0);
  /** id первого непрочитанного — разделитель ищем по строкам (индекс в allMessages≠индексу строк при топиках/альбомах). */
  const firstUnreadIdRef = useRef<string | null>(null);
  const unreadSeenRef = useRef<Set<string>>(new Set());
  // Рефы для стабильных колбэков списка: свежие строки/поиск без пересоздания обработчиков.
  const visibleRowsRef = useRef<Row[]>([]);
  /** listData последнего рендера: оценки смещения для прыжка к цели открытия. */
  const listDataRef = useRef<Row[]>([]);
  const matchedRowsRef = useRef<Row[]>([]);
  const searchActiveRef = useRef(false);
  const loadOlderRef = useRef<(opts?: { holdSpinner?: boolean }) => Promise<boolean>>(async () => false);
  /** Стабильная ссылка на раннер префетча для useRef-колбэка onViewableItemsChanged. */
  const requestOlderPrefetchRef = useRef<() => Promise<void>>(async () => undefined);
  const belowCountRef = useRef(0);
  /** Прогрессивная догрузка при поиске: страниц загружено / история для запроса исчерпана. */
  const searchPagesRef = useRef(0);
  const searchExhaustedRef = useRef(false);
  /** Позиция ленты до открытия поиска — восстанавливаем при закрытии. */
  const searchRestoreRef = useRef<{ offset: number; atBottom: boolean } | null>(null);
  const prevSearchOpenRef = useRef(false);
  const messageIndexRef = useRef<Map<string, number>>(new Map());
  /* Структурный шаринг строк: прошлые сообщения/строки/хендлеры для переиспользования референсов. */
  const prevAllMessagesRef = useRef<ViewMessage[]>([]);
  const prevRowsRef = useRef<Row[]>([]);
  /* Въезд пузырей: ключи (clientId ?? id) строк, уже прошедших rows-деривацию в этом чате.
     Заполняется в самой деривации (не в renderRow): флаг нужен строке до первого маунта ячейки,
     а рециклинг/ремаунт FlashList по seen-строкам въезд не переигрывает. Сброс — по смене chatId там же. */
  const seenBubbleIdsRef = useRef<Set<string>>(new Set());
  /** Max подтверждённый seq на момент initial settle; null — settle ещё не дошёл до reveal. */
  const maxSeqAtSettleRef = useRef<number | null>(null);
  const animateEnterChatIdRef = useRef<string | null>(null);
  const rowHandlersRef = useRef<Map<string, RowHandlers>>(new Map());
  const rowActionsRef = useRef<RowActionImpls | null>(null);
  const messageByIdRef = useRef<Map<string, ViewMessage>>(new Map());
  const quotePreviewMapRef = useRef<Map<string, QuotedMessage | null>>(new Map());
  const quotedForRef = useRef<(m: ViewMessage) => QuotedMessage | null>(() => null);
  const unreadCountRef = useRef(0);
  unreadCountRef.current = unreadCount;

  const Avoider: React.ComponentType<any> = Platform.OS === 'web' ? RNKeyboardAvoidingView : KCKeyboardAvoidingView;
  const listRef = useRef<FlashList<Row> | null>(null);
  const inputRef = useRef<TextInput | null>(null);
  const avatarRef = useRef<View | null>(null);
  const dragRootRef = useRef<View | null>(null);

  const sendScale = useRef(new Animated.Value(1)).current;
  const lastScrollYRef = useRef(0);
  /** Хотя бы одно onScroll пришло: только тогда lastScrollYRef — факт, а не догадка. */
  const scrollEventSeenRef = useRef(false);
  /**
   * Позиция ленты на момент ухода с экрана (инфо/медиа/звонок поверх диалога).
   * Обновляется из onScroll только пока экран в фокусе; при возврате
   * восстанавливается без анимации. Скрытый экран в web-стеке получает
   * display:none, а вместе с ним сброс offset в 0 (визуально «в самый верх»).
   */
  const scrollMemoryRef = useRef<{ chatId: string; offset: number; atBottom: boolean } | null>(null);
  // Фокус экрана в стеке поддерживается useFocusEffect ниже (события навигации,
  // а не рендер): при freezeOnBlur поддерево не перерисовывается на blur, и
  // булев стейт фокуса мог бы не дойти до эффекта вовсе.
  const screenFocusedRef = useRef(true);
  const atBottomRef = useRef(true);
  /** Когда лента последний раз была у низа (мс): окно 3с для автоскролла к входящему. */
  const lastAtBottomAtRef = useRef(0);
  /** Текущее расстояние до низа в px (inverted и web считаются в onScroll). */
  const distanceFromBottomRef = useRef(0);
  /** Отошли от низа дальше порога кнопки «вниз» (300px). */
  const awayFromBottomRef = useRef(false);
  const [awayFromBottom, setAwayFromBottom] = useState(false);
  /** Счётчик пользовательских скроллов (drag/колесо вне программных окон): отмена отложенных прыжков. */
  const userScrollSeqRef = useRef(0);
  /** Окно подавления onScroll во время программной прокрутки (settle/seek/автоскролл): события внутри окна — не пользователь. */
  const programmaticScrollUntilRef = useRef(0);
  const programmaticScrollStartRef = useRef(0);
  /**
   * Inverted-лента: новое хвостовое сообщение = unshift в reversed-data, все
   * существующие строки сдвигаются в data-координатах на свою высоту — при
   * поднятой позиции offset+delta возвращает те же строки в вьюпорт (компенсация
   * в onContentSizeChange). Снимок: offset/высота контента до append'а + seq/at.
   * MVCP здесь не работает: RN-helper якорит только прямых детей контент-вью,
   * а ячейки FlashList — внуки внутри AutoLayoutView (см. отчёт миграции).
   */
  const tailShiftCompRef = useRef<{ offset: number; contentH: number; seq: number; at: number } | null>(null);
  /** Web (не inverted): старая страница — prepend в начало хронологических данных,
   *  существующие строки сдвигаются на Δh вниз — снимок до коммита, offset+Δh в
   *  onContentSizeChange возвращает те же строки (замена MVCP, который у
   *  FlashList 1.7.3 no-op: RLV якорит только прямых детей контент-вью). */
  const prependShiftCompRef = useRef<{ offset: number; contentH: number; seq: number; at: number; rows: number } | null>(null);
  const lastContentHRef = useRef(0);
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
  /** Seek к ?msg= приземлился (или сдался): settle держит ленту скрытой до этого момента. */
  const msgJumpLandedRef = useRef(false);
  const seekTokenRef = useRef(0);
  const seekingRef = useRef(false);
  /** Начальное позиционирование решено (settle прошёл ожидание окна): живые onScroll-события и снимок animateEnter-порога считаются после этого момента. Reveal гейтит отдельно openPositionDoneRef. */
  const restoreDoneRef = useRef(false);
  /** Снимок viewable-сообщения для проверки приземления settle перед reveal (см. waitForOpenLanding). */
  const viewableIdsRef = useRef<Set<string>>(new Set());
  const viewableIndicesRef = useRef<{ min: number; max: number } | null>(null);
  const viewableUpdatedAtRef = useRef(0);
  /** Максимальный seq чужих сообщений, реально побывавших на экране в этой сессии чата. */
  const maxViewedSeqRef = useRef(0);
  /** Макс. seq подтверждённого сообщения (любого отправителя) в ТЕКУЩЕМ вьюпорте — нижняя граница бейджа; не монотонна: следует за вьюпортом при скролле/прыжке к сообщению. */
  const currentMaxViewableSeqRef = useRef(0);
  /** Снимок chat.lastReadSeq на момент открытия чата — порог «прочитано до сессии» для бейджа (серверный lastReadSeq/unread отстают от локальных квитанций, поэтому дальше порог двигает только maxViewedSeqRef). */
  const lastReadSnapshotRef = useRef(0);
  const lastReadSnapshotDoneRef = useRef(false);
  const receiptPostedRef = useRef<Set<string>>(new Set());
  const receiptQueueRef = useRef<string[]>([]);
  const receiptFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const quoteFetchingRef = useRef<Set<string>>(new Set());
  const quoteAttemptedRef = useRef<Set<string>>(new Set());
  const settleRef = useRef<() => Promise<void>>(async () => undefined);
  const seekToMessageRef = useRef<(messageId: string) => Promise<void>>(async () => undefined);
  chatRef.current = chat;
  msgTargetRef.current = String(params.msg ?? '');
  // Снимок lastReadSeq первого загруженного для ЭТОГО чата объекта chat (кэш или сервер);
  // guard по id — на смене чата в том же маунте chat ещё старый, чужой снимок не берём.
  if (chat && chat.id === chatId && !lastReadSnapshotDoneRef.current) {
    lastReadSnapshotRef.current = Number(chat.lastReadSeq ?? 0) || 0;
    lastReadSnapshotDoneRef.current = true;
  }

  // Непрочитанное упоминание из chatInfo: плашка "@" живёт до просмотра
  // сообщения. Повторные обновления чата не воскрешают уже снятую плашку.
  useEffect(() => {
    if (!chat || chat.id !== chatId) return;
    const seq = Number(chat.mentionSeq ?? 0) || 0;
    const id = chat.mentionMessageId ?? '';
    setMentionTarget((prev) => {
      if (prev && prev.chatId === chatId) return prev;
      if (!(seq > 0 && id) || dismissedMentionsRef.current.has(id)) return null;
      return { chatId, id, seq };
    });
  }, [chatId, chat, chat?.mentionSeq, chat?.mentionMessageId]);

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

  // Пилюля даты: поиск открыт — пилюля скрыта (верх принадлежит поиску);
  // смена чата/размонтирование — таймер и подпись сброшены.
  useEffect(() => {
    if (!searchOpen) return undefined;
    if (scrollDateHideTimerRef.current) {
      clearTimeout(scrollDateHideTimerRef.current);
      scrollDateHideTimerRef.current = null;
    }
    if (scrollDateVisibleRef.current) {
      scrollDateVisibleRef.current = false;
      setScrollDateVisible(false);
    }
    return undefined;
  }, [searchOpen]);
  useEffect(() => {
    scrollDateLabelRef.current = null;
    setScrollDateLabel(null);
    scrollDateVisibleRef.current = false;
    setScrollDateVisible(false);
    return () => {
      if (scrollDateHideTimerRef.current) clearTimeout(scrollDateHideTimerRef.current);
    };
  }, [chatId]);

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
    const keys = Object.keys(patch);
    const isProgressOnly = keys.length === 1 && keys[0] === 'uploadProgress' && typeof patch.uploadProgress === 'number';
    if (!isProgressOnly) {
      // Обычный патч отменяет отложенный прогресс: он уже применён вызывающим.
      const st = progressThrottleRef.current.get(id);
      if (st?.trailing) {
        clearTimeout(st.trailing);
        st.trailing = null;
        st.pending = null;
      }
      setOptimistic((prev) => (prev[id] ? { ...prev, [id]: { ...prev[id], ...patch } } : prev));
      return;
    }
    // Чистый прогресс (XHR onprogress на web): не чаще ~150 мс, дубли — мимо,
    // терминальные 0/1 — сразу. Пропущенные значения довёзёт трейлинг-таймер.
    const p = patch.uploadProgress as number;
    const now = Date.now();
    const pct = Math.round(p * 100);
    let st = progressThrottleRef.current.get(id);
    if (!st) {
      st = { at: 0, pct: -1, value: -1, trailing: null, pending: null };
      progressThrottleRef.current.set(id, st);
    }
    if (p === st.value && pct === st.pct) return;
    if (p >= 1 || p <= 0 || now - st.at >= 150) {
      if (st.trailing) {
        clearTimeout(st.trailing);
        st.trailing = null;
      }
      st.pending = null;
      st.at = now;
      st.pct = pct;
      st.value = p;
      setOptimistic((prev) => (prev[id] ? { ...prev, [id]: { ...prev[id], uploadProgress: p } } : prev));
      return;
    }
    st.pending = p;
    if (!st.trailing) {
      st.trailing = setTimeout(() => {
        st.trailing = null;
        const v = st.pending;
        st.pending = null;
        if (v === null) return;
        st.at = Date.now();
        st.pct = Math.round(v * 100);
        st.value = v;
        setOptimistic((prev) => (prev[id] ? { ...prev, [id]: { ...prev[id], uploadProgress: v } } : prev));
      }, Math.max(0, 150 - (now - st.at)));
    }
  }, []);

  const removeOptimistic = useCallback((id: string) => {
    const st = progressThrottleRef.current.get(id);
    if (st?.trailing) clearTimeout(st.trailing);
    progressThrottleRef.current.delete(id);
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
    // Структурный шаринг: сообщение из прошлого allMessages с теми же id/clientId
    // и равными по shallowEqualView полями переиспользуется КАК ЕСТЬ (тот же ref).
    // Refetch, вернувший 60 новых объектов с теми же значениями, не ломает ряды:
    // пузыри с memo видят идентичный item и не перерисовываются. Изменилась
    // хоть одна строка (реакция/прочтение/прогресс) — новый объект только у неё.
    const prevByKey = new Map<string, ViewMessage>();
    for (const p of prevAllMessagesRef.current) {
      if (!prevByKey.has(`i:${p.id}`)) prevByKey.set(`i:${p.id}`, p);
      if (p.clientId && !prevByKey.has(`c:${p.clientId}`)) prevByKey.set(`c:${p.clientId}`, p);
    }
    const reuse = (m: ViewMessage): ViewMessage => {
      const prev = prevByKey.get(`i:${m.id}`) ?? (m.clientId ? prevByKey.get(`c:${m.clientId}`) : undefined);
      return prev && prev !== m && shallowEqualView(prev, m) ? prev : m;
    };
    const seen = new Set<string>();
    const out: ViewMessage[] = [];
    for (const m of [...older, ...data]) {
      const key = m.clientId ? `c:${m.clientId}` : m.msgUuid ? `u:${m.msgUuid}` : `i:${m.id}`;
      if (seen.has(key) || seen.has(`i:${m.id}`) || (m.msgUuid && seen.has(`u:${m.msgUuid}`))) continue;
      seen.add(key);
      seen.add(`i:${m.id}`);
      if (m.clientId) seen.add(`c:${m.clientId}`);
      if (m.msgUuid) seen.add(`u:${m.msgUuid}`);
      out.push(reuse(m));
    }
    const pendingRaw = Object.values(optimistic).filter((m) => {
      const key = m.clientId ? `c:${m.clientId}` : `i:${m.id}`;
      return !seen.has(key) && !seen.has(`i:${m.id}`) && !(m.clientId && seen.has(`c:${m.clientId}`));
    });
    // createdAt парсится один раз на merge: компаратор зовётся O(n log n) раз на сортировках ниже.
    const tsCache = buildCreatedAtCache([...out, ...pendingRaw]);
    const pending = pendingRaw.sort((x, y) => compareChatMessages(x, y, tsCache)).map(reuse);
    // Подтверждённые — по seq, pending — после них по клиентскому createdAt (см. compareChatMessages):
    // kMesh-сообщение встаёт на серверное место, а не по локальным часам.
    const result = [...out, ...pending].sort((x, y) => compareChatMessages(x, y, tsCache));
    prevAllMessagesRef.current = result;
    return result;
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
      const tsCache = buildCreatedAtCache([...merged, message]);
      const next = [...merged, message].sort((x, y) => compareChatMessages(x, y, tsCache));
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

  /**
   * Точечно меняет реакции сообщения во всех источниках ленты (кэш запроса,
   * подгруженная история, оптимистичные пузыри) - без полного refetch.
   * Так плашка реакции пружинит сразу после тапа, а сервер потом подтверждает.
   */
  const applyReactionsLocally = useCallback(
    (messageId: string, reactions: NonNullable<ViewMessage['reactions']>) => {
      qc.setQueriesData<ViewMessage[]>({ queryKey: ['messages', chatId] }, (list) =>
        Array.isArray(list) ? list.map((m) => (m.id === messageId ? { ...m, reactions } : m)) : list,
      );
      setOlder((list) => list.map((m) => (m.id === messageId ? { ...m, reactions } : m)));
      setOptimistic((prev) => {
        let changed = false;
        const next: Record<string, ViewMessage> = {};
        for (const [key, m] of Object.entries(prev)) {
          if (m.id === messageId) {
            next[key] = { ...m, reactions };
            changed = true;
          } else {
            next[key] = m;
          }
        }
        return changed ? next : prev;
      });
    },
    [chatId, qc],
  );

  // Сохраняем ленту на диск: 40 прочитанных + 40 непрочитанных, не больше.
  // Отложенные пузыри в кэш/превью не кладём: их берём с Hub при входе (loadScheduledMessages).
  // Progress-only изменения (подпись среза та же) запись на диск пропускают.
  const lastSavedSignatureRef = useRef('');
  useEffect(() => {    if (!chatId || !allMessages.length) return;
    const lastRead = Number(chat?.lastReadSeq ?? 0);
    const visible = allMessages.filter((m) => !m.scheduledId && !isLocalSecretNotice(m));
    const read = visible.filter((m) => Number(m.seq) > 0 && Number(m.seq) <= lastRead).slice(-40);
    const unread = visible.filter((m) => Number(m.seq) > lastRead).slice(-40);
    const keep = read.length || unread.length ? [...read, ...unread] : visible.slice(-80);
    const signature = `${chatId}::${messagesSaveSignature(keep)}`;
    if (signature === lastSavedSignatureRef.current) return;
    lastSavedSignatureRef.current = signature;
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

  /* ---- прогрев медиа открытого чата (низкий приоритет, один раз на чат) ----
   * Через ~900 мс + settle-опрос ленты (см. сигнатуру внутри) тёплим кэши
   * последних 50 загруженных сообщений: картинки — mediaCache.warmMediaCache
   * (полноразмерные data-URI в LRU с лимитом «Хранилища»), голосовые —
   * voicePlayback.warmVoiceCache (тот же openMessageFile+decrypt в байтовый
   * LRU), стикеры — loadStickerInfo/loadStickerBytes в существующий filesDone.
   * Видео сознательно пропускаем: полноразмерная докачка ради превью не
   * нужна (постер — blurhash из payload, само видео рендер грузит по нажатию).
   * Порядок — от новых к старым (низ ленты виден первым). Параллельность ≤3,
   * между задачами воркера пауза 60 мс; отмена смены чата/размонтирования —
   * флаг + поколение (уже летящие загрузки не прерываем: у openMessageFile
   * нет AbortSignal, результат просто ляжет в кэш). Экономия трафика:
   * isDataSaverActive проверяется на старте и перед каждой задачей —
   * включение saver посреди прогрева останавливает новые запуски.
   * Срабатывает один раз на chatId: догрузка старых страниц прогрева не повторяет.
   */
  const mediaPrefetchGenRef = useRef(0);
  const mediaPrefetchDoneRef = useRef<string | null>(null);
  useEffect(() => {
    const gen = ++mediaPrefetchGenRef.current;
    if (!chatId || mediaPrefetchDoneRef.current === chatId) return undefined;
    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        if (cancelled || gen !== mediaPrefetchGenRef.current) return;
        if (mediaPrefetchDoneRef.current === chatId) return;
        if (isDataSaverActive()) return;
        // Settle: ждём непустую ленту, чья сигнатура (длина + крайние id)
        // не меняется между опросами (до ~5 с). Эффект зависит только от
        // chatId, поэтому новое сообщение посреди прогрева его не отменяет —
        // останавливает только смена чата/размонтирование (cleanup ниже).
        const deadline = Date.now() + 5000;
        let prevSig = '';
        while (!cancelled && gen === mediaPrefetchGenRef.current && Date.now() < deadline) {
          const snap = allMessagesRef.current;
          const sig = `${snap.length}:${snap[0]?.id ?? ''}:${snap[snap.length - 1]?.id ?? ''}`;
          if (snap.length && sig === prevSig) break;
          prevSig = sig;
          await sleepMs(250);
        }
        if (cancelled || gen !== mediaPrefetchGenRef.current) return;
        if (mediaPrefetchDoneRef.current === chatId) return;
        if (isDataSaverActive()) return;
        const recent = allMessagesRef.current.slice(-50);
        if (!recent.length) return;
        mediaPrefetchDoneRef.current = chatId;
        const tasks: Array<() => Promise<unknown>> = [];
        const seenFiles = new Set<string>();
        const seenStickers = new Set<string>();
        for (let i = recent.length - 1; i >= 0; i -= 1) {
          const m = recent[i]!;
          if (m.pending || m.failed) continue;
          const sticker = m.kind !== 'media' ? parseStickerText(m.text) : null;
          if (sticker) {
            if (!seenStickers.has(sticker.id)) {
              seenStickers.add(sticker.id);
              const sid = sticker.id;
              tasks.push(async () => {
                const info = await loadStickerInfo(sid);
                if (peekStickerBytes(info.objectId)) return;
                await loadStickerBytes(info.objectId, info.key);
              });
            }
            continue;
          }
          if (estIsVoice(m)) {
            const fk = `v:${m.file?.id ?? m.id}`;
            if (!seenFiles.has(fk)) {
              seenFiles.add(fk);
              const item = m;
              tasks.push(() => warmVoiceCache(item));
            }
            continue;
          }
          const files = m.files?.length ? m.files : m.file ? [m.file] : [];
          for (const f of files) {
            if (!(f.mime ?? '').toLowerCase().startsWith('image/')) continue;
            const fk = `f:${f.id}:${f.key ?? ''}`;
            if (seenFiles.has(fk)) continue;
            seenFiles.add(fk);
            const pseudo: ViewMessage = { ...m, file: f };
            tasks.push(() => warmMediaCache(pseudo));
          }
        }
        let next = 0;
        const worker = async () => {
          while (!cancelled && gen === mediaPrefetchGenRef.current) {
            if (isDataSaverActive()) return;
            const idx = next;
            next += 1;
            if (idx >= tasks.length) return;
            try {
              await tasks[idx]!();
            } catch {
              /* прогрев не критичен */
            }
            if (!cancelled) await sleepMs(60);
          }
        };
        await Promise.all([worker(), worker(), worker()]);
      })();
    }, 900);
    return () => {
      cancelled = true;
      mediaPrefetchGenRef.current += 1;
      clearTimeout(timer);
    };
  }, [chatId]);

  useEffect(() => {
    messageIndexRef.current = new Map(allMessages.map((m, index) => [m.id, index]));
    // Догрузка старых страниц сдвигает индексы: граница непрочитанного
    // пересчитывается по id разделителя, а не живёт устаревшим числом.
    if (unreadDividerId) {
      const idx = allMessages.findIndex((m) => m.id === unreadDividerId);
      if (idx >= 0) firstUnreadIndexRef.current = idx;
    }
    // Чистка стабильных хендлеров строк: ключ — clientId ?? id живого сообщения.
    if (rowHandlersRef.current.size) {
      const live = new Set(allMessages.map((m) => m.clientId ?? m.id));
      for (const key of rowHandlersRef.current.keys()) {
        if (!live.has(key)) rowHandlersRef.current.delete(key);
      }
    }
  }, [allMessages, unreadDividerId]);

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
    openedAtRef.current = Date.now();
    revealLoggedRef.current = false;
    setOptimistic({});
    setOlder(olderCache.get(chatId) ?? []);
    setHasMore(true);
    hasMoreRef.current = true;
    setLoadingOlder(false);
    loadingOlderRef.current = false;
    // Префетч истории: новый чат — с чистого листа; токен burst'а инвалидирует
    // цикл старого чата (его finally увидит чужой токен и ничего не сбросит).
    pendingPrefetchRef.current = false;
    olderPrefetchRunningRef.current = false;
    olderSpinnerHeldByPrefetchRef.current = false;
    olderPrefetchBurstRef.current += 1;
    nearOldestByScrollRef.current = false;
    nearOldestByViewableRef.current = false;
    initialPagedRef.current = false;
    initialScrollRef.current = false;
    userScrolledRef.current = false;
    pendingScrollRef.current = false;
    pendingScrollAtRef.current = 0;
    programmaticScrollUntilRef.current = 0;
    programmaticScrollStartRef.current = 0;
    tailShiftCompRef.current = null;
    prependShiftCompRef.current = null;
    lastContentHRef.current = 0;
    initialIndexRef.current = null;
    openPositionDoneRef.current = false;
    setListShown(false);
    viewableIdsRef.current = new Set();
    viewableIndicesRef.current = null;
    viewableUpdatedAtRef.current = 0;
    prevIdsRef.current = null;
    lastScrollYRef.current = 0;
    scrollEventSeenRef.current = false;
    atBottomRef.current = true;
    lastAtBottomAtRef.current = 0;
    distanceFromBottomRef.current = 0;
    awayFromBottomRef.current = false;
    setAwayFromBottom(false);
    setAtBottom(true);
    setNewCount(0);
    setUnreadCount(0);
    setUnreadReady(false);
    setUnreadDividerId(null);
    msgJumpLandedRef.current = false;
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
    for (const st of progressThrottleRef.current.values()) if (st.trailing) clearTimeout(st.trailing);
    progressThrottleRef.current.clear();
    for (const timer of uploadCleanupRef.current.values()) clearTimeout(timer);
    uploadCleanupRef.current.clear();
    for (const handle of uploadsRef.current.values()) handle.controller.abort();
    uploadsRef.current.clear();
    viewMarkedRef.current.clear();
    setViewCounts({});
    setPendingFiles([]);
    // Переход/квитанции: новый чат — с чистого листа. Сохранённого якоря
    // скролла больше нет: settle всегда ставит ленту низ/первое-непрочитанное.
    seekTokenRef.current += 1;
    seekingRef.current = false;
    setSeeking(false);
    restoreDoneRef.current = false;
    maxViewedSeqRef.current = 0;
    currentMaxViewableSeqRef.current = 0;
    lastReadSnapshotRef.current = 0;
    lastReadSnapshotDoneRef.current = false;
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
    // Неотправленные намерения этого чата (очередь переживает перезапуск):
    // пузыри встают в ленту сразу, сеть догонит в фоне.
    hydrateQueuedSends(qc, chatId, myUsername || undefined);
    let alive = true;
    void loadCachedMessages(chatId).then((list) => {
      if (alive && Array.isArray(list) && list.length) setCachedMessages(list as ViewMessage[]);
    });
    return () => {
      alive = false;
    };
  }, [chatId]);

  // Активный чат: по нему не показываем in-app уведомления и не растим unread.
  useEffect(() => {
    if (chat) useStore.getState().setActiveChat(chat);
    return () => {
      if (useStore.getState().activeChat?.id === chatId) useStore.getState().setActiveChat(null);
    };
  }, [chat?.id, chatId]);

  // Клавиатура — только через KC (KeyboardProvider в корне): композер поднимает
  // KC KAV, здесь нужен лишь флаг open для paddingBottom композера. Показ
  // клавиатуры закрывает эмодзи-панель. На web хендлер KC — NOOP: флаг всегда
  // false, как и при прежних ручных слушателях (они на web не ставились).
  // События KC: iOS шлёт start с полной высотой, Android — move с текущей,
  // поэтому open выводим из height>0 || progress>0 на любом событии; стейт и
  // панель трогаем только на переходе флага.
  // ВАЖНО: KC вызывает обработчики на UI-потоке (worklet-обёртка в internal.ts
  // зовёт functionToCall напрямую), поэтому хендлеры обязаны быть worklet'ами,
  // а JS-состояние трогаем только через runOnJS. Обычная функция здесь приходит
  // на UI-рантайм host-объектом и падает «Object is not a function» при первом
  // же событии клавиатуры (краш 1.32.21, класс perf.ts useFrameCallback).
  function syncKeyboard(open: boolean, height: number, commit: boolean) {
    if (keyboardOpenRef.current !== open) {
      keyboardOpenRef.current = open;
      setKeyboardOpen(open);
      if (open) setPanelOpen(false);
    }
    if (!open) {
      if (keyboardHeightRef.current !== 0) {
        keyboardHeightRef.current = 0;
        setKeyboardHeight(0);
      }
      return;
    }
    // Во время анимации KC шлёт десятки событий. Предел высоты поля ввода
    // меняют только старт (iOS отдаёт финальную высоту сразу) и конец:
    // промежуточные кадры не перерисовывают весь экран чата.
    if (!commit) return;
    const h = Math.round(height);
    if (Math.abs(keyboardHeightRef.current - h) < 8) return;
    keyboardHeightRef.current = h;
    setKeyboardHeight(h);
  }
  useKeyboardHandler(
    {
      onStart: (e) => {
        "worklet";
        runOnJS(syncKeyboard)(e.height > 0 || e.progress > 0, e.height, true);
      },
      onMove: (e) => {
        "worklet";
        runOnJS(syncKeyboard)(e.height > 0 || e.progress > 0, e.height, false);
      },
      onInteractive: (e) => {
        "worklet";
        runOnJS(syncKeyboard)(e.height > 0 || e.progress > 0, e.height, false);
      },
      onEnd: (e) => {
        "worklet";
        runOnJS(syncKeyboard)(e.height > 0 || e.progress > 0, e.height, true);
        // Прокрутки по клавиатуре нет: KAV уже поднял композер, позицию ленты
        // держит неизменный inverted-offset. Автоскролл — только по append'у хвоста.
      },
    },
    [],
  );

  // Первая страница (FIRST_PAGE_LIMIT в messaging): меньше сообщений — старше уже нет.
  useEffect(() => {
    if (initialPagedRef.current || chatQuery.isLoading || !chat) return;
    initialPagedRef.current = true;
    hasMoreRef.current = data.length >= FIRST_PAGE_LIMIT;
    setHasMore(data.length >= FIRST_PAGE_LIMIT);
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
    // Чат уже из локального кэша: экран не ждёт сеть ради заголовка, а свежие
    // поля приедет liveChat-запрос ниже. Здесь только греем серверный ключ,
    // чтобы первая отправка не ждала сетевой key-запрос.
    const cached = chatRef.current as ChatExt | null;
    if (cached) {
      if (cached.encryption !== 'e2e') void getServerChatKey(chatId).catch(() => undefined);
      return () => {
        alive = false;
      };
    }
    void qc
      // Тот же ключ, что у liveChat ниже и у префетча строки списка:
      // один сетевой запрос вместо трёх параллельных getChat.
      .fetchQuery({ queryKey: ['chat', chatId], queryFn: () => api.api.getChat(chatId), staleTime: 30_000 })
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
  // Онлайн/последний визит собеседника для строки под именем: профиль кэшируется
  // и обновляется presence-поллингом (src/data/presence.ts), сеть не блокирует чат.
  const peerProfileQuery = useUserProfile(chat?.type === 'direct' && peer ? peer.username : null);
  const title = chat
    ? chat.type === 'direct'
      ? peer?.displayName || peer?.username || chat.title
      : chat.title
    : '';
  const isE2e = (chat as ChatExt | null)?.encryption === 'e2e';
  /** Канал: под постами доступно обсуждение. */
  const isChannel = chat?.type === 'channel';
  // Опросы живут только в группах и каналах: в личном чате нет аудитории для них.
  const pollsAllowed = chat?.type === 'group' || chat?.type === 'channel';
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

  /**
   * Право закреплять/откреплять: в личном чате — всем, в группе/канале —
   * владельцу всегда, админу/модератору по матрице прав. Без матрицы
   * (старый ответ) админу разрешаем, модератору — нет.
   */
  const canPinMessages = useMemo(() => {
    if (!chat) return false;
    if (chat.type === 'direct') return true;
    const role = myRole;
    if (role === 'owner') return true;
    if (role === 'admin') return chat.permissions?.admin?.pinMessages ?? true;
    if (role === 'moderator') return chat.permissions?.moderator?.pinMessages ?? false;
    return false;
  }, [chat, myRole]);

  /* ---------------- боты в чате: команды, мини-приложение, pending /start ---------------- */
  const botMembers = useMemo(
    () => (chat?.members ?? []).filter((m) => m.username !== myUsername && api.isBotFlag(m)),
    [chat, myUsername],
  );
  const directBotPeer = chat?.type === 'direct' ? botMembers[0] ?? null : null;
  const isBotDirect = Boolean(directBotPeer);
  const directBotUserId = directBotPeer?.userId ?? null;
  const botMiniAppId = directBotPeer ? (api.botMiniAppIdOf(directBotPeer) ?? api.botMiniAppIdOf(chat)) : null;
  /** Настраиваемая меню-кнопка бота (mig 125): текст/цвет из chatInfo, дефолты уже применены Hub-ом. */
  const botMenuButton = directBotPeer ? (api.botMenuButtonOf(chat) ?? api.botMenuButtonOf(directBotPeer)) : null;
  /** Единый запуск мини-приложения бота: композер прямого чата (основная точка)
   * и шапка не-прямых чатов зовут одну функцию — путь не раздваивается. */
  const openBotMiniApp = botMiniAppId
    ? () => router.push({ pathname: '/mini-app', params: { id: botMiniAppId } } as never)
    : undefined;
  /** Меню-кнопка: webAppUrl открывается как ссылка, иначе привязанное мини-приложение. */
  const openBotMenuButton = botMenuButton?.webAppUrl
    ? () => openLinkSafely(botMenuButton.webAppUrl as string, { inBrowser: true })
    : openBotMiniApp;

  const botCommandGroupsQuery = useQuery({
    queryKey: ['bot-commands', chatId, botMembers.map((m) => m.userId).join(',')],
    queryFn: async (): Promise<BotCommandGroup[]> =>
      Promise.all(
        botMembers.map(async (m) => {
          try {
            return { botLabel: m.displayName || m.username, commands: await api.api.botCommands(m.userId, chatId) };
          } catch {
            return { botLabel: m.displayName || m.username, commands: [] };
          }
        }),
      ),
    enabled: Boolean(chatId) && botMembers.length > 0,
    staleTime: 60_000,
  });
  const botCommandGroups: BotCommandGroup[] = botCommandGroupsQuery.data ?? [];
  /** Автоподсказка команд: текст ровно вида /префикс (пробел закрывает подсказку). */
  const slashPrefix = !editing && /^\/[a-z0-9_]*$/i.test(text) ? text.slice(1) : null;
  /**
   * Автоподсказка @упоминаний: каретка из TextInput, участники текущего чата,
   * затем глобальный поиск Hub. Вся логика токена и вставки живёт в
   * MentionSuggest; здесь только связка с состоянием композера.
   */
  const mention = useMentionSuggest({
    text,
    setText,
    members: chat?.members ?? [],
    myUsername,
    enabled: !editing,
    inputRef,
  });

  const [pendingStart, setPendingStart] = useState<PendingBotStart | null>(null);
  useEffect(() => {
    setPendingStart(null);
    if (!directBotUserId) return undefined;
    let alive = true;
    void getPendingBotStart(directBotUserId).then((p) => {
      if (alive) setPendingStart(p);
    });
    return () => {
      alive = false;
    };
  }, [directBotUserId]);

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

  /** Своё заглушение из chatInfo (сервер отдаёт mutedUntil самому участнику). */
  const myMutedUntil = chat?.members?.find((m) => m.username === myUsername)?.mutedUntil ?? null;
  const mutedNow = Boolean(myMutedUntil && Date.parse(myMutedUntil) > Date.now());

  /* ---------------- боты UX v2: reply-клавиатура и Start CTA ----------------
   * ReplyKeyboard: chatInfo.replyKeyboard (Hub пока может не отдавать поле —
   * normalizeReplyKeyboard даёт null, клавиатуры просто нет). Тап = обычное
   * сообщение пользователя через sendMutation (sendQuickBotText ниже).
   *
   * Start CTA (Telegram START) вместо композера в прямом чате с ботом, пока
   * пользователь ничего не писал. Правило «не запущен»:
   *  - ни одного mine в загруженном окне (последние 60 + догруженные страницы), И
   *  - одно из: есть pendingStart из диплинка; ИЛИ в чате вообще нет сообщений
   *    (chatInfo.lastMessage пуст); ИЛИ история загружена целиком (!hasMore —
   *    окно = весь чат, mine нет нигде); ИЛИ lastReadSeq===0 при наличии более старой истории
   *    дальше окна (пользователь ничего не читал — трактуем как незапущенный;
   *    ложное срабатывание безобидно: повторный /start боту).
   * Если mine есть в окне — диалог начат, CTA гаснет и появляется композер.
   */
  const replyKeyboard = useMemo(
    () => api.normalizeReplyKeyboard((chat as ChatExt | null)?.replyKeyboard ?? null),
    [chat],
  );
  const hasMineInLoaded = allMessages.some((m) => m.mine);
  const lastChatMessage = chat?.lastMessage ?? null;
  const chatHasAnyMessage = Boolean(lastChatMessage && Number(lastChatMessage.seq) > 0);
  const showBotStartCta = Boolean(
    isBotDirect &&
      canCompose &&
      !hasMineInLoaded &&
      (pendingStart || !chatHasAnyMessage || !hasMore || Number(chat?.lastReadSeq ?? 0) === 0),
  );
  // Приветствие бота (chatInfo.botWelcomeText, mig 108): карточка только пока
  // диалог не начат (то же условие, что у Start CTA выше) и текст не пуст;
  // после первого сообщения пользователя CTA гаснет — карточка вместе с ним.
  const botWelcomeTextRaw = api.botWelcomeTextOf(chat) ?? api.botWelcomeTextOf(directBotPeer);
  const botWelcomeText = botWelcomeTextRaw?.trim() ? botWelcomeTextRaw : '';
  const showBotWelcomeCard = Boolean(showBotStartCta && botWelcomeText.length > 0);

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

  /**
   * Бейдж кнопки «вниз» — чисто локальный расчёт, без серверного unread/lastReadSeq в рантайме:
   * count = чужие подтверждённые сообщения из ЗАГРУЖЕННОЙ ленты с seq > текущего максимума
   * вьюпорта И seq > max(maxViewedSeqRef, снимок lastReadSeq на открытии).
   * - Свои сообщения не считаются (mine), pending/optimistic — тоже.
   * - Прочитанные раньше (seq <= снимок) и увиденные в этой сессии (seq <= maxViewedSeqRef,
   *   растёт через тот же viewability→queueReceiptsUpTo) исключены: скролл вверх после
   *   прочтения всего даёт 0, прыжок к старому сообщению после прочтения — тоже 0.
   * - Новое входящее при поднятой позиции: его seq > обоих порогов по построению → +1 без
   *   отдельного счётчика; эффект на allMessages пересчитывает при появлении в ленте.
   * - У низа ленты (atBottomRef) бейдж всегда 0 — последняя загруженная видна.
   * Источники — только рефы и стабильный setState: безопасно звать из стабильного
   * onViewableItemsChanged (useRef) и из эффекта по allMessages.
   */
  const recomputeBadgeBelow = useCallback(() => {
    let next = 0;
    if (!atBottomRef.current) {
      const readThreshold = Math.max(maxViewedSeqRef.current, lastReadSnapshotRef.current);
      const viewableMax = currentMaxViewableSeqRef.current;
      for (const m of allMessagesRef.current) {
        if (m.mine || m.pending) continue;
        const seq = Number(m.seq);
        if (!(seq > 0) || seq === Number.MAX_SAFE_INTEGER) continue;
        if (m.id.startsWith(LOC_CLIENT_PREFIX)) continue;
        if (seq > viewableMax && seq > readThreshold) next += 1;
      }
    }
    if (next !== belowCountRef.current) {
      belowCountRef.current = next;
      setBelowCount(next);
    }
  }, []);

  /* ----------------------------- пилюля даты скролла -----------------------------
   * Подпись считается ТОЛЬКО здесь, по viewable-снимку (без покадровой работы):
   * большинство календарных дней видимых сообщений. Видимость ведёт таймер:
   * noteScrollActivity (onScroll/beginDrag пользователя) показывает пилюлю и
   * перезапускает 1 с таймер; остановку подтверждает onScrollEndDrag
   * (armScrollDateHideTimer), инерцию после драга доводят onScroll-события —
   * на web, где drag-событий нет, хватает последнего onScroll: колёсный
   * скролл шлёт события, пока едет.
   * Программные прокрутки (settle/seek) пилюлю не показывают: вызовы идут
   * только из пользовательских веток onScroll. */
  function armScrollDateHideTimer() {
    if (scrollDateHideTimerRef.current) clearTimeout(scrollDateHideTimerRef.current);
    scrollDateHideTimerRef.current = setTimeout(() => {
      scrollDateHideTimerRef.current = null;
      if (scrollDateVisibleRef.current) {
        scrollDateVisibleRef.current = false;
        setScrollDateVisible(false);
      }
    }, 1000);
  }
  function noteScrollActivity() {
    if (searchActiveRef.current) return;
    armScrollDateHideTimer();
    if (scrollDateLabelRef.current && !scrollDateVisibleRef.current) {
      scrollDateVisibleRef.current = true;
      setScrollDateVisible(true);
    }
  }
  function applyScrollDateLabel(label: string | null) {
    if (label === scrollDateLabelRef.current) return;
    scrollDateLabelRef.current = label;
    setScrollDateLabel(label);
    if (!label) {
      if (scrollDateHideTimerRef.current) {
        clearTimeout(scrollDateHideTimerRef.current);
        scrollDateHideTimerRef.current = null;
      }
      if (scrollDateVisibleRef.current) {
        scrollDateVisibleRef.current = false;
        setScrollDateVisible(false);
      }
    }
  }

  /* --------------------------------------- просмотры постов канала */
  const viewabilityConfig = useRef({ itemVisiblePercentThreshold: 50 }).current;
  const onViewableItemsChanged = useRef((info: { viewableItems: Array<{ item: Row; index?: number | null }> }) => {
    // Анимированные стикеры играют только у видимых сообщений.
    const visibleIds = info.viewableItems.flatMap((v) => (v.item ? (v.item.album ?? [v.item.m]).map((m) => m?.id) : []));
    setVisibleMessageIds(visibleIds);
    // Снимок для проверки приземления settle перед reveal (waitForOpenLanding):
    // reveal — только когда цель реально попала во вьюпорт (или offset стабилизировался у цели).
    viewableIdsRef.current = new Set(visibleIds.filter((id): id is string => Boolean(id)));
    // Упоминание прочитано, как только его сообщение реально показано:
    // плашка "@" снимается (квитанцию чтения отправит обычный viewable-путь).
    {
      const mention = mentionTargetRef.current;
      if (mention && mention.chatId === chatIdRef.current && viewableIdsRef.current.has(mention.id)) {
        dismissedMentionsRef.current.add(mention.id);
        setMentionTarget(null);
      }
    }
    let vMin = Infinity;
    let vMax = -1;
    for (const v of info.viewableItems) {
      if (typeof v.index !== 'number') continue;
      if (v.index < vMin) vMin = v.index;
      if (v.index > vMax) vMax = v.index;
    }
    viewableIndicesRef.current = vMax >= 0 ? { min: vMin, max: vMax } : null;
    viewableUpdatedAtRef.current = Date.now();
    // Пилюля даты скролла: большинство локальных дней по снимку. Альбомы
    // считаются по каждому сообщению; порядок не важен (ни native-inverted,
    // ни web-chrono снимок на счётчик не влияет, тай-брейк — средний элемент).
    // Пустой снимок — пилюля скрыта. Считается только на viewable-событиях.
    {
      const stamps: number[] = [];
      for (const v of info.viewableItems) {
        if (!v.item) continue;
        for (const m of v.item.album ?? [v.item.m]) {
          const ts = m?.createdAt ? Date.parse(m.createdAt) : NaN;
          if (Number.isFinite(ts)) stamps.push(ts);
        }
      }
      applyScrollDateLabel(majorityScrollDateLabel(stamps));
    }
    // До reveal лента может стоять на промежуточном кадре (низ перед прыжком к
    // непрочитанному): квитанции, бейдж и списание непрочитанных по нему не
    // считаем — иначе весь unread-блок помечался прочитанным до прыжка.
    if (!openPositionDoneRef.current) return;
    // Бейдж кнопки «вниз» пересчитывается ниже, после квитанций: сначала queueReceiptsUpTo
    // поднимает maxViewedSeqRef по только что увиденному, затем recomputeBadgeBelow считает
    // непрочитанные ниже вьюпорта от актуальных порогов (сырой счётчик строк ниже вьюпорта
    // показывал уже прочитанные и свои — отсюда фантомный бейдж при скролле вверх).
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
    // Квитанции доставки: только фактически увиденные чужие сообщения (seq <= max viewable).
    // Открытие на границе unread помечает их по мере появления на экране — инкрементально.
    let maxViewedSeq = 0;
    let maxViewableSeqAny = 0;
    for (const viewable of info.viewableItems) {
      const row = viewable.item;
      if (!row) continue;
      for (const m of row.album ?? [row.m]) {
        if (!m?.id || m.pending || !(Number(m.seq) > 0)) continue;
        const seq = Number(m.seq);
        if (seq === Number.MAX_SAFE_INTEGER || m.id.startsWith(LOC_CLIENT_PREFIX)) continue;
        if (seq > maxViewableSeqAny) maxViewableSeqAny = seq;
        if (!m.mine && seq > maxViewedSeq) maxViewedSeq = seq;
      }
    }
    if (maxViewedSeq > 0) queueReceiptsUpTo(maxViewedSeq);
    // Граница вьюпорта для бейджа — по факту видимого сейчас (пустой viewable-набор не затирает).
    if (maxViewableSeqAny > 0) currentMaxViewableSeqRef.current = maxViewableSeqAny;
    recomputeBadgeBelow();
    // Синхронно запоминаем последнее видимое сообщение: settle при следующем
    // открытии использует его (следующее за ним — цель при unread) (MMKV/localStorage).
    // Inverted: порядок viewableItems — по reversed-индексу (новейшее первым),
    // поэтому «последнее видимое» (визуальный низ) = минимальный reversed-индекс,
    // а не последний элемент массива, как до инверсии. Web: максимальный chrono-индекс.
    let bottomVisibleIndex = LIST_INVERTED ? Infinity : -1;
    for (const v of info.viewableItems) {
      if (typeof v.index !== 'number' || !v.item) continue;
      if (LIST_INVERTED ? v.index >= bottomVisibleIndex : v.index <= bottomVisibleIndex) continue;
      const messages = v.item.album ?? (v.item.m ? [v.item.m] : []);
      const last = [...messages].reverse().find((m) => m?.id && !m.pending);
      if (last?.id) {
        bottomVisibleIndex = v.index;
        setLastReadMessageId(chatIdRef.current, last.id);
      }
    }
    // Префетч истории по видимости (inverted): data-индекс верхней видимой строки —
    // МАКСИМАЛЬНЫЙ viewable-индекс; у границы старой истории он в последних ~15
    // data-строках (data-END = самое старое). Ловит приземления после settle/seek,
    // где onScroll может не было/не дошло (быстрый fling наверх, маленькое окно).
    // В поиске своя прогрессивная догрузка — префетч выключен. Тривиальный список
    // (≤15 строк) латч не взводит: его границу закрывает hasMore/scroll-геометрия.
    if (!searchActiveRef.current) {
      const totalRows = visibleRowsRef.current.length;
      let maxViewableIndex = -1;
      let minViewableIndex = Infinity;
      for (const v of info.viewableItems) {
        if (typeof v.index !== 'number') continue;
        if (v.index > maxViewableIndex) maxViewableIndex = v.index;
        if (v.index < minViewableIndex) minViewableIndex = v.index;
      }
      // Inverted: верхняя видимая — макс. reversed-индекс у data-конца. Web: мин. chrono-индекс у начала.
      nearOldestByViewableRef.current =
        !atBottomRef.current &&
        totalRows > OLDER_PREFETCH_VIEWABLE_NEAR_ITEMS &&
        (LIST_INVERTED
          ? maxViewableIndex >= totalRows - OLDER_PREFETCH_VIEWABLE_NEAR_ITEMS
          : minViewableIndex < OLDER_PREFETCH_VIEWABLE_NEAR_ITEMS);
      void requestOlderPrefetchRef.current();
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

  // Лента изменилась (новое входящее/удаление/дозагрузка): бейдж «вниз» пересчитывается
  // из текущих порогов — прибывшее чужое при поднятой позиции само попадает под seq > порогов.
  useEffect(() => {
    recomputeBadgeBelow();
  }, [allMessages, recomputeBadgeBelow]);

  // Экран приватности удалён вместе со специальным видом секретного чата:
  // он выглядит и ведёт себя как обычный личный чат.

  // «kMesh» — Hub достижим через шлюз модулей (рабочего или любого в пуле);
  // «kMesh offline» — через модуль или соседа без выхода к Hub.
  const meshPresent = Boolean(transportModule) || transportDirect || meshGateway;
  const gatewayPath = transportGateway || meshGateway;
  const rawChannel: ChatChannel = transportOnline
    ? 'internet'
    : gatewayPath && meshPresent
      ? 'kmesh'
      : meshPresent
        ? 'kmeshOffline'
        : 'waiting';
  // Шапка не мигает на каждом пакете: ухудшение канала подтверждается 1.5 c,
  // улучшение показывается сразу.
  const channel = useSettled(rawChannel, channelRank);
  const statusPhase = useSettled(connectionPhase, phaseRank);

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

  /* ---------------- защита секретного чата: захват экрана, размытие, уведомления --- */

  /** Локальное системное уведомление: только этот клиент, на Hub не уходит. */
  const insertSecretNotice = useCallback(
    (text: string, tag: SecretNoticeTag) => {
      const notice = createLocalSystemMessage(text, tag, myUsername);
      appendSecretNotice(chatId, notice);
      upsertOptimistic(notice);
    },
    [chatId, myUsername, upsertOptimistic],
  );

  // AppShell показывает privacy-blur при сворачивании, пока открыт E2E-чат.
  useEffect(() => {
    setSecretChatActive(secret, chatId);
    return () => setSecretChatActive(false, chatId);
  }, [chatId, secret]);

  // Android: FLAG_SECURE; iOS: блок записи экрана + детектор скриншотов.
  useSecretCaptureGuard(
    secret,
    useCallback(() => insertSecretNotice(SECRET_SCREENSHOT_TEXT, 'screenshot'), [insertSecretNotice]),
  );

  // Поднимаем сохранённые локальные уведомления этого чата в оптимистичный слой.
  useEffect(() => {
    if (!chatId || !secret) return;
    for (const notice of loadSecretNotices(chatId)) upsertOptimistic(notice);
  }, [chatId, secret, upsertOptimistic]);

  // Смена ключей собеседника/ключа чата — разовое локальное уведомление на входе.
  const secretKeyCheckedRef = useRef<string | null>(null);
  const peerUsername = peer?.username;
  useEffect(() => {
    if (!secret || !chatId || chat?.type !== 'direct' || !peerUsername || !rawKey) return;
    if (secretKeyCheckedRef.current === chatId) return;
    secretKeyCheckedRef.current = chatId;
    let alive = true;
    void (async () => {
      let fp: string | null = null;
      try {
        const bundle = await api.api.getBundle(peerUsername);
        if (!alive) return;
        fp = peerKeyFingerprint(bundle.accountPub, (bundle.devices ?? []).map((d) => d.identityPub));
      } catch {
        fp = null;
      }
      if (!alive) return;
      // keyVersion у E2E-конвертов в ViewMessage не пробрасывается — детект по отпечаткам.
      const result = checkSecretKeyChange(chatId, { keyVersion: null, fp, keyFp: chatKeyFingerprint(rawKey) });
      if (result === 'changed') insertSecretNotice(SECRET_KEY_CHANGED_TEXT, 'key-change');
    })();
    return () => {
      alive = false;
    };
  }, [secret, chatId, chat?.type, peerUsername, rawKey, insertSecretNotice]);

  /* ----------------------------------------------- пуш о новом сообщении */
  useEffect(() => {
    if (!pushEvent || pushEvent.kind !== 'message') return;
    const env = pushEvent.payload as api.Envelope;
    if (env.chatId !== chatId) return;
    // Новое упоминание меня при открытом чате: "@" показываем сразу, не ждём
    // перезагрузки chatInfo. Плашку снимет viewable, когда сообщение увидено.
    const mentionedMe =
      Boolean(myUsername) &&
      Array.isArray(env.mentions) &&
      env.mentions.some((u) => String(u).toLowerCase() === myUsername.toLowerCase());
    if (
      mentionedMe &&
      env.id &&
      Number(env.seq) > 0 &&
      env.senderUserId !== session?.userId &&
      !dismissedMentionsRef.current.has(env.id)
    ) {
      setMentionTarget((prev) => prev ?? { chatId, id: env.id, seq: Number(env.seq) });
    }
    void (async () => {
      // Своё сообщение RealtimeBridge уже вставил/подтвердил по clientId в кэше
      // ленты: полный рефетч после каждой отправки не нужен (сеть + расшифровка).
      // Чужое — перечитываем, как раньше (страховка от потерянных WS-событий).
      if (!(session?.userId && env.senderUserId === session.userId)) await chatQuery.refetch();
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
    /* Въезд — только свежее прибытие хвоста после settle (MessageBubble/MediaAlbum animateEnter).
       Побочка деривации (осознанная): seenBubbleIds пополняется прямо здесь, в том же проходе,
       что строит строки, — флаг свежего сообщения виден уже на его первом рендере (без кадра-вспышки
       с финальным состоянием), а все строки истории помечены seen до reveal ленты и не анимируются.
       Порог settle: restoreDoneRef поднимается в settleInitialPosition до revealList(); снимок берём
       лениво в первой деривации после него и только по УЖЕ seen id — сообщение, триггернувшее эту
       деривацию, в снимок не попадает и честно получает seq > порога. Смена чата — сброс seen/порога. */
    if (animateEnterChatIdRef.current !== chatId) {
      animateEnterChatIdRef.current = chatId;
      seenBubbleIdsRef.current.clear();
      maxSeqAtSettleRef.current = null;
    }
    const seenBubbleIds = seenBubbleIdsRef.current;
    if (maxSeqAtSettleRef.current === null && restoreDoneRef.current) {
      let settleMax = 0;
      for (const sm of topicMessages) {
        if (!seenBubbleIds.has(sm.clientId ?? sm.id)) continue;
        const s = Number(sm.seq);
        if (s > 0 && s !== Number.MAX_SAFE_INTEGER && !String(sm.id).startsWith(LOC_CLIENT_PREFIX)) settleMax = Math.max(settleMax, s);
      }
      maxSeqAtSettleRef.current = settleMax;
    }
    const animateEnterFor = (m: ViewMessage): boolean => {
      const key = m.clientId ?? m.id;
      const seenBefore = seenBubbleIds.has(key);
      seenBubbleIds.add(key);
      if (seenBefore) return false;
      const s = Number(m.seq);
      const confirmedSeq = s > 0 && s !== Number.MAX_SAFE_INTEGER && !String(m.id).startsWith(LOC_CLIENT_PREFIX) ? s : 0;
      if (confirmedSeq > 0) {
        const threshold = maxSeqAtSettleRef.current;
        return threshold !== null && confirmedSeq > threshold;
      }
      // Своё оптимистичное без серверного seq (pending, включая loc-): свежеотправленное — анимируем.
      return m.mine && m.pending;
    };
    // Шабринг строк: прошлая строка с тем же ключом, тем же m (после шаринга
    // allMessages референс сохранён) и той же группой переиспользуется как есть;
    // альбомные плитки — если все плитки равны по значению (ссылки на файлы те же).
    // animateEnter шаринга НЕ наследует: берётся флаг ЭТОГО прохода (после первого рендера seen → false),
    // иначе переиспользованная строка закрепила бы true и рециклинг переигрывал въезд.
    const prevByKey = new Map<string, Row>();
    for (const r of prevRowsRef.current) {
      const k = chatRowKey(r);
      if (!prevByKey.has(k)) prevByKey.set(k, r);
    }
    const shareRow = (candidate: Row): Row => {
      const prev = prevByKey.get(chatRowKey(candidate));
      if (!prev || prev === candidate) return candidate;
      if (candidate.albumFiles) {
        if (!prev.albumFiles || prev.albumFiles.length !== candidate.albumFiles.length) return candidate;
        if (!candidate.albumFiles.every((t, idx) => shallowEqualView(prev.albumFiles![idx], t))) return candidate;
        return prev.group === candidate.group && prev.animateEnter === candidate.animateEnter
          ? prev
          : { ...prev, group: candidate.group, animateEnter: candidate.animateEnter };
      }
      if (prev.albumFiles) return candidate;
      if (prev.m === candidate.m || shallowEqualView(prev.m, candidate.m)) {
        return prev.group === candidate.group && prev.animateEnter === candidate.animateEnter
          ? prev
          : { ...prev, m: prev.m, group: candidate.group, animateEnter: candidate.animateEnter };
      }
      return candidate;
    };
    const out: Row[] = [];
    let i = 0;
    while (i < topicMessages.length) {
      const m = topicMessages[i];
      const albumFiles = albumFilesOf(m);
      if (albumFiles) {
        out.push(shareRow({ m, group: 'single', albumFiles, animateEnter: animateEnterFor(m) }));
        i += 1;
        continue;
      }
      const first = !near(topicMessages[i - 1], m);
      const last = !near(topicMessages[i + 1], m);
      const group: BubbleGroup = first && last ? 'single' : first ? 'first' : last ? 'last' : 'middle';
      out.push(shareRow({ m, group, animateEnter: animateEnterFor(m) }));
      i += 1;
    }
    prevRowsRef.current = out;
    return out;
  }, [topicMessages, chatId]);

  /* ------------------------------------------- пагинация истории вверх */
  const oldestSeq = useMemo(() => {
    const seqs = [...older, ...data]
      .map((m) => m.seq)
      .filter((seq) => Number.isFinite(seq) && seq > 0);
    return seqs.length ? Math.min(...seqs) : 0;
  }, [older, data]);

  /**
   * Одна страница истории вверх (before=oldestSeq, limit 40) — существующий путь
   * listMessages/decryptMany, без новой логики фетча. Single-flight — гард на
   * ВХОДЕ самой функции по loadingOlderRef: конкурентный вызов во время полёта
   * не дублирует запрос, а коалесцируется в pendingPrefetchRef (потребляет
   * раннер префетча ниже на завершении страницы, если всё ещё у границы).
   * opts.holdSpinner (только раннер цепочки): флаги загрузки НЕ сбрасываются
   * между страницами — спиннер ListFooter не мигает, сбрасывает раннер в конце
   * burst'а (порог пройден/исчерпано/кап). Исключение из гарда: повторный вызов
   * владельца удержанного спиннера — продолжение той же цепочки, а не конкурент.
   */
  const loadOlder = useCallback(async (opts?: { holdSpinner?: boolean }): Promise<boolean> => {
    const holdSpinner = Boolean(opts?.holdSpinner);
    const ownedByPrefetch = holdSpinner && olderSpinnerHeldByPrefetchRef.current;
    if (loadingOlderRef.current && !ownedByPrefetch) {
      pendingPrefetchRef.current = true;
      return false;
    }
    if (!chat || !hasMoreRef.current) return false;
    const markExhausted = () => {
      hasMoreRef.current = false;
      setHasMore(false);
    };
    if (!oldestSeq || oldestSeq <= 1) {
      markExhausted();
      return false;
    }
    if (!ownedByPrefetch) {
      loadingOlderRef.current = true;
      setLoadingOlder(true);
      if (holdSpinner) olderSpinnerHeldByPrefetchRef.current = true;
    }
    let addedCount = 0;
    try {
      const envs = await api.api.listMessages(chatId, { before: oldestSeq, limit: OLDER_PAGE_LIMIT });
      // Без квитанций и topUp: пагинация не должна менять состояние чата. Расшифровка — параллельно.
      const decrypted: ViewMessage[] = await decryptMany(envs, chat, myUsername).catch(() => []);
      decrypted.sort((a, b) => a.seq - b.seq);
      // Исчерпание — по числу конвертов сервера (короткая/пустая страница = старше
      // нет), а НЕ по расшифрованным: сбой расшифровки ≠ конец истории, иначе
      // hasMore гас навсегда на транзиентной ошибке. hasMore=false — сессионный
      // стоп: этот чат больше не триггерит догрузку (гард в начале + раннер).
      if (envs.length < OLDER_PAGE_LIMIT) markExhausted();
      const existing = new Set([...data, ...older].map((m) => m.id));
      const add = decrypted.filter((m) => !existing.has(m.id));
      addedCount = add.length;
      if (add.length) {
        // Inverted: старая страница — append в КОНЕЦ reversed-data. RLV делает
        // relayoutFromIndex(oldSize): существующие y и offset не трогаются,
        // позиция стабильна без MVCP и без ручной компенсации (MVCP у FlashList
        // всё равно no-op: RN-helper якорит только прямых детей контент-вью).
        // Web (не inverted): та же страница — prepend в начало хронологии, строки
        // сдвигаются вниз на Δh: снимок offset/высоты ДО коммита, компенсация
        // offset+Δh — в onContentSizeChange (prependShiftCompRef).
        if (!LIST_INVERTED) {
          prependShiftCompRef.current = { offset: lastScrollYRef.current, contentH: lastContentHRef.current, seq: userScrollSeqRef.current, at: Date.now(), rows: visibleRowsRef.current.length };
        }
        setOlder((prev) => {
          const seen = new Set([...data, ...prev].map((m) => m.id));
          const fresh = decrypted.filter((m) => !seen.has(m.id));
          const next = fresh.length ? [...fresh, ...prev] : prev;
          olderCache.set(chatId, next);
          return next;
        });
      } else if (decrypted.length) {
        // Сервер вернул только уже известные сообщения — старше двигаться некуда.
        // (Seek-страницы тем же дедупом по id в commitOlderPage не доходят до дублей.)
        markExhausted();
      }
    } catch {
      /* сеть/узел недоступны: попробуем при следующем скролле к верху */
      return false;
    } finally {
      if (!holdSpinner) {
        loadingOlderRef.current = false;
        olderSpinnerHeldByPrefetchRef.current = false;
        setLoadingOlder(false);
      }
      // holdSpinner: loadingOlderRef/спиннер держит раннер до конца burst'а.
    }
    return addedCount > 0;
  }, [chat, chatId, myUsername, oldestSeq, data, older]);
  loadOlderRef.current = loadOlder;
  hasMoreRef.current = hasMore;
  windowHRef.current = windowH;

  /**
   * Пересчёт латча «у границы старой истории» по скролл-геометрии (inverted):
   * зазор = contentH-(y+viewportH) < max(1600px, 2.5×viewportH), и не у самого
   * низа (y≥90 — тот же порог «у конца», что bottom в onScroll). Высота вьюпорта
   * — последний layoutMeasurement; до первого скролла — высота окна (фолбэк
   * only для стартовой оценки в settle/viewable-пути).
   */
  function recomputeNearOldestByScroll(contentH: number = lastContentHRef.current): boolean {
    const vh = viewportHRef.current || windowHRef.current;
    if (!vh || !contentH || searchActiveRef.current) {
      nearOldestByScrollRef.current = false;
      return false;
    }
    // Inverted: до старого конца — от data-конца контента, гейт «не у низа» —
    // y≥90. Web: до верха — сам offset от начала, гейт — не у нижнего края
    // (contentH-(y+vh)≥90, тот же порог, что bottom в onScroll).
    const y = lastScrollYRef.current;
    const distance = LIST_INVERTED ? contentH - (y + vh) : y;
    const notAtBottom = LIST_INVERTED ? y >= 90 : contentH - (y + vh) >= 90;
    nearOldestByScrollRef.current =
      notAtBottom &&
      distance < Math.max(OLDER_PREFETCH_MIN_PX, Math.round(vh * OLDER_PREFETCH_VIEWPORT_MULT));
    return nearOldestByScrollRef.current;
  }

  function isNearOldestLoaded(): boolean {
    return nearOldestByScrollRef.current || nearOldestByViewableRef.current;
  }

  /**
   * Раннер префетча истории (single-flight burst): вызывается из onScroll,
   * onViewableItemsChanged, после settle и seek-приземлений. Если страница уже
   * летит (наш burst или чужой loadOlder, напр. поиск) — триггер коалесцируется
   * в pendingPrefetchRef. Иначе грузит страницы подряд, пока пользователь у
   * границы, но не более OLDER_PREFETCH_MAX_CHAIN_PAGES (≤2) за burst: после
   * каждой страницы — пауза на layout, пересчёт латчей (contentSize вырос на
   * высоту страницы — зазор пересчитывается в onContentSizeChange) и проверка
   * «всё ещё у границы ИЛИ был отложенный триггер». Спиннер удержан на весь
   * burst (holdSpinner) и сбрасывается только здесь — между страницами цепочки
   * ListFooter не мигает. В поиске префетч выключен (своя догрузка страниц).
   * Seek (ensureMessageLoaded) этим раннером НЕ владеет: его страницы идут своим
   * путём по seq; двойного коммита нет — commitOlderPage/loadOlder дедупят по
   * id/clientId на записи в setOlder, а конкурентный фетч в худшем случае даст
   * одну продублированную страницу сети, не продублированные строки.
   */
  const requestOlderPrefetch = useCallback(async (): Promise<void> => {
    if (searchActiveRef.current || !chatRef.current) return;
    recomputeNearOldestByScroll();
    if (!hasMoreRef.current) {
      pendingPrefetchRef.current = false;
      return;
    }
    if (olderPrefetchRunningRef.current || loadingOlderRef.current) {
      // Полёт уже идёт: запоминаем актуальность границы на момент завершения.
      pendingPrefetchRef.current = isNearOldestLoaded();
      return;
    }
    if (!isNearOldestLoaded()) return;
    const burstChatId = chatIdRef.current;
    const token = ++olderPrefetchBurstRef.current;
    olderPrefetchRunningRef.current = true;
    pendingPrefetchRef.current = false;
    const alive = () => olderPrefetchBurstRef.current === token && chatIdRef.current === burstChatId;
    let pages = 0;
    try {
      while (pages < OLDER_PREFETCH_MAX_CHAIN_PAGES) {
        if (!alive() || !hasMoreRef.current || searchActiveRef.current) break;
        pendingPrefetchRef.current = false;
        const progressed = await loadOlderRef.current({ holdSpinner: true });
        pages += 1;
        if (!progressed || !alive()) break;
        // Коммит применился в setOlder; layout (onContentSizeChange) и viewable
        // должны отразить выросший контент, прежде чем решать про следующую страницу.
        await sleepMs(OLDER_PREFETCH_SETTLE_MS);
        if (!alive()) break;
        recomputeNearOldestByScroll();
        if (!hasMoreRef.current) break;
        if (!(pendingPrefetchRef.current || isNearOldestLoaded())) break;
      }
    } finally {
      // Только владелец burst'а сбрасывает флаги: после смены чата это сделает
      // уже эффект сброса, а чужой полёт (поиск/new burst) трогать нельзя.
      if (alive()) {
        olderPrefetchRunningRef.current = false;
        if (olderSpinnerHeldByPrefetchRef.current) {
          olderSpinnerHeldByPrefetchRef.current = false;
          loadingOlderRef.current = false;
          setLoadingOlder(false);
        }
        // Кап/выход из порога: pending сбрасываем — следующий burst откроет
        // следующее настоящее событие скролла/viewable, не наш собственный коммит.
        pendingPrefetchRef.current = false;
      }
    }
  }, []);
  requestOlderPrefetchRef.current = requestOlderPrefetch;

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
              if ((m.transcript?.text ?? '').toLowerCase().includes(normalizedQuery)) return true;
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
    // Разделитель живёт до низа ленты (unreadDividerId сбрасывается там), а не до
    // «все непрочитанные увидены»: исчезновение строки сдвигало ленту на её высоту.
    if (!unreadDividerId) return rows;
    // Разделитель — перед строкой первого непрочитанного (по id; индекс allMessages
    // не совпадает со строками при фильтре топика).
    const byId = rows.findIndex((r) => r.m.id === unreadDividerId || Boolean(r.album?.some((a) => a.id === unreadDividerId)));
    // Фолбэк тоже в пространстве СТРОК: firstUnreadIndexRef — индекс allMessages,
    // а не rows (топики/альбомы), поэтому переводим его через карту сообщений.
    const boundary = byId >= 0
      ? byId
      : rows.findIndex((r) => (messageIndexRef.current.get(r.m.id) ?? Infinity) >= firstUnreadIndexRef.current);
    if (boundary <= 0 || boundary >= rows.length) return rows;
    return [
      ...rows.slice(0, boundary),
      { m: rows[boundary].m, group: 'single' as BubbleGroup, divider: true },
      ...rows.slice(boundary),
    ];
  }, [searchActive, matchedRows, rows, unreadDividerId]);
  visibleRowsRef.current = visibleRows;
  // Граница режимов: visibleRowsRef остаётся ХРОНОЛОГИЧЕСКИМ (вся логика выше — по нему).
  // Inverted (native): FlashList получает reversed-копию: reversed[0] = новейшее. Разделитель
  // «Новые» при реверсе автоматически оказывается ПОСЛЕ первого непрочитанного в data-порядке
  // (визуально — перед ним, как раньше); ссылки на Row те же (шаринг и RLV stable-id целы).
  // Web: хронологический массив как есть (см. LIST_INVERTED выше).
  const listData = useMemo<Row[]>(() => (LIST_INVERTED ? [...visibleRows].reverse() : visibleRows), [visibleRows]);
  listDataRef.current = listData;
  /*
   * Первый кадр сразу у низа: native inverted — data-индекс 0 (новейшее,
   * визуальный низ), web — последняя хронологическая строка. Точную позицию
   * подтверждает settle за opacity-гейтом (landAtBottom). Позицию
   * непрочитанного в initialScrollIndex больше не закладываем: индекс считался
   * по кэшу ДО мержа серверной страницы и после роста данных указывал на чужую
   * строку — лента открывалась в случайном месте.
   */
  if ((!initialIndexRef.current || initialIndexRef.current.chatId !== chatId) && listData.length > 0) {
    initialIndexRef.current = { chatId, index: LIST_INVERTED ? 0 : listData.length - 1 };
  }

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
          // Single-flight: чужой полёт (burst префетча при открытии поиска) — не
          // «страница без прогресса»: дождаться его конца (префетч сам встанет на
          // searchActive) и только потом звать loadOlder, иначе ложное исчерпание.
          while (!cancelled && loadingOlderRef.current) await sleepMs(150);
          if (cancelled) return;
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

  /* Таймер «печатает» живёт в TypingSubtitle (ChatHeader): экран чата на него не подписан. */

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
        // Отдельный счётчик новых для бейджа не ведём: recomputeBadgeBelow (эффект по
        // allMessages) посчитает прибывшие из ленты — их seq выше обоих порогов.
        // Скролл к концу выполнит onContentSizeChange после раскладки —
        // без таймеров и без «прыжка» на промежуточных рендерах. Взводим только
        // на append хвоста: повторное появление старых id (refetch вернул усечённое
        // окно и оно догрузилось обратно) — не новое входящее, прыгать некуда.
        // Во время settle (лента ещё скрыта) не взводим ни автоскролл, ни компенсацию:
        // входящее в этот момент не должно уводить ленту с позиции открытия.
        const opening = !openPositionDoneRef.current;
        // Автоскролл к входящему: у низа всегда; или недавно (≤3с) были у низа
        // и ушли недалеко (≤300px) — тогда новое сообщение плавно догоняется.
        const follow =
          atBottomRef.current ||
          (Date.now() - lastAtBottomAtRef.current < 3000 && distanceFromBottomRef.current < 300);
        if (!opening && follow && incoming.some((m) => m.id === data[data.length - 1]?.id)) armPendingScrollToEnd();
        // Inverted, поднятая позиция: unshift хвоста сдвинет строки в data-координатах —
        // снимок для компенсации offset+delta в onContentSizeChange (у низа ведёт pending-автоскролл).
        // Web: append хвоста строки не сдвигает — компенсация не нужна и не взводится.
        if (!opening && !follow && LIST_INVERTED && !atBottomRef.current && !searchActiveRef.current && incoming.some((m) => m.id === data[data.length - 1]?.id)) {
          tailShiftCompRef.current = { offset: lastScrollYRef.current, contentH: lastContentHRef.current, seq: userScrollSeqRef.current, at: Date.now() };
        }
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

  /* --------------------------------------------------------- автоскролл ---
   * Владение программной прокруткой: settle при открытии (один раз на чат),
   * seek/поиск по явному действию, кнопка «вниз» и хвост по armPendingScrollToEnd
   * (своя отправка / входящее у достигнутого низа). Всё остальное (layout,
   * клавиатура, догрузка старых страниц, refetch, картинки) ленту не двигает:
   * в inverted старые страницы — append в конец reversed-data (offset стабилен
   * сам), а unshift хвоста при поднятой позиции компенсируется в onContentSizeChange.
   * Программные прокрутки помечаются окном programmaticScrollUntilRef: onScroll
   * внутри окна не считает себя пользовательским скроллом (иначе settle/seek
   * сами ставили userScrolledRef и отменяли/дублировали себя).
   *
   * Координаты по режиму (LIST_INVERTED): native inverted — FlashList data=0 —
   * новейшее (визуальный низ, offset≈0); web — хронология (data=0 — самое
   * старое, offset растёт вниз). Все вызовы ниже принимают ХРОНОЛОГИЧЕСКИЕ
   * индексы (visibleRows) и визуальные viewPosition (0=верх экрана, 1=низ) —
   * конверсия в единственной точке здесь: toListIndex: inverted — reversed =
   * total-1-chrono, web — тождество; viewPosition в inverted зеркалится (1-f),
   * т.к. FlashList считает offset от data-старта.
   */
  function toListIndex(chronoIdx: number, total = visibleRowsRef.current.length): number {
    return LIST_INVERTED ? total - 1 - chronoIdx : chronoIdx;
  }
  function markProgrammaticScroll(animated: boolean) {
    const now = Date.now();
    programmaticScrollStartRef.current = now;
    programmaticScrollUntilRef.current = now + (animated ? 1000 : 500);
  }
  function progScrollToEnd(animated: boolean) {
    markProgrammaticScroll(animated);
    if (LIST_INVERTED) {
      // «Конец ленты» в inverted — data-старт, offset 0 (НЕ scrollToEnd: тот в
      // data-координатах уводит к самому старому). Именно scrollToOffset, а не
      // scrollToIndex(0): FlashList добавляет к индексу window-коррекцию
      // (+высота header-спейсера = резерв под композер) и новейшее встаёт
      // кромкой ПОД полем ввода.
      listRef.current?.scrollToOffset({ offset: 0, animated });
    } else {
      // Web: scrollToEnd у FlashList мог молча не сработать до измерения контента,
      // а atBottomRef инициализирован true и «подтверждал» несуществующий низ.
      // Максимальный offset (клампится скролл-вью) включает нижний спейсер
      // paddingBottom: хвост встаёт на резерв НАД композером. scrollToIndex к
      // последней строке с viewPosition 1 ставил её кромку ровно к нижней кромке
      // вьюпорта — то есть ПОД полем ввода (спейсер оставался ниже вьюпорта).
      listRef.current?.scrollToOffset({ offset: 1e7, animated });
    }
  }
  function progScrollToIndex(index: number, animated: boolean, viewPosition = 0.45) {
    markProgrammaticScroll(animated);
    // index — уже data-индекс FlashList (reversed в inverted, chrono на web);
    // viewPosition — визуальный (0 верх..1 низ), в inverted зеркалится под
    // data-координаты, на web передаётся как есть.
    listRef.current?.scrollToIndex({ index, animated, viewPosition: LIST_INVERTED ? 1 - viewPosition : viewPosition });
  }
  function progScrollToOffset(offset: number, animated: boolean) {
    markProgrammaticScroll(animated);
    listRef.current?.scrollToOffset({ offset, animated });
  }
  /** Явный запрос автоскролла к хвосту: с меткой времени и снимком пользовательской позиции.
   *  Потребляет ближайший onContentSizeChange; протухший (>2.5 с) или отменённый
   *  уходом пользователя запрос молча сбрасывается — иначе boolean стрелял на
   *  следующем случайном изменении высоты (картинка/prepend) и лента прыгала сама. */
  function armPendingScrollToEnd() {
    pendingScrollRef.current = true;
    pendingScrollAtRef.current = Date.now();
    pendingScrollSeqRef.current = userScrollSeqRef.current;
  }
  function clearPendingScroll() {
    pendingScrollRef.current = false;
    pendingScrollAtRef.current = 0;
  }
  const scrollToEnd = useCallback((animated = true) => {
    progScrollToEnd(animated);
  }, []);
  scrollToEndRef.current = () => scrollToEnd(false);
  // Быстрого конкурирующего открытия (раньше initialScrollToRead на onLayout/
  // onContentSizeChange) больше нет: позиционированием владеет только settle ниже.

  /**
   * Нижний резерв на открытии: свежий сырой замер нижней зоны (или стартовый
   * кэш/консервативный фолбэк) + зазор. Замер низа приходит из onLayout
   * композера и может опоздать к settle; без него новейшее сообщение
   * открывается ПОД полем ввода.
   */
  function openBottomReserve(): number {
    const h = bottomHRawRef.current > 0 ? bottomHRawRef.current : BOTTOM_H_FALLBACK;
    return h + OPEN_BOTTOM_GAP;
  }

  /**
   * Гарантированное приземление у низа ленты: на экране всегда самые новые
   * сообщения (inverted-список читается снизу вверх, от новых к старым).
   *  - native inverted: offset 0 и есть новейшее — возвращаемся туда; резерв
   *    под композер держит paddingTop-спейсер у data-старта (визуальный низ),
   *    поэтому «проскроллить чуть сильнее» здесь = обеспечить этот резерв;
   *  - web (хронологический): максимальный offset включает нижний спейсер и
   *    ставит хвост на резерв выше низа, плюс проверка, что хвост реально во
   *    viewable (atBottomRef стартует true и не является доказательством).
   */
  async function landAtBottom(): Promise<boolean> {
    if (LIST_INVERTED) {
      // lastScrollYRef до первого onScroll ещё 0, и «уже у низа» было бы
      // догадкой: FlashList/RLV может применить initialOffset (высота
      // header-спейсера = резерв под композер) уже после settle-эффекта и
      // увести ленту на кромку низа под поле ввода. Подтверждённый 0
      // пропускаем, неподтверждённый догоняем.
      if (scrollEventSeenRef.current && lastScrollYRef.current <= 2) return true;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        markProgrammaticScroll(false);
        listRef.current?.scrollToOffset({ offset: 0, animated: false });
        await sleepMs(80);
        if (lastScrollYRef.current <= 2) return true;
      }
      return false;
    }
    const tailIndex = Math.max(0, listDataRef.current.length - 1);
    const atTail = () => {
      const r = viewableIndicesRef.current;
      return r !== null && r.max >= tailIndex - 2;
    };
    const deadline = Date.now() + 1200;
    let attempt = 0;
    while (Date.now() < deadline) {
      if (openPositionDoneRef.current) return false;
      if (chatIdRef.current !== chatId || userScrolledRef.current) return false;
      // Первую попытку не пропускаем даже при видимом хвосте: стартовый
      // initialRenderIndex ставит последнюю строку к кромке низа без нижнего
      // спейсера, и atTail() уже true, хотя до конца контента ещё резерв.
      // После неё хвост видим И остаток до низа нулевой — приземлились.
      if (attempt > 0 && atTail() && distanceFromBottomRef.current <= 1) return true;
      markProgrammaticScroll(false);
      // Заведомо больше контента: скролл-вью клампит к максимуму, это
      // гарантированный низ ВМЕСТЕ с нижним спейсером (см. комментарий выше).
      listRef.current?.scrollToOffset({ offset: 1e7, animated: false });
      attempt += 1;
      await sleepMs(90);
    }
    return atTail();
  }

  /**
   * Единый проход начального позиционирования.
   * Правило открытия: ?msg= (явный переход к сообщению, ведёт seek) → всегда низ
   * ленты, то есть самые новые сообщения. Непрочитанные только размечаются
   * разделителем и счётчиком и НЕ двигают открытие: раньше прыжок к границе
   * unread мог показать старые сообщения вместо новых. Сохранённого якоря
   * прошлой сессии нет. Лента скрыта до finishOpen().
   */
  async function settleInitialPosition() {
    if (restoreDoneRef.current) return;
    const chatSnap = chatRef.current;
    if (!chatSnap) return;
    // Cache-first: локальная лента уже есть — позиционируемся по ней сразу.
    // Сеть ждём только на холодном входе (скелетон), максимум ~900 мс.
    if (!allMessagesRef.current.length) {
      // Сеть не ждём: лента из кэша показывается сразу, серверная страница
      // догружается в фоне (пользователь видит анимацию перехода ~200-400мс).
      // Кэш пуст — показываем скелетон и ждём коротко, чтобы не мигать им.
      for (let i = 0; i < 4 && !queryFetchedRef.current; i += 1) {
        if (userScrolledRef.current) break;
        await sleepMs(50);
      }
      if (chatIdRef.current !== chatId) return;
    }
    restoreDoneRef.current = true;
    clearPendingScroll();
    // Единственная легальная точка снятия opacity-гейта в settle.
    const finishOpen = () => {
      // Устаревший settle старого чата не должен открывать новый.
      if (chatIdRef.current !== chatId) return;
      clearPendingScroll();
      openPositionDoneRef.current = true;
      setUnreadReady(true);
      revealList();
    };
    const msgs = allMessagesRef.current;
    if (!msgs.length) {
      finishOpen();
      return;
    }
    // Разметка непрочитанных (на позицию не влияет): граница по серверному
    // lastReadSeq, затем по локальному last-read id, затем по счётчику.
    const unreadSnap = Math.max(0, Number(chatSnap.unread ?? 0));
    const lastReadSeqSnap = lastReadSnapshotDoneRef.current
      ? lastReadSnapshotRef.current
      : Math.max(0, Number(chatSnap.lastReadSeq ?? 0) || 0);
    let totalUnread = Math.max(0, Math.min(unreadSnap, msgs.length));
    let firstUnread = Math.max(0, msgs.length - totalUnread);
    if (totalUnread > 0) {
      const confirmedSeq = (m: ViewMessage) => {
        const s = Number(m.seq);
        return s > 0 && s !== Number.MAX_SAFE_INTEGER;
      };
      if (lastReadSeqSnap > 0) {
        const idx = msgs.findIndex((m) => confirmedSeq(m) && Number(m.seq) > lastReadSeqSnap);
        if (idx >= 0) firstUnread = idx;
        else if (msgs.some((m) => confirmedSeq(m) && Number(m.seq) <= lastReadSeqSnap)) {
          // Всё загруженное уже прочитано: серверный счётчик устарел.
          totalUnread = 0;
          firstUnread = msgs.length;
        }
      } else {
        const cachedReadId = getLastReadMessageId(chatId);
        const idx = cachedReadId ? msgs.findIndex((m) => m.id === cachedReadId) : -1;
        if (idx >= 0) firstUnread = Math.min(msgs.length, idx + 1);
      }
    }
    firstUnreadIndexRef.current = firstUnread;
    firstUnreadIdRef.current = totalUnread > 0 ? msgs[firstUnread]?.id ?? null : null;
    unreadSeenRef.current = new Set();
    setUnreadCount(totalUnread);
    // Разделитель «Новые» остаётся в ленте (виден при скролле вверх) и снимается
    // при первом возвращении к низу — его удаление у низа не сдвигает вьюпорт.
    setUnreadDividerId(totalUnread > 0 && firstUnread > 0 ? msgs[firstUnread]?.id ?? null : null);
    setUnreadReady(true);

    // Нижний резерв должен быть реальным уже на приземлении: стартовое
    // значение — кэш прошлого открытия (мог быть снят с открытой клавиатурой
    // или панелью и оказаться меньше композера) либо консервативный фолбэк.
    // Ждём первый замер нижней зоны максимум ~300 мс: лента ещё скрыта, зато
    // новейшее сообщение не открывается ПОД полем ввода.
    const reserveAtSettleStart = openBottomReserve();
    for (let i = 0; i < 6 && !bottomMeasuredRef.current; i += 1) {
      if (chatIdRef.current !== chatId || userScrolledRef.current) break;
      await sleepMs(50);
    }

    // Всегда низ ленты: самые новые сообщения. Непрочитанные размечены разделителем
    // и счётчиком, но не двигают открытие.
    await landAtBottom();
    // ?msg=: позицией владеет seek (msg-эффект ниже) — держим гейт до приземления.
    if (msgTargetRef.current) {
      for (let i = 0; i < 120 && !msgJumpLandedRef.current; i += 1) {
        if (chatIdRef.current !== chatId || userScrolledRef.current) break;
        await sleepMs(50);
      }
      markProgrammaticScroll(false);
      finishOpen();
      return;
    }
    if (userScrolledRef.current) {
      finishOpen();
      return;
    }
    await landAtBottom();
    // Композер мог замериться (или измениться) во время settle: резерв низа
    // другой — подтверждаем позицию ещё раз, уже после флаша нового padding.
    // Иначе хвост остаётся под полем ввода, особенно на web, где низ =
    // максимальный offset контента.
    if (openBottomReserve() !== reserveAtSettleStart) await landAtBottom();
    finishOpen();
  }
  settleRef.current = settleInitialPosition;

  /* ---------------- возврат на экран: восстановление позиции ленты ----
   * Web-стек держит нижний экран смонтированным, но скрытым (display:none):
   * при показе прокрутка может сброситься в 0 — визуально «в самый верх».
   * Позицию запомнили в onScroll до ухода; здесь возвращаем её без анимации.
   * Событие focus срабатывает на каждом возврате (и при freezeOnBlur, когда
   * поддерево не перерисовывается), поэтому восстанавливаем именно из него.
   * Начальный settle после первого открытия не повторяется (initialScrollRef/
   * restoreDoneRef), поэтому восстановление ни с чем не спорит. */
  useFocusEffect(
    useCallback(() => {
      screenFocusedRef.current = true;
      // Фолбэк на lastScrollY/atBottom: onScroll мог ни разу не сработать после
      // открытия (лента сразу у низа), а скрытый сброс эти refs не трогает.
      const mem = scrollMemoryRef.current ?? {
        chatId,
        offset: lastScrollYRef.current,
        atBottom: atBottomRef.current,
      };
      let cancelled = false;
      if (mem.chatId === chatId && openPositionDoneRef.current && !searchActiveRef.current && !seekingRef.current) {
        // Снимок цели: onScroll во время восстановления обновляет scrollMemoryRef,
        // и сравнение с «живой» памятью всегда давало бы «уже на месте».
        const targetOffset = mem.offset;
        const targetAtBottom = mem.atBottom;
        let attempts = 0;
        const restore = () => {
          if (cancelled || chatIdRef.current !== chatId) return;
          attempts += 1;
          if (targetAtBottom) {
            // Были у низа: за время отсутствия могли прийти новые — встаём к ним.
            if (attempts <= 2) progScrollToEnd(false);
          } else if (attempts === 1 || Math.abs(lastScrollYRef.current - targetOffset) > 2) {
            // Первая попытка безусловна: сброс display:none может не прислать
            // onScroll, и lastScrollY ещё хранит старое (верное) значение.
            progScrollToOffset(targetOffset, false);
          } else {
            return;
          }
          if (attempts < 8) requestAnimationFrame(restore);
        };
        requestAnimationFrame(restore);
      }
      return () => {
        cancelled = true;
        screenFocusedRef.current = false;
      };
    }, [chatId]),
  );

  // Токен «один раз на чат»: initialScrollRef сбрасывается только сменой chatId
  // (эффект сброса выше по файлу идёт раньше этого), внутри settle — restoreDoneRef
  // и сверка chatIdRef после каждого await. Refetch/инвалидации эффект перезапускают,
  // но гарды возвращают на месте: после settle позицию пользователя не трогает никто.
  useEffect(() => {
    if (!chat || initialScrollRef.current || allMessages.length === 0) return;
    initialScrollRef.current = true;
    // После завершения начального позиционирования — одна оценка префетча:
    // открытие у границы загруженного окна (первое непрочитанное у самого
    // старого загруженного) без единого пользовательского скролла сразу
    // догружает историю за границей.
    void settleRef.current().then(() => requestOlderPrefetch());
  }, [chat, allMessages.length]);

  // Страховка от вечно скрытой ленты: пустой чат или долгая раскладка.
  // Раньше слепой 2.5с-таймер показывал ленту ПОВЕРХ settle/seek (прыжок при
  // открытии). Теперь: settle сам снимает гейт в finishOpen; этот таймер —
  // только бюджет: пока settle активен (paging/seek/landing) — перевзводиться;
  // потолок 8 с — reveal на лучшей текущей позиции в любом случае.
  useEffect(() => {
    if (allMessages.length === 0 && chatQuery.isFetchedAfterMount) setListShown(true);
    const startedAt = Date.now();
    let t: ReturnType<typeof setTimeout> | undefined;
    const arm = (ms: number) => {
      t = setTimeout(() => {
        if (chatIdRef.current !== chatId) return;
        // Settle ещё работает (paging за пилюлей seeking или landing-poll) — не reveal'им поверх него.
        const settleActive = !openPositionDoneRef.current && restoreDoneRef.current;
        if ((seekingRef.current || settleActive) && Date.now() - startedAt < 8000) {
          arm(500);
          return;
        }
        openPositionDoneRef.current = true;
        setListShown(true);
      }, ms);
    };
    arm(2500);
    return () => {
      if (t) clearTimeout(t);
    };
  }, [chatId, allMessages.length === 0, chatQuery.isFetchedAfterMount]);

  // Второй корректирующий проход после серверного фетча удалён: settleInitialPosition
  // ждёт fetched-окно сам и позиционирует ленту ровно один раз.

  function onScroll(e: NativeSyntheticEvent<NativeScrollEvent>) {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    const y = contentOffset.y;
    // Скрытый стеком экран (под инфо/медиа) не должен трактовать сброс прокрутки
    // от display:none как жест пользователя или «достигли низа»: позицию
    // запоминаем до ухода и восстанавливаем эффектом ниже.
    if (!screenFocusedRef.current) return;
    // Низ ленты (новейшее): inverted — offset≈0 в data-координатах; web — остаток
    // контента под вьюпортом < 90 (тот же порог, что до инверсии).
    const distance = LIST_INVERTED
      ? Math.max(0, y)
      : Math.max(0, contentSize.height - (y + layoutMeasurement.height));
    const bottom = LIST_INVERTED ? y < 90 : contentSize.height - (y + layoutMeasurement.height) < 90;
    distanceFromBottomRef.current = distance;
    if (bottom) lastAtBottomAtRef.current = Date.now();
    // Кнопка «вниз»: показываем после ухода на 300px (гистерезис 20px, чтобы
    // не мигала на границе) независимо от непрочитанных.
    const away = awayFromBottomRef.current ? distance > 280 : distance > 300;
    if (away !== awayFromBottomRef.current) {
      awayFromBottomRef.current = away;
      setAwayFromBottom(away);
    }
    // Позицию скролла НЕ сохраняем: открытие чата всегда встаёт по
    // messenger-правилу (низ/первое-непрочитанное), якоря прошлой сессии нет.

    const prevY = lastScrollYRef.current;
    lastScrollYRef.current = y;
    scrollEventSeenRef.current = true;
    // Пользовательский это скролл или следствие программного (settle/seek/
    // автоскролл/компенсация unshift'а хвоста)? События внутри окон
    // подавляются и продлевают окно скользяще (кап 3 с от старта): без этого
    // программные прокрутки сами помечали userScrolledRef=true — лента
    // «уходила» без пользователя, а компенсации догрузки отменяли seek.
    // На web колесо мыши не даёт onScrollBeginDrag, поэтому жест здесь —
    // единственная детекция. Применение — только после settle (restoreDone):
    // кадры приземления initialScrollIndex ещё не размечены окнами и не должны
    // читаться как уход пользователя (иначе settle сам себя отменял бы).
    const nowMs = Date.now();
    let userIntent = false;
    if (nowMs < programmaticScrollUntilRef.current) {
      if (nowMs < programmaticScrollStartRef.current + 3000) programmaticScrollUntilRef.current = nowMs + 300;
    } else if (Math.abs(y - prevY) > 0.5) {
      userIntent = true;
    }
    if (userIntent && restoreDoneRef.current) {
      // Пользовательский скролл (на web колесом — тот же userIntent): пилюля
      // даты видна, пока едем, +1 с после последнего события (таймер в хелпере).
      noteScrollActivity();
      userScrollSeqRef.current += 1;
      // Позиция — единственный источник правды: у низа флаг сброшен, выше — поднят.
      userScrolledRef.current = !bottom;
      // Уход от низа отменяет отложенный автоскролл сразу; у низа запрос живёт
      // (потребитель в onContentSizeChange перепроверит seq+atBottom).
      if (!bottom) clearPendingScroll();
    }
    if (bottom !== atBottomRef.current) {
      atBottomRef.current = bottom;
      setAtBottom(bottom);
      if (bottom) {
        userScrolledRef.current = false;
        setNewCount(0);
        setUnreadCount(0);
        // Разделитель «Новые сообщения» живёт до первого достижения низа:
        // снимаем его только здесь (не по счётчику при просмотре) — иначе
        // исчезающая строка сдвигает ленту на свою высоту.
        setUnreadDividerId(null);
        // Сброс только на переходе через порог — без setState на каждый scroll-кадр.
        if (belowCountRef.current !== 0) {
          belowCountRef.current = 0;
          setBelowCount(0);
        }
      }
    }

    // Расстояние до визуального верха (старого конца) считает recomputeNearOldestByScroll
    // по режиму. Префетч — раннер ниже (порог
    // max(1600px, 2.5×viewport), single-flight и цепочка после коммита внутри
    // него), а не прямой loadOlder на каждое событие скролла.
    viewportHRef.current = layoutMeasurement.height;
    lastContentHRef.current = contentSize.height;
    recomputeNearOldestByScroll(contentSize.height);
    if (!searchActive) void requestOlderPrefetch();
    // Память позиции для возврата из инфо/медиа: обновляем только в фокусе
    // (выше ранний return), чтобы скрытый сброс не затёр последнее значение.
    const mem = scrollMemoryRef.current;
    if (mem && mem.chatId === chatId) {
      mem.offset = y;
      mem.atBottom = bottom;
    } else {
      scrollMemoryRef.current = { chatId, offset: y, atBottom: bottom };
    }
  }

  /* ------------------------------------------- прокрутка к сообщению/индексу */
  const scrollToIndexSafe = useCallback(
    (index: number) => {
      // index — хронологический (visibleRows / matchedRows в том же порядке).
      if (index < 0 || index >= visibleRows.length) return;
      progScrollToIndex(toListIndex(index), true, 0.45);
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
    const seqAtClose = userScrollSeqRef.current;
    const restoreChatId = chatId;
    setTimeout(() => {
      // Пользователь успел увести ленту за 180 мс (или сменился чат) — его позиция главнее снимка.
      if (userScrollSeqRef.current !== seqAtClose || chatIdRef.current !== restoreChatId) return;
      if (saved.atBottom) progScrollToEnd(false);
      else progScrollToOffset(Math.max(0, saved.offset), false);
      // Джамп-приземление (восстановленная позиция у границы): одна оценка префетча.
      void requestOlderPrefetch();
    }, 180);
  }

  /**
   * Догрузка окна вокруг сообщения вне загруженной ленты (пин/цитата/?msg=).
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
      // Inverted: страница = append в конец reversed-data, offset не сдвигается.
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
    const seqAtSeekStart = userScrollSeqRef.current;
    // Открытие по ?msg=: лента ещё скрыта settle'ом, прыжок должен быть мгновенным,
    // а settle ждёт msgJumpLandedRef (см. settleInitialPosition).
    const openSeek = !openPositionDoneRef.current;
    const ok = await ensureMessageLoaded(messageId).catch(() => false);
    const target = allMessagesRef.current.find((m) => m.id === messageId || m.clientId === messageId);
    const resolvedId = target?.id ?? messageId;
    if (target?.topicId && activeTopicId && target.topicId !== activeTopicId) setActiveTopicId(null);
    if (searchActiveRef.current) closeSearch(false);
    const wasScrolled = userScrolledRef.current;
    for (let i = 0; i < 40; i += 1) {
      if (chatIdRef.current !== seekChatId) {
        if (openSeek && chatIdRef.current === seekChatId) msgJumpLandedRef.current = true;
        return;
      }
      // Пользователь сам ушёл в любой момент seek'а (догрузка старых страниц
      // в inverted offset не двигает) — финальный прыжок не нужен.
      if (userScrollSeqRef.current !== seqAtSeekStart) {
        if (openSeek && chatIdRef.current === seekChatId) msgJumpLandedRef.current = true;
        return;
      }
      const idx = visibleRowsRef.current.findIndex(
        (r) =>
          r.m.id === resolvedId ||
          r.m.id === messageId ||
          Boolean(r.album?.some((a) => a.id === resolvedId || a.id === messageId)),
      );
      if (idx >= 0) {
        progScrollToIndex(toListIndex(idx), !openSeek, 0.45);
        if (openSeek && chatIdRef.current === seekChatId) msgJumpLandedRef.current = true;
        if (highlight) flashMessage(resolvedId);
        // Приземление seek'а у границы загруженного окна: оценка префетча после
        // завершения анимированного прыжка (окно animated-программного скролла
        // 1000 мс). Viewable по пути туда обычно триггерит сам; это — страховка
        // для короткого окна, где у границы не было ни скролла, ни viewable-догрузки.
        setTimeout(() => {
          if (chatIdRef.current === seekChatId) void requestOlderPrefetch();
        }, 1050);
        return;
      }
      if (userScrolledRef.current && !wasScrolled) {
        if (openSeek && chatIdRef.current === seekChatId) msgJumpLandedRef.current = true;
        return;
      }
      await sleepMs(80);
    }
    if (openSeek && chatIdRef.current === seekChatId) msgJumpLandedRef.current = true;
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

  /**
   * Переход к источнику пересылки из шапки «Переслано от…». from_id может быть
   * id чата (пересылка из канала) или пользователя (обычная пересылка) —
   * переходим только если это реально известный чат из кэша списка.
   */
  const openForwardOrigin = useCallback(
    (fromId: string) => {
      for (const [, list] of qc.getQueriesData<api.Chat[]>({ queryKey: [CHATS_KEY] })) {
        const found = (Array.isArray(list) ? list : []).find((c) => c.id === fromId);
        if (!found) continue;
        if (found.id !== chatId) router.push(chatHref(found, myUsername) as never);
        return;
      }
    },
    [qc, chatId, myUsername],
  );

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
      // matchedRows[0] — хронологически первое совпадение: в inverted это reversed-индекс конца.
      progScrollToIndex(toListIndex(0), true, 0.45);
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
          editMessage?: (
            chatId: string,
            messageId: string,
            payload: {
              text: string;
              file?: ViewMessage['file'];
              files?: ViewMessage['files'];
              caption?: string;
              forward?: ViewMessage['forward'];
            },
            myUsername: string,
          ) => Promise<unknown>;
        };
        if (typeof mod.editMessage !== 'function') throw new Error('Редактирование пока недоступно');
        // Правка заменяет объект-конверт целиком: переносим вложения, подпись и шапку
        // пересылки исходного сообщения, иначе фото/forward исчезли бы из поста.
        await mod.editMessage(chatId, editing.id, {
          text: body,
          ...(editing.file ? { file: editing.file } : {}),
          ...(editing.files ? { files: editing.files } : {}),
          ...(editing.caption ? { caption: editing.caption } : {}),
          ...(editing.forward ? { forward: editing.forward } : {}),
        }, myUsername);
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
    const postAsChannel = isChannel;
    hardClearInput();
    setReplyTo(null);
    atBottomRef.current = true;
    setAtBottom(true);
    setNewCount(0);
    armPendingScrollToEnd();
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
            onError: (err) => {
              // Очередь оставила failed-пузырь с ручным повтором: текст в композер
              // не возвращаем (он висел бы дважды) — только причина и отсчёт slowmode.
              pushToast({ kind: 'error', message: sendErrorText(err) });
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

  /**
   * Start CTA незапущенного бота: шлём `/start` (+ payload из pendingStart
   * диплинка /bot/<username>?start=…, если он был; kv чистим только при успехе
   * отправки постановки — при ошибке возвращаем pending обратно). Обычный путь
   * sendMutation: после постановки optimistic mine появляется в ленте, CTA
   * гаснет (hasMineInLoaded) и вместо него встаёт композер.
   */
  function sendBotStart() {
    if (!directBotPeer || sending) return;
    if (mutedNow || slowWaitSec > 0) {
      pushToast({ kind: 'error', message: mutedNow ? 'Вы заглушены: писать временно нельзя.' : `Пауза между сообщениями: подождите ${slowWaitSec} с` });
      return;
    }
    const payload = pendingStart?.payload.trim() ?? '';
    const body = payload ? `/start ${payload}` : '/start';
    const botId = directBotPeer.userId;
    const pending = pendingStart;
    if (pending) {
      setPendingStart(null);
      void clearPendingBotStart(botId);
    }
    stopTypingSignal();
    hardClearInput();
    setReplyTo(null);
    atBottomRef.current = true;
    setAtBottom(true);
    setNewCount(0);
    armPendingScrollToEnd();
    try {
      sounds.send();
      haptics.send();
    } catch {
      /* звук не критичен */
    }
    setError('');
    sendMutation.mutate(
      { body, clientId: makeClientId(), myUsername, replyId: undefined, asChannel: false, scheme: isE2e ? 'e2e' : 'server' },
      {
        onError: (err) => {
          pushToast({ kind: 'error', message: sendErrorText(err) });
          setText(body);
          setTimeout(() => setText(body), 320);
          if (pending) {
            setPendingStart(pending);
            void setPendingBotStart(botId, pending.payload);
          }
          haptics.error();
          sounds.error();
        },
      },
    );
  }

  /**
   * Тап по reply-кнопке бота: текст кнопки уходит обычным сообщением пользователя
   * (тот же sendMutation, что у набранного текста: шифрование/mesh-путь внутри).
   * Черновик композера и цитата не трогаем; клавиатуру не прячем (ею рулит бот).
   */
  function sendQuickBotText(value: string) {
    const body = value.trim();
    if (!body || sending || !canCompose) return;
    if (mutedNow || slowWaitSec > 0) {
      pushToast({ kind: 'error', message: mutedNow ? 'Вы заглушены: писать временно нельзя.' : `Пауза между сообщениями: подождите ${slowWaitSec} с` });
      return;
    }
    stopTypingSignal();
    atBottomRef.current = true;
    setAtBottom(true);
    setNewCount(0);
    armPendingScrollToEnd();
    try {
      sounds.send();
      haptics.send();
    } catch {
      /* звук не критичен */
    }
    setError('');
    sendMutation.mutate(
      { body, clientId: makeClientId(), myUsername, replyId: undefined, asChannel: false, scheme: isE2e ? 'e2e' : 'server' },
      {
        onError: (err) => {
          pushToast({ kind: 'error', message: sendErrorText(err) });
          haptics.error();
          sounds.error();
        },
      },
    );
  }

  /* --- ошибки отправки: slowmode (429) и заглушение (403) --- */
  function sendErrorText(e: unknown): string {
    const code = (e as { code?: string }).code;
    const details = ((e as { details?: unknown }).details ?? {}) as {
      retryAfterSec?: unknown;
      until?: unknown;
      details?: { retryAfterSec?: unknown; until?: unknown };
    };
    const nested = details.details ?? {};
    const retryRaw = typeof details.retryAfterSec === 'number' ? details.retryAfterSec : nested.retryAfterSec;
    const untilRaw = typeof details.until === 'string' ? details.until : nested.until;
    if (code === 'slowmode') {
      if (typeof retryRaw === 'number' && retryRaw > 0) setSlowWaitSec(retryRaw);
      return typeof retryRaw === 'number' && retryRaw > 0
        ? `Пауза между сообщениями: подождите ${retryRaw} с`
        : 'Пауза между сообщениями в этой группе.';
    }
    if (code === 'member_muted') {
      return typeof untilRaw === 'string' && !Number.isNaN(Date.parse(untilRaw))
        ? `Вы заглушены до ${new Date(untilRaw).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`
        : 'Вы заглушены: писать временно нельзя.';
    }
    return humanError(e);
  }

  /* --- отложенная отправка: только онлайн, без локальной очереди --- */
  function scheduledErrorText(e: unknown): string {
    const code = (e as { code?: string }).code;
    if (code === 'slowmode' || code === 'member_muted') return sendErrorText(e);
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
    armPendingScrollToEnd();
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
    armPendingScrollToEnd();
    sendMutation.mutate({ body, clientId, myUsername, replyId, asChannel: postAsChannel, scheme: isE2e ? 'e2e' : 'server' });
  }

  const fieldEmpty = !text.trim() && !editing && pendingFiles.length === 0 && !fwdDraft;
  panelRef.current = {
    // Эмодзи: в пустом поле уходит сразу, иначе встаёт в текст одним символом.
    emoji: (e) => (fieldEmpty ? sendPlain(e) : setText((t) => t + e)),
    // Стикер: в пустом поле уходит сразу отдельным сообщением (без фона), иначе в текст
    // вставляется инлайн-токен: в поле виден эмодзи, в отправленном пузыре — мини-стикер
    // (формат и парсер — data/inlineStickers). Старые клиенты увидят эмодзи.
    sticker: (st) => (fieldEmpty ? sendPlain(makeStickerText(st)) : setText((t) => t + makeInlineStickerToken(st))),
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
        armPendingScrollToEnd();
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
        const msg = sendErrorText(e);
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
    armPendingScrollToEnd();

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
    if (!pollsAllowed) {
      pushToast({ kind: 'error', message: 'Опросы доступны только в группах и каналах' });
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
    armPendingScrollToEnd();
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
    if (secret) return; // секретный чат: копирование запрещено на всех путях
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
    // Опрос пересылается ссылкой на оригинал (Hub-эндпоинт), остальные типы — контентом.
    if (m.kind !== 'text' && m.kind !== 'media' && m.kind !== 'poll') {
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
      // Опрос не копируется контентом: Hub создаёт копию-ссылку на оригинал,
      // поэтому отправляем сразу в выбранный чат, без черновика ForwardBar.
      if (m.kind === 'poll') {
        if (target.kind === 'user') {
          return void pushToast({ kind: 'error', message: 'Опросы можно пересылать только в группы и каналы' });
        }
        const pollTarget = target.chat;
        if (pollTarget.type !== 'group' && pollTarget.type !== 'channel') {
          return void pushToast({ kind: 'error', message: 'Опросы можно пересылать только в группы и каналы' });
        }
        if (pollTarget.encryption === 'e2e') {
          return void pushToast({ kind: 'error', message: 'Опросы недоступны в секретных чатах' });
        }
        try {
          await api.api.forwardPoll(chatId, m.id, pollTarget.id, makeClientId());
        } catch (e: unknown) {
          return void pushToast({ kind: 'error', message: pollErrorText(e) });
        }
        setForwardSource(null);
        pushToast({ kind: 'success', message: 'Опрос переслан' });
        if (pollTarget.id !== chatId) router.push(chatHref(pollTarget, myUsername) as never);
        else await chatQuery.refetch().catch(() => undefined);
        return;
      }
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
    armPendingScrollToEnd();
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
    setText(m.text ?? m.caption ?? '');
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
    // Свежие реакции из ленты: пока меню открыто, их могли изменить оптимистично.
    const current = messageByIdRef.current.get(m.id)?.reactions ?? m.reactions ?? [];
    const token = (reactionRollbackRef.current.get(m.id)?.token ?? 0) + 1;
    const before = reactionRollbackRef.current.get(m.id)?.before ?? current;
    reactionRollbackRef.current.set(m.id, { before, token });
    // Предиктивная анимация: состояние ставится сразу, до ответа сервера.
    // ReactionRow пружинит новую/изменённую плашку на UI-потоке.
    applyReactionsLocally(m.id, toggleReactionView(current, emoji));
    try {
      const server = await api.api.setReaction(chatId, m.id, emoji);
      if (reactionRollbackRef.current.get(m.id)?.token !== token) return; // более новый тап владеет состоянием
      reactionRollbackRef.current.delete(m.id);
      // Сервер вернул полный список реакций сообщения - он и есть истина.
      if (Array.isArray(server)) applyReactionsLocally(m.id, server);
    } catch (e: unknown) {
      const entry = reactionRollbackRef.current.get(m.id);
      if (entry?.token === token) {
        reactionRollbackRef.current.delete(m.id);
        // Плавный откат: ReactionRow гаснет, а не исчезает рывком.
        applyReactionsLocally(m.id, entry.before);
        // Если до этого успел пройти другой тап, сервер разошёлся с локальным - сверяемся.
        void chatQuery.refetch();
      }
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
    // Персистентная очередь: намерение живо (failed) — сбрасываем backoff и шлём.
    // Пузырь уже в ленте, повтор идёт в фоне.
    if (retryQueuedSend(clientId)) {
      void flushSendQueue();
      pushToast({ kind: 'info', message: 'Повторяем отправку' });
      return;
    }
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

  function removeLocalMessage(m: ViewMessage): Promise<void> {
    const key = m.clientId ?? m.id;
    removeOptimistic(key);
    removeOptimistic(m.id);
    qc.setQueryData<any[]>(['messages', chatId], (prev) =>
      Array.isArray(prev) ? prev.filter((row) => row?.id !== m.id && row?.clientId !== m.clientId) : prev,
    );
    return (async () => {
      const cached = await loadCachedMessages(chatId).catch(() => null);
      if (Array.isArray(cached)) {
        await saveMessages(chatId, cached.filter((row: any) => row?.id !== m.id && row?.clientId !== m.clientId));
      }
    })();
  }

  async function cancelPendingSend(m: ViewMessage) {
    // Сначала намерение очереди: иначе фон дослал бы «отменённое» после рестарта.
    removeQueuedSend(m.clientId ?? m.id);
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
    await removeLocalMessage(m);
    pushToast({ kind: 'info', message: 'Отправка отменена' });
  }

  /** Можно ли удалить сообщение у всех: своё, либо есть право «Удаление сообщений» (владелец/админ/модератор по матрице). */
  function canDeleteForAll(m: ViewMessage): boolean {
    if (m.mine) return true;
    if (!chat) return false;
    // myRole уже с фолбэком на список участников (см. выше): не теряем права,
    // если сервер не прислал myRole в самом объекте чата.
    if (chat.ownerUsername === myUsername || myRole === 'owner') return true;
    return hasRight({ ...chat, myRole } as never, myUsername, 'deleteMessages');
  }

  /** Можно ли править сообщение: своё, либо пост канала при правах владельца/админа. */
  function canEditMessage(m: ViewMessage): boolean {
    if (!m.id || m.failed || m.pending) return false;
    if (m.kind !== 'text' && m.kind !== 'media') return false;
    if (m.mine) return true;
    if (!isChannel || !chat || !canCompose) return false;
    if (chat.ownerUsername === myUsername || myRole === 'owner') return true;
    return hasRight({ ...chat, myRole } as never, myUsername, 'deleteMessages');
  }

  /** «Удалить у меня»: сообщение пропадает только у этого аккаунта — на всех его устройствах. */
  async function deleteForMe(m: ViewMessage) {
    try {
      await deleteMsg.mutateAsync({ messageId: m.id, scope: 'me' });
    } catch (e: unknown) {
      // Мутация сама восстановила локальный снимок (onError в useDeleteMessage).
      pushToast({ kind: 'error', message: humanError(e) });
      return;
    }
    // Успех: снимаем намерение из очереди (иначе mergeQueuedSends вернёт пузырь)
    // и чистим диск/возможные дубли по clientId/id.
    removeQueuedSend(m.clientId ?? m.id);
    await removeLocalMessage(m);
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
    // Снимаем намерение из очереди: иначе mergeQueuedSends вернёт пузырь при рефетче.
    removeQueuedSend(m.clientId ?? m.id);
    void (async () => {
      // Оптимистичный слой и дисковый кэш живут отдельно от кэша запроса: без их очистки
      // mergeFeed/loadChatMessages добавят пузырь обратно после инвалидации.
      await removeLocalMessage(m);
      try {
        await deleteMsg.mutateAsync({ messageId: m.id, scope: 'all' });
        await chatQuery.refetch();
      } catch (e: unknown) {
        pushToast({ kind: 'error', message: humanError(e) });
      }
    })();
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
        onPress: () => deleteForAll(m),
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
  // Предрасчёт цитат (audit §2): карта id/clientId→сообщение строится один раз
  // за смену allMessages (O(n)), превью на каждое сообщение с replyTo — тоже один
  // раз. Раньше quotedFor делал find по ленте и аллоцировал объект на КАЖДЫЙ
  // пузырь на каждый рендер. Превью с теми же id/username/text переиспользует
  // прошлый объект — проп quoted у пузыря остаётся стабильным референсом.
  const messageById = useMemo(() => {
    const map = new Map<string, ViewMessage>();
    for (const m of allMessages) {
      if (!map.has(m.id)) map.set(m.id, m);
      if (m.clientId && !map.has(m.clientId)) map.set(m.clientId, m);
    }
    return map;
  }, [allMessages]);
  messageByIdRef.current = messageById;
  const quotePreviewByMessageId = useMemo(() => {
    const prev = quotePreviewMapRef.current;
    const next = new Map<string, QuotedMessage | null>();
    for (const m of allMessages) {
      const replyId = (m as ViewMessageExt).replyTo;
      if (!replyId) {
        next.set(m.id, null);
        continue;
      }
      const target = messageById.get(replyId);
      const fetched = target ? undefined : quotePreviews[replyId];
      const preview: QuotedMessage = target
        ? { id: target.id, username: target.senderUsername, text: target.text || target.file?.name || 'Вложение' }
        : fetched
          ? { id: replyId, username: fetched.username, text: fetched.text }
          : { id: replyId, username: 'Сообщение', text: 'Не загружено' };
      const old = prev.get(m.id);
      next.set(m.id, old && old.id === preview.id && old.username === preview.username && old.text === preview.text ? old : preview);
    }
    quotePreviewMapRef.current = next;
    return next;
  }, [allMessages, messageById, quotePreviews]);
  const quotedFor = useCallback(
    (m: ViewMessage): QuotedMessage | null => {
      if (quotePreviewByMessageId.has(m.id)) return quotePreviewByMessageId.get(m.id) ?? null;
      // Сообщение вне текущей ленты (напр. устаревший sheetMessage): тот же
      // расчёт, но через карту O(1) вместо find по ленте.
      const replyId = (m as ViewMessageExt).replyTo;
      if (!replyId) return null;
      const target = messageById.get(replyId);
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
    [quotePreviewByMessageId, messageById, quotePreviews],
  );
  quotedForRef.current = quotedFor;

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
      if (messageById.has(replyId)) continue;
      resolveQuotePreview(replyId);
    }
    if (pinned && !quotePreviews[pinned.id] && !messageById.has(pinned.id)) {
      resolveQuotePreview(pinned.id);
    }
    // resolveQuotePreview читает refs — намеренно не в deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allMessages, messageById, pinned?.id, chat, quotePreviews]);

  /** Поиск ещё догружает старые страницы — «ничего не найдено» показывать рано. */
  const searchingOlder = searchActive && !searchDone && (loadingOlder || hasMore);

  const pinnedMessage = pinned ? allMessages.find((m) => m.id === pinned.id) ?? null : null;
  const pinnedPreview = pinned ? quotePreviews[pinned.id] : undefined;
  const pinnedText = pinnedMessage
    ? pinnedMessage.text || pinnedMessage.poll?.question || pinnedMessage.file?.name || 'Вложение'
    : pinnedPreview
      ? pinnedPreview.text
      : pinned
        ? 'Закреплённое сообщение'
        : '';
  const pinnedUsername = pinnedMessage?.senderUsername ?? pinnedPreview?.username ?? pinned?.senderUsername;
  /** Иконка типа вложения для сниппета закреплённого сообщения (как в Telegram). */
  const pinnedMediaIcon = ((): keyof typeof Ionicons.glyphMap | undefined => {
    if (!pinnedMessage) return undefined;
    if (pinnedMessage.kind === 'poll') return 'stats-chart-outline';
    if (pinnedMessage.kind === 'koin_check') return 'cash-outline';
    const f = pinnedMessage.file ?? pinnedMessage.files?.[0];
    const mime = (f?.mime ?? '').toLowerCase();
    if (mime.startsWith('image/')) return 'image-outline';
    if (mime.startsWith('video/')) return 'videocam-outline';
    if (mime.startsWith('audio/')) return 'mic-outline';
    if (f) return 'document-outline';
    return undefined;
  })();

  const canCreateSecret = Boolean(chat && chat.type === 'direct' && (chat as ChatExt).encryption === 'server');

  /* ---------------------- онлайн-статусы участников для обводок аватаров */
  const prevMemberPresenceRef = useRef<Map<string, { moduleOnline?: boolean; avatar?: { objectId: string; key: string; mime: string } | null }>>(new Map());
  const memberPresence = useMemo(() => {
    // Переиспользуем прошлую запись: новый chat-объект из polling'а не должен
    // ломать стабильность avatar-пропа пузырей (objectId/key/mime равны → ref прежний).
    const prev = prevMemberPresenceRef.current;
    const map = new Map<string, { moduleOnline?: boolean; avatar?: { objectId: string; key: string; mime: string } | null }>();
    for (const member of chat?.members ?? []) {
      const avatar = member.avatar as { objectId: string; key: string; mime: string } | null | undefined;
      const old = prev.get(member.username);
      const avatarSame =
        old?.avatar === avatar ||
        (!old?.avatar && !avatar) ||
        (Boolean(old?.avatar) &&
          Boolean(avatar) &&
          old!.avatar!.objectId === avatar!.objectId &&
          old!.avatar!.key === avatar!.key &&
          old!.avatar!.mime === avatar!.mime);
      map.set(
        member.username,
        old && old.moduleOnline === member.moduleOnline && avatarSame
          ? old
          : { moduleOnline: member.moduleOnline, avatar },
      );
    }
    prevMemberPresenceRef.current = map;
    return map;
  }, [chat]);
  const peerPresence = chat?.type === 'direct' && peer ? memberPresence.get(peer.username) : undefined;
  // Аватар отправителя для шапки медиа-просмотрщика (стабилен между рендерами чата).
  const viewerAvatarFor = useCallback(
    (username: string) => memberPresence.get(username)?.avatar ?? null,
    [memberPresence],
  );
  // Строка присутствия под именем: «В сети» / «Был(а) …». Пока профиль не загружен
  // и обводок нет, ничего не выдумываем. module online считается онлайном сразу.
  const peerProfile = peerProfileQuery.data;
  const peerPresenceKnown =
    Boolean(peerProfile) || Boolean(peerPresence?.moduleOnline);
  const peerPresenceInfo =
    chat?.type === 'direct' && peer && !isBotDirect && peerPresenceKnown
      ? {
          online: Boolean(peerProfile?.online) || Boolean(peerPresence?.moduleOnline),
          lastSeenAt: peerProfile?.lastSeenAt ?? null,
        }
      : null;

  // Стабильные renderItem/keyExtractor: FlatList не пересоздаёт все ячейки
  // на каждый рендер экрана. Свежие значения читаются через ref.
  // flashIds/searchQuery/highlightedId/viewCounts НАМЕРЕННО остаются в extraData:
  // FlashList иначе не перевызовет renderItem видимых ячеек, и вспышка/подсветка
  // поиска/счётчик просмотров не обновятся. Дёшево это делает memo пузыря со
  // стабильными пропами: смена extraData перерисовывает только те строки, у кого
  // реально изменился проп (flash=true только у новой, viewsCount — только у поста).
  const listExtraData = useMemo(
    () => ({ flashIds, viewCounts, searchActive, searchQuery, highlightedId, secret, canPostAsChannel, isChannel, chatTitle: chat?.title ?? '', myRole, rolesByUsername, memberPresence, theme }),
    [flashIds, viewCounts, searchActive, searchQuery, highlightedId, secret, canPostAsChannel, isChannel, chat?.title, myRole, rolesByUsername, memberPresence, theme],
  );
  const renderRowRef = useRef<(info: { item: Row; index: number }) => React.ReactElement | null>(() => null);
  // Свежие реализации действий строк — обновляются каждый рендер; стабильные
  // per-message хендлеры (ниже) делегируют сюда, поэтому сами не пересоздаются.
  rowActionsRef.current = {
    copy: (t) => void copyMessageText(t),
    reply: (m) => startReply(m),
    remove: (m) => confirmDelete(m),
    openMenu: (m, frame) => {
      if (m.scheduledId) {
        setScheduledCancelTarget(m);
        return;
      }
      if (Platform.OS === 'web') (globalThis as { getSelection?: () => Selection | null }).getSelection?.()?.removeAllRanges();
      setMenuAnchor(frame);
      // Оба меню открываются ОДНОВРЕМЕННО: реакции над сообщением, действия под ним (как в Telegram).
      setReactionTarget(m);
      setSheetMessage(m);
    },
    react: (m, emoji) => void reactTo(m, emoji),
    retryUpload: (id) => retryUpload(id),
    cancelUpload: (id) => cancelUpload(id),
    retryMessage: (m) => void retryMessage(m),
    cancelPending: (m) => void cancelPendingSend(m),
    quotePress: (m) => {
      const q = quotedForRef.current(m);
      if (q) scrollToMessage(q.id);
    },
  };
  /**
   * Стабильные хендлеры на ключ сообщения (clientId ?? id): объект создаётся один
   * раз и живёт в Map до удаления сообщения из ленты (чистка — в эффекте индекса).
   * Тело сообщения на момент нажатия берётся из messageByIdRef (свежая копия),
   * а не из замыкания строки рендера.
   */
  const getRowHandlers = (key: string): RowHandlers => {
    const existing = rowHandlersRef.current.get(key);
    if (existing) return existing;
    if (rowHandlersRef.current.size > 2000) rowHandlersRef.current.clear();
    const latestMsg = () => messageByIdRef.current.get(key);
    const handlers: RowHandlers = {
      onCopy: (t) => rowActionsRef.current?.copy(t),
      onReply: () => {
        const m = latestMsg();
        if (m) rowActionsRef.current?.reply(m);
      },
      onDelete: () => {
        const m = latestMsg();
        if (m) rowActionsRef.current?.remove(m);
      },
      onOpenMenu: (frame) => {
        const m = latestMsg();
        if (m) rowActionsRef.current?.openMenu(m, frame);
      },
      onSystemOpenMenu: () => {
        const m = latestMsg();
        if (m) setSheetMessage(m);
      },
      onQuotePress: () => {
        const m = latestMsg();
        if (m) rowActionsRef.current?.quotePress(m);
      },
      onReactionPress: (emoji) => {
        const m = latestMsg();
        if (m) setReactorsTarget({ messageId: m.id, emoji });
      },
      onEditedPress: () => {
        const m = latestMsg();
        if (m) setHistoryMessage({ id: m.id, text: m.text, kind: m.kind });
      },
      onDoubleTap: () => {
        const m = latestMsg();
        if (m) rowActionsRef.current?.react(m, '❤️');
      },
      onAvatarPress: () => {
        const m = latestMsg();
        if (m) void captureOrigin(avatarRef as never).then(() => router.push(`/user/${m.senderUsername}` as never));
      },
      onOpenComments: () => {
        const m = latestMsg();
        // Обсуждение живёт отдельной страницей: пост закреплён сверху,
        // на ПК она открывается в основной колонке рядом со списком чатов.
        if (m) router.push(`/chat/${chatId}/comments?post=${m.id}` as never);
      },
      onRetryUpload: () => {
        const m = latestMsg();
        if (!m) return;
        if (uploadsRef.current.has(m.id)) rowActionsRef.current?.retryUpload(m.id);
        else void rowActionsRef.current?.retryMessage(m);
      },
      onCancelUpload: () => {
        const m = latestMsg();
        if (!m) return;
        if (uploadsRef.current.has(m.id)) rowActionsRef.current?.cancelUpload(m.id);
        else void rowActionsRef.current?.cancelPending(m);
      },
      onScheduledPress: () => {
        const m = latestMsg();
        if (m) setScheduledCancelTarget(m);
      },
    };
    rowHandlersRef.current.set(key, handlers);
    return handlers;
  };
  const handleSystemUsernamePress = useCallback((username: string) => {
    void captureOrigin(avatarRef as never).then(() => router.push(`/user/${username}` as never));
  }, [router]);
  // Бейдж отложенного пузыря: тап открывает лист отмены (long-press пузыря — тоже).
  const renderScheduledBadge = (m: ViewMessage) => {
    if (!m.scheduledId || !m.scheduledAt) return null;
    return (
      <Pressable
        onPress={getRowHandlers(m.clientId ?? m.id).onScheduledPress}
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
    const h = getRowHandlers(row.m.clientId ?? row.m.id);
    // Пост канала: симметричный инсет от края панели (в PWA iOS учитываем
    // safe-area), чтобы левый край не лип к экрану и совпадал с contentWidth.chat.
    const channelPad = isChannel
      ? {
          paddingHorizontal:
            (wide ? 8 : 12) + (wide ? 0 : Math.max(shell.insets.left || 0, shell.insets.right || 0)),
        }
      : undefined;
    return (
                <View style={channelPad}>
                  {row.m.kind === 'system' ? (
                    <SystemMessage
                      item={row.m}
                      onOpenMenu={h.onSystemOpenMenu}
                      onUsernamePress={handleSystemUsernamePress}
                    />
                  ) : row.albumFiles ? (
                    <>
                    <MediaAlbum
                      messages={row.albumFiles}
                      onOpenMenu={h.onOpenMenu}
                      animateEnter={row.animateEnter}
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
                      onReactionPress={h.onReactionPress}
                      avatar={memberPresence.get(row.m.senderUsername)?.avatar}
                      moduleOnline={memberPresence.get(row.m.senderUsername)?.moduleOnline}
                      onOpenComments={isChannel ? h.onOpenComments : undefined}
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
                      animateEnter={row.animateEnter}
                      group={row.group}
                      plate={chat?.type === 'direct' || isChannel}
                      post={isChannel}
                      onCopy={h.onCopy}
                      onReply={h.onReply}
                      onDelete={h.onDelete}
                      onOpenMenu={h.onOpenMenu}
                      quoted={quotedFor(row.m)}
                      onQuotePress={h.onQuotePress}
                      highlight={searchActive ? searchQuery : ''}
                      highlightActive={searchActive && highlightedId !== null && row.m.id === highlightedId}
                      flash={Boolean(flashIds[row.m.id])}
                      onReactionPress={h.onReactionPress}
                      onEditedPress={h.onEditedPress}
                      onDoubleTap={h.onDoubleTap}
                      onForwardOriginPress={openForwardOrigin}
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
                          : h.onAvatarPress
                      }
                      onOpenComments={isChannel ? h.onOpenComments : undefined}
                      commentsCount={isChannel ? (row.m as ViewMessageExt).commentsCount ?? 0 : undefined}
                      uploadProgress={row.m.uploadProgress}
                      uploadStage={row.m.uploadStage ?? null}
                      localPreview={row.m.localPreview}
                      failed={row.m.failed}
                      onRetryUpload={uploadsRef.current.has(row.m.id) || (row.m.failed && row.m.mine) ? h.onRetryUpload : undefined}
                      onCancelUpload={uploadsRef.current.has(row.m.id) || (row.m.failed && row.m.mine) ? h.onCancelUpload : undefined}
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
  // Резерв верха для paddingTop списка (модель — у TOP_*_SLOT_H выше):
  // inset оболочки + замеренный шапочный чанк + слоты баннеров по их
  // наличию в данных. Считается синхронно в рендере — без эффектов и
  // без покадровых setState при появлении баннеров.
  const topReserve =
    (shell.wide ? 0 : shell.insets.top) +
    topH +
    (pinned ? TOP_PINNED_SLOT_H : 0) +
    (activeCall && !topicsEnabled ? TOP_CALL_SLOT_H : 0) +
    (seeking ? TOP_SEEK_SLOT_H : 0) +
    (error ? TOP_NOTICE_SLOT_H : 0) +
    (status ? TOP_NOTICE_SLOT_H : 0) +
    (audioVisible ? Math.max(audioSlotH, AUDIO_CAPSULE_COLLAPSED_H) : 0);
  // Абсолютные верхи плавающих оверлеев внутри внешнего (без паддингов)
  // верхнего контейнера: поисковая пилюля — сразу под шапочным чанком
  // (поверх пина, слот в резерве не занимает); пилюля даты — под баннерами
  // в той же последовательности, что поток слоёв ниже шапки (call, pinned,
  // audio, seeking), оценки высот — те же TOP_*_SLOT_H, что в резерве.
  const topInsetOffset = shell.wide ? 0 : shell.insets.top;
  const searchCapsuleTop = topInsetOffset + topH + 6;
  const datePillTop =
    topInsetOffset +
    topH +
    (activeCall && !topicsEnabled ? TOP_CALL_SLOT_H : 0) +
    (pinned ? TOP_PINNED_SLOT_H : 0) +
    (audioVisible ? Math.max(audioSlotH, AUDIO_CAPSULE_COLLAPSED_H) : 0) +
    (seeking ? TOP_SEEK_SLOT_H : 0) +
    6;
  // overrideItemLayout (FlashList 1.7): размеры из известных данных строки.
  // paneW — ширина колонки диалога для процентных ширин пузырей; media/album
  // внутри оценки считают от windowW, как их собственные компоненты.
  const paneW = Math.max(240, windowW - shell.rightPaneWidth - contentLeft);
  const overrideChatRowLayout = useCallback(
    (layout: { size?: number }, row: Row) => {
      const size = estimateChatRowHeight(row, windowW, paneW, isChannel);
      if (size > 0) layout.size = size;
    },
    [windowW, paneW, isChannel],
  );
  // Спиннер догрузки истории — у визуального верха: inverted это ListFooter
  // (data-конец), web — ListHeader. Высота зафиксирована всегда (индикатор
  // внутри по флагу): появление/исчезновение шапки на web сдвигало бы строки
  // prepend-списка и ломало компенсацию offset+Δh прыжком на высоту спиннера.
  const olderSpinner = (
    <View style={[styles.olderSpinner, { height: 44 }]} accessibilityLabel="Загружаем историю">
      {loadingOlder ? <LottieLoader size={44} /> : null}
    </View>
  );
  // Живые реакции для меню: reactionTarget - снимок на момент открытия, а
  // подсветка выбранного эмодзи должна видеть самую свежую (в т.ч. оптимистичную).
  const holdMessage = reactionTarget ?? sheetMessage;
  const holdReactions =
    (holdMessage ? messageById.get(holdMessage.id)?.reactions : undefined) ?? holdMessage?.reactions ?? [];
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
        {/* ПК: обои уходят и под панель списка чатов — приглушаем их ровно на её
            площади (размытие + затемнение), не трогая сам диалог. */}
        {shell.wide && chat?.background ? (
          <View
            pointerEvents="none"
            style={{
              position: 'absolute',
              top: 0,
              bottom: 0,
              left: (shell.insets.left || 0) + SIDEBAR_WIDTH,
              width: LIST_PANE_WIDTH,
              zIndex: 5,
            }}
          >
            <PaneBackdrop />
          </View>
        ) : null}
        {/* Шапка и всё, что под ней, — прозрачный оверлей: история уходит под него. */}
        <View
          pointerEvents="box-none"
          style={{ position: 'absolute', top: 0, left: contentLeft, right: 0, zIndex: 20 }}
        >
        <View style={{ paddingTop: shell.wide ? 0 : shell.insets.top }} pointerEvents="box-none">
        {/* Замеряется только шапочный чанк (ChatHeader+TopicsBar) — см. модель резерва у TOP_*_SLOT_H. Баннеры ниже остаются в потоке этого абсолютного контейнера. */}
        <View pointerEvents="box-none" onLayout={(e) => commitTopH(e.nativeEvent.layout.height)}>
        <ChatHeader
          title={title || 'Диалог'}
          chatId={chatId}
          channel={channel}
          statusPhase={statusPhase}
          typingMembers={chat?.members}
          myUsername={myUsername}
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
          isBot={isBotDirect}
          botMiniAppId={botMiniAppId}
          onBotAppPress={openBotMiniApp}
          moduleOnline={isBotDirect ? undefined : peerPresence?.moduleOnline}
          presence={peerPresenceInfo}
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
        {secret ? <SecretBanner /> : null}
        </View>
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
            mediaIcon={pinnedMediaIcon}
            onPress={() => {
              // Пин вне загруженного окна: seek догрузит страницы к нему сам.
              if (pinned) scrollToMessage(pinned.id);
            }}
            onUnpin={canPinMessages ? () => void pinMessage(null) : undefined}
          />
        ) : null}

        <AudioCapsule onHeightChange={setAudioSlotH} />

        {seeking ? (
          <View style={[styles.seekPill, { backgroundColor: theme.surfaceElevated, borderColor: theme.accent }]} accessibilityLabel="Переход к сообщению">
            <LottieLoader size={20} />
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
        {/* Плавающие оверлеи верха (не в потоке, резерв ленты не занимают):
            поисковая пилюля — под шапкой поверх пина; пилюля даты — под
            баннерами. Обе остаются смонтированными ради выходных анимаций. */}
        <View
          pointerEvents={searchOpen ? 'box-none' : 'none'}
          style={{ position: 'absolute', top: searchCapsuleTop, left: 0, right: 0, zIndex: 30 }}
        >
          <ChatSearchBar
            open={searchOpen}
            value={searchQuery}
            onChange={setSearchQuery}
            count={matchedRows.length}
            currentIndex={currentMatchIndex}
            searchingOlder={searchingOlder}
            onPrev={() => goMatch(-1)}
            onNext={() => goMatch(1)}
            onClose={() => closeSearch(true)}
          />
        </View>
        <View
          pointerEvents="none"
          style={{ position: 'absolute', top: datePillTop, left: 0, right: 0, alignItems: 'center', zIndex: 29 }}
        >
          <ScrollDatePill label={scrollDateLabel} visible={scrollDateVisible && !searchOpen} />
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
            // Пока позиция не подтверждена, лента невидима И не принимает касания:
            // случайный жест по скрытому списку отменял бы settle и открывал «где попало».
            <MotiView
              animate={{ opacity: listShown ? 1 : 0, translateY: listShown ? 0 : 6 }}
              transition={reduced ? { type: 'timing', duration: 0 } : { type: 'timing', duration: 120 }}
              pointerEvents={listShown ? 'auto' : 'none'}
              style={{ flex: 1 }}
            >
            <FlashList
              // key по чату: при смене чата тем же маунтом список перемонтируется
              // и initialScrollIndex ниже честно применяется к новому чату
              // (route-путь и SupportPanel и так ремаунтят экран по chatId).
              key={chatId}
              ref={listRef}
              inverted={LIST_INVERTED}
              // Inverted: хвост — это data-индекс 0, он и так первый по умолчанию,
              // а initialScrollIndex={0} заставлял FlashList/RLV применить
              // initialOffset = высота header-спейсера (резерв под композер) и
              // уехать на кромку низа ПОД поле ввода. Web: индекс последней строки.
              initialScrollIndex={LIST_INVERTED ? undefined : initialIndexRef.current?.index}
              showsVerticalScrollIndicator={false}
              data={listData}
              keyExtractor={chatRowKey}
              estimatedItemSize={72}
              // 600px упреждающего рендера вместо 1000: тяжёлые пузыри
              // (MessageBubble/MediaAlbum с оценкой layout) на стартовом кадре
              // открытия рендерятся втрое меньше; maxRenderAhead FlashList тоже
              // падает с 3000 до 1800px. Скролл остаётся плавным за счёт
              // overrideItemLayout и переиспользования ячеек.
              drawDistance={600}
              getItemType={chatRowItemType}
              overrideItemLayout={overrideChatRowLayout}
              // Спиннер истории у визуального верха: inverted — футер (data-конец,
              // «шапка» там предшествует новейшему и визуально внизу), web — шапка.
              ListHeaderComponent={LIST_INVERTED ? null : olderSpinner}
              ListFooterComponent={LIST_INVERTED ? olderSpinner : null}
              contentContainerStyle={{
                // Горизонталь: экран диалога full-bleed (marginLeft/Right = −shell.padding*),
                // поэтому инсет пузыря от края экрана = paddingHorizontal списка + row 6:
                // было 10+6=16 (моб.) / 24+6=30 (шир.), стало 6+6=12 / 20+6=26 (−4 с каждой стороны).
                paddingHorizontal: wide ? 20 : 6,
                paddingVertical: wide ? 24 : 10,
                // Inverted: FlashList-спейсеры paddingTop/Bottom лежат у data-старта/конца,
                // после flip'а визуальный верх = paddingBottom, визуальный низ = paddingTop —
                // значения просто поменяны местами против не-inverted варианта (web ниже).
                // Историю не прячем: сверху/снизу резерв под оверлеи (новейшее сообщение не оказывается под полем ввода).
                paddingTop: LIST_INVERTED ? effectiveBottomH + OPEN_BOTTOM_GAP : topReserve + 12,
                paddingBottom: LIST_INVERTED ? topReserve + 12 : effectiveBottomH + OPEN_BOTTOM_GAP,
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
              // MVCP намеренно НЕ передан: в FlashList 1.7.3/RLV это no-op (RN-helper
              // якорит только прямых детей контент-вью; ячейки — внуки в AutoLayoutView).
              // Компенсации вместо него — обе в onContentSizeChange ниже: inverted —
              // unshift хвоста при поднятой позиции, web — prepend старой страницы.
              onScrollBeginDrag={() => {
                // Пользователь взял ленту: отменяем отложенный автоскролл, компенсацию
                // сдвига хвоста и программные окна — дальше ведёт только его жест.
                noteScrollActivity();
                userScrolledRef.current = true;
                userScrollSeqRef.current += 1;
                clearPendingScroll();
                tailShiftCompRef.current = null;
                prependShiftCompRef.current = null;
                programmaticScrollUntilRef.current = 0;
                programmaticScrollStartRef.current = 0;
              }}
              // Пилюля даты: конец драга перезапускает 1 с таймер гашения;
              // инерция после драга продолжает слать onScroll (таймер сбрасывается
              // там), поэтому отдельного momentum-end не нужно (у FlashList 1.7
              // такого пропа нет). На web drag-событий нет — работает onScroll.
              onScrollEndDrag={() => armScrollDateHideTimer()}
              onContentSizeChange={(_w, _h) => {
                lastContentHRef.current = _h;
                // Геометрия границы для префетча: коммит старой страницы растит
                // contentSize (inverted — в конце data, web — в начале) — латч здесь. Burst при
                // этом НЕ открывается по собственному коммиту (иначе кап ≤2 страниц
                // обходится): следующую страницу в цепочке решает раннер после паузы
                // на layout, а после капа — следующее событие скролла/viewable.
                recomputeNearOldestByScroll(_h);
                // Settle владеет позицией до reveal: компенсации и автоскролл в это
                // окно не вмешиваются (иначе рост контента от догрузки страниц или
                // разделителя уводил ленту с цели открытия).
                if (restoreDoneRef.current && !openPositionDoneRef.current) {
                  tailShiftCompRef.current = null;
                  prependShiftCompRef.current = null;
                  clearPendingScroll();
                  return;
                }
                // Компенсация unshift'а хвоста (inverted): входящее при поднятой позиции
                // сдвигает строки в data-координатах на delta высоты контента — offset+delta
                // возвращает прежние строки в вьюпорт. При взведённом pending-автоскролле
                // (своя отправка / incoming у низа) ведёт он, компенсация сбрасывается.
                if (!pendingScrollRef.current) {
                  const comp = tailShiftCompRef.current;
                  if (comp && _h > comp.contentH) {
                    tailShiftCompRef.current = null;
                    const fresh = Date.now() - comp.at <= 2000;
                    if (fresh && comp.seq === userScrollSeqRef.current && !searchActive && !seekingRef.current) {
                      progScrollToOffset(Math.max(0, comp.offset + (_h - comp.contentH)), false);
                    }
                  }
                  // Web: компенсация prepend'а старой страницы (+Δh вниз по хронологии —
                  // тот же знак, что у unshift'а хвоста в inverted data-координатах).
                  // Гард по числу строк: страница без новых видимых строк (топик/поиск
                  // без совпадений) высоту не растит, и чужой рост потом не применится.
                  // При взведённом pending-автоскролле ветка else ниже снимок сбрасывает.
                  const pcomp = prependShiftCompRef.current;
                  if (pcomp && _h > pcomp.contentH) {
                    prependShiftCompRef.current = null;
                    const fresh = Date.now() - pcomp.at <= 750;
                    if (fresh && pcomp.seq === userScrollSeqRef.current && visibleRowsRef.current.length > pcomp.rows) {
                      progScrollToOffset(Math.max(0, pcomp.offset + (_h - pcomp.contentH)), false);
                    }
                  }
                } else {
                  tailShiftCompRef.current = null;
                  prependShiftCompRef.current = null;
                }
                // Автоскролл — только свежий явный запрос (своя отправка или
                // входящее у достигнутого низа, armPendingScrollToEnd): старше
                // ~2.5 с, отменён уходом пользователя от низа или идёт
                // seek/поиск — запрос сбрасывается молча (при seek/поиске он
                // просто ждёт следующего изменения высоты и протухает по
                // возрасту). Раньше boolean оставался взведён до следующего
                // случайного изменения высоты (картинка, prepend, padding) —
                // и лента прыгала к концу сама по себе. Метка 0 (прямая запись
                // pendingScrollRef извне) считается свежей — совместимость.
                if (!pendingScrollRef.current) return;
                const stale = pendingScrollAtRef.current > 0 && Date.now() - pendingScrollAtRef.current > 2500;
                const userLeft = pendingScrollSeqRef.current !== userScrollSeqRef.current && !atBottomRef.current;
                if (stale || userLeft) {
                  clearPendingScroll();
                  return;
                }
                if (searchActive || seekingRef.current) return;
                clearPendingScroll();
                progScrollToEnd(false);
              }}
              {...({ onScrollToIndexFailed: (info: { index: number; averageItemLength: number }) => {
                // Индекс ещё не измерен: грубая оценка уводит примерно к цели,
                // затем ретраи — FlashList дозамеряет строки по пути. Только
                // мгновенные (non-animated) прыжки: анимированные ретраи
                // спорили друг с другом и давали видимые качания (item 5.3).
                // Ретраи прекращаются, как только пользователь уводит ленту
                // сам (или сменился чат): раньше цепочка таймеров безусловно
                // дёргала ленту обратно к цели поверх жеста пользователя.
                // info.index — уже reversed-индекс FlashList: НЕ конвертировать через toListIndex.
                const seqAtFail = userScrollSeqRef.current;
                const failChatId = chatIdRef.current;
                // Прыжок settle: после reveal его ретраи уже не должны двигать ленту.
                const settleJump = !openPositionDoneRef.current;
                progScrollToOffset(Math.max(0, info.averageItemLength * info.index), false);
                let attempts = 0;
                const retry = () => {
                  attempts += 1;
                  if (userScrollSeqRef.current !== seqAtFail || chatIdRef.current !== failChatId) return;
                  if (settleJump && openPositionDoneRef.current) return;
                  const maxIndex = Math.max(0, visibleRowsRef.current.length - 1);
                  progScrollToIndex(Math.min(info.index, maxIndex), false, 0.45);
                  if (attempts < 3) setTimeout(retry, 120);
                };
                setTimeout(retry, 160);
              } } as object)}
            />
            </MotiView>
          )}

          {/* Бейдж — только локальный belowCount (recomputeBadgeBelow): серверный unreadCount
              отстаёт от квитанций по видимости и не должен попадать в счётчик кнопки «вниз». */}
          <ScrollToBottom
            bottomOffset={effectiveBottomH}
            visible={!searchActive && (awayFromBottom || belowCount > 0)}
            count={belowCount}
            onPress={() => {
              atBottomRef.current = true;
              lastAtBottomAtRef.current = Date.now();
              awayFromBottomRef.current = false;
              setAwayFromBottom(false);
              setAtBottom(true);
              setNewCount(0);
              setUnreadCount(0);
              // Разделитель снимаем после анимации прокрутки: мгновенное удаление
              // строки сдвинуло бы ленту на её высоту прямо под пальцем. Таймер
              // привязан к чату: смена диалога не снимет разделитель следующего.
              const dividerChatId = chatIdRef.current;
              setTimeout(() => {
                if (chatIdRef.current === dividerChatId) setUnreadDividerId(null);
              }, 320);
              belowCountRef.current = 0;
              setBelowCount(0);
              scrollToEnd(true);
            }}
          />
          {/* "@" непрочитанного упоминания: стоит над кнопкой «вниз», тап
              плавно ведёт к упомянутому сообщению (scrollToMessage). */}
          <MentionPill
            visible={!searchActive && Boolean(mentionTarget && mentionTarget.chatId === chatId)}
            bottomOffset={
              effectiveBottomH + 14 + (!searchActive && (awayFromBottom || belowCount > 0) ? 50 : 0)
            }
            onPress={() => {
              if (mentionTarget) scrollToMessage(mentionTarget.id);
            }}
          />
        </View>

        <View
          pointerEvents="box-none"
          onLayout={(e) => commitBottomH(e.nativeEvent.layout.height)}
          style={{ position: 'absolute', bottom: 0, left: contentLeft, right: 0, zIndex: 20 }}
        >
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
            kind={fwdDraft.kind}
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
            onSendText={(t) => {
              // kMesh-черновик стал текстом: обычным текстовым путём (mesh-текст быстр).
              // В мьюте/slowmode не отправляем — текст падает в композер на правку.
              setVoiceDraft(null);
              if (mutedNow || slowWaitSec > 0) {
                setText(t);
                inputRef.current?.focus();
                return;
              }
              sendPlain(t);
            }}
          />
        ) : null}

        {slashPrefix !== null && botCommandGroups.length ? (
          <BotCommandsSuggester
            groups={botCommandGroups}
            prefix={slashPrefix}
            onPick={(cmd) => {
              setText(`/${cmd} `);
              inputRef.current?.focus();
            }}
          />
        ) : null}

        {showBotStartCta ? (
          <View style={{ alignItems: 'center', paddingHorizontal: 14, paddingBottom: 8, gap: 8 }}>
            {showBotWelcomeCard && directBotPeer ? (
              <View
                style={{
                  width: '100%',
                  maxWidth: contentWidth.chat,
                  alignItems: 'center',
                  gap: 8,
                  backgroundColor: theme.surface,
                  borderWidth: 1,
                  borderColor: theme.line,
                  borderRadius: 18,
                  padding: 14,
                }}
              >
                <Avatar name={directBotPeer.displayName || directBotPeer.username} size={54} squircle avatar={directBotPeer.avatar ?? null} />
                <Text style={{ color: theme.textPrimary, fontSize: 16, fontWeight: '800', textAlign: 'center' }}>
                  {directBotPeer.displayName || directBotPeer.username}
                </Text>
                <Text style={{ color: theme.textSecondary, fontSize: 13.5, lineHeight: 19, textAlign: 'center' }}>
                  {botWelcomeText}
                </Text>
              </View>
            ) : null}
            <Pressable
              onPress={sendBotStart}
              disabled={sending}
              accessibilityRole="button"
              accessibilityLabel="Старт: начать диалог с ботом"
              style={({ pressed }) => ({
                height: 50,
                width: '100%',
                maxWidth: contentWidth.chat,
                borderRadius: 25,
                backgroundColor: pressed ? theme.surfacePressed : theme.accent,
                alignItems: 'center',
                justifyContent: 'center',
                flexDirection: 'row',
                gap: 8,
                opacity: sending ? 0.6 : 1,
                transform: [{ scale: pressed ? 0.98 : 1 }],
              })}
            >
              <Ionicons name="rocket-outline" size={19} color={theme.onAccent} />
              <Text style={{ color: theme.onAccent, fontSize: 16, fontWeight: '800' }}>Старт</Text>
            </Pressable>
            <Text style={{ color: theme.textSecondary, fontSize: 12, textAlign: 'center' }}>
              Нажмите «Старт», чтобы начать диалог с ботом
            </Text>
          </View>
        ) : null}

        {mutedNow || slowWaitSec > 0 ? (
          <View style={{ alignItems: 'center', paddingHorizontal: 14, paddingBottom: 6 }}>
            <Text style={{ color: theme.warning, fontSize: 12, fontWeight: '700' }}>
              {mutedNow
                ? `Вы заглушены до ${new Date(myMutedUntil as string).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`
                : `Пауза между сообщениями: ${slowWaitSec} с`}
            </Text>
          </View>
        ) : null}

        {!showBotStartCta && replyKeyboard ? (
          <ReplyKeyboard keyboard={replyKeyboard} onPress={sendQuickBotText} disabled={sending || mutedNow || slowWaitSec > 0} />
        ) : null}

        {showBotStartCta ? null : (
        <>
        {/* Подсказка @упоминаний: та же колонка, что композер, поэтому стоит
            ровно над полем ввода и вместе с ним поднимается клавиатурой. */}
        {mention.suggest.visible ? (
          <MentionSuggest
            candidates={mention.suggest.candidates}
            activeIndex={mention.suggest.activeIndex}
            loading={mention.suggest.loading}
            onPick={mention.suggest.pick}
            onActiveIndexChange={mention.suggest.setActiveIndex}
            onPressStart={mention.suggest.keepOpen}
          />
        ) : null}
        {isBotDirect && botMenuButton && openBotMenuButton ? (
          <MiniAppButton button={botMenuButton} onPress={openBotMenuButton} />
        ) : null}
        {/* Живая строка-превью: TextInput не рисует анимацию внутри текста,
            поэтому вставленные мини-стикеры играют здесь, над полем ввода.
            Без токенов компонент не рендерится вовсе. */}
        <InlineStickerPreview text={text} maxWidth={contentWidth.chat} />
        <View
          style={[
            styles.composer,
            {
              // Поле ввода прозрачное, без подложки и линии: фон чата просвечивает.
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
            ref={attachBtnRef}
            onPress={() => {
              // Замер только при открытии: при закрытии панель уже не позиционируется.
              if (!attachOpen) {
                attachBtnRef.current?.measureInWindow((x, y, width, height) =>
                  setAttachAnchor({ x, y, width, height }),
                );
              }
              setAttachOpen((v) => !v);
            }}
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
          {botMiniAppId && openBotMiniApp ? (
            <Pressable
              onPress={openBotMiniApp}
              accessibilityRole="button"
              accessibilityLabel={botMenuButton?.text ?? 'Открыть мини-приложение'}
              hitSlop={6}
              style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
            >
              <Glass radius={26} fill={GLASS_FILL_BUTTON} intensity={72} style={styles.attach}>
                <Ionicons name="apps-outline" size={24} color={theme.textPrimary} />
              </Glass>
            </Pressable>
          ) : null}
          <Glass radius={26} fill={GLASS_FILL_BUTTON} intensity={72} style={{ flex: 1, maxWidth: contentWidth.chat }}>
          <Reanimated.View style={[inputHeightStyle, { width: '100%' }]}>
          <TextInput
            ref={inputRef}
            value={text}
            onChangeText={mention.onChangeText}
            onFocus={mention.onFocus}
            onBlur={() => {
              stopTypingSignal();
              mention.onBlur();
            }}
            onSelectionChange={mention.onSelectionChange}
            selection={mention.selection}
            multiline
            numberOfLines={1}
            {...(Platform.OS === 'web' ? ({ rows: 1 } as object) : null)}
            editable={canCompose && (Boolean(editing) || (!mutedNow && slowWaitSec <= 0))}
            placeholder={
              !chat
                ? 'Загружаем чат…'
                : editing
                  ? 'Изменить сообщение'
                  : mutedNow
                    ? 'Вы заглушены'
                    : canCompose
                      ? 'Сообщение'
                      : 'Ожидаем ключ чата…'
            }
            placeholderTextColor={theme.textSecondary}
            accessibilityLabel="Поле ввода сообщения"
            onContentSizeChange={(e) => {
              const h = e.nativeEvent.contentSize.height;
              lastContentHeightRef.current = h;
              // на web contentSize уже включает padding — не добавляем лишние 20px
              setInputHeight(
                Math.min(composerMaxHeight, Math.max(INPUT_MIN, Platform.OS === 'web' ? h : h + 28)),
              );
            }}
            // На пределе текст скроллится внутри поля (работает и с клавиатурой):
            // высоту держит анимированная обёртка, а не сам TextInput. На web
            // textarea скроллится сам, prop ему не нужен.
            scrollEnabled={Platform.OS === 'web' ? undefined : inputAtCap}
            onKeyPress={(e) => {
              // Стрелки/Enter/Escape при открытой подсказке упоминаний забирает она.
              if (mention.handleKeyPress(e)) return;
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
                // Подложку даёт Glass-капсула (нативное стекло/размытие + заливка):
                // собственная непрозрачная заливка поля прятала стекло под вводом.
                backgroundColor: 'transparent',
                color: theme.textPrimary,
                borderWidth: 0,
                maxWidth: contentWidth.chat,
                paddingRight: showExpandControl ? (wide ? 40 : 74) : wide ? 18 : 48,
              },
            ]}
          />
          </Reanimated.View>
          {showExpandControl ? (
            <Pressable
              onPress={() => setComposerExpanded((v) => !v)}
              accessibilityRole="button"
              accessibilityLabel={composerExpanded ? 'Свернуть поле ввода' : 'Развернуть поле ввода'}
              accessibilityState={{ expanded: composerExpanded }}
              hitSlop={8}
              style={{
                position: 'absolute',
                right: wide ? 12 : 44,
                top: 7,
                width: 24,
                height: 24,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Ionicons
                name={composerExpanded ? 'contract-outline' : 'expand-outline'}
                size={15}
                color={theme.textSecondary}
              />
            </Pressable>
          ) : null}
          {wide ? null : (
            <Pressable
              onPress={() => {
                if (panelOpen) {
                  // Обратно к клавиатуре: панель закрыта, фокус в поле ввода.
                  setPanelOpen(false);
                  inputRef.current?.focus();
                } else {
                  // Открываем панель — клавиатуру прячем (KC на нативе, RN на web).
                  setPanelOpen(true);
                  if (Platform.OS === 'web') Keyboard.dismiss();
                  else void KeyboardController.dismiss();
                }
              }}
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
              disabled={(!text.trim() && pendingFiles.length === 0 && !fwdDraft) || (sending && Boolean(editing)) || (!editing && (mutedNow || slowWaitSec > 0))}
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
        </>
        )}
        {panelOpen && !wide && !showBotStartCta ? (
          // Фиксированный слот (item 6): высота меняется один раз при открытии
          // (bottomH-коммит ≥2px), панель внутри только translateY-слайдит —
          // paddingBottom списка не меняется покадрово. Drag-to-close внутри панели.
          <View style={{ height: EMOJI_PANEL_SLOT_H, overflow: 'hidden' }}>
            <EmojiPanel
              variant="phone"
              onClose={() => setPanelOpen(false)}
              onEmoji={(e) => panelRef.current.emoji(e)}
              onSticker={(st) => panelRef.current.sticker(st)}
              onGif={(g, bytes) => panelRef.current.gif(g, bytes)}
            />
          </View>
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
          onPollCreate={pollsAllowed ? (draft) => void sendPoll(draft) : undefined}
          pollDisabled={isE2e || !transportOnline}
          pollDisabledHint={isE2e ? 'Опросы недоступны в секретных чатах' : 'Опросы доступны только с интернетом'}
          chatType={chat?.type === 'group' || chat?.type === 'channel' ? chat.type : 'direct'}
          anchor={attachAnchor}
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
            accessibilityLabel="Закрыть"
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
            pane={{ left: contentLeft, width: paneW }}
            mine={Boolean((reactionTarget ?? sheetMessage)?.mine)}
            onClose={closeHoldMenu}
            bubble={
              (reactionTarget ?? sheetMessage) ? (
                <MessageBubble
                  overlay
                  plate={chat?.type === 'direct' || isChannel}
                  item={(reactionTarget ?? sheetMessage) as ViewMessage}
                  group="single"
                  post={isChannel}
                  onCopy={() => undefined}
                  onReply={() => undefined}
                  onDelete={() => undefined}
                  quoted={quotedFor((reactionTarget ?? sheetMessage) as ViewMessage)}
                  moduleOnline={memberPresence.get((reactionTarget ?? sheetMessage)?.senderUsername ?? '')?.moduleOnline}
                  avatar={memberPresence.get((reactionTarget ?? sheetMessage)?.senderUsername ?? '')?.avatar}
                  role={(reactionTarget ?? sheetMessage)?.mine ? myRole : rolesByUsername.get((reactionTarget ?? sheetMessage)?.senderUsername ?? '')}
                  secret={secret}
                />
              ) : null
            }
            reactions={(onHeight, frame) => (
              <ReactionPicker
                inline
                inlineFrame={frame}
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
                // Первая «моя» реакция: одна на пользователя. Повторный тап по
                // ней в пикере снимает отметку - сервер держит то же правило.
                selected={holdReactions.filter((r) => r.mine).slice(0, 1).map((r) => r.emoji)}
              />
            )}
            actions={(onHeight, frame) => (
              <MessageActionSheet
                inline
                inlineFrame={frame}
                message={sheetMessage}
                anchor={menuAnchor}
                onLayoutHeight={onHeight}
                pinned={Boolean(sheetMessage && pinned?.id === sheetMessage.id)}
                canPin={canPinMessages}
                allowCopy={!secret}
                editAllowed={Boolean(sheetMessage && canEditMessage(sheetMessage))}
                onView={(() => {
                  const m = sheetMessage;
                  if (!m) return undefined;
                  // Стикер: текст-маркер stk:<id>:<эмодзи> → окно просмотра стикера.
                  const st = m.kind !== 'media' ? parseStickerText(m.text) : null;
                  if (st) {
                    return () => {
                      closeHoldMenu();
                      void loadStickerInfo(st.id)
                        .then((s) => openPreview({ kind: 'sticker', sticker: s }))
                        .catch(() => pushToast({ kind: 'error', message: 'Не удалось открыть стикер' }));
                    };
                  }
                  // GIF: тап по пузырю больше ничего не открывает, просмотр — отсюда.
                  const f = m.kind === 'media' ? (m.file ?? m.files?.[0]) : null;
                  if (!f || !isGifFile(f)) return undefined;
                  return () => {
                    closeHoldMenu();
                    void (async () => {
                      try {
                        const uri = getCachedMediaUri(m) ?? (await loadMediaUri(m));
                        if (!uri) throw new Error('gif_unavailable');
                        openPreview({ kind: 'gif', uri, mime: f.mime ?? 'image/gif', sender: m.senderUsername, objectId: f.id, key: f.key });
                      } catch {
                        pushToast({ kind: 'error', message: 'Не удалось открыть GIF' });
                      }
                    })();
                  };
                })()}
                onReply={() => { if (sheetMessage) startReply(sheetMessage); closeHoldMenu(); }}
                onForward={secret ? undefined : () => { if (sheetMessage) void startForward(sheetMessage); closeHoldMenu(); }}
                onCopy={() => { if (sheetMessage) void copyMessageText(sheetMessage.text ?? ''); closeHoldMenu(); }}
                onSaveGif={(() => {
                  const f = sheetMessage?.kind === 'media' ? (sheetMessage.file ?? sheetMessage.files?.[0]) : null;
                  // «В мои GIF» только для настоящего GIF: флаг gif (панель GIF) или mime image/gif.
                  // Обычное фото, сжатое в webp, GIF не считается (см. isGifFile).
                  if (!f || !f.id || !f.key || !isGifFile(f)) return undefined;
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

        {/* Медиа-просмотрщик чата: пузыри/альбомы открывают его по id через шину,
            листание идёт по всем медиа активного топика. Последний в дереве, чтобы
            модалка была поверх остальных оверлеев. */}
        <MediaViewerHost
          messages={topicMessages}
          chatTitle={chat?.title ?? title ?? ''}
          avatarFor={viewerAvatarFor}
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
          accessibilityLabel="Закрыть"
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
                accessibilityLabel={b.text}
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
              accessibilityLabel="Отмена"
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
