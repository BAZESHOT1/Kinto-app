import { Plate, plateFill } from './chat/Plate';
import { useStore } from '../state/useStore';
import { KmeshCaption, KmeshFill, kmeshStage } from './chat/KmeshSendState';
import React from 'react';
import { ActivityIndicator, Alert, Animated, Linking, Platform, Pressable, Text, View, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { MotiView } from 'moti';
import { useTheme } from '../theme/useTheme';
import { Avatar } from './Avatar';
import { useReducedMotion } from './useReducedMotion';
import { PressableScale } from './chat/PressableScale';
import { motion } from '../theme/motion';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { useQueryClient } from '@tanstack/react-query';
import Reanimated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
} from 'react-native-reanimated';
import type { ViewMessage } from '../data/messaging';
import { MediaMessage, isGifFile, type VoiceTransfer } from './chat/MediaMessage';
import { PollMessage } from './chat/PollMessage';
import { HeartBurst } from './chat/HeartBurst';
import { roleColor } from './chat/roles';
import { StickerView } from './stickers/StickerView';
import { ReactionRow } from './chat/ReactionRow';
import { useMessageVisible } from '../state/visibleMessages';
import { openPreview } from '../state/previewBus';
import type { InlineButton, StickerInfo } from '../data/api';
import * as api from '../data/api';
import { parseInlineButtons } from '../data/messaging';
import { isEmojiOnly, loadStickerInfo, parseStickerText, useStickerEpoch } from '../data/stickers';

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
 * Текст сообщения с подсветкой @упоминаний (акцент) и совпадений поиска.
 * Упоминания — простой regex-парсер, без серверной разметки.
 */
