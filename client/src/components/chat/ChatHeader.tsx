import React from 'react';
import { Animated, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { Glass, GLASS_FILL_BUTTON } from '../Glass';
import { Ionicons } from '@expo/vector-icons';
import { MotiView } from 'moti';
import { useTheme } from '../../theme/useTheme';
import { Avatar } from '../Avatar';
import { useReducedMotion } from '../useReducedMotion';
import type { ConnectionPhase } from '../ConnectionStatus';
import { PressableScale } from './PressableScale';
import { motion } from '../../theme/motion';
import { getMotionScale } from '../../theme/perf';
import Reanimated, { runOnJS, useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { clearChatOpenTransition, peekChatOpenTransition, type ChatOpenRect } from './chatOpenTransition';
import { SCREEN_TRANSITION_ENTER_MS } from '../transitions/ScreenTransition';
import { plural } from './roles';
import { BotBadge } from './BotBadge';
import { coerceTypingMap, useStore } from '../../state/useStore';
import { presenceLabel } from './presenceLabel';
import { useHaptics } from '../useHaptics';

/** Канал доставки — влияет на подпись и цвет точки статуса. */
export type ChatChannel = 'internet' | 'kmesh' | 'kmeshOffline' | 'waiting';

const STATUS_LABEL: Record<ChatChannel, string> = {
  // С интернетом канал не подписывается.
  internet: '',
  kmesh: 'kMesh',
  kmeshOffline: 'kMesh offline',
  waiting: 'Ожидание сети',
};

/** Точка статуса: при ожидании сети мягко пульсирует (reduced motion — статично). */
function StatusDot({ color, waiting }: { color: string; waiting: boolean }) {
  const reduced = useReducedMotion();
  const pulse = React.useRef(new Animated.Value(0)).current;

  React.useEffect(() => {
    if (!waiting || reduced) {
      pulse.setValue(0);
      return undefined;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 800, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0, duration: 800, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [waiting, reduced, pulse]);

  return (
    <View style={styles.dotWrap}>
      {waiting && !reduced ? (
        <Animated.View
          style={[
            styles.pulseRing,
            {
              backgroundColor: color,
              opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.5, 0] }),
              transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 2.3] }) }],
            },
          ]}
        />
      ) : null}
      {/* Волна при смене канала: компонент перемонтируется по key в шапке. */}
      {!reduced ? (
        <MotiView
          from={{ scale: 0.6, opacity: 0.55 }}
          animate={{ scale: 2.2, opacity: 0 }}
          transition={{ type: 'timing', duration: 520 }}
          style={[styles.pulseRing, { backgroundColor: color }]}
          pointerEvents="none"
        />
      ) : null}
      <View style={[styles.dot, { backgroundColor: color }]} />
    </View>
  );
}

type TypingMember = { username: string; displayName?: string | null };

/** Слайд строки статуса: присутствие, соединение или запасная подпись. */
export interface StatusSlide {
  key: string;
  text: string;
  color?: string;
  waiting?: boolean;
  /** Событие соединения/kMesh: показывается ограниченное время вместо присутствия. */
  event?: boolean;
}

/** Сколько одно статусное событие держится в строке. */
const STATUS_EVENT_MS = 3000;
/** Общее окно показа событий с момента первого; дальше строка возвращается к присутствию. */
const STATUS_WINDOW_MS = 9000;
/** Повтор того же статуса раньше этого срока не ставится в очередь (антиспам). */
const STATUS_DEDUPE_MS = 12_000;

/**
 * Очередь статусных событий шапки: «Соединение», «Обновление», «kMesh».
 *
 * События приходят из уже существующих источников (фаза соединения и
 * активный kMesh-канал/шлюз), ставятся в очередь по одному, показываются не
 * дольше 3 секунд каждое и только внутри 9-секундного окна от первого.
 * Одинаковый статус не повторяется 12 секунд. Когда очередь и окно пусты,
 * возвращается обычная строка присутствия.
 */
