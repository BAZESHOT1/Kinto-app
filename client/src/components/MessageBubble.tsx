import { Plate } from './chat/Plate';
import { BUBBLE_PAD_H, BUBBLE_RADIUS, BUBBLE_RADIUS_JOINED, bubblePalette } from './chat/bubbleTokens';
import { useStore } from '../state/useStore';
import { KmeshCaption, KmeshFill } from './chat/KmeshSendState';
import React from 'react';
import { ActivityIndicator, Alert, Animated, Image as RNImage, Platform, Pressable, ScrollView, Text, View, StyleSheet, type TextStyle } from 'react-native';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { MotiView } from 'moti';
import { useTheme } from '../theme/useTheme';
import { Avatar } from './Avatar';
import { useEffectiveReduceMotion } from '../theme/perf';
import { PressableScale } from './chat/PressableScale';
import { motion } from '../theme/motion';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import Reanimated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import type { ViewMessage } from '../data/messaging';
import { deriveSendStatus, type SendStatusView } from '../state/sendQueue';
import { MediaMessage, isGifFile, type VoiceTransfer } from './chat/MediaMessage';
import { PollMessage } from './chat/PollMessage';
import { HeartBurst } from './chat/HeartBurst';
import { roleColor } from './chat/roles';
import { StickerView } from './stickers/StickerView';
import { SendLoading } from './lottie/SendLoading';
import { LottieLoader } from './lottie/LottieLoader';
import { ReactionRow } from './chat/ReactionRow';
import { useMessageVisible } from '../state/visibleMessages';
import { openPreview } from '../state/previewBus';
import type { InlineButton, StickerInfo } from '../data/api';
import * as api from '../data/api';
import { parseInlineButtons } from '../data/messaging';
import { isEmojiOnly, loadStickerDataUri, loadStickerInfo, parseStickerText, useStickerEpoch } from '../data/stickers';
import { parseInlineStickers } from '../data/inlineStickers';
import { CallHistoryCard, parseCallEvent } from '../call/CallHistoryCard';
import { linkify, openLinkSafely } from '../utils/linkify';
import {
  MAX_TRANSLATE_CHARS,
  claimAutoTranslateHint,
  classifyTranslateError,
  getCachedTranslation,
  shouldOfferTranslation,
  translateMessage,
  useTranslationPrefs,
} from '../data/translation';

const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

/** Подписи этапов оптимистичной отправки медиа. */
const STAGE_LABEL: Record<'compress' | 'encrypt' | 'upload' | 'register', string> = {
  compress: 'Сжимаем',
  encrypt: 'Шифруем',
  upload: 'Загружаем',
  register: 'Регистрируем',
};

/** Позиция сообщения внутри группы одного отправителя (Telegram-style). */
export type BubbleGroup = 'single' | 'first' | 'middle' | 'last';

/**
 * Вертикальный ритм пузыря: прежние 8/2 (marginTop строки), 7 (paddingVertical),
 * 8 (paddingTop первого), 5 (медиа), 7 (системные), 4 (стикер/эмодзи) × 1.05.
 * Единый источник: оценки высот FlashList в chat/[id].tsx импортируют те же
 * константы — overrideItemLayout не разойдётся с реальной разметкой.
 */
export const BUBBLE_ROW_MARGIN_FIRST = 8.4;
export const BUBBLE_ROW_MARGIN_NEXT = 2.1;
export const BUBBLE_PAD_V = 7.35;
export const BUBBLE_PAD_TOP_FIRST = 8.4;
export const BUBBLE_MEDIA_PAD_V = 5.25;
export const BUBBLE_SYSTEM_MARGIN_V = 7.35;
export const BUBBLE_STICKER_MARGIN_TOP = 4.2;

/** Дополнительные поля ViewMessage из нового контракта data-слоя. */
type ViewMessageExt = ViewMessage & {
  replyTo?: string | null;
  edited?: boolean;
  reactions?: { emoji: string; count: number; mine: boolean }[];
  scheme?: 'server' | 'e2e';
  viewsCount?: number;
  asChannel?: boolean;
  /** Инлайн-кнопки бота (header.inlineButtons, парсит messaging). */
  inlineButtons?: InlineButton[][];
  /** Koin-чек (kind='koin_check'): состояние из header.check. */
  check?: api.KoinCheckInfo;
};

/** Компактная цитата сообщения, на которое отвечают. */
export interface QuotedMessage {
  id: string;
  username: string;
  text: string;
}

const MENTION_RE = /(@[A-Za-z0-9_]+)/g;

/** Подсветка совпадений поиска внутри фрагмента (без вложенного контейнера Text). */
function highlightChunk(text: string, query: string, accent: string, accentSoft: string): React.ReactNode {
  const q = query.trim();
  if (!q) return text;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const parts = text.split(new RegExp(`(${escaped})`, 'ig'));
  if (parts.length === 1) return text;
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      <Text key={i} style={{ backgroundColor: accentSoft, color: accent, fontWeight: '700' }}>
        {part}
      </Text>
    ) : (
      part
    ),
  );
}

/**
 * Обычный текст с кликабельными ссылками (общий linkify) и подсветкой поиска:
 * highlight остаётся на текстовых кусках, ссылка не разбивается.
 * Любая ссылка в сообщении открывается во встроенном браузере Kinto.
 */
function renderLinked(text: string, query: string, accent: string, accentSoft: string): React.ReactNode {
  const segments = linkify(text);
  if (segments.length === 1 && segments[0].type === 'text') return highlightChunk(text, query, accent, accentSoft);
  return segments.map((seg, i) =>
    seg.type === 'link' ? (
      <Text
        key={i}
        onPress={() => openLinkSafely(seg.url, { inBrowser: true })}
        accessibilityRole="link"
        accessibilityLabel={`Открыть ссылку ${seg.text}`}
        style={{ color: accent, textDecorationLine: 'underline' }}
      >
        {seg.text}
      </Text>
    ) : (
      <React.Fragment key={i}>{highlightChunk(seg.text, query, accent, accentSoft)}</React.Fragment>
    ),
  );
}

/** Кэши инлайн-стикеров: info и data-URI переживают рециклинг пузырей и не качаются повторно. */
const inlineStickerInfos = new Map<string, StickerInfo>();
const inlineStickerUris = new Map<string, string>();
/** Поколение кэша, к которому относятся записи: invalidateStickerInfo (блокировка/разблокировка) их сбрасывает. */
let inlineStickerEpoch = -1;

function inlineStickerCache(epoch: number): { infos: Map<string, StickerInfo>; uris: Map<string, string> } {
  if (inlineStickerEpoch !== epoch) {
    inlineStickerEpoch = epoch;
    inlineStickerInfos.clear();
    inlineStickerUris.clear();
  }
  return { infos: inlineStickerInfos, uris: inlineStickerUris };
}

/**
 * Стикер уже лежит в кэше React Query (панель стикеров, набор, поиск):
 * вставленному в текст стикеру не нужен лишний сетевой запрос, а значит и
 * эмодзи-заглушка на время этого запроса. Обходим только кэши стикеров,
 * с ограничением глубины.
 */