function richText(text: string, query: string, baseColor: string, accent: string, accentSoft: string, mine: boolean, selectable = false) {
  const chunks = text.split(MENTION_RE);
  return (
    <Text
      selectable={selectable}
      style={[styles.text, { color: baseColor }, selectable && Platform.OS === 'web' ? ({ userSelect: 'text', WebkitUserSelect: 'text', WebkitTouchCallout: 'default', cursor: 'text' } as object) : null]}
    >
      {chunks.map((chunk, i) => {
        // Ведущая бот-команда (/start и т.п.) — акцентным полужирным, как @упоминание.
        if (i === 0 && chunk.startsWith('/')) {
          const cmd = /^\/[A-Za-z0-9_]+/.exec(chunk)?.[0];
          if (cmd) {
            return (
              <React.Fragment key={i}>
                <Text
                  style={{
                    color: mine ? '#FFFFFF' : accent,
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
        if (i % 2 === 1 && chunk.length > 1) {
          return (
            <Text
              key={i}
              style={{
                color: mine ? '#FFFFFF' : accent,
                backgroundColor: mine ? 'rgba(255,255,255,0.2)' : accentSoft,
                fontWeight: '700',
              }}
            >
              {chunk}
            </Text>
          );
        }
        return <React.Fragment key={i}>{highlightChunk(chunk, query, accent, accentSoft)}</React.Fragment>;
      })}
    </Text>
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
    if (btn.url) {
      void Linking.openURL(btn.url).catch(() => pushToast({ kind: 'error', message: 'Не удалось открыть ссылку' }));
      return;
    }
    const webApp = btn.webApp;
    const appId = webApp?.appId ?? webApp?.miniAppId ?? webApp?.id;
    if (webApp && appId) {
      const startParam = webApp.startParam ?? webApp.start_param;
      router.push({ pathname: '/mini-app', params: { id: appId, ...(startParam ? { startParam } : {}) } } as never);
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
                  <ActivityIndicator size="small" color={theme.accent} />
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

  const acceptedCount = check.acceptedCount ?? check.accepted.length;
  const remaining = Math.max(0, check.activations - acceptedCount);
  const burned = check.status === 'burned' || remaining === 0;
  const expired = check.status === 'expired';
  const alreadyAccepted = Boolean(myUserId) && check.accepted.some((a) => a.userId === myUserId);
  const canAccept = Boolean(chatId) && !overlay && !item.mine && !burned && !expired && !alreadyAccepted && !busy && !item.pending;
  const primary = item.mine ? theme.onAccent : theme.textPrimary;
  const secondary = item.mine ? (theme.dark ? 'rgba(255,255,255,0.62)' : 'rgba(26,18,6,0.68)') : theme.textSecondary;
  const accent = item.mine ? theme.onAccent : theme.accent;

  return (
    <View style={[checkStyles.card, { borderColor: item.mine ? 'rgba(255,255,255,0.25)' : theme.line }]}>
      <View style={checkStyles.head}>
        <View style={[checkStyles.iconWrap, { backgroundColor: item.mine ? 'rgba(255,255,255,0.20)' : theme.accentSoft }]}>
          <Ionicons name="ticket-outline" size={15} color={accent} />
        </View>
        <Text style={[checkStyles.kicker, { color: accent }]}>KOIN-ЧЕК</Text>
        <Text style={[checkStyles.status, { color: secondary }]}>
          · {expired ? 'истёк' : burned ? 'сгорел' : `${remaining} из ${check.activations}`}
        </Text>
      </View>

      <View style={checkStyles.amountRow}>
        <Text style={[checkStyles.amount, { color: primary }]} numberOfLines={1} adjustsFontSizeToFit>
          {api.formatKoin(check.amountMilli)}
        </Text>
        {check.activations > 1 ? (
          <Text style={[checkStyles.mult, { color: secondary }]}>× {check.activations}</Text>
        ) : null}
      </View>

      {check.text ? (
        <Text style={[checkStyles.note, { color: primary }]} numberOfLines={4}>
          {check.text}
        </Text>
      ) : null}

      {check.accepted.length ? (
        <View style={checkStyles.acceptors}>
          {check.accepted.map((a) => (
            <View
              key={a.userId}
              style={[checkStyles.chip, { backgroundColor: item.mine ? 'rgba(255,255,255,0.18)' : theme.accentSoft }]}
            >
              <Ionicons name="checkmark-circle" size={12} color={accent} />
              <Text style={[checkStyles.chipText, { color: primary }]} numberOfLines={1}>
                @{a.username || '…'}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      {canAccept ? (
        <Pressable
          onPress={() => void accept()}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel={`Принять ${api.formatKoin(check.amountMilli)}`}
          accessibilityState={{ disabled: busy, busy }}
          style={({ pressed }) => [
            checkStyles.acceptBtn,
            { backgroundColor: item.mine ? theme.onAccent : theme.accent, opacity: busy ? 0.6 : pressed ? 0.85 : 1 },
          ]}
        >
          {busy ? (
            <ActivityIndicator size="small" color={item.mine ? theme.accent : theme.onAccent} />
          ) : (
            <Ionicons name="wallet-outline" size={15} color={item.mine ? theme.accent : theme.onAccent} />
          )}
          <Text style={[checkStyles.acceptText, { color: item.mine ? theme.accent : theme.onAccent }]}>
            {busy ? 'Активируем…' : `Принять ${api.formatKoin(check.amountMilli)}`}
          </Text>
        </Pressable>
      ) : alreadyAccepted && !burned && !expired ? (
        <Text style={[checkStyles.foot, { color: secondary }]}>Вы активировали чек</Text>
      ) : item.mine && !burned && !expired ? (
        <Text style={[checkStyles.foot, { color: secondary }]}>Ждёт активации участников</Text>
      ) : null}

      {expired ? (
        <Text style={[checkStyles.foot, { color: secondary }]}>Неактивированный остаток вернулся создателю</Text>
      ) : null}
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
  plate = false,
  onDoubleTap,
  chatId,
  animateEnter = false,
}: {
  item: ViewMessage;
  group?: BubbleGroup;
  /** Личный чат: свои сообщения на размытой затемнённой (светлой) подложке — читаются на любом кастомном фоне. */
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
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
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
    if (!flash) return;
    flashAnim.setValue(1);
    Animated.timing(flashAnim, { toValue: 0, duration: 1300, useNativeDriver: false }).start();
  }, [flash, flashAnim]);

  // Своё сообщение подтвердилось сервером — мягкий зелёный pulse.
  React.useEffect(() => {
    if (item.mine && item.delivered && !prevDelivered.current && !reduced) {
      confirmAnim.setValue(0.55);
      Animated.timing(confirmAnim, { toValue: 0, duration: 900, useNativeDriver: false }).start();
    }
    prevDelivered.current = item.delivered;
  }, [item.mine, item.delivered, reduced, confirmAnim]);

  const previewUri = localPreview ?? cachedPreview;
  const kmeshTotal = (item as { kmeshTotal?: number }).kmeshTotal;
  const kmeshSent = (item as { kmeshSent?: number }).kmeshSent;
  const kmeshLabel = (item as { kmeshLabel?: string }).kmeshLabel;
  const unsynced = Boolean((item as { unsynced?: boolean }).unsynced);
  const viaModule = useStore((s) => !s.transportOnline && Boolean(s.transportModule || s.transportDirectPeer));
  const meshSending = Boolean(item.mine && item.pending && (kmeshTotal || kmeshLabel || viaModule));
  const mesh = meshSending ? kmeshStage(kmeshLabel, kmeshSent, kmeshTotal) : null;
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

  const glassBubbles = theme.dark;
  // Web: backdrop-filter на каждом пузыре убран (он пересчитывался на каждый кадр скролла) —
  // вместо «стеклянного» блюра пузыря плотные заливки токенов, см. webBubbleColor ниже.
  // Единственный случай, где это меняет схему текста: своё сообщение в тёмной web-теме без plate —
  // заливка bubbleMine (акцент), текст/галочки на ней — theme.onAccent, а не белый/акцентный.
  const webSolid = Platform.OS === 'web';
  const webSolidMine = webSolid && theme.dark && item.mine && !(plate && item.mine);
  const onMine = glassBubbles && !webSolidMine ? '#FFFFFF' : theme.onAccent;
  const mineSub = glassBubbles && !webSolidMine ? 'rgba(255,255,255,0.62)' : 'rgba(26,18,6,0.68)';
  // Галочки должны читаться на любом пузыре: тёмном стекле, светлой подложке и цветной заливке.
  const lightPlate = plate && !theme.dark;
  const tickSent = lightPlate ? theme.textSecondary : mineSub;
  const tickRead = webSolidMine ? theme.onAccent : theme.dark || lightPlate ? theme.accent : theme.onAccent;
  // Тёмная тема (native): полупрозрачные «стеклянные» пузыри поверх фона чата (как на макете);
  // на web блюр у пузырей отключён полностью — там плотные токены bubbleMine/bubbleOther/glassStrong
  // (bubbleColor ниже остаётся native-схемой, web берёт webBubbleColor). В оверлее пузыря блюр тоже
  // не нужен: под копией уже размытие HoldOverlay.
  // GIF без подписи: без фона и обводки (как стикер).
  // Без пузыря рисуются ТОЛЬКО GIF-файлы (явный признак gif или настоящий image/gif), а не любое одиночное фото.
  const gifFile = item.kind === 'media' ? item.file ?? item.files?.[0] : null;
  const forwardShown = item.forward && !item.forward.hidden ? item.forward : null;
  const bare = Boolean(
    item.kind === 'media' && !item.text && !item.caption && !forwardShown && gifFile && isGifFile(gifFile) && (item.files?.length ?? 1) <= 1,
  );
  const bubbleColor = plate && item.mine
    ? plateFill(theme.dark)
    : theme.dark
    ? item.mine
      ? 'rgba(255,255,255,0.12)'
      : 'rgba(10,10,12,0.90)'
    : item.mine
      ? theme.bubbleMine
      : theme.bubbleOther;
  // Web-заливка без backdrop-filter: свои в direct-чатах — плотное стекло plate, прочие — токены пузырей.
  const webBubbleColor = plate && item.mine ? theme.glassStrong : item.mine ? theme.bubbleMine : theme.bubbleOther;
  const first = group === 'single' || group === 'first';
  const last = group === 'single' || group === 'last';
  // Крупные скругления без «хвостиков»: 20 снаружи, 8 между сообщениями группы.
  const R = 18;
  const r = 7;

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
      from={reduced || !animateEnter ? { opacity: 1, translateY: 0, scale: 1 } : { opacity: 0, translateY: item.mine ? 26 : 10, scale: item.mine ? 0.94 : 0.98 }}
      animate={{ opacity: 1, translateY: 0, scale: 1 }}
      transition={reduced || !animateEnter ? { type: 'timing', duration: 0 } : motion.spring}
      style={[
        styles.row,
        item.mine && !post && styles.rowMine,
        post && { justifyContent: 'center' as const },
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
              backgroundColor: bare ? 'transparent' : pressed ? theme.surfacePressed : webSolid ? webBubbleColor : bubbleColor,
              borderColor: highlightActive ? theme.accent : theme.dark ? 'rgba(255,255,255,0.07)' : item.mine ? 'transparent' : theme.line,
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

          {forwardShown ? <ForwardHeader name={forwardShown.from_name} color={item.mine ? onMine : theme.accent} /> : null}

          {quoted || ext.replyTo ? (
            <Pressable
              onPress={onQuotePress}
              accessibilityRole="button"
              accessibilityLabel="Перейти к сообщению, на которое ответили"
              style={[styles.quote, { borderLeftColor: theme.accent, backgroundColor: item.mine ? 'rgba(0,0,0,0.16)' : theme.surfacePressed }]}
            >
              <Text style={{ color: item.mine ? onMine : theme.accent, fontSize: 12, fontWeight: '700' }} numberOfLines={1}>
                {quoted?.username ?? 'Ответ'}
              </Text>
              <Text style={{ color: item.mine ? mineSub : theme.textSecondary, fontSize: 12.5 }} numberOfLines={1}>
                {quoted?.text || 'Сообщение'}
              </Text>
            </Pressable>
          ) : null}

          {item.kind === 'poll' ? (
            <PollMessage item={item} chatId={chatId} overlay={overlay} />
          ) : item.kind === 'koin_check' ? (
            <KoinCheckCard item={item} chatId={chatId} overlay={overlay} />
          ) : item.kind === 'media' ? (
            item.text && !(item.longRef && !item.file) ? richText(
              item.text,
              highlight,
              item.mine ? onMine : theme.textPrimary,
              item.mine ? onMine : theme.accent,
              item.mine ? 'rgba(255,255,255,0.3)' : theme.accentSoft,
              item.mine,
              overlay && !secret,
            ) : null
          ) : item.text ? (
            richText(
              item.text,
              highlight,
              item.mine ? onMine : theme.textPrimary,
              item.mine ? onMine : theme.accent,
              item.mine ? 'rgba(255,255,255,0.3)' : theme.accentSoft,
              item.mine,
              overlay && !secret,
            )
          ) : (
            <Text style={[styles.text, { color: item.mine ? onMine : theme.textSecondary, fontStyle: 'italic' }]}>🔒 Зашифрованное сообщение</Text>
          )}
          </View>
          </GestureDetector>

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
          {/* Подпись пользователя к пересылке: отдельным блоком под содержимым оригинала (его текстом/подписью). */}
          {item.caption ? (
            <View
              style={{
                marginTop: 6,
                ...(item.text ? { paddingTop: 6, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: item.mine ? 'rgba(255,255,255,0.3)' : theme.line } : null),
              }}
            >
              {richText(
                item.caption,
                highlight,
                item.mine ? onMine : theme.textPrimary,
                item.mine ? onMine : theme.accent,
                item.mine ? 'rgba(255,255,255,0.3)' : theme.accentSoft,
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
                  { width: `${Math.max(4, progressPct)}%`, backgroundColor: item.mine ? onMine : theme.accent },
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
            {!mesh && item.mine && kmeshLabel ? <Ionicons name="radio-outline" size={10} color={tickSent} accessibilityLabel="Отправлено через kMesh" /> : null}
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
            {item.pending && !mesh ? <Ionicons name="time-outline" size={11} color={theme.warning} /> : null}
            {!item.pending && isFailed ? <Ionicons name="close-circle" size={11} color={theme.danger} /> : null}
            {!item.pending && !isFailed && item.mine ? (
              <Ionicons
                name={item.read ? 'checkmark-done' : 'checkmark'}
                size={14}
                color={item.read ? tickRead : tickSent}
                accessibilityLabel={item.read ? 'Прочитано' : 'Доставлено'}
              />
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
          <ReactionRow reactions={reactions} align={item.mine ? 'flex-end' : 'flex-start'} onPress={onReactionPress} />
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
              item.mine ? { justifyContent: 'flex-end' } : { justifyContent: 'flex-start' },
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
    paddingHorizontal: 12,
    minWidth: 64,
    borderWidth: 1,
  },
  bubbleFirst: { paddingTop: BUBBLE_PAD_TOP_FIRST },
  bubbleMedia: { paddingVertical: BUBBLE_MEDIA_PAD_V, paddingHorizontal: 5, minWidth: 0 },
  whoRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 3, paddingHorizontal: 1 },
  who: { fontSize: 12.5, fontWeight: '700' },
  text: { fontSize: 15.5, lineHeight: 21 },
  quote: {
    borderLeftWidth: 3,
    borderRadius: 8,
    paddingLeft: 7,
    paddingRight: 6,
    paddingVertical: 3,
    marginBottom: 5,
    minWidth: 140,
  },
  progressTrack: { height: 3, borderRadius: 2, overflow: 'hidden', marginTop: 6 },
  progressFill: { height: 3, borderRadius: 2 },
  cancelRow: { alignSelf: 'flex-end', marginTop: 4, paddingHorizontal: 2, paddingVertical: 1 },
  failRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 5, flexWrap: 'wrap' },
  failText: { fontSize: 11.5, fontWeight: '700' },
  failAction: { fontSize: 11.5, fontWeight: '700', textDecorationLine: 'underline' },
  metaRow: { flexDirection: 'row', gap: 4, marginTop: 3, alignItems: 'center', justifyContent: 'flex-end' },
  meta: { fontSize: 10.5 },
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
  // На web запрещаем выделение текста: долгое нажатие открывает реакции.
  webNoSelect: {
    userSelect: 'none',
    WebkitUserSelect: 'none',
    WebkitTouchCallout: 'none',
  } as object,
});


type BubbleProps = React.ComponentProps<typeof MessageBubbleBase>;

/** Шапка пересланного сообщения: «Переслано от <имя>». */
function ForwardHeader({ name, color }: { name: string; color: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 3, paddingHorizontal: 1 }}>
      <Ionicons name="arrow-redo" size={12} color={color} />
      <Text style={{ color, fontSize: 12.5, fontWeight: '600', flexShrink: 1 }} numberOfLines={1}>
        Переслано от <Text style={{ fontWeight: '800' }}>{name}</Text>
      </Text>
    </View>
  );
}

/**
 * Плашка времени и статуса в углу стикера/GIF (как в мессенджерах): тёмная полупрозрачная,
 * белый текст — читается на любом фоне. У чужих сообщений только время, у своих — ещё галочки.
 */
function MetaPill({ item, viewsCount, style }: { item: ViewMessage; viewsCount?: number; style?: object }) {
  const theme = useTheme();
  const white = 'rgba(255,255,255,0.94)';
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
      {item.pending ? <Ionicons name="time-outline" size={11} color={white} /> : null}
      {!item.pending && item.failed ? <Ionicons name="close-circle" size={11} color={theme.danger} /> : null}
      {!item.pending && !item.failed && item.mine ? (
        <Ionicons
          name={item.read ? 'checkmark-done' : 'checkmark'}
          size={14}
          color={item.read ? '#7FD1FF' : white}
          accessibilityLabel={item.read ? 'Прочитано' : 'Доставлено'}
        />
      ) : null}
    </View>
  );
}

/** Сообщение-стикер: без пузыря, крупно; по долгому нажатию — обычное меню сообщения. */
function StickerBubble(props: BubbleProps & { stickerId: string; emoji: string }) {
  const { item, stickerId, emoji, onOpenMenu, overlay, viewsCount, animateEnter = false } = props;
  const theme = useTheme();
  const reduced = useReducedMotion();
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
  return (
    <MotiView
      from={reduced || !animateEnter ? { opacity: 1, translateY: 0, scale: 1 } : { opacity: 0, translateY: item.mine ? 26 : 10, scale: item.mine ? 0.94 : 0.98 }}
      animate={{ opacity: 1, translateY: 0, scale: 1 }}
      transition={reduced || !animateEnter ? { type: 'timing', duration: 0 } : motion.spring}
      style={{ paddingHorizontal: 12, marginTop: BUBBLE_STICKER_MARGIN_TOP, alignItems: item.mine ? 'flex-end' : 'flex-start' }}
    >
      {forwardShown ? <ForwardHeader name={forwardShown.from_name} color={theme.accent} /> : null}
      <Pressable
        onPress={overlay ? undefined : () => sticker && openPreview({ kind: 'sticker', sticker })}
        onLongPress={overlay ? undefined : () => onOpenMenu?.({ x: 0, y: 120, width: 160, height: 160 })}
        delayLongPress={320}
        accessibilityLabel={`Стикер ${emoji}`}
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
        <View style={{ marginTop: 4, maxWidth: 260, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 16, backgroundColor: item.mine ? theme.bubbleMine : theme.bubbleOther }}>
          <Text style={{ color: item.mine ? theme.onAccent : theme.textPrimary, fontSize: 15 }}>{item.caption}</Text>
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

/** Карточка Koin-чека внутри пузыря: компактная, тянется по ширине на узком экране. */
const checkStyles = StyleSheet.create({
  card: { width: 252, maxWidth: '100%', paddingVertical: 4, gap: 7 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  iconWrap: { width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  kicker: { fontSize: 11.5, fontWeight: '800', letterSpacing: 0.4, textTransform: 'uppercase' },
  status: { fontSize: 11.5, fontWeight: '600', flexShrink: 1 },
  amountRow: { flexDirection: 'row', alignItems: 'baseline', gap: 6 },
  amount: { fontSize: 21, fontWeight: '800', letterSpacing: -0.3, flexShrink: 1 },
  mult: { fontSize: 13, fontWeight: '700' },
  note: { fontSize: 13.5, lineHeight: 18 },
  acceptors: { flexDirection: 'row', flexWrap: 'wrap', gap: 5 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 3, borderRadius: 9, paddingHorizontal: 7, paddingVertical: 3, maxWidth: '100%' },
  chipText: { fontSize: 11.5, fontWeight: '700', flexShrink: 1 },
  acceptBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, borderRadius: 11, paddingVertical: 9, paddingHorizontal: 10, marginTop: 1 },
  acceptText: { fontSize: 13.5, fontWeight: '800' },
  foot: { fontSize: 11.5, fontWeight: '600' },
});