function useStatusEvents(input: {
  phase: ConnectionPhase;
  meshActive: boolean;
  /** Известно ли реальное состояние сокета (useStore.transportKnown). */
  transportKnown: boolean;
}): StatusSlide | null {
  const theme = useTheme();
  const [queue, setQueue] = React.useState<StatusSlide[]>([]);
  const [current, setCurrent] = React.useState<StatusSlide | null>(null);
  const windowEndRef = React.useRef(0);
  const lastSeenRef = React.useRef(new Map<string, number>());
  const currentRef = React.useRef<StatusSlide | null>(null);
  const queueRef = React.useRef<StatusSlide[]>([]);
  currentRef.current = current;
  queueRef.current = queue;

  const enqueue = React.useCallback((slide: StatusSlide) => {
    const now = Date.now();
    if (now - (lastSeenRef.current.get(slide.key) ?? 0) < STATUS_DEDUPE_MS) return;
    if (currentRef.current?.key === slide.key || queueRef.current.some((s) => s.key === slide.key)) return;
    lastSeenRef.current.set(slide.key, now);
    if (now >= windowEndRef.current) windowEndRef.current = now + STATUS_WINDOW_MS;
    setQueue((q) => [...q, slide]);
  }, []);

  // Фаза соединения: переход в «Соединение»/«Обновление»/«kMesh».
  const prevPhaseRef = React.useRef<ConnectionPhase>(input.phase);
  React.useEffect(() => {
    const prev = prevPhaseRef.current;
    prevPhaseRef.current = input.phase;
    if (prev === input.phase) return;
    if (input.phase === 'connecting') {
      enqueue({ key: 'event:connecting', text: 'Соединение', color: theme.warning, waiting: true, event: true });
    } else if (input.phase === 'updating') {
      enqueue({ key: 'event:updating', text: 'Обновление', color: theme.accent, event: true });
    } else if (input.phase === 'mesh') {
      enqueue({ key: 'event:kmesh', text: 'kMesh', color: theme.accent, event: true });
    }
  }, [input.phase, enqueue, theme.warning, theme.accent]);

  // Состояние сокета перестало быть известным (обрыв до переподключения) — «Соединение».
  const prevKnownRef = React.useRef(input.transportKnown);
  React.useEffect(() => {
    const prev = prevKnownRef.current;
    prevKnownRef.current = input.transportKnown;
    if (prev && !input.transportKnown) {
      enqueue({ key: 'event:connecting', text: 'Соединение', color: theme.warning, waiting: true, event: true });
    }
  }, [input.transportKnown, enqueue, theme.warning]);

  // kMesh стал активен (модуль-шлюз или канал через модуль/соседа).
  const prevMeshRef = React.useRef(input.meshActive);
  React.useEffect(() => {
    const prev = prevMeshRef.current;
    prevMeshRef.current = input.meshActive;
    if (input.meshActive && !prev) {
      enqueue({ key: 'event:kmesh', text: 'kMesh', color: theme.accent, event: true });
    }
  }, [input.meshActive, enqueue, theme.accent]);

  // Показ строго по одному, пока не истекло окно.
  React.useEffect(() => {
    if (current || !queue.length) return;
    if (Date.now() >= windowEndRef.current) {
      setQueue([]);
      return;
    }
    setCurrent(queue[0]);
    setQueue((q) => q.slice(1));
  }, [queue, current]);

  // Не дольше 3 секунд и не дольше остатка окна.
  React.useEffect(() => {
    if (!current) return undefined;
    const left = Math.max(0, Math.min(STATUS_EVENT_MS, windowEndRef.current - Date.now()));
    const t = setTimeout(() => setCurrent(null), left);
    return () => clearTimeout(t);
  }, [current]);

  return current;
}

/**
 * Подпись под именем: «печатает…» (высший приоритет), иначе ротация слайдов
 * присутствия и соединения со слайд-анимацией. Сама подписана на typing-стор
 * чата и тикает раз в секунду только пока есть печатающие.
 */