function findCachedSticker(data: unknown, id: string, depth = 0): StickerInfo | null {
  if (!data || depth > 4) return null;
  if (Array.isArray(data)) {
    for (const value of data) {
      const hit = findCachedSticker(value, id, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  if (typeof data !== 'object') return null;
  const obj = data as Record<string, unknown>;
  if (obj.id === id && typeof obj.format === 'string' && typeof obj.objectId === 'string') {
    return obj as unknown as StickerInfo;
  }
  for (const value of Object.values(obj)) {
    const hit = findCachedSticker(value, id, depth + 1);
    if (hit) return hit;
  }
  return null;
}

function cachedStickerInfo(qc: QueryClient, id: string): StickerInfo | null {
  for (const query of qc.getQueryCache().findAll({ queryKey: ['stickers'] })) {
    const hit = findCachedSticker(query.state.data, id);
    if (hit) return hit;
  }
  return null;
}

/**
 * Данные инлайн-стикера: info (нужен Lottie) и data-URI (только webp).
 * Пара id+значение: FlashList переиспользует пузырь под другое сообщение, и
 * старый стикер не должен мелькать, пока грузится новый.
 */
function useInlineSticker(id: string): { info: StickerInfo | null; uri: string | null } {
  const epoch = useStickerEpoch();
  const qc = useQueryClient();
  const { infos, uris } = inlineStickerCache(epoch);
  const [state, setState] = React.useState<{ id: string; info: StickerInfo | null; uri: string | null }>(() => ({
    id,
    info: infos.get(id) ?? null,
    uri: uris.get(id) ?? null,
  }));
  React.useEffect(() => {
    const cachedInfo = infos.get(id) ?? cachedStickerInfo(qc, id);
    const cachedUri = uris.get(id) ?? null;
    if (cachedInfo) infos.set(id, cachedInfo);
    setState((prev) =>
      prev.id === id && prev.info === cachedInfo && prev.uri === cachedUri
        ? prev
        : { id, info: cachedInfo, uri: cachedUri },
    );
    // Всё, что нужно, уже в кэше (Lottie-байты StickerView грузит сам).
    if (cachedInfo && (cachedInfo.format !== 'webp' || cachedUri || cachedInfo.blocked)) return undefined;
    let alive = true;
    void (async () => {
      try {
        const info = cachedInfo ?? (await loadStickerInfo(id));
        infos.set(id, info);
        if (alive) setState((prev) => (prev.id === id ? { ...prev, info } : prev));
        if (info.format === 'webp' && !info.blocked && !uris.has(id)) {
          const uri = await loadStickerDataUri(info);
          uris.set(id, uri);
          if (alive) setState((prev) => (prev.id === id ? { ...prev, uri } : prev));
        }
      } catch {
        /* остаётся эмодзи-фолбэк */
      }
    })();
    return () => {
      alive = false;
    };
  }, [id, epoch, qc, infos, uris]);
  return state.id === id
    ? { info: state.info, uri: state.uri }
    : { info: infos.get(id) ?? null, uri: uris.get(id) ?? null };
}

/** Размер инлайн-стикера = 1.3em от кегля текста сообщения (15.5 → 20). */
const INLINE_STICKER_SIZE = 20;

/**
 * Мини-стикер внутри строки текста. Webp вкладывается в Text (inline
 * attachment); Lottie в Text вложить нельзя, поэтому он рисуется отдельной
 * вью 1.3em — родитель раскладывает текст и стикеры во flex-wrap-строку.
 * Пока грузится или не показывается — эмодзи-ассоциация.
 */
function InlineStickerToken({ id, emoji, size = INLINE_STICKER_SIZE }: { id: string; emoji: string; size?: number }) {
  const { info, uri } = useInlineSticker(id);
  // Любой не-webp стикер (Lottie/dotLottie) — живая анимация тем же StickerView,
  // что и большой стикер в пузыре: autoPlay/loop включаются пропом animate.
  if (info && !info.blocked && info.format !== 'webp') {
    return (
      <View style={{ width: size, height: size }}>
        <StickerView sticker={info} size={size} animate />
      </View>
    );
  }
  if (!uri) return <Text>{emoji}</Text>;
  if (Platform.OS === 'web') {
    return (
      <Text>
        {React.createElement('img', {
          src: uri,
          alt: emoji,
          draggable: false,
          style: { width: size, height: size, display: 'inline', verticalAlign: '-0.25em', objectFit: 'contain' },
        })}
      </Text>
    );
  }
  // RN-Image (не expo-image): только он умеет inline-аттачмент внутри Text
  // на Android; на iOS вложение тоже поддерживается.
  return (
    <Text>
      <RNImage
        source={{ uri }}
        style={{ width: size, height: size }}
        resizeMode="contain"
        accessibilityLabel={`Стикер ${emoji}`}
      />
    </Text>
  );
}

/**
 * Живая строка-превью над полем ввода: тот же рендерер, что и в пузыре
 * (InlineStickerToken), но одной строкой с горизонтальной прокруткой.
 * TextInput не умеет рисовать анимацию внутри текста, поэтому анимированный
 * мини-стикер «при вводе» показывается здесь. Без токенов не рендерится.
 */
export function InlineStickerPreview({ text, maxWidth }: { text: string; maxWidth?: number }) {
  const theme = useTheme();
  const scroller = React.useRef<ScrollView | null>(null);
  const segments = React.useMemo(() => parseInlineStickers(text), [text]);
  if (!segments.some((seg) => seg.type === 'sticker')) return null;
  // Ключ стикера не зависит от позиции в строке: набор текста перед ним
  // не перемонтирует Lottie-плеер (иначе анимация начиналась бы заново).
  let stickerIndex = 0;
  const parts = segments.map((seg, i) =>
    seg.type === 'sticker' ? (
      <InlineStickerToken key={`s:${seg.id}:${stickerIndex++}`} id={seg.id} emoji={seg.emoji} />
    ) : (
      <Text key={`t:${i}`} numberOfLines={1} style={[styles.inlinePreviewText, { color: theme.textSecondary }]}>
        {seg.value.replace(/\s+/g, ' ')}
      </Text>
    ),
  );
  return (
    <View
      style={[
        styles.inlinePreview,
        { borderColor: theme.line, backgroundColor: theme.surface },
        maxWidth ? { maxWidth } : null,
      ]}
    >
      <ScrollView
        ref={scroller}
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="always"
        // Свежая вставка всегда в конце: держим хвост строки в поле зрения.
        onContentSizeChange={() => scroller.current?.scrollToEnd({ animated: true })}
        contentContainerStyle={styles.inlinePreviewContent}
      >
        {parts}
      </ScrollView>
    </View>
  );
}

/** Высота строки текста сообщения (styles.text.lineHeight). */
const TEXT_LINE_HEIGHT = 21;

/**
 * Текст сообщения с подсветкой @упоминаний (акцент), совпадений поиска и
 * инлайн-стикеров (см. data/inlineStickers). Упоминания — простой regex-парсер.
 *
 * Обычный текст (без стикеров) идёт прежним путём: один Text, всё внутри него.
 * Если в тексте есть стикер, Lottie уже нельзя вложить в Text — раскладываем
 * сегменты во wrapping flex-строку: Text-юниты по словам (чтобы перенос работал
 * между ними) + Lottie-вью 1.3em. Webp-стикер остаётся инлайн-вложением в Text.
 */
function richText(text: string, query: string, baseColor: string, accent: string, accentSoft: string, mine: boolean, selectable = false) {
  let firstTextChunk = true;
  const renderChunks = (value: string, key: number) => {
    const chunks = value.split(MENTION_RE);
    return (
      <React.Fragment key={key}>
        {chunks.map((chunk, i) => {
          const first = firstTextChunk && i === 0;
          if (i === 0) firstTextChunk = false;
          // Ведущая бот-команда (/start и т.п.) — акцентным полужирным, как @упоминание.
          if (first && chunk.startsWith('/')) {
            const cmd = /^\/[A-Za-z0-9_]+/.exec(chunk)?.[0];
            if (cmd) {
              return (
                <React.Fragment key={i}>
                  <Text
                    style={{
                      color: accent,
                      fontWeight: '700',
                    }}
                  >
                    {cmd}
                  </Text>
                  {highlightChunk(chunk.slice(cmd.length), query, accent, accentSoft)}
                </React.Fragment>
              );
            }
          }
          // @username: упоминание только на границе слова (foo@bar.com не ссылка
          // на профиль bar) и всегда ведёт на профиль пользователя.
          const prev = chunks[i - 1] ?? '';
          if (i % 2 === 1 && chunk.length > 1 && !/[A-Za-z0-9_@]$/.test(prev)) {
            const username = chunk.slice(1);
            return (
              <Text
                key={i}
                onPress={() => router.push(`/user/${username}` as never)}
                accessibilityRole="link"
                accessibilityLabel={`Профиль ${chunk}`}
                style={{
                  color: accent,
                  backgroundColor: accentSoft,
                  fontWeight: '700',
                }}
              >
                {chunk}
              </Text>
            );
          }
          return <React.Fragment key={i}>{renderLinked(chunk, query, accent, accentSoft)}</React.Fragment>;
        })}
      </React.Fragment>
    );
  };

  const segments = parseInlineStickers(text);
  const hasSticker = segments.some((seg) => seg.type === 'sticker');
  const textStyle = [
    styles.text,
    { color: baseColor },
    selectable && Platform.OS === 'web'
      ? ({ userSelect: 'text', WebkitUserSelect: 'text', WebkitTouchCallout: 'default', cursor: 'text' } as TextStyle)
      : null,
  ];

  if (!hasSticker) {
    return (
      <Text selectable={selectable} style={textStyle}>
        {segments.map((seg, i) => {
          if (seg.type === 'sticker') {
            // После стикера текст уже не «ведущий»: бот-команда в середине не подсвечивается.
            firstTextChunk = false;
            return <InlineStickerToken key={i} id={seg.id} emoji={seg.emoji} />;
          }
          return renderChunks(seg.value, i);
        })}
      </Text>
    );
  }

  // Юниты по словам: слово вместе с хвостовыми пробелами. Пробелы остаются в
  // конце строки при переносе, а не теряются между флекс-элементами.
  const words = (line: string) => line.match(/\s+|\S+\s*/g) ?? [];
  const renderFlowText = (value: string, key: number) => {
    const lines = value.split('\n');
    return (
      <React.Fragment key={key}>
        {lines.map((line, li) => (
          <React.Fragment key={li}>
            {li > 0 ? (
              // Полноширинный разрыв заставляет поток перенестись; пустая строка
              // сохраняет свою высоту, иначе текст склеился бы.
              <View
                style={{ width: '100%', height: line === '' || lines[li - 1] === '' ? TEXT_LINE_HEIGHT : 0 }}
              />
            ) : null}
            {words(line).map((unit, ui) => (
              <Text key={ui} selectable={selectable} style={[...textStyle, styles.inlineFlowUnit]}>
                {renderChunks(unit, ui)}
              </Text>
            ))}
          </React.Fragment>
        ))}
      </React.Fragment>
    );
  };

  return (
    <View style={styles.inlineFlow}>
      {segments.map((seg, i) => {
        if (seg.type === 'sticker') {
          firstTextChunk = false;
          return <InlineStickerToken key={i} id={seg.id} emoji={seg.emoji} />;
        }
        return renderFlowText(seg.value, i);
      })}
    </View>
  );
}

/**
 * Системное сообщение о событии группы: без аватара и пузыря, по центру.
 * Имена участников подсвечиваются акцентом и могут открывать профиль.
 */
export function SystemMessage({
  item,
  onOpenMenu,
  onUsernamePress,
}: {
  item: ViewMessage;
  /** Долгое нажатие открывает обычный action sheet сообщения (удаление). */
  onOpenMenu?: (frame: { x: number; y: number; width: number; height: number }) => void;
  onUsernamePress?: (username: string) => void;
}) {
  const theme = useTheme();
  const text = item.text ?? '';
  const names = React.useMemo(
    () => Array.from(new Set([item.systemActor, item.systemTarget].filter((n): n is string => Boolean(n)))),
    [item.systemActor, item.systemTarget],
  );
  const chunks = React.useMemo(() => {
    if (!names.length) return [{ text, name: false }];
    const escaped = names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const parts = text.split(new RegExp(`(${escaped.join('|')})`, 'gi'));
    return parts.filter(Boolean).map((part) => ({
      text: part,
      name: names.some((n) => n.toLowerCase() === part.toLowerCase()),
    }));
  }, [text, names]);

  // Звонок из системного сообщения Hub: отдельная карточка с иконкой,
  // длительностью и «Перезвонить» вместо обычной серой плашки.
  const callInfo = parseCallEvent(item.systemEvent);
  if (callInfo) return <CallHistoryCard item={item} info={callInfo} />;

  return (
    <View style={styles.systemRow}>
      <Pressable
        onLongPress={() => onOpenMenu?.({ x: 0, y: 120, width: 320, height: 40 })}
        delayLongPress={400}
        disabled={!onOpenMenu}
        accessibilityRole="button"
        accessibilityLabel={`Системное сообщение: ${text}`}
        style={({ pressed }) => [styles.systemPress, { opacity: pressed && onOpenMenu ? 0.65 : 1 }]}
      >
        <Plate radius={16} style={{ paddingHorizontal: 14, paddingVertical: 7, alignItems: 'center' }}>
        <Text style={[styles.systemText, { color: theme.textSecondary }]}>
          {chunks.map((chunk, i) =>
            chunk.name ? (
              <Text
                key={i}
                onPress={onUsernamePress ? () => onUsernamePress(chunk.text) : undefined}
                accessibilityRole={onUsernamePress ? 'link' : undefined}
                style={{ color: theme.accent, fontWeight: '700' }}
              >
                {chunk.text}
              </Text>
            ) : (
              <React.Fragment key={i}>{chunk.text}</React.Fragment>
            ),
          )}
        </Text>
        <Text style={[styles.systemTime, { color: theme.textSecondary }]}>{fmtTime(item.createdAt)}</Text>
        </Plate>
      </Pressable>
    </View>
  );
}

/**
 * Кнопки бота под пузырём (Telegram-стиль, на всю ширину пузыря):
 * url — открыть ссылку, webApp — запустить мини-приложение бота,
 * иначе callback — POST в Hub; ответ бота придёт realtime-событием
 * message_callback_answer и тостом в _layout.
 */
function InlineButtons({ rows, chatId, messageId }: { rows: InlineButton[][]; chatId?: string; messageId: string }) {
  const theme = useTheme();
  const pushToast = useStore((s) => s.pushToast);
  const [busyKey, setBusyKey] = React.useState<string | null>(null);

  const press = async (btn: InlineButton, row: number, col: number) => {
    if (busyKey) return;
    // Обычный url-переход из кнопки бота ведём во встроенный браузер Kinto,
    // как Telegram: сайт открывается в окне с кнопкой «Открыть в браузере».
    if (btn.url) {
      openLinkSafely(btn.url, { inBrowser: true });
      return;
    }
    const webApp = btn.webApp;
    const appId = webApp?.appId ?? webApp?.miniAppId ?? webApp?.id;
    if (webApp && appId) {
      const startParam = webApp.startParam ?? webApp.start_param;
      router.push({ pathname: '/mini-app', params: { id: appId, ...(startParam ? { startParam } : {}) } } as never);
      return;
    }
    // web_app без appId, но с обычным URL: это просто ссылка, открытая как web app.
    if (webApp?.url) {
      openLinkSafely(webApp.url, { inBrowser: true });
      return;
    }
    if (!chatId) {
      pushToast({ kind: 'error', message: 'Не удалось отправить нажатие боту' });
      return;
    }
    const key = `${row}:${col}`;
    setBusyKey(key);
    try {
      const res = await api.api.messageCallback(chatId, messageId, row, col);
      if (res?.text) pushToast({ kind: 'info', message: res.text });
    } catch {
      pushToast({ kind: 'error', message: 'Бот не ответил на нажатие' });
    } finally {
      setBusyKey((cur) => (cur === key ? null : cur));
    }
  };

  return (
    <View style={inlineStyles.wrap}>
      {rows.map((row, r) => (
        <View key={r} style={inlineStyles.row}>
          {row.map((btn, c) => {
            const busy = busyKey === `${r}:${c}`;
            return (
              <Pressable
                key={c}
                disabled={busy}
                onPress={() => void press(btn, r, c)}
                accessibilityRole="button"
                accessibilityLabel={btn.text}
                accessibilityState={{ busy, disabled: busy }}
                style={({ pressed }) => [
                  inlineStyles.btn,
                  { backgroundColor: pressed ? theme.surfacePressed : theme.accentSoft, borderColor: theme.accent },
                ]}
              >
                {busy ? (
                  <LottieLoader size={20} />
                ) : (
                  <Text style={[inlineStyles.text, { color: theme.accent }]} numberOfLines={1}>
                    {btn.text}
                  </Text>
                )}
              </Pressable>
            );
          })}
        </View>
      ))}
    </View>
  );
}

const inlineStyles = StyleSheet.create({
  wrap: { gap: 6, marginTop: 6 },
  row: { flexDirection: 'row', gap: 6 },
  btn: {
    flex: 1,
    height: 40,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
  },
  text: { fontSize: 13.5, fontWeight: '700' },
});

/**
 * Смешать два hex-токена темы: t=0 → a, t=1 → b. Нужен, чтобы собрать оттенки
 * «бумаги» чека из surface/accent, не заводя новых цветовых констант.
 */
function koinMix(a: string, b: string, t: number): string {
  const parse = (c: string) => {
    const m = /^#([0-9a-f]{6})$/i.exec(c);
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const ca = parse(a);
  const cb = parse(b);
  if (!ca || !cb) return b;
  const mixed = ca.map((v, i) => Math.round(v + (cb[i] - v) * t));
  return `#${mixed.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Koin-чек в пузыре (kind='koin_check'): сумма одной активации, остаток,
 * подпись, принявшие и кнопка «Принять». Header ведёт Hub (accepted/status),
 * поэтому после активации карточка оптимистично патчится и сверяется с
 * ответом API; realtime-событие message_check обновляет её у всех участников.
 */
function KoinCheckCard({ item, chatId, overlay = false }: { item: ViewMessage; chatId?: string; overlay?: boolean }) {
  const theme = useTheme();
  const qc = useQueryClient();
  const myUsername = useStore((s) => s.me?.username ?? '');
  const myUserId = useStore((s) => s.me?.id ?? '');
  const extCheck = (item as ViewMessageExt).check;
  const [check, setCheck] = React.useState<api.KoinCheckInfo | undefined>(extCheck);
  const [busy, setBusy] = React.useState(false);
  // Успешная активация: кнопка на пару секунд остаётся с галочкой, потом
  // уступает место строке «Вы активировали чек».
  const [justAccepted, setJustAccepted] = React.useState(false);
  const acceptedTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  React.useEffect(
    () => () => {
      if (acceptedTimer.current) clearTimeout(acceptedTimer.current);
    },
    [],
  );
  // Realtime/история приносят новый header — он важнее локального оптимизма.
  React.useEffect(() => setCheck(extCheck), [extCheck]);

  const accept = React.useCallback(async () => {
    if (!check || busy) return;
    const prev = check;
    const optimistic: api.KoinCheckInfo = {
      ...check,
      accepted: [
        ...check.accepted,
        { userId: 'me', username: myUsername || 'вы', amountMilli: check.amountMilli, at: new Date().toISOString() },
      ],
      acceptedCount: (check.acceptedCount ?? check.accepted.length) + 1,
    };
    setCheck(optimistic);
    setBusy(true);
    try {
      const res = await api.api.koinAcceptCheck(check.checkId);
      const next: api.KoinCheckInfo = res.check ?? {
        ...optimistic,
        status: res.burned ? 'burned' : optimistic.status,
        acceptedCount: res.accepted,
      };
      setCheck(next);
      setJustAccepted(true);
      if (acceptedTimer.current) clearTimeout(acceptedTimer.current);
      acceptedTimer.current = setTimeout(() => setJustAccepted(false), 1800);
      if (chatId) {
        qc.setQueriesData<any[]>({ queryKey: ['messages', chatId] }, (prevList) =>
          Array.isArray(prevList) ? prevList.map((m) => (m?.id === item.id ? { ...m, check: next } : m)) : prevList,
        );
      }
    } catch (e) {
      setCheck(prev); // откат оптимистичного патча
      useStore.getState().pushToast({ kind: 'error', message: api.koinErrorText(e) });
    } finally {
      setBusy(false);
    }
  }, [busy, check, chatId, item.id, myUsername, qc]);

  if (!check) {
    return (
      <Text style={[styles.text, { color: item.mine ? theme.onAccent : theme.textSecondary, fontStyle: 'italic' }]}>
        KOIN-чек
      </Text>
    );
  }

  // accepted[] — источник имён, acceptedCount может отставать (или быть больше
  // при удалённых аккаунтах): остаток считаем по максимуму обоих.
  const acceptedCount = Math.max(check.acceptedCount ?? 0, check.accepted.length);
  const remaining = Math.max(0, check.activations - acceptedCount);
  const burned = check.status === 'burned' || remaining === 0;
  // Просроченный, но ещё не обработанный джобой Hub чек не должен предлагать «Принять».
  const timeUp = Boolean(check.expiresAt) && new Date(check.expiresAt as string).getTime() <= Date.now();
  const refunded = check.status === 'expired';
  const expired = refunded || (!burned && timeUp);
  const alreadyAccepted = Boolean(myUserId) && check.accepted.some((a) => a.userId === myUserId);
  const canAccept = Boolean(chatId) && !overlay && !item.mine && !burned && !expired && !alreadyAccepted && !busy && !item.pending;
  // Бумага чека собирается из токенов темы: surface + мягкая примесь акцента.
  // Тёмная тема — глубокая тёплая подложка, светлая — кремовая бумага. Карточка
  // самодостаточна, поэтому читается и на акцентном «своём» пузыре, и на чужом.
  const primary = theme.textPrimary;
  const secondary = theme.textSecondary;
  const accent = theme.accent;
  const paper = koinMix(theme.surface, theme.accent, theme.dark ? 0.12 : 0.1);
  const paperBorder = koinMix(paper, theme.accent, theme.dark ? 0.32 : 0.4);
  // Пунктир отрыва: акцент заметнее на светлой бумаге, поэтому там доля выше.
  const perforation = koinMix(paper, theme.accent, theme.dark ? 0.5 : 0.66);
  const chip = theme.accentSoft;
  // Успешная активация на пару секунд окрашивает кнопку в success.
  const btnBg = justAccepted ? theme.success : accent;
  // В тёмной теме onAccent уже тёмный (акцент яркий), в светлой accent
  // средний по яркости и белый onAccent не проходит AA — берём чернила темы.
  const btnFg = theme.dark ? theme.onAccent : theme.textPrimary;
  const acceptedTotal = acceptedCount;

  return (
    <View style={[checkStyles.card, { backgroundColor: paper, borderColor: paperBorder }]}>
      {/* Шапка «чека»: монета, надпись и статус-пилюля. */}
      <View style={checkStyles.head}>
        <KoinCoin size={20} color={primary} fill={chip} />
        <Text style={[checkStyles.kicker, { color: primary }]}>KOIN-ЧЕК</Text>
        <View style={[checkStyles.statusPill, { backgroundColor: chip }]}>
          <View
            style={[
              checkStyles.statusDot,
              { backgroundColor: expired ? theme.warning : burned ? theme.danger : theme.success },
            ]}
          />
          <Text style={[checkStyles.status, { color: primary }]}>
            {expired ? 'истёк' : burned ? 'сгорел' : `${remaining} из ${check.activations}`}
          </Text>
        </View>
      </View>

      {/* Сумма одной активации: крупно, с монетой и юнитом. */}
      <View style={checkStyles.amountRow}>
        <KoinCoin size={26} color={primary} fill={chip} />
        <Text style={[checkStyles.amount, { color: primary }]} numberOfLines={1} adjustsFontSizeToFit>
          {api.formatKoin(check.amountMilli)}
        </Text>
        <Text style={[checkStyles.unit, { color: secondary }]}>KOIN</Text>
        {check.activations > 1 ? (
          <Text style={[checkStyles.mult, { color: secondary }]}>× {check.activations}</Text>
        ) : null}
      </View>

      {check.text ? (
        <Text style={[checkStyles.note, { color: primary }]} numberOfLines={4}>
          {check.text}
        </Text>
      ) : null}

      {/* Перфорация чека: пунктирный отрыв. */}
      <View style={[checkStyles.perforation, { borderTopColor: perforation }]} />

      <View style={checkStyles.bottomRow}>
        {check.accepted.length ? (
          <View
            style={checkStyles.acceptors}
            accessible
            accessibilityLabel={`Активировали: ${check.accepted.map((a) => a.username || 'участник').join(', ')}${acceptedTotal > check.accepted.length ? ` и ещё ${acceptedTotal - check.accepted.length}` : ''}`}
          >
            {check.accepted.slice(0, 4).map((a, i) => (
              <View key={a.userId} style={[checkStyles.avatarSlot, i > 0 ? { marginLeft: -7 } : null, { borderColor: paper }]}>
                <Avatar name={a.username || '?'} size={22} radius={11} />
              </View>
            ))}
            {acceptedTotal > 4 ? (
              <Text style={[checkStyles.moreText, { color: secondary }]}>+{acceptedTotal - 4}</Text>
            ) : null}
          </View>
        ) : (
          <Text style={[checkStyles.foot, { color: secondary }]}>
            {item.mine ? 'Ждёт активации участников' : 'Ещё никто не принял'}
          </Text>
        )}
        {remaining > 0 && !expired ? (
          <View style={[checkStyles.remainingPill, { backgroundColor: chip }]}>
            <Ionicons name="layers-outline" size={11} color={primary} />
            <Text style={[checkStyles.remainingText, { color: primary }]}>Осталось {remaining}</Text>
          </View>
        ) : null}
      </View>

      {canAccept || busy || justAccepted ? (
        <Pressable
          onPress={() => void accept()}
          disabled={busy || justAccepted}
          accessibilityRole="button"
          accessibilityLabel={`Принять ${api.formatKoin(check.amountMilli)}`}
          accessibilityState={{ disabled: busy || justAccepted, busy }}
          style={({ pressed }) => [
            checkStyles.acceptBtn,
            { backgroundColor: btnBg, opacity: busy ? 0.7 : pressed ? 0.85 : 1 },
          ]}
        >
          {busy ? (
            <LottieLoader size={20} color={btnFg} mutedColor={btnFg} />
          ) : justAccepted ? (
            <MotiView
              from={{ scale: 0.6, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={motion.spring}
              style={checkStyles.acceptInner}
            >
              <Ionicons name="checkmark-circle" size={18} color={btnFg} />
              <Text style={[checkStyles.acceptText, { color: btnFg }]}>Активирован</Text>
            </MotiView>
          ) : (
            <View style={checkStyles.acceptInner}>
              <KoinCoin size={17} color={btnFg} />
              <Text style={[checkStyles.acceptText, { color: btnFg }]}>
                Принять {api.formatKoin(check.amountMilli)}
              </Text>
            </View>
          )}
        </Pressable>
      ) : alreadyAccepted && !burned && !expired ? (
        <Text style={[checkStyles.foot, { color: secondary }]}>Вы активировали чек</Text>
      ) : null}

      {refunded ? (
        <Text style={[checkStyles.foot, { color: secondary }]}>Неактивированный остаток вернулся создателю</Text>
      ) : expired ? (
        <Text style={[checkStyles.foot, { color: secondary }]}>Срок чека истёк</Text>
      ) : null}
    </View>
  );
}

/** Монета KOIN: круг с буквой K, в цветах темы (отдельного ассета монеты нет). */
function KoinCoin({ size, color, fill }: { size: number; color: string; fill?: string }) {
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        borderWidth: Math.max(1, size * 0.08),
        borderColor: color,
        backgroundColor: fill ?? 'transparent',
        alignItems: 'center',
        justifyContent: 'center',
      }}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Text style={{ color, fontSize: size * 0.52, fontWeight: '900', lineHeight: size * 0.62 }}>K</Text>
    </View>
  );
}

/** Иконка этапа отправки: часы → передача → одна галочка → две галочки. */
type SendIconKind = 'clock' | 'upload' | 'check' | 'check-done' | 'error';

const SEND_ICON_NAME: Record<SendIconKind, React.ComponentProps<typeof Ionicons>['name']> = {
  clock: 'time-outline',
  upload: 'cloud-upload-outline',
  check: 'checkmark',
  'check-done': 'checkmark-done',
  error: 'alert-circle',
};

function sendIconKind(status: SendStatusView): SendIconKind {
  if (status.failed) return 'error';
  switch (status.stage) {
    case 'read':
      return 'check-done';
    case 'delivered':
      return 'check';
    case 'hub':
    case 'sending':
      return 'upload';
    default:
      return 'clock';
  }
}

/**
 * Слот статуса отправки ФИКСИРОВАННОГО размера: иконки сменяют друг друга
 * пружиной (морф без скачка ширины строки меты), а не просто переключаются.
 * Пока идёт передача — мини-Lottie с вращающейся дугой (индетерминированный
 * прогресс, когда сегментного прогресса нет). Ошибка красная; если есть
 * onRetry, слот становится кнопкой повтора.
 */
function SendStatusIcon({
  status,
  color,
  readColor,
  size = 14,
  onRetry,
  mesh,
}: {
  status: SendStatusView;
  color: string;
  readColor: string;
  size?: number;
  onRetry?: () => void;
  /** Идёт реальная передача через kMesh: только тогда подпись говорит о kMesh. */
  mesh?: boolean;
}) {
  const theme = useTheme();
  const reduced = useEffectiveReduceMotion();
  const kind = sendIconKind(status);
  const [shown, setShown] = React.useState<SendIconKind>(kind);
  const [leaving, setLeaving] = React.useState<SendIconKind | null>(null);
  const enter = useSharedValue(1);
  const leave = useSharedValue(0);

  React.useEffect(() => {
    if (kind === shown) return undefined;
    if (reduced) {
      setShown(kind);
      setLeaving(null);
      return undefined;
    }
    setLeaving(shown);
    setShown(kind);
    enter.value = 0;
    leave.value = 0;
    enter.value = withSpring(1, { damping: 13, stiffness: 240, mass: 0.5 });
    leave.value = withSpring(1, { damping: 17, stiffness: 260, mass: 0.5 });
    const timer = setTimeout(() => setLeaving(null), 420);
    return () => clearTimeout(timer);
  }, [kind, shown, reduced, enter, leave]);

  const enterStyle = useAnimatedStyle(() => ({
    opacity: enter.value,
    transform: [{ translateY: (1 - enter.value) * 5 }, { scale: 0.7 + enter.value * 0.3 }],
  }));
  const leaveStyle = useAnimatedStyle(() => ({
    opacity: Math.max(0, 1 - leave.value),
    transform: [{ translateY: -4 * leave.value }, { scale: 1 - leave.value * 0.25 }],
  }));
  const tint = (k: SendIconKind): string =>
    k === 'error' ? theme.danger : k === 'check-done' ? readColor : color;

  // Этап передачи рисует мини-Lottie (та же площадь слота), остальные этапы -
  // прежние статичные иконки. Уходящая иконка всегда статична: она гаснет.
  const renderIcon = (k: SendIconKind, animated: boolean) =>
    k === 'upload' ? (
      <SendLoading size={size} color={tint(k)} accent={theme.accent} play={animated} />
    ) : (
      <Ionicons name={SEND_ICON_NAME[k]} size={size} color={tint(k)} />
    );

  const content = (
    <>
      {leaving ? (
        <Reanimated.View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, styles.statusIconCenter, leaveStyle]}
        >
          {renderIcon(leaving, false)}
        </Reanimated.View>
      ) : null}
      <Reanimated.View style={enterStyle}>
        {renderIcon(shown, kind === 'upload')}
      </Reanimated.View>
    </>
  );

  const label = status.failed
    ? 'Не отправлено'
    : status.stage === 'read'
      ? 'Прочитано'
      : status.stage === 'delivered'
        ? 'Доставлено'
        : status.stage === 'hub'
          ? (mesh ? 'Передано на шлюз, ждём подтверждения Hub' : 'Отправлено, ждём подтверждения Hub')
          : status.stage === 'sending'
            ? (mesh ? 'Передаётся по kMesh' : 'Отправляется')
            : 'В очереди на отправку';

  if (onRetry) {
    return (
      <Pressable
        onPress={onRetry}
        accessibilityRole="button"
        accessibilityLabel={`${label}, повторить отправку`}
        hitSlop={6}
        style={({ pressed }) => [styles.statusIconSlot, { opacity: pressed ? 0.6 : 1 }]}
      >
        {content}
      </Pressable>
    );
  }
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label} style={styles.statusIconSlot}>
      {content}
    </View>
  );
}

function MessageBubbleBase({
  item,
  group = 'single',
  onCopy,
  onReply,
  onDelete,
  onOpenMenu,
  quoted,
  onQuotePress,
  highlight = '',
  highlightActive,
  flash,
  onReactionPress,
  onEditedPress,
  onAvatarPress,
  onOpenComments,
  commentsCount,
  moduleOnline,
  avatar,
  uploadProgress,
  uploadStage,
  localPreview,
  onRetryUpload,
  onCancelUpload,
  failed,
  role,
  asChannelTitle,
  secret,
  viewsCount,
  post = false,
  overlay = false,
  onDoubleTap,
  chatId,
  animateEnter = false,
  onForwardOriginPress,
}: {
  item: ViewMessage;
  group?: BubbleGroup;
  /**
   * Устарело: раньше включало размытую подложку для своих сообщений в личных
   * чатах. Теперь палитра пузыря одна во всех чатах (bubbleTokens), проп
   * принимается ради совместимости вызовов и ни на что не влияет.
   */
  plate?: boolean;
  onCopy: (text: string) => void;
  onReply: () => void;
  onDelete: () => void;
  /** Кастомное меню (долгое нажатие). Если не задано — системный Alert. */
  onOpenMenu?: (frame: { x: number; y: number; width: number; height: number }) => void;
  quoted?: QuotedMessage | null;
  onQuotePress?: () => void;
  /** Поисковый запрос для подсветки совпадений. */
  highlight?: string;
  /** Текущее совпадение — пузырь получает акцентную рамку. */
  highlightActive?: boolean;
  /** Короткая вспышка фона для нового входящего сообщения. */
  flash?: boolean;
  onReactionPress?: (emoji: string) => void;
  /** Тап по маркеру «изменено» (только свои сообщения) — история правок. */
  onEditedPress?: () => void;
  /** Тап по аватару отправителя (только для входящих) открывает профиль. */
  onAvatarPress?: () => void;
  /** Посты канала: открыть обсуждение под сообщением. */
  onOpenComments?: () => void;
  /** Число комментариев под постом канала. */
  commentsCount?: number;
  /** Онлайн-узел отправителя (оранжевое кольцо на аватаре). */
  /** Онлайн-модуль отправителя (зелёное кольцо на аватаре). */
  moduleOnline?: boolean;
  avatar?: { objectId: string; key: string; mime: string } | null;
  /** Оптимистичная отправка: общий прогресс 0..1. */
  uploadProgress?: number;
  /** Текущий этап загрузки. */
  uploadStage?: 'compress' | 'encrypt' | 'upload' | 'register' | null;
  /** Локальный data URI превью до загрузки/расшифровки. */
  localPreview?: string;
  /** Повторить неудачную отправку медиа. */
  onRetryUpload?: () => void;
  /** Отменить загрузку/убрать неудачное сообщение. */
  onCancelUpload?: () => void;
  /** Явный флаг ошибки отправки (иначе берётся item.failed). */
  failed?: boolean;
  /** Роль отправителя в чате — определяет цвет имени. */
  role?: string | null;
  /** Пост «от имени канала»: вместо автора показываем название канала. */
  asChannelTitle?: string | null;
  /** Секретный чат: скрываем копирование в меню. */
  secret?: boolean;
  /** Просмотры поста канала. */
  viewsCount?: number;
  /** Канал: сообщение — пост по центру экрана со скруглением со всех сторон. */
  post?: boolean;
  /** Копия в оверлее удержания: текст можно выделять, долгое нажатие и жесты отключены. */
  overlay?: boolean;
  /** Двойное нажатие — быстрая реакция. */
  onDoubleTap?: () => void;
  /** Чат сообщения: нужен опросу (kind='poll') для vote/close. */
  chatId?: string;
  /**
   * Въездная анимация — только у свежеприбывших в хвост после открытия чата
   * (флаг вычисляет rows-деривация экрана чата). По умолчанию false: пузырь
   * сразу в финальном состоянии — история и рециклинг FlashList не переигрывают въезд.
   * Копия в HoldOverlay флаг не получает: там анимирует сам оверлей.
   */
  animateEnter?: boolean;
  /**
   * Тап по шапке «Переслано от…»: переход к источнику, если экран умеет
   * его разрешить (from_id может быть и чатом, и пользователем).
   */
  onForwardOriginPress?: (fromId: string) => void;
}) {
  const theme = useTheme();
  // Effective: системный reduced-motion ИЛИ облегчённый режим (perf). Один
  // zustand-селектор вместо AccessibilityInfo-подписки на каждый пузырь списка.
  const reduced = useEffectiveReduceMotion();
  const ext = item as ViewMessageExt;
  // Локальное превью запоминаем: после подтверждения сервером проп localPreview
  // исчезает, но картинка не должна мигать/пропадать до расшифровки файла.
  const [cachedPreview, setCachedPreview] = React.useState<string | undefined>(localPreview);
  React.useEffect(() => {
    if (localPreview) setCachedPreview(localPreview);
  }, [localPreview]);
  const flashAnim = React.useRef(new Animated.Value(0)).current;
  // Подтверждение своего сообщения: короткая зелёная вспышка после доставки.
  const confirmAnim = React.useRef(new Animated.Value(0)).current;
  const prevDelivered = React.useRef(item.delivered);
  const isFailed = failed ?? item.failed;
  // Лёгкое сжатие пузыря только на время нажатия.
  const pressScale = React.useRef(new Animated.Value(1)).current;
  // Свайп влево — быстрый ответ. Всё на UI-потоке, без setState в движении.
  const swipeX = useSharedValue(0);
  const swipeStyle = useAnimatedStyle(() => ({ transform: [{ translateX: swipeX.value }] }));
  // Двойной тап = быстрая реакция: пружинный pulse пузыря + взрыв сердечек при добавлении ❤️.
  const pulseScale = useSharedValue(1);
  const pulseStyle = useAnimatedStyle(() => ({ transform: [{ scale: pulseScale.value }] }));
  const [heartBurstKey, setHeartBurstKey] = React.useState(0);
  const replyIconStyle = useAnimatedStyle(() => ({
    opacity: Math.min(1, Math.max(0, -swipeX.value / 45)),
    transform: [{ scale: 0.8 + Math.min(0.2, Math.max(0, -swipeX.value / 250)) }],
  }));
  const replyHaptic = React.useCallback(() => {
    if (Platform.OS === 'web') return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
  }, []);
  const replyGesture = React.useMemo(
    () =>
      // Только влево: жест ответа раньше активировался и вправо и перехватывал
      // касание у левого края, из-за чего нативный свайп-назад срабатывал через раз.
      Gesture.Pan()
        .activeOffsetX(-15)
        .failOffsetY([-10, 10])
        .onUpdate((event) => {
          if (event.translationX < 0) {
            const raw = Math.max(-96, event.translationX * 0.62);
            swipeX.value = raw > -8 ? 0 : raw;
          }
        })
        .onEnd(() => {
          if (swipeX.value <= -54) {
            runOnJS(replyHaptic)();
            runOnJS(onReply)();
          }
          swipeX.value = withSpring(0, { damping: 20, stiffness: 240, mass: 0.6 });
        }),
    [onReply, replyHaptic, swipeX],
  );

  // Telegram-стиль: при удержании сообщение приподнимается, а меню actions
  // появляется под ним (анимает MessageActionSheet в тот же момент).
  const bubbleRef = React.useRef<View>(null);
  const holdY = React.useRef(new Animated.Value(0)).current;
  const setHeld = React.useCallback((held: boolean) => {
    Animated.spring(holdY, {
      toValue: held && !reduced ? -12 : 0,
      damping: motion.pressSpring.damping,
      stiffness: motion.pressSpring.stiffness,
      useNativeDriver: true,
    }).start();
  }, [holdY, reduced]);

  const setPressed = React.useCallback(
    (pressed: boolean) => {
      if (reduced) {
        pressScale.setValue(pressed ? 0.99 : 1);
        return;
      }
      Animated.spring(pressScale, {
        toValue: pressed ? 0.99 : 1,
        damping: motion.pressSpring.damping,
        stiffness: motion.pressSpring.stiffness,
        mass: motion.pressSpring.mass,
        useNativeDriver: true,
      }).start();
    },
    [pressScale, reduced],
  );

  // Новое входящее — короткая вспышка акцентным фоном.
  React.useEffect(() => {
    if (!flash || reduced) return;
    flashAnim.setValue(1);
    // opacity поддерживается native driver: анимация целиком на UI-потоке.
    Animated.timing(flashAnim, { toValue: 0, duration: 1300, useNativeDriver: true }).start();
  }, [flash, flashAnim, reduced]);

  // Своё сообщение подтвердилось сервером — мягкий зелёный pulse.
  React.useEffect(() => {
    if (item.mine && item.delivered && !prevDelivered.current && !reduced) {
      confirmAnim.setValue(0.55);
      Animated.timing(confirmAnim, { toValue: 0, duration: 900, useNativeDriver: true }).start();
    }
    prevDelivered.current = item.delivered;
  }, [item.mine, item.delivered, reduced, confirmAnim]);

  const previewUri = localPreview ?? cachedPreview;
  const kmeshTotal = (item as { kmeshTotal?: number }).kmeshTotal;
  const kmeshLabel = (item as { kmeshLabel?: string }).kmeshLabel;
  const unsynced = Boolean((item as { unsynced?: boolean }).unsynced);
  const viaModule = useStore((s) => !s.transportOnline && Boolean(s.transportModule || s.transportDirectPeer));
  // Единый монотонный статус (sendQueue): поздние события не откатывают этап,
  // подпись и заливка двигаются только вперёд.
  const sendStatus = item.mine ? deriveSendStatus(item) : null;
  // Заливку и подпись показываем только на реальном kMesh-пути: обычная
  // HTTP-отправка остаётся с одними часиками. На web kMesh не существует вовсе:
  // устаревший kmeshLabel из кэша/очереди не должен рисовать «kMesh · передаётся».
  const meshPossible = Platform.OS !== 'web';
  const meshSending = Boolean(meshPossible && item.mine && item.pending && (kmeshTotal || kmeshLabel || viaModule));
  const mesh = meshSending && sendStatus
    ? { progress: sendStatus.progress, caption: sendStatus.caption ?? 'передаётся' }
    : null;
  const uploading = item.mine && item.pending && (uploadStage != null || (uploadProgress != null && uploadProgress < 1));
  const progressPct = Math.round(Math.max(0, Math.min(1, uploadProgress ?? 0)) * 100);
  const asChannel = Boolean(ext.asChannel || asChannelTitle);
  // Голосовое в пути: заливка волны по ходу передачи (kMesh или сеть); при ошибке — повтор по нажатию.
  const isVoiceFile = (item.file?.mime ?? '').startsWith('audio/') && (item.file?.name ?? '').toLowerCase().startsWith('voice-');
  const voiceTransfer: VoiceTransfer | null =
    item.kind === 'media' && item.mine && isVoiceFile
      ? isFailed && onRetryUpload
        ? { progress: 0, caption: '', failed: true, onRetry: onRetryUpload }
        : mesh
          ? { progress: mesh.progress, caption: `kMesh · ${mesh.caption}` }
          : uploading
            ? { progress: Math.max(0.04, progressPct / 100), caption: uploadStage ? STAGE_LABEL[uploadStage] : 'отправка' }
            : null
      : null;

  const menu = () => {
    const buttons: { text: string; onPress?: () => void; style?: 'destructive' | 'cancel' }[] = [];
    // Секретный чат выглядит как обычный — копирование доступно везде.
    buttons.push({ text: 'Копировать', onPress: () => onCopy(item.text ?? '') });
    buttons.push({ text: 'Ответить', onPress: onReply });
    if (item.mine) buttons.push({ text: 'Удалить', style: 'destructive', onPress: onDelete });
    buttons.push({ text: 'Отмена', style: 'cancel' });
    Alert.alert('Сообщение', undefined, buttons);
  };

  // Единая палитра пузыря для всех типов чатов (bubbleTokens): свои сообщения —
  // мягкий акцентный оттенок поверхности, чужие и посты каналов — нейтральная
  // поверхность. Отдельных «стеклянных» схем по платформам больше нет.
  const palette = bubblePalette(theme, { mine: item.mine, post });
  // Псевдонимы прежних имён: текст на своём пузыре теперь обычного цвета темы.
  const onMine = palette.text;
  const mineSub = palette.meta;
  const tickSent = palette.tickSent;
  const tickRead = palette.tickRead;
  // GIF без подписи: без фона и обводки (как стикер).
  // Без пузыря рисуются ТОЛЬКО GIF-файлы (явный признак gif или настоящий image/gif), а не любое одиночное фото.
  const gifFile = item.kind === 'media' ? item.file ?? item.files?.[0] : null;
  const forwardShown = item.forward && !item.forward.hidden ? item.forward : null;
  const bare = Boolean(
    item.kind === 'media' && !item.text && !item.caption && !forwardShown && gifFile && isGifFile(gifFile) && (item.files?.length ?? 1) <= 1,
  );
  const bubbleColor = palette.background;
  const first = group === 'single' || group === 'first';
  const last = group === 'single' || group === 'last';
  // Скругления: свободные углы 16, стыки группы 6 (Telegram-style «хвост»).
  const R = BUBBLE_RADIUS;
  const r = BUBBLE_RADIUS_JOINED;

  const radii = post
    ? {
        borderTopLeftRadius: R,
        borderTopRightRadius: R,
        borderBottomLeftRadius: R,
        borderBottomRightRadius: R,
      }
    : item.mine
      ? {
          borderTopLeftRadius: R,
          borderBottomLeftRadius: R,
          borderTopRightRadius: first ? R : r,
          borderBottomRightRadius: last ? R : r,
        }
      : {
          borderTopRightRadius: R,
          borderBottomRightRadius: R,
          borderTopLeftRadius: first ? R : r,
          borderBottomLeftRadius: last ? R : r,
        };

  const reactions = ext.reactions ?? [];
  // Свёрнутый оригинал после перевода: состояние привязано к id сообщения,
  // иначе FlashList перенёс бы его на соседний пузырь при рециклинге.
  const [hiddenOriginal, setHiddenOriginal] = React.useState<{ id: string; hidden: boolean }>({ id: '', hidden: false });
  const originalHidden = !overlay && hiddenOriginal.id === item.id && hiddenOriginal.hidden;
  const setOriginalHidden = React.useCallback(
    (hidden: boolean) => {
      setHiddenOriginal((prev) => (prev.id === item.id && prev.hidden === hidden ? prev : { id: item.id, hidden }));
    },
    [item.id],
  );
  // Кнопки — только у чужих (ботовых) сообщений; Hub срезает их у остальных.
  const inlineRows: InlineButton[][] = !item.mine
    ? (ext.inlineButtons ?? parseInlineButtons((item as unknown as { header?: unknown }).header) ?? [])
    : [];

  // Двойной тап: переключаем ❤️ через тот же путь, что и реакции из меню (onDoubleTap у вызывающего).
  // Сердечки летят только при добавлении реакции; pulse — всегда (кроме reduced-motion/оверлея).
  const handleDoubleTap = React.useCallback(() => {
    if (overlay || !onDoubleTap) return;
    const addingHeart = !reactions.some((r) => r.emoji === '❤️' && r.mine);
    onDoubleTap();
    replyHaptic();
    if (reduced) return;
    pulseScale.value = withSequence(
      withSpring(1.1, { damping: 11, stiffness: 320, mass: 0.5 }),
      withSpring(1, { damping: 16, stiffness: 260, mass: 0.6 }),
    );
    if (addingHeart) setHeartBurstKey((k) => k + 1);
  }, [overlay, onDoubleTap, reactions, reduced, pulseScale, replyHaptic]);

  // Double-tap ❤️ висит только на текстовой/служебной части пузыря: верхний сегмент
  // (имя/пересылка/цитата/текст/опрос/подпись к медиа) и нижний (подпись/мета-строка),
  // объявлен simultaneous со свайпом-ответом внешнего детектора: свайп не блокируется
  // ожиданием второго тапа, а тап не срабатывает при движении (maxDistance). Медиа-часть
  // пузыря детекторами НЕ накрыта: одиночные тапы по медиа (открыть фото, play голосового,
  // подготовить видео, скачать документ) срабатывают сразу, без задержки под двойной тап,
  // а двойной тап по самому медиа реакцию не даёт (принятый компромисс). Долгое нажатие
  // при этом остаётся на всём пузыре (Pressable ниже), включая медиа. В оверлее
  // (выделение текста на web) жесты отключены полностью.
  const [doubleTapTopGesture, doubleTapBottomGesture] = React.useMemo(() => {
    const make = () =>
      Gesture.Tap()
        .numberOfTaps(2)
        .maxDuration(300)
        .maxDelay(350)
        .maxDistance(24)
        .shouldCancelWhenOutside(true)
        .enabled(!overlay && Boolean(onDoubleTap))
        .simultaneousWithExternalGesture(replyGesture)
        .onEnd((_event, success) => {
          if (success) runOnJS(handleDoubleTap)();
        });
    return [make(), make()];
  }, [handleDoubleTap, overlay, onDoubleTap, replyGesture]);

  const senderColor = asChannel ? theme.accent : roleColor(theme, role);
  const senderName = asChannel ? asChannelTitle ?? 'Канал' : item.senderUsername;
  const showAvatar = !item.mine && (Boolean(onAvatarPress) || asChannel);

  return (
    <GestureDetector gesture={replyGesture}>
      <View style={styles.swipeWrap}>
        <Reanimated.View style={[styles.swipeReplyIcon, replyIconStyle]} pointerEvents="none">
          <Ionicons name="arrow-undo" size={18} color={theme.accent} />
        </Reanimated.View>
        <Reanimated.View style={swipeStyle}>
    <MotiView
      // Въезд считает чат-экран (animateEnterFor + шабринг Row): рециклинг
      // FlashList не наследует true, поэтому старые строки не переигрывают вход.
      from={reduced || !animateEnter ? { opacity: 1, translateY: 0 } : { opacity: 0, translateY: item.mine ? 14 : 8 }}
      animate={{ opacity: 1, translateY: 0 }}
      transition={reduced || !animateEnter ? { type: 'timing', duration: 0 } : motion.enterSpring}
      style={[
        styles.row,
        item.mine && !post && styles.rowMine,
        { marginTop: first ? BUBBLE_ROW_MARGIN_FIRST : BUBBLE_ROW_MARGIN_NEXT },
      ]}
    >
      {showAvatar ? (
        first ? (
          <Pressable
            onPress={onAvatarPress}
            disabled={!onAvatarPress}
            accessibilityRole="button"
            accessibilityLabel={`Профиль ${senderName}`}
            hitSlop={4}
            style={({ pressed }) => [styles.avatarBtn, { opacity: pressed ? 0.7 : 1 }]}
          >
            <Avatar
              name={senderName || '?'}
              size={28}
              moduleOnline={moduleOnline}
              avatar={asChannel ? null : avatar}
            />
            {asChannel ? (
              <View style={[styles.megaphoneBadge, { backgroundColor: theme.accent }]}>
                <Ionicons name="megaphone" size={8} color={theme.onAccent} />
              </View>
            ) : null}
          </Pressable>
        ) : (
          <View style={styles.avatarSpacer} />
        )
      ) : null}
      <Animated.View
        style={{
          maxWidth: post ? '100%' : showAvatar ? '78%' : '86%',
          // В посте с аватаром ширина строки делится: пузырь не должен вылезать за панель.
          flexShrink: 1,
          transform: [{ scale: pressScale }, { translateY: holdY }],
        }}
      >
        <Reanimated.View style={pulseStyle}>
        <Pressable
          ref={bubbleRef}
          disabled={overlay}
          onLongPress={overlay ? undefined : () => {
            // Замеряем ДО подъёма — якорь должен быть реальным кадром сообщения.
            bubbleRef.current?.measureInWindow((x, y, width, height) => {
              setHeld(true);
              if (onOpenMenu) onOpenMenu({ x, y, width, height });
              else menu();
              setTimeout(() => setHeld(false), 900);
            });
            if (!bubbleRef.current) {
              setHeld(true);
              if (onOpenMenu) onOpenMenu({ x: 0, y: 120, width: 320, height: 60 });
              else menu();
              setTimeout(() => setHeld(false), 900);
            }
          }}
          onPressIn={overlay ? undefined : () => setPressed(true)}
          onPressOut={overlay ? undefined : () => { setPressed(false); setHeld(false); }}
          delayLongPress={400}
          {...(Platform.OS === 'web'
            ? { onContextMenu: (e: { preventDefault: () => void }) => e.preventDefault() }
            : null)}
          accessibilityRole="button"
          accessibilityLabel={
            (item.mine
              ? `Моё сообщение, долгое нажатие меню, ${fmtTime(item.createdAt)}`
              : `Сообщение от ${senderName}, долгое нажатие меню`) +
            (!overlay && onDoubleTap ? ', двойное нажатие — реакция ❤️' : '')
          }
          accessibilityHint="Долгое нажатие — действия с сообщением"
          style={({ pressed }) => [
            styles.bubble,
            Platform.OS === 'web' && !overlay ? styles.webNoSelect : null,
            radii,
            {
              backgroundColor: bare ? 'transparent' : pressed ? palette.pressed : bubbleColor,
              borderColor: highlightActive ? theme.accent : palette.border,
              borderWidth: highlightActive ? 1.5 : bare ? 0 : 1,
              // Пришло или ушло напрямую по kMesh: сервер ещё не видел — пунктирная рамка.
              ...(unsynced && !highlightActive ? { borderStyle: 'dashed' as const, borderColor: theme.warning, borderWidth: 1.5 } : null),
            },
            first && styles.bubbleFirst,
            item.kind === 'media' && styles.bubbleMedia,
            mesh ? { overflow: 'hidden' } : null,
          ]}
        >
          {mesh ? <KmeshFill progress={mesh.progress} color={tickRead} /> : null}
          {/* Вспышка нового входящего поверх пузыря */}
          <Animated.View
            pointerEvents="none"
            style={[
              StyleSheet.absoluteFill,
              { ...radii, backgroundColor: theme.accentSoft, opacity: flashAnim },
            ]}
          />
          {/* Подтверждение своего сообщения (доставлено) */}
          <Animated.View
            pointerEvents="none"
            style={[
              StyleSheet.absoluteFill,
              { ...radii, backgroundColor: theme.successSoft, opacity: confirmAnim },
            ]}
          />

          <GestureDetector gesture={doubleTapTopGesture}>
          <View>
          {first && !item.mine ? (
            <View style={styles.whoRow}>
              {asChannel ? <Ionicons name="megaphone" size={12} color={senderColor} /> : null}
              <Text style={[styles.who, { color: senderColor }]} numberOfLines={1}>
                {senderName}
              </Text>
            </View>
          ) : null}

          {forwardShown ? (
            <ForwardHeader
              name={forwardShown.from_name}
              fromId={forwardShown.from_id}
              onPress={onForwardOriginPress}
              color={palette.link}
            />
          ) : null}

          {quoted || ext.replyTo ? (
            <Pressable
              onPress={onQuotePress}
              accessibilityRole="button"
              accessibilityLabel="Перейти к сообщению, на которое ответили"
              style={({ pressed }) => [
                styles.quote,
                {
                  borderLeftColor: theme.accent,
                  backgroundColor: palette.quote,
                  opacity: pressed && onQuotePress ? 0.7 : 1,
                },
              ]}
            >
              <Text style={[styles.quoteName, { color: palette.link }]} numberOfLines={1}>
                {quoted?.username ?? 'Ответ'}
              </Text>
              <Text style={[styles.quoteText, { color: palette.meta }]} numberOfLines={2}>
                {quoted?.text || 'Сообщение'}
              </Text>
            </Pressable>
          ) : null}

          {item.kind === 'poll' ? (
            <PollMessage item={item} chatId={chatId} overlay={overlay} />
          ) : item.kind === 'koin_check' ? (
            <KoinCheckCard item={item} chatId={chatId} overlay={overlay} />
          ) : item.kind === 'media' ? null : item.text ? (
            originalHidden ? null : (
              richText(
                item.text,
                highlight,
                item.mine ? onMine : theme.textPrimary,
                theme.accent,
                theme.accentSoft,
                item.mine,
                overlay && !secret,
              )
            )
          ) : (
            <Text style={[styles.text, { color: item.mine ? onMine : theme.textSecondary, fontStyle: 'italic' }]}>🔒 Зашифрованное сообщение</Text>
          )}
          </View>
          </GestureDetector>

          {/* Перевод текстового сообщения: автоперевод входящих или кнопка «Перевести». */}
          {item.kind === 'text' && item.id && item.text ? (
            <TranslateBlock
              messageId={item.id}
              text={item.text}
              mine={item.mine}
              blocked={Boolean(overlay || secret || ext.scheme === 'e2e')}
              originalHidden={originalHidden}
              onOriginalHiddenChange={setOriginalHidden}
            />
          ) : null}

          {item.kind === 'media' ? (
            <View>
              {item.files && item.files.length > 1
                ? item.files.map((f, idx) => (
                    <MediaMessage
                      key={f.id || idx}
                      item={{ ...item, file: f }}
                      previewUri={idx === 0 ? previewUri : undefined}
                      uploading={uploading}
                      progressPct={progressPct}
                      stageLabel={uploadStage ? STAGE_LABEL[uploadStage] : null}
                      replyGesture={replyGesture}
                    />
                  ))
                : (
                    <MediaMessage
                      item={item}
                      previewUri={previewUri}
                      uploading={uploading}
                      progressPct={progressPct}
                      stageLabel={uploadStage ? STAGE_LABEL[uploadStage] : null}
                      transfer={voiceTransfer}
                      replyGesture={replyGesture}
                    />
                  )}
            </View>
          ) : null}

          <GestureDetector gesture={doubleTapBottomGesture}>
          <View>
          {/* Подпись медиа: под вложением, как в Telegram (текст медиа-сообщения). */}
          {item.kind === 'media' && item.text && !(item.longRef && !item.file) ? (
            <View style={{ marginTop: 5, paddingHorizontal: 7 }}>
              {richText(
                item.text,
                highlight,
                item.mine ? onMine : theme.textPrimary,
                theme.accent,
                theme.accentSoft,
                item.mine,
                overlay && !secret,
              )}
            </View>
          ) : null}
          {/* Подпись пользователя к пересылке: отдельным блоком под содержимым оригинала (его текстом/подписью). */}
          {item.caption ? (
            <View
              style={{
                marginTop: 6,
                ...(item.text ? { paddingTop: 6, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.line } : null),
              }}
            >
              {richText(
                item.caption,
                highlight,
                item.mine ? onMine : theme.textPrimary,
                theme.accent,
                theme.accentSoft,
                item.mine,
                overlay && !secret,
              )}
            </View>
          ) : null}

          {/* Тонкий прогресс-бар внизу пузыря во время загрузки */}
          {item.mine && item.pending && uploadProgress != null && uploadProgress < 1 ? (
            <View style={[styles.progressTrack, { backgroundColor: item.mine ? 'rgba(0,0,0,0.18)' : theme.line }]}>
              <View
                style={[
                  styles.progressFill,
                  { width: `${Math.max(4, progressPct)}%`, backgroundColor: theme.accent },
                ]}
              />
            </View>
          ) : null}

          {item.mine && uploading && onCancelUpload ? (
            <Pressable onPress={onCancelUpload} accessibilityRole="button" accessibilityLabel="Отменить загрузку" hitSlop={6} style={styles.cancelRow}>
              <Text style={{ color: item.mine ? mineSub : theme.textSecondary, fontSize: 11, fontWeight: '700' }}>
                Отмена
              </Text>
            </Pressable>
          ) : null}

          {/* Ошибка оптимистичной отправки: повторить/убрать */}
          {isFailed && item.mine && (onRetryUpload || onCancelUpload) ? (
            <View style={styles.failRow}>
              <Ionicons name="alert-circle" size={13} color={theme.danger} />
              <Text style={[styles.failText, { color: theme.danger }]}>Ошибка отправки</Text>
              {onRetryUpload ? (
                <Pressable onPress={onRetryUpload} accessibilityRole="button" accessibilityLabel="Повторить отправку" hitSlop={6}>
                  <Text style={[styles.failAction, { color: theme.accent }]}>Повторить</Text>
                </Pressable>
              ) : null}
              {onCancelUpload ? (
                <Pressable onPress={onCancelUpload} accessibilityRole="button" accessibilityLabel="Убрать сообщение" hitSlop={6}>
                  <Text style={[styles.failAction, { color: theme.textSecondary }]}>Отмена</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}

          {bare ? null : (
          <View style={styles.metaRow}>
            {unsynced ? (
              <>
                <Ionicons name="cloud-offline-outline" size={11} color={theme.warning} />
                <Text style={[styles.meta, { color: theme.warning }]}>только kMesh</Text>
              </>
            ) : null}
            {mesh ? <KmeshCaption text={mesh.caption} color={item.mine ? tickSent : theme.textSecondary} /> : null}
            {meshPossible && !mesh && item.mine && kmeshLabel ? <Ionicons name="radio-outline" size={10} color={tickSent} accessibilityLabel="Отправлено через kMesh" /> : null}
            {viewsCount != null ? (
              <>
                <Ionicons name="eye-outline" size={12} color={item.mine ? mineSub : theme.textSecondary} />
                <Text style={[styles.meta, { color: item.mine ? mineSub : theme.textSecondary }]}>{viewsCount}</Text>
              </>
            ) : null}
            <Text style={[styles.meta, { color: item.mine ? mineSub : theme.textSecondary }]}>
              {fmtTime(item.createdAt)}
            </Text>
            {ext.edited ? (
              item.mine && onEditedPress && !overlay ? (
                <Pressable
                  onPress={onEditedPress}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel="История изменений сообщения"
                  style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
                >
                  <Text style={[styles.meta, { color: item.mine ? mineSub : theme.textSecondary, textDecorationLine: 'underline' }]}>· изменено</Text>
                </Pressable>
              ) : (
                <Text style={[styles.meta, { color: item.mine ? mineSub : theme.textSecondary }]}>· изменено</Text>
              )
            ) : null}
            {sendStatus ? (
              <>
                {sendStatus.retries > 0 && (item.pending || sendStatus.failed) ? (
                  <Text style={[styles.meta, { color: item.mine ? mineSub : theme.textSecondary }]}>
                    повтор {sendStatus.retries}
                  </Text>
                ) : null}
                <SendStatusIcon
                  status={sendStatus}
                  color={tickSent}
                  readColor={tickRead}
                  mesh={Boolean(mesh)}
                  onRetry={sendStatus.failed && !item.pending && onRetryUpload ? onRetryUpload : undefined}
                />
              </>
            ) : null}
            {secret ? <Ionicons name="lock-closed" size={9} color={item.mine ? mineSub : theme.accent} /> : null}
          </View>
          )}
          </View>
          </GestureDetector>
          {bare ? <MetaPill item={item} viewsCount={viewsCount} style={{ right: 11, bottom: 11 }} /> : null}
          <HeartBurst burstKey={heartBurstKey} />
        </Pressable>
        </Reanimated.View>

        {inlineRows.length && !overlay ? <InlineButtons rows={inlineRows} chatId={chatId} messageId={item.id} /> : null}

        {reactions.length ? (
          <ReactionRow reactions={reactions} align={post || !item.mine ? 'flex-start' : 'flex-end'} onPress={onReactionPress} />
        ) : null}

        {/* Пост канала: строка обсуждения под пузырём */}
        {onOpenComments ? (
          <Pressable
            onPress={onOpenComments}
            accessibilityRole="button"
            accessibilityLabel={
              commentsCount ? `Обсуждение, ${commentsCount} комментариев` : 'Открыть обсуждение поста'
            }
            hitSlop={6}
            style={({ pressed }) => [
              styles.commentsRow,
              post || !item.mine ? { justifyContent: 'flex-start' } : { justifyContent: 'flex-end' },
              { opacity: pressed ? 0.65 : 1 },
            ]}
          >
            <Ionicons name="chatbubble-outline" size={13} color={theme.accent} />
            <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '700' }} numberOfLines={1}>
              {commentsCount && commentsCount > 0 ? `Обсуждение · ${commentsCount}` : 'Комментировать'}
            </Text>
          </Pressable>
        ) : null}
      </Animated.View>
    </MotiView>
        </Reanimated.View>
      </View>
    </GestureDetector>
  );
}

/* ------------------------------------------------------------- перевод -- */

type TranslateState = {
  /** id сообщения, к которому относится состояние: FlashList переиспользует пузырь. */
  id: string;
  status: 'idle' | 'loading' | 'done' | 'same' | 'unavailable' | 'limited' | 'error';
  text?: string;
  /** Показывать перевод (можно скрыть и вернуть, оригинал всегда остаётся выше). */
  shown?: boolean;
};

function initialTranslateState(id: string, text: string, target: string): TranslateState {
  const cached = getCachedTranslation(id, target, text);
  if (!cached) return { id, status: 'idle' };
  // Провайдер вернул тот же текст - язык уже целевой, второй строки не нужно.
  if (cached === text) return { id, status: 'same' };
  return { id, status: 'done', text: cached, shown: true };
}

/**
 * Блок перевода под текстом сообщения.
 *
 * Ручной режим - маленькая кнопка «Перевести». Автоперевод включается в
 * настройках языка: переводим только входящие, только видимые сообщения
 * (useMessageVisible), с задержкой 600 мс и из кэша «id + язык» - прокрутка
 * истории не устраивает лавину запросов. Оригинал не скрывается никогда.
 *
 * Кнопка «Перевести» показывается, только если язык сообщения отличается от
 * языка приложения (shouldOfferTranslation: письменность + franc-min в
 * languageDetect): неопределённый язык (цифры, эмодзи, короткий текст) кнопку
 * не прячет. Уже полученный перевод остаётся на экране независимо от этой
 * проверки.
 *
 * В секретных (E2E) чатах блок не показывается: перевод требует отправить
 * открытый текст на Hub, что противоречит обещанию E2E.
 */
function TranslateBlock({
  messageId,
  text,
  mine,
  blocked,
  originalHidden,
  onOriginalHiddenChange,
}: {
  messageId: string;
  text: string;
  mine: boolean;
  /** Секретный чат, E2E-схема или копия в оверлее - перевод не предлагаем. */
  blocked: boolean;
  /** Оригинальный текст свёрнут: виден только перевод. */
  originalHidden: boolean;
  onOriginalHiddenChange: (hidden: boolean) => void;
}) {
  const theme = useTheme();
  const visible = useMessageVisible(messageId);
  const prefs = useTranslationPrefs();
  // Язык интерфейса (locale приложения): именно с ним сравниваем язык
  // сообщения, чтобы не предлагать перевод там, где он не нужен. Если локаль
  // ещё не выбрана - целевой язык перевода как честный запасной вариант.
  const locale = useStore((s) => s.locale);
  const appLanguage = locale || prefs.target;
  const tooLong = text.length > MAX_TRANSLATE_CHARS;
  // Язык сообщения против языка приложения: кнопку «Перевести» прячем только
  // при уверенном совпадении (сравнение по базовому коду locale). null - не прячем.
  const languageDiffers = React.useMemo(() => shouldOfferTranslation(text, appLanguage), [text, appLanguage]);
  const [state, setState] = React.useState<TranslateState>(() => initialTranslateState(messageId, text, prefs.target));
  /** Разовая (раз в месяц) подсказка «автоперевод можно отключить». */
  const [hint, setHint] = React.useState(false);
  /** Перевод запущен именно автопереводом, а не тапом по кнопке. */
  const autoRan = React.useRef(false);
  // Номер запроса: ответ старого сообщения/языка не должен перебить новый.
  const seq = React.useRef(0);

  // Сброс при смене сообщения (рециклинг FlashList), правке текста или языка.
  // Первый рендер уже инициализирован через useState - эффект его не дублирует.
  const lastIdentity = React.useRef({ messageId, target: prefs.target, text });
  React.useEffect(() => {
    const last = lastIdentity.current;
    if (last.messageId === messageId && last.target === prefs.target && last.text === text) return;
    lastIdentity.current = { messageId, target: prefs.target, text };
    seq.current += 1;
    setState(initialTranslateState(messageId, text, prefs.target));
    // Новый текст/сообщение: свёрнутый оригинал больше не актуален.
    onOriginalHiddenChange(false);
    setHint(false);
  }, [messageId, text, prefs.target, onOriginalHiddenChange]);

  // Пока состояние относится к другому сообщению (рециклинг), показываем «пусто».
  const current: TranslateState = state.id === messageId ? state : { id: messageId, status: 'idle' };

  const run = React.useCallback(async () => {
    const token = ++seq.current;
    setState({ id: messageId, status: 'loading' });
    try {
      const out = await translateMessage(messageId, text, prefs.target);
      if (seq.current !== token) return;
      if (out === text) {
        // Язык уже целевой: перевода нет, оригинал остаётся на месте.
        setState({ id: messageId, status: 'same' });
        onOriginalHiddenChange(false);
        return;
      }
      setState({ id: messageId, status: 'done', text: out, shown: true });
      // Перевод готов: оригинал можно свернуть, оставив читаемый перевод.
      onOriginalHiddenChange(true);
    } catch (error) {
      if (seq.current !== token) return;
      setState({ id: messageId, status: classifyTranslateError(error) });
      onOriginalHiddenChange(false);
    }
  }, [messageId, text, prefs.target, onOriginalHiddenChange]);

  // Автоперевод выключили - уже показанные переводы сворачиваем (оригинал на месте),
  // вернуть можно ссылкой «Показать перевод». Включение ничего не прячет.
  const prevAuto = React.useRef(prefs.auto);
  React.useEffect(() => {
    const was = prevAuto.current;
    prevAuto.current = prefs.auto;
    if (was && !prefs.auto) {
      setState((prev) => (prev.status === 'done' && prev.shown ? { ...prev, shown: false } : prev));
      onOriginalHiddenChange(false);
      setHint(false);
    }
  }, [prefs.auto, onOriginalHiddenChange]);

  // Автоперевод: входящие, видимые, язык отличается от языка приложения,
  // ещё не переведённые, с задержкой.
  React.useEffect(() => {
    if (!prefs.auto || mine || blocked || tooLong || !visible || !languageDiffers) return;
    if (current.status !== 'idle') return;
    const timer = setTimeout(() => {
      autoRan.current = true;
      void run();
    }, 600);
    return () => clearTimeout(timer);
  }, [prefs.auto, mine, blocked, tooLong, visible, languageDiffers, current.status, run]);

  // Подсказка «автоперевод можно отключить»: не чаще раза в месяц, только
  // после реально показанного автоперевода. claimAutoTranslateHint сам
  // разрешает показать её только одному пузырю и пишет отметку времени.
  React.useEffect(() => {
    // visible обязателен: иначе кэшированный перевод в невидимой строке
    // израсходовал бы месячную подсказку, которую никто не увидел.
    if (!autoRan.current || !prefs.auto || mine || blocked || !visible || current.status !== 'done' || !current.shown) return;
    let alive = true;
    void claimAutoTranslateHint().then((ok) => {
      if (alive && ok) setHint(true);
    });
    return () => {
      alive = false;
    };
  }, [prefs.auto, mine, blocked, visible, current.status, current.shown]);

  // Кэшированный перевод при входе в чат ведёт себя как только что полученный:
  // в авторежиме оригинал тоже сворачивается один раз на сообщение/текст.
  // Ручное «Показать оригинал» эффект не переигрывает - ключ уже израсходован.
  const foldedFor = React.useRef('');
  React.useEffect(() => {
    if (!prefs.auto || mine || blocked || current.status !== 'done' || !current.shown) return;
    const key = `${messageId}\u0000${prefs.target}\u0000${text}`;
    if (foldedFor.current === key) return;
    foldedFor.current = key;
    onOriginalHiddenChange(true);
  }, [prefs.auto, mine, blocked, current.status, current.shown, messageId, prefs.target, text, onOriginalHiddenChange]);

  if (blocked || !text.trim()) return null;
  if (tooLong) {
    return (
      <View style={styles.translateWrap}>
        <Text style={[styles.translateHint, { color: theme.textSecondary }]}>
          Перевод: текст длиннее {MAX_TRANSLATE_CHARS} символов
        </Text>
      </View>
    );
  }

  // В авторежиме кнопку не мигаем: перевод запустится сам через полсекунды.
  // Язык сообщения совпал с языком приложения - переводить нечего, кнопки нет
  // (уже показанный перевод выше остаётся).
  const showIdle = current.status === 'idle' && languageDiffers && !(prefs.auto && !mine && visible);

  return (
    <View style={styles.translateWrap}>
      {showIdle ? (
        <Pressable
          onPress={() => void run()}
          accessibilityRole="button"
          accessibilityLabel="Перевести сообщение"
          hitSlop={6}
          style={({ pressed }) => [styles.translateRow, { opacity: pressed ? 0.6 : 1 }]}
        >
          <Ionicons name="language-outline" size={12} color={theme.accent} />
          <Text style={[styles.translateAction, { color: theme.accent }]}>Перевести</Text>
        </Pressable>
      ) : null}

      {current.status === 'loading' ? (
        <View style={styles.translateRow}>
          <ActivityIndicator size="small" color={theme.textSecondary} />
          <Text style={[styles.translateHint, { color: theme.textSecondary }]}>Переводим…</Text>
        </View>
      ) : null}

      {current.status === 'done' && current.shown ? (
        <View style={[styles.translateBox, { borderLeftColor: theme.accent, backgroundColor: theme.accentSoft }]}>
          <Text
            selectable
            style={[
              styles.translateText,
              // Оригинал свёрнут - перевод становится основным текстом и крупнее.
              originalHidden
                ? { color: theme.textPrimary, fontStyle: 'normal', fontSize: 14.5, lineHeight: 19 }
                : { color: theme.textSecondary },
            ]}
          >
            {current.text}
          </Text>
          <View style={styles.translateActions}>
            <Pressable
              onPress={() => onOriginalHiddenChange(!originalHidden)}
              accessibilityRole="button"
              accessibilityLabel={originalHidden ? 'Показать оригинал' : 'Скрыть оригинал'}
              hitSlop={6}
              style={({ pressed }) => [{ opacity: pressed ? 0.6 : 1 }]}
            >
              <Text style={[styles.translateAction, { color: theme.accent }]}>
                {originalHidden ? 'Показать оригинал' : 'Скрыть оригинал'}
              </Text>
            </Pressable>
            <Text style={{ color: theme.textDisabled, fontSize: 11.5 }}>·</Text>
            <Pressable
              onPress={() => {
                setState((prev) => (prev.id === messageId && prev.status === 'done' ? { ...prev, shown: false } : prev));
                onOriginalHiddenChange(false);
                setHint(false);
              }}
              accessibilityRole="button"
              accessibilityLabel="Скрыть перевод"
              hitSlop={6}
              style={({ pressed }) => [{ opacity: pressed ? 0.6 : 1 }]}
            >
              <Text style={[styles.translateHint, { color: theme.textSecondary }]}>Скрыть перевод</Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      {hint ? (
        <Pressable
          onPress={() => {
            setHint(false);
            // Наводка ведёт к переключателю автоперевода (главный экран настроек).
            router.push('/settings' as never);
          }}
          accessibilityRole="button"
          accessibilityLabel="Автоперевод можно отключить в настройках"
          hitSlop={4}
          style={({ pressed }) => [
            styles.translateHintRow,
            { borderColor: theme.line, opacity: pressed ? 0.7 : 1 },
          ]}
        >
          <Ionicons name="information-circle-outline" size={13} color={theme.textSecondary} />
          <Text style={[styles.translateHint, { color: theme.textSecondary, flex: 1 }]}>
            Перевод автоматический. Отключить можно в настройках.
          </Text>
          <Ionicons name="chevron-forward" size={12} color={theme.textDisabled} />
        </Pressable>
      ) : null}

      {current.status === 'done' && !current.shown ? (
        <Pressable
          onPress={() => setState((prev) => (prev.id === messageId && prev.status === 'done' ? { ...prev, shown: true } : prev))}
          accessibilityRole="button"
          accessibilityLabel="Показать перевод"
          hitSlop={6}
          style={({ pressed }) => [styles.translateRow, { opacity: pressed ? 0.6 : 1 }]}
        >
          <Ionicons name="language-outline" size={12} color={theme.accent} />
          <Text style={[styles.translateAction, { color: theme.accent }]}>Показать перевод</Text>
        </Pressable>
      ) : null}

      {current.status === 'unavailable' ? (
        <Text style={[styles.translateHint, { color: theme.textSecondary }]}>Перевод недоступен на этом сервере</Text>
      ) : null}

      {current.status === 'limited' ? (
        <Text style={[styles.translateHint, { color: theme.textSecondary }]}>Слишком много запросов · подождите минуту</Text>
      ) : null}

      {current.status === 'error' ? (
        <Pressable
          onPress={() => void run()}
          accessibilityRole="button"
          accessibilityLabel="Повторить перевод"
          hitSlop={6}
          style={({ pressed }) => [styles.translateRow, { opacity: pressed ? 0.6 : 1 }]}
        >
          <Ionicons name="refresh-outline" size={12} color={theme.textSecondary} />
          <Text style={[styles.translateHint, { color: theme.textSecondary }]}>Не удалось перевести · Повторить</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  systemRow: { alignItems: 'center', paddingHorizontal: 28, marginVertical: BUBBLE_SYSTEM_MARGIN_V },
  systemPress: { alignItems: 'center', maxWidth: 560 },
  systemText: { fontSize: 12.5, lineHeight: 17, textAlign: 'center' },
  systemTime: { fontSize: 10.5, marginTop: 2, opacity: 0.75 },
  swipeWrap: { position: 'relative', overflow: 'visible' },
  swipeReplyIcon: {
    position: 'absolute',
    right: 16,
    top: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    opacity: 0.9,
  },
  row: { flexDirection: 'row', paddingHorizontal: 6, alignItems: 'flex-end' },
  rowMine: { justifyContent: 'flex-end' },
  avatarBtn: { marginRight: 6, marginBottom: 2 },
  avatarSpacer: { width: 34 },
  megaphoneBadge: {
    position: 'absolute',
    right: -1,
    bottom: -1,
    width: 13,
    height: 13,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bubble: {
    paddingVertical: BUBBLE_PAD_V,
    paddingHorizontal: BUBBLE_PAD_H,
    minWidth: 64,
    borderWidth: 1,
  },
  bubbleFirst: { paddingTop: BUBBLE_PAD_TOP_FIRST },
  bubbleMedia: { paddingVertical: BUBBLE_MEDIA_PAD_V, paddingHorizontal: 5, minWidth: 0 },
  whoRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 3, paddingHorizontal: 1 },
  who: { fontSize: 12.5, fontWeight: '700' },
  text: { fontSize: 15.5, lineHeight: 21 },
  // Поток текста с Lottie-стикерами: Text-юниты по словам переносятся как слова.
  inlineFlow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' },
  inlineFlowUnit: { flexShrink: 1 },
  // Живая строка-превью над композером (только токены инлайн-стикеров).
  inlinePreview: { marginBottom: 6, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden', alignSelf: 'center', width: '100%' },
  inlinePreviewContent: { alignItems: 'center', paddingHorizontal: 10, paddingVertical: 4, minHeight: 28, gap: 1 },
  inlinePreviewText: { fontSize: 13, lineHeight: 18 },
  forwardRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 3, paddingHorizontal: 1 },
  forwardText: { fontSize: 12.5, fontWeight: '600', flexShrink: 1 },
  quote: {
    borderLeftWidth: 3,
    borderRadius: 10,
    paddingLeft: 8,
    paddingRight: 7,
    paddingVertical: 5,
    marginBottom: 6,
    maxWidth: '100%',
  },
  quoteName: { fontSize: 12, fontWeight: '700' },
  quoteText: { fontSize: 12.5, lineHeight: 16 },
  progressTrack: { height: 3, borderRadius: 2, overflow: 'hidden', marginTop: 6 },
  progressFill: { height: 3, borderRadius: 2 },
  cancelRow: { alignSelf: 'flex-end', marginTop: 4, paddingHorizontal: 2, paddingVertical: 1 },
  failRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 5, flexWrap: 'wrap' },
  failText: { fontSize: 11.5, fontWeight: '700' },
  failAction: { fontSize: 11.5, fontWeight: '700', textDecorationLine: 'underline' },
  metaRow: { flexDirection: 'row', gap: 4, marginTop: 3, alignItems: 'center', justifyContent: 'flex-end' },
  meta: { fontSize: 10.5 },
  // Фиксированный слот статуса: морф иконок не меняет ширину строки меты.
  statusIconSlot: { width: 17, height: 15, alignItems: 'center', justifyContent: 'center' },
  statusIconCenter: { alignItems: 'center', justifyContent: 'center' },
  reactRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 3, paddingHorizontal: 2 },
  commentsRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 4, paddingHorizontal: 4, paddingVertical: 2 },
  reaction: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  // Перевод: компактный блок под текстом, не спорит с мета-строкой.
  translateWrap: { marginTop: 5, gap: 4 },
  translateRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  translateActions: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  translateHintRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 8,
    paddingHorizontal: 7,
    paddingVertical: 5,
  },
  translateAction: { fontSize: 11.5, fontWeight: '700' },
  translateHint: { fontSize: 11, lineHeight: 15 },
  translateBox: { borderLeftWidth: 2, borderRadius: 8, paddingHorizontal: 7, paddingVertical: 5, gap: 3 },
  translateText: { fontSize: 13.5, lineHeight: 18, fontStyle: 'italic' },
  // На web запрещаем выделение текста: долгое нажатие открывает реакции.
  webNoSelect: {
    userSelect: 'none',
    WebkitUserSelect: 'none',
    WebkitTouchCallout: 'none',
  } as object,
});


type BubbleProps = React.ComponentProps<typeof MessageBubbleBase>;

/** Шапка пересланного сообщения: «Переслано от <имя>» с переходом к источнику. */
function ForwardHeader({
  name,
  fromId,
  onPress,
  color,
}: {
  name: string;
  fromId?: string;
  onPress?: (fromId: string) => void;
  color: string;
}) {
  const canOpen = Boolean(fromId && onPress);
  return (
    <Pressable
      disabled={!canOpen}
      onPress={() => {
        if (fromId && onPress) onPress(fromId);
      }}
      accessibilityRole={canOpen ? 'link' : undefined}
      accessibilityLabel={canOpen ? `Перейти к источнику пересылки: ${name}` : undefined}
      hitSlop={4}
      style={({ pressed }) => [styles.forwardRow, { opacity: pressed && canOpen ? 0.6 : 1 }]}
    >
      <Ionicons name="arrow-redo" size={12} color={color} />
      <Text style={[styles.forwardText, { color }]} numberOfLines={1}>
        Переслано от <Text style={{ fontWeight: '800' }}>{name}</Text>
      </Text>
      {canOpen ? <Ionicons name="chevron-forward" size={11} color={color} /> : null}
    </Pressable>
  );
}

/**
 * Плашка времени и статуса в углу стикера/GIF (как в мессенджерах): тёмная полупрозрачная,
 * белый текст — читается на любом фоне. У чужих сообщений только время, у своих — ещё галочки.
 */
function MetaPill({ item, viewsCount, style }: { item: ViewMessage; viewsCount?: number; style?: object }) {
  const white = 'rgba(255,255,255,0.94)';
  const status = item.mine ? deriveSendStatus(item) : null;
  return (
    <View
      pointerEvents="none"
      style={[
        {
          position: 'absolute',
          flexDirection: 'row',
          alignItems: 'center',
          gap: 3,
          paddingHorizontal: 7,
          paddingVertical: 2,
          borderRadius: 10,
          backgroundColor: 'rgba(0,0,0,0.48)',
        },
        style,
      ]}
    >
      {viewsCount != null ? (
        <>
          <Ionicons name="eye-outline" size={11} color={white} />
          <Text style={{ color: white, fontSize: 10.5 }}>{viewsCount}</Text>
        </>
      ) : null}
      <Text style={{ color: white, fontSize: 10.5, fontWeight: '600' }}>{fmtTime(item.createdAt)}</Text>
      {status ? <SendStatusIcon status={status} color={white} readColor="#7FD1FF" size={12} /> : null}
    </View>
  );
}

/** Сообщение-стикер: без пузыря, крупно; по долгому нажатию — обычное меню сообщения. */
function StickerBubble(props: BubbleProps & { stickerId: string; emoji: string }) {
  const { item, stickerId, emoji, onOpenMenu, overlay, viewsCount, animateEnter = false } = props;
  const theme = useTheme();
  const reduced = useEffectiveReduceMotion();
  const forwardShown = item.forward && !item.forward.hidden ? item.forward : null;
  // Стикер помечен своим id (как фото в Avatar): если пузырь переиспользовали под другой
  // стикер — прежняя картинка не мелькает, пока грузится новая, сразу видна эмодзи-заглушка.
  const [stickerState, setStickerState] = React.useState<{ id: string; info: StickerInfo | null }>({ id: stickerId, info: null });
  const sticker = stickerState.id === stickerId ? stickerState.info : null;
  const visible = useMessageVisible(item.id);
  const epoch = useStickerEpoch();
  React.useEffect(() => {
    let alive = true;
    void loadStickerInfo(stickerId).then((s) => alive && setStickerState({ id: stickerId, info: s })).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [stickerId, epoch]);
  // Якорь hold-меню: реальный кадр стикера (как у обычного пузыря), а не константа.
  const stickerRef = React.useRef<View>(null);
  const openMenu = React.useCallback(() => {
    if (!onOpenMenu) return;
    stickerRef.current?.measureInWindow((x, y, width, height) => {
      onOpenMenu({ x, y, width, height });
    });
    if (!stickerRef.current) onOpenMenu({ x: 0, y: 120, width: 160, height: 160 });
  }, [onOpenMenu]);
  return (
    <MotiView
      from={reduced || !animateEnter ? { opacity: 1, translateY: 0 } : { opacity: 0, translateY: item.mine ? 14 : 8 }}
      animate={{ opacity: 1, translateY: 0 }}
      transition={reduced || !animateEnter ? { type: 'timing', duration: 0 } : motion.enterSpring}
      style={{ paddingHorizontal: 12, marginTop: BUBBLE_STICKER_MARGIN_TOP, alignItems: item.mine ? 'flex-end' : 'flex-start' }}
    >
      {forwardShown ? (
        <ForwardHeader
          name={forwardShown.from_name}
          fromId={forwardShown.from_id}
          onPress={props.onForwardOriginPress}
          color={theme.accent}
        />
      ) : null}
      {/* Тап по стикеру ничего не делает (как в Telegram): «Посмотреть» живёт
          в hold-меню по долгому нажатию. */}
      <Pressable
        ref={stickerRef}
        onLongPress={overlay ? undefined : openMenu}
        delayLongPress={320}
        accessibilityRole="button"
        accessibilityLabel={`Стикер ${emoji}`}
        accessibilityHint="Долгое нажатие — действия со стикером"
      >
        {sticker ? (
          <StickerView sticker={sticker} size={160} animate={visible && !overlay} />
        ) : (
          <View style={{ width: 160, height: 160, alignItems: 'center', justifyContent: 'center' }}>
            <Text style={{ fontSize: 72 }}>{emoji}</Text>
          </View>
        )}
        <MetaPill item={item} viewsCount={viewsCount} style={{ right: 4, bottom: 4 }} />
      </Pressable>
      {/* Подпись к пересланному стикеру: небольшой пузырь под стикером. */}
      {item.caption ? (
        <View style={{ marginTop: 4, maxWidth: 260, paddingHorizontal: 12, paddingVertical: 7, borderRadius: BUBBLE_RADIUS, backgroundColor: bubblePalette(theme, { mine: item.mine }).background }}>
          <Text style={{ color: theme.textPrimary, fontSize: 15 }}>{item.caption}</Text>
        </View>
      ) : null}
    </MotiView>
  );
}

/** Одиночные эмодзи: крупно, без пузыря и обводки. */
function EmojiBubble(props: BubbleProps) {
  const { item, onOpenMenu, overlay } = props;
  return (
    <View style={{ paddingHorizontal: 12, marginTop: BUBBLE_STICKER_MARGIN_TOP, alignItems: item.mine ? 'flex-end' : 'flex-start' }}>
      <Pressable
        onPress={overlay ? undefined : () => openPreview({ kind: 'emoji', emoji: (item.text ?? '').trim(), sender: item.senderUsername })}
        onLongPress={overlay ? undefined : () => onOpenMenu?.({ x: 0, y: 120, width: 120, height: 80 })}
        delayLongPress={320}
      >
        <Text style={{ fontSize: 56, lineHeight: 70 }}>{(item.text ?? '').trim()}</Text>
      </Pressable>
    </View>
  );
}

/**
 * Memo-обёртка (dialog audit §2): пузырь перерисовывается, только если
 * shallow изменился хотя бы один проп. Работает в паре со структурным
 * шарингом у источника: item/reactions/poll приходят одними референсами
 * из кэша расшифровки и merge экрана, quoted — стабильным объектом из
 * предрасчёта, колбэки — стабильными per-message хендлерами. Кастомный
 * компаратор не нужен: все объектные пропы стабилизированы у вызывающего.
 * Внутренние подписки (тема, стор, видимость стикера) memo не подавляет.
 */
export const MessageBubble = React.memo(function MessageBubble(props: BubbleProps) {
  // Опрос с вопросом-эмодзи не должен уезжать в EmojiBubble/StickerBubble.
  if (props.item.kind === 'poll') return <MessageBubbleBase {...props} />;
  // Koin-чек рисует карточку, а не текст: эмодзи-подпись не должна подменять пузырь.
  if (props.item.kind === 'koin_check') return <MessageBubbleBase {...props} />;
  const st = props.item.kind !== 'media' ? parseStickerText(props.item.text) : null;
  if (st) return <StickerBubble {...props} stickerId={st.id} emoji={st.emoji} />;
  if (props.item.kind !== 'media' && !(props.item.forward && !props.item.forward.hidden) && isEmojiOnly(props.item.text)) return <EmojiBubble {...props} />;
  return <MessageBubbleBase {...props} />;
});

/** Карточка Koin-чека внутри пузыря: «билет» с перфорацией, тянется по ширине на узком экране. */
const checkStyles = StyleSheet.create({
  card: {
    width: 252,
    maxWidth: '100%',
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 10,
    gap: 8,
    overflow: 'hidden',
  },
  head: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  kicker: { fontSize: 11, fontWeight: '800', letterSpacing: 0.6 },
  statusPill: {
    marginLeft: 'auto',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 2.5,
  },
  statusDot: { width: 5, height: 5, borderRadius: 3 },
  status: { fontSize: 10.5, fontWeight: '700', flexShrink: 1 },
  amountRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  amount: { fontSize: 26, fontWeight: '900', letterSpacing: -0.5, flexShrink: 1 },
  unit: { fontSize: 10.5, fontWeight: '800', letterSpacing: 0.5, alignSelf: 'flex-end', marginBottom: 4 },
  mult: { fontSize: 12.5, fontWeight: '800', alignSelf: 'flex-end', marginBottom: 3 },
  note: { fontSize: 13, lineHeight: 17.5 },
  perforation: { borderTopWidth: 1, borderStyle: 'dashed', marginTop: 2, marginHorizontal: -2 },
  bottomRow: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 24 },
  acceptors: { flexDirection: 'row', alignItems: 'center', flexShrink: 1 },
  avatarSlot: { borderRadius: 11, borderWidth: 1.5 },
  moreText: { fontSize: 11, fontWeight: '700', marginLeft: 3 },
  remainingPill: {
    marginLeft: 'auto',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 3,
  },
  remainingText: { fontSize: 10.5, fontWeight: '800' },
  acceptBtn: { borderRadius: 13, paddingVertical: 10, paddingHorizontal: 12, marginTop: 1, alignItems: 'center', justifyContent: 'center' },
  acceptInner: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  acceptText: { fontSize: 14, fontWeight: '800' },
  foot: { fontSize: 11.5, fontWeight: '600' },
});