function TypingSubtitle({
  chatId,
  members,
  myUsername,
  fallback,
  viaMesh,
  dotColor,
  meshColor,
  slides,
  eventSlide,
}: {
  chatId?: string;
  members?: ReadonlyArray<TypingMember>;
  myUsername: string;
  /** Подпись без typing и без слайдов: участники / канал. */
  fallback: string;
  viaMesh: string;
  dotColor: string;
  meshColor: string;
  /** Слайды ротации присутствия в порядке показа. */
  slides?: StatusSlide[];
  /** Статусное событие (соединение/обновление/kMesh): временно заменяет присутствие. */
  eventSlide?: StatusSlide | null;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const entry = useStore((s) => (chatId ? s.typingByChat[chatId] : undefined));
  const [nowTick, setNowTick] = React.useState(() => Date.now());
  const hasEntry = Boolean(entry && (entry instanceof Map ? entry.size > 0 : true));
  React.useEffect(() => {
    if (!hasEntry) return undefined;
    setNowTick(Date.now());
    const t = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(t);
  }, [hasEntry, entry]);

  const names = React.useMemo<string[]>(() => {
    if (!entry) return [];
    const byUsername = new Map<string, string>();
    for (const m of members ?? []) byUsername.set(m.username, m.displayName || m.username);
    const seen = new Set<string>();
    return [...coerceTypingMap(entry).entries()]
      .filter(([name, at]) => Boolean(name) && name !== myUsername && nowTick - at < 4000)
      .sort((a, b) => b[1] - a[1])
      .map(([name]) => byUsername.get(name) ?? name)
      .filter((name) => {
        if (seen.has(name)) return false;
        seen.add(name);
        return true;
      });
  }, [entry, nowTick, members, myUsername]);

  const label = names.length
    ? names.length === 1
      ? `${names[0]} печатает…`
      : names.length === 2
        ? `${names[0]} и ${names[1]} печатают…`
        : `${names[0]} и ещё ${names.length - 1} печатают…`
    : null;

  // Печатает — единственный слайд; иначе присутствие/соединение по очереди,
  // пусто — запасная подпись (участники, канал).
  const items = React.useMemo<StatusSlide[]>(() => {
    if (label) return [{ key: `typing:${label}`, text: label, color: theme.accent }];
    // Событие соединения временно вытесняет присутствие целиком.
    if (eventSlide) return [eventSlide];
    const list = (slides ?? []).filter((s) => s.text);
    if (list.length) return list;
    const fb = fallback || viaMesh;
    return fb ? [{ key: `fallback:${fb}`, text: fb }] : [];
  }, [label, eventSlide, slides, fallback, viaMesh, theme.accent]);
  const signature = items.map((s) => s.key).join('|');

  const [index, setIndex] = React.useState(0);
  React.useEffect(() => setIndex(0), [signature]);
  React.useEffect(() => {
    if (items.length < 2 || reduced) return undefined;
    const t = setInterval(() => setIndex((i) => (i + 1) % items.length), 4000);
    return () => clearInterval(t);
  }, [signature, items.length, reduced]);
  const active = items.length ? items[Math.min(index, items.length - 1)] : null;

  // Слайд: пока въезжает новая строка, под ней ещё живёт предыдущая.
  const [shown, setShown] = React.useState<StatusSlide | null>(active);
  const [prev, setPrev] = React.useState<StatusSlide | null>(null);
  const progress = useSharedValue(1);
  const activeKey = active?.key;
  React.useEffect(() => {
    if (!active) {
      setShown(null);
      setPrev(null);
      return;
    }
    if (shown?.key === active.key) return;
    if (reduced) {
      setShown(active);
      setPrev(null);
      return;
    }
    setPrev(shown);
    setShown(active);
    progress.value = 0;
    progress.value = withTiming(1, { duration: 220 });
    // shown намеренно не в зависимостях: сравниваем по ключу выше.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey, reduced]);
  const currentStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ translateX: (1 - progress.value) * 12 }],
  }));
  const previousStyle = useAnimatedStyle(() => ({
    opacity: 1 - progress.value,
    transform: [{ translateX: -progress.value * 12 }],
  }));
  if (!active) return null;
  const colorOf = (s: StatusSlide) => s.color ?? (s.text === viaMesh ? meshColor : theme.textSecondary);
  // У событий текст ровно «Соединение»/«Обновление»/«kMesh» — без хвоста канала.
  const withMesh = (s: StatusSlide) => (s.event ? s.text : s.text + (viaMesh && s.text !== viaMesh && !label ? ` · ${viaMesh}` : ''));
  const current = shown ?? active;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, maxWidth: '100%', height: 18 }}>
      {!label && active.waiting ? <StatusDot color={dotColor} waiting /> : null}
      <View style={{ flexShrink: 1, minWidth: 0, height: 18, justifyContent: 'center' }}>
        {prev && !reduced ? (
          <Reanimated.View style={[previousStyle, { position: 'absolute', left: 0, right: 0 }]} pointerEvents="none">
            <Text numberOfLines={1} style={{ color: colorOf(prev), fontSize: 13.5 }}>
              {withMesh(prev)}
            </Text>
          </Reanimated.View>
        ) : null}
        <Reanimated.View style={currentStyle}>
          <Text numberOfLines={1} style={{ color: colorOf(current), fontSize: 13.5 }}>
            {withMesh(current)}
          </Text>
        </Reanimated.View>
      </View>
    </View>
  );
}

/** Тик раз в минуту для относительного «Был(а) N мин назад», пока есть присутствие. */
function useMinuteTick(active: boolean): number {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

/** Компактная шапка чата: стеклянная капсула с названием и статусом под шапкой диалога. */
export function ChatHeader({
  title,
  chatId,
  channel,
  typingMembers,
  myUsername,
  onBack,
  onMenu,
  onOpenInfo,
  onSearch,
  onAvatarPress,
  avatarRef,
  titleRef,
  hideAvatar,
  nodeOnline,
  moduleOnline,
  avatar,
  chatType,
  membersCount,
  statusText,
  statusPhase,
  presence,
  isBot = false,
  botMiniAppId,
  onBotAppPress,
}: {
  title: string;
  /** Id чата — по нему шапка берёт pending FLIP-переход из строки списка (chatOpenTransition). Без него берётся любой свежий pending. */
  chatId?: string;
  channel: ChatChannel;
  /** Участники чата — по ним подпись «печатает» показывает displayName (сам тик живёт в TypingSubtitle). */
  typingMembers?: ReadonlyArray<TypingMember>;
  /** Своё имя: собственные typing-события в подпись не попадают. */
  myUsername?: string;
  onBack: () => void;
  onMenu: () => void;
  /** Тап по аватару/названию открывает информацию о чате. */
  onOpenInfo?: () => void;
  /** Удержание на шапке/названии: открыть поиск по чату (как в Telegram); повторное удержание при открытом поиске — закрыть. Кнопки-лупы в шапке нет. */
  onSearch?: () => void;
  /** Совместимость вызывающих: раньше переключал иконку кнопки поиска; кнопка удалена, значение больше не читается. */
  searchOpen?: boolean;
  /** Тап по фото: профиль собеседника (личный чат) или информация о чате. */
  onAvatarPress?: () => void;
  avatarRef: React.RefObject<View | null>;
  /** Рамка капсулы с названием: из неё «вырастает» экран информации. */
  titleRef?: React.RefObject<View | null>;
  hideAvatar?: boolean;
  /** Direct-чат: онлайн-статус собеседника для обводки аватара. */
  nodeOnline?: boolean;
  moduleOnline?: boolean;
  avatar?: { objectId: string; key: string; mime: string } | null;
  /** Тип чата — определяет подпись «участники/подписчики». */
  chatType?: 'direct' | 'group' | 'channel' | 'support' | 'saved';
  /** Временный статус соединения вместо метода доставки. */
  statusText?: string | null;
  /** Количество участников/подписчиков. */
  membersCount?: number;
  /** Фаза соединения: её подпись встаёт в ротацию строки статуса. */
  statusPhase?: ConnectionPhase;
  /** Онлайн собеседника: «В сети» / «Был(а) 23 мин назад» — чередуется со статусом соединения. */
  presence?: { online?: boolean; lastSeenAt?: string | null } | null;
  /** Прямой чат с ботом: чип «бот» у имени, без presence-точки. */
  isBot?: boolean;
  /** Привязанное мини-приложение бота. В прямом чате кнопка живёт в композере (между «+» и полем ввода) и здесь не показывается; в шапке остаётся только для не-прямых чатов. */
  botMiniAppId?: string | null;
  onBotAppPress?: () => void;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const haptics = useHaptics();
  const { width } = useWindowDimensions();
  const wide = width >= 900;
  // Удержание шапки: тактильный отклик + всплывающая подсказка, затем поиск.
  const [searchHint, setSearchHint] = React.useState(false);
  const hintTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdSearch = React.useCallback(() => {
    haptics.tap();
    setSearchHint(true);
    if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
    hintTimerRef.current = setTimeout(() => setSearchHint(false), 1100);
    onSearch?.();
  }, [haptics, onSearch]);
  React.useEffect(() => () => {
    if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
  }, []);

  // Появление шапки при открытии чата: мягкий fade + сдвиг сверху.
  const enter = React.useRef(new Animated.Value(reduced ? 1 : 0)).current;
  React.useEffect(() => {
    if (reduced) {
      enter.setValue(1);
      return;
    }
    Animated.spring(enter, {
      toValue: 1,
      damping: motion.softSpring.damping,
      stiffness: motion.softSpring.stiffness,
      mass: motion.softSpring.mass,
      useNativeDriver: false,
    }).start();
  }, [reduced, enter]);

  /* FLIP-переход аватарки из строки списка: строка перед навигацией кладёт в
   * chatOpenTransition рамку своей аватарки. Совпавший по chatId pending
   * прячет аватарку шапки, замер ждёт стабилизации рамки (въезд экрана и
   * enter-анимация шапки ещё двигают её), затем пружина доводит transform
   * из рамки строки в финальную на UI-потоке. Нет pending (прямой вход,
   * диплинк) или motion scale 0 — обычное появление, как раньше. */
  const flipTx = useSharedValue(0);
  const flipTy = useSharedValue(0);
  const flipScale = useSharedValue(1);
  const flipTitle = useSharedValue(1);
  const [flipActive, setFlipActive] = React.useState(false);
  const claimedForRef = React.useRef<string | null>(null);
  const claimedRef = React.useRef<{ chatId: string; startedAt: number } | null>(null);
  const avatarFlipStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: flipTx.value }, { translateY: flipTy.value }, { scale: flipScale.value }],
  }));
  const titleFlipStyle = useAnimatedStyle(() => ({
    opacity: 0.35 + flipTitle.value * 0.65,
    transform: [{ translateY: (1 - flipTitle.value) * 4 }],
  }));

  // Зависимость — только chatId: аватар/название берутся снимком на монтировании
  // (позже подгруженные данные не должны ни отменять, ни перезапускать полёт).
  React.useEffect(() => {
    const claimKey = chatId ?? '__any__';
    if (claimedForRef.current === claimKey) return undefined;
    claimedForRef.current = claimKey;

    if (getMotionScale() === 0 || reduced || hideAvatar) {
      const stale = peekChatOpenTransition();
      if (stale && (!chatId || stale.chatId === chatId)) clearChatOpenTransition(stale.chatId, stale.startedAt);
      return undefined;
    }
    const pending = peekChatOpenTransition();
    if (!pending || (chatId && pending.chatId !== chatId)) return undefined;
    const expectedAvatarId =
      avatar?.objectId ??
      (chatType === 'support' ? 'support' : chatType === 'saved' ? 'saved' : title ? `name:${title}` : null);
    if (expectedAvatarId && pending.avatarId && expectedAvatarId !== pending.avatarId) {
      clearChatOpenTransition(pending.chatId, pending.startedAt);
      return undefined;
    }

    claimedRef.current = { chatId: pending.chatId, startedAt: pending.startedAt };
    setFlipActive(true);
    let cancelled = false;
    let raf = 0;
    let safety: ReturnType<typeof setTimeout> | null = null;
    const done = () => {
      if (safety) {
        clearTimeout(safety);
        safety = null;
      }
      claimedRef.current = null;
      setFlipActive(false);
      clearChatOpenTransition(pending.chatId, pending.startedAt);
    };
    let lastRect: ChatOpenRect | null = null;
    let stable = 0;
    const pollStartedAt = Date.now();
    // Потолок поллинга 350мс (был 650): пружина стартует на ~60% въезда экрана
    // (web — SCREEN_TRANSITION_ENTER_MS.slide, native — animationDuration стека
    // 240мс из _layout), даже если рамка ещё едет; цель пружины (layout-рамка)
    // при этом неподвижно завершает въезд, и аватарка доезжает точно в финал
    // без позднего попа. Стабильность 2 кадра по-прежнему выигрывает гонку,
    // если въезд кончился раньше.
    const FLIP_POLL_CAP_MS = 350;
    const slideMs = Platform.OS === 'web' ? SCREEN_TRANSITION_ENTER_MS.slide : 240;
    const earlyStartAt = pollStartedAt + Math.round(slideMs * 0.6);
    const poll = () => {
      if (cancelled) return;
      const node = avatarRef.current as unknown as
        | { measureInWindow?: (cb: (x: number, y: number, w: number, h: number) => void) => void }
        | null;
      if (!node?.measureInWindow) {
        if (Date.now() - pollStartedAt > FLIP_POLL_CAP_MS) {
          done();
          return;
        }
        raf = requestAnimationFrame(poll);
        return;
      }
      node.measureInWindow((x, y, w, h) => {
        if (cancelled) return;
        if (w <= 0 || h <= 0) {
          if (Date.now() - pollStartedAt > FLIP_POLL_CAP_MS) done();
          else raf = requestAnimationFrame(poll);
          return;
        }
        const rect: ChatOpenRect = { x, y, w, h };
        stable =
          lastRect && Math.abs(x - lastRect.x) <= 1.5 && Math.abs(y - lastRect.y) <= 1.5 && Math.abs(w - lastRect.w) <= 1
            ? stable + 1
            : 0;
        lastRect = rect;
        if (stable < 1 && Date.now() - pollStartedAt <= FLIP_POLL_CAP_MS && Date.now() < earlyStartAt) {
          raf = requestAnimationFrame(poll);
          return;
        }
        // Финальная рамка за пределами окна — замер ещё едет с въездом экрана.
        const cx = rect.x + rect.w / 2;
        if (cx < -80 || cx > width + 80) {
          done();
          return;
        }
        const src = pending.rect;
        flipTx.value = src.x + src.w / 2 - (rect.x + rect.w / 2);
        flipTy.value = src.y + src.h / 2 - (rect.y + rect.h / 2);
        flipScale.value = Math.max(0.2, (src.w + src.h) / 2 / ((rect.w + rect.h) / 2));
        flipTitle.value = 0;
        setFlipActive(false);
        const cfg = {
          damping: motion.spring.damping,
          stiffness: motion.spring.stiffness,
          mass: motion.spring.mass,
          overshootClamping: true,
        };
        flipTx.value = withSpring(0, cfg, (finished) => {
          if (finished) runOnJS(done)();
        });
        flipTy.value = withSpring(0, cfg);
        flipScale.value = withSpring(1, cfg);
        flipTitle.value = withSpring(1, cfg);
        safety = setTimeout(done, 900);
      });
    };
    raf = requestAnimationFrame(poll);
    return () => {
      cancelled = true;
      if (raf) cancelAnimationFrame(raf);
      if (safety) clearTimeout(safety);
      if (claimedRef.current) {
        clearChatOpenTransition(claimedRef.current.chatId, claimedRef.current.startedAt);
        claimedRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId]);

  const dotColor =
    channel === 'internet' ? theme.success : channel === 'kmesh' ? theme.accent : theme.warning;

  const subtitle = statusText
    ? statusText
    : chatType === 'channel' && membersCount
      ? `${membersCount} ${plural(membersCount, 'подписчик', 'подписчика', 'подписчиков')}`
      : chatType === 'group' && membersCount
        ? `${membersCount} ${plural(membersCount, 'участник', 'участника', 'участников')}`
        : STATUS_LABEL[channel];
  // Канал kMesh виден и там, где подпись занята участниками или статусом собеседника.
  const viaMesh = channel === 'kmesh' || channel === 'kmeshOffline' ? STATUS_LABEL[channel] : '';
  const meshColor = channel === 'kmeshOffline' ? theme.danger : theme.textSecondary;

  // Присутствие пересчитывается раз в минуту, чтобы «23 мин назад» не застывало.
  const presenceNow = useMinuteTick(Boolean(presence));
  const presenceText = presence ? presenceLabel({ ...presence, now: presenceNow }) : null;
  // События соединения/kMesh: берём уже существующие источники — фазу
  // соединения и факт активного kMesh-шлюза/канала. Событие временно
  // заменяет строку присутствия (3 с на статус внутри 9-секундного окна),
  // затем возвращается «В сети»/«Был(а) …».
  const transportModule = useStore((s) => s.transportModule);
  const transportGateway = useStore((s) => s.transportGateway);
  const transportKnown = useStore((s) => s.transportKnown);
  const meshActive =
    channel === 'kmesh' ||
    channel === 'kmeshOffline' ||
    Boolean(transportModule && transportGateway);
  const eventSlide = useStatusEvents({ phase: statusPhase ?? null, meshActive, transportKnown });
  const statusSlides: StatusSlide[] = presenceText
    ? [{ key: `presence:${presenceText}`, text: presenceText, color: presenceText === 'В сети' ? theme.success : theme.textSecondary }]
    : [];

  // Шапка по макету: стеклянная «назад», капсула с названием и статусом, квадратный аватар справа.
  const titleSize = wide ? 17 : 20;
  return (
    <Animated.View
      style={[
        styles.header,
        {
          // Safe-area принадлежит оболочке — здесь только вертикальный ритм.
          paddingTop: wide ? 14 : 12,
          paddingHorizontal: wide ? 16 : 12,
          opacity: enter,
          transform: [{ translateY: enter.interpolate({ inputRange: [0, 1], outputRange: [-10, 0] }) }],
        },
      ]}
    >
      <View style={[styles.row, wide && { gap: 8 }]}>
        {/* Фоновый слой удержания на всю строку шапки (минус её кнопки — они
            следующими братьями лежат поверх и получают свои касания): раньше
            долгое нажатие жило только на капсуле названия. Короткий тап по
            фону ничего не делает — onPress не задан. */}
        <Pressable
          onLongPress={holdSearch}
          delayLongPress={380}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={styles.longPressLayer}
        />
        {wide ? null : (
        <PressableScale pressedScale={0.9} onPress={onBack} accessibilityRole="button" accessibilityLabel="Назад" hitSlop={6}>
          <Glass radius={23} fill={GLASS_FILL_BUTTON} intensity={72} style={[styles.round, wide && { width: 46, height: 46 }]}>
            <Ionicons name="chevron-back" size={wide ? 22 : 26} color={theme.textPrimary} />
          </Glass>
        </PressableScale>
        )}

        <Reanimated.View ref={titleRef as never} collapsable={false} style={[titleFlipStyle, { flex: 1, minWidth: 0 }]}>
        <PressableScale
          pressedScale={0.97}
          onPress={onOpenInfo}
          onLongPress={holdSearch}
          delayLongPress={380}
          accessibilityRole="button"
          accessibilityLabel={`${title || 'Диалог'}: информация, удержание — поиск по чату`}
          containerStyle={{ flex: 1, minWidth: 0 }}
          style={{ flex: 1 }}
        >
          <Glass radius={24} fill={GLASS_FILL_BUTTON} intensity={72} style={[styles.pill, wide && { height: 50 }]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', maxWidth: '100%' }}>
              <MotiView
                key={`title-${title}`}
                from={reduced ? { opacity: 1 } : { opacity: 0, translateY: -3 }}
                animate={{ opacity: 1, translateY: 0 }}
                transition={reduced ? { type: 'timing', duration: 0 } : motion.quick}
              >
                <Text numberOfLines={1} style={{ color: theme.textPrimary, fontWeight: '800', fontSize: titleSize, flexShrink: 1 }}>
                  {title || 'Диалог'}
                </Text>
                {isBot ? (
                  <View style={{ marginLeft: 6 }}>
                    <BotBadge />
                  </View>
                ) : null}
              </MotiView>
            </View>
            <TypingSubtitle
              chatId={chatId}
              members={typingMembers}
              myUsername={myUsername ?? ''}
              fallback={subtitle}
              viaMesh={viaMesh}
              dotColor={dotColor}
              meshColor={meshColor}
              slides={statusSlides}
              eventSlide={eventSlide}
            />
          </Glass>
        </PressableScale>
        </Reanimated.View>

        {chatType !== 'direct' && botMiniAppId && onBotAppPress ? (
          <PressableScale
            pressedScale={0.92}
            onPress={onBotAppPress}
            accessibilityRole="button"
            accessibilityLabel="Открыть приложение бота"
            hitSlop={6}
          >
            <Glass radius={23} fill={GLASS_FILL_BUTTON} intensity={72} style={[styles.round, wide ? { width: 46, height: 46 } : { width: 52, height: 52 }]}>
              <Ionicons name="apps-outline" size={22} color={theme.textPrimary} />
            </Glass>
          </PressableScale>
        ) : null}

        <PressableScale
          pressedScale={0.92}
          onPress={onAvatarPress ?? onOpenInfo}
          onLongPress={onMenu}
          accessibilityRole="button"
          accessibilityLabel={chatType === 'direct' ? 'Профиль собеседника' : 'Информация о чате'}
          accessibilityHint="Долгое нажатие — меню чата"
        >
          <Reanimated.View style={avatarFlipStyle}>
            <View ref={avatarRef as never} style={{ opacity: hideAvatar || flipActive ? 0 : 1 }}>
              {/* Геометрия как в строке списка (54px; мобильный squircle r≈18,
                  широкий r14): FLIP-scale стартует с ~1 и радиус не «прыгает»
                  в момент settle. Раньше было 58/48 r13 — пружина масштабировала
                  картинку, а радиус доводился скачком в конце. */}
              <Avatar
                name={title || 'Диалог'}
                size={54}
                radius={wide ? 14 : undefined}
                squircle={!wide}
                ringSize={3}
                nodeOnline={nodeOnline}
                moduleOnline={moduleOnline}
                avatar={avatar}
              />
            </View>
          </Reanimated.View>
        </PressableScale>
      </View>
      {/* Подсказка удержания шапки: живёт вне потока, поверх ленты, и гаснет сама. */}
      <MotiView
        animate={{ opacity: searchHint ? 1 : 0, translateY: searchHint ? 0 : -4 }}
        transition={reduced ? { type: 'timing', duration: 0 } : motion.quick}
        pointerEvents="none"
        style={[styles.searchHint, { backgroundColor: theme.surfaceElevated, borderColor: theme.line }]}
      >
        <Ionicons name="search" size={12} color={theme.accent} />
        <Text style={{ color: theme.textPrimary, fontSize: 12, fontWeight: '700' }}>Поиск по чату</Text>
      </MotiView>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  header: { paddingHorizontal: 12, paddingBottom: 8, zIndex: 5 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  // На всю ширину шапки и до её верхнего края (paddingTop оболочки строки —
  // 12/14px); низ — по низу строки, чтобы не перехватывать старт скролла ленты.
  longPressLayer: { position: 'absolute', top: -14, left: -12, right: -12, bottom: 0 },
  round: { width: 56, height: 56, alignItems: 'center', justifyContent: 'center' },
  pill: { height: 58, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 18, alignSelf: 'stretch' },
  searchHint: {
    position: 'absolute',
    top: 6,
    alignSelf: 'center',
    zIndex: 30,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  dotWrap: { width: 9, height: 9, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 7, height: 7, borderRadius: 4 },
  pulseRing: { position: 'absolute', width: 7, height: 7, borderRadius: 4 },
});
