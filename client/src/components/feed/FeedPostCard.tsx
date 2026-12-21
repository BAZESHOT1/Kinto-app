/**
 * Карточка поста ленты (гибрид Telegram-канала и Reddit-строки):
 *
 *  [аватар] Имя канала · @username · 12,4 тыс. подписчиков   [Подписаться]
 *  текст поста (длинный свёрнут до ~200 символов)
 *  медиа (фото-сетка / видео-постер / файл)
 *  подпись (тоже сворачивается)
 *  [реакции]                          [комментарии N]  дата
 *
 * Строка memo и получает стабильные колбэки: FlashList рециклит ячейки, а
 * точечный patch кэша (feedQuery.ts) заменяет объект только у затронутого
 * поста, так что соседние карточки не перерисовываются.
 *
 * Длинный текст раскрывается на месте кнопкой «Показать больше»/«Свернуть»
 * (без перехода): само состояние раскрытия живёт на экране в Set по id поста,
 * поэтому переживает рециклинг ячейки и обновление ленты. Карточка получает
 * только boolean `expanded`, а колбэк стабилен, поэтому memo-строки соседних
 * постов не перерисовываются.
 *
 * Тап по каналу открывает его чат, кнопка комментариев — пост в чате
 * (?msg=), где живёт обсуждение.
 */
import React from 'react';
import {
  Animated,
  Easing,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../theme/useTheme';
import { Avatar } from '../Avatar';
import { PressableScale } from '../chat/PressableScale';
import { FeedMedia } from './FeedMedia';
import { FeedReactions } from './FeedReactions';
import { channelMetaLine, formatCount, formatPostDate } from './feedFormat';
import type { FeedChannel, FeedPost } from './feedTypes';

/** Сердечко двойного тапа: та же реакция, что в быстром наборе. */
const HEART = '❤️';
/** Окно двойного тапа, мс: как у Instagram и системных двойных кликов. */
const DOUBLE_TAP_MS = 300;
const BURST_MS = 620;

/**
 * Сколько символов поста/подписи видно в свёрнутой карточке. Дальше текст
 * раскрывается кнопкой «Показать больше» на месте, без перехода.
 */
export const FEED_TEXT_PREVIEW_CHARS = 200;

/**
 * Первые `limit` символов строки с многоточием. Режем по кодовым точкам
 * (Array.from), а не по UTF-16: эмодзи и составные символы не разваливаются
 * на половинки. Короткий текст возвращается целиком.
 */
export function feedTextPreview(text: string, limit = FEED_TEXT_PREVIEW_CHARS): string {
  const chars = Array.from(text);
  if (chars.length <= limit) return text;
  return `${chars.slice(0, limit).join('').replace(/\s+$/, '')}…`;
}

/**
 * Состояние наведения для ПК. Pressable сам обрабатывает onHoverIn/out на web
 * (на нативе события просто не приходят), поэтому хук безопасен везде.
 */
function useHover(): {
  hovered: boolean;
  hoverProps: { onHoverIn: () => void; onHoverOut: () => void };
} {
  const [hovered, setHovered] = React.useState(false);
  const hoverProps = React.useMemo(
    () => ({
      onHoverIn: () => setHovered(true),
      onHoverOut: () => setHovered(false),
    }),
    [],
  );
  return { hovered, hoverProps };
}

export interface FeedPostCardProps {
  post: FeedPost;
  /**
   * Пост раскрыт: длинный текст и подпись показаны целиком. Состояние живёт
   * на экране (Set по id поста), поэтому переживает рециклинг ячейки.
   */
  expanded?: boolean;
  /** Переключить раскрытие поста (id). */
  onToggleExpand?: (postId: string) => void;
  /** Открыть чат канала. */
  onOpenChannel: (chatId: string) => void;
  /** Открыть обсуждение поста. */
  onOpenComments: (post: FeedPost) => void;
  /** Подписаться на канал: сеть и патч кэша живут на экране. */
  onSubscribe: (channelId: string) => Promise<void>;
  /** «Показать меньше такого»: локальный вес канала и темы. */
  onShowLess: (channel: FeedChannel) => void;
  /** «Скрыть канал»: убрать канал из ленты до восстановления. */
  onHideChannel: (channel: FeedChannel) => void;
  /** Поставить/снять реакцию поста (оптимистичный патч кэша живёт на экране). */
  onToggleReaction: (post: FeedPost, emoji: string) => void;
}

/**
 * Кнопка раскрытия текста: «Показать больше» / «Свернуть».
 *
 * Pressable на web сам даёт клавиатуре фокус и Enter/Space (react-native-web),
 * на native работает как обычная кнопка: роль, подпись и состояние раскрытия
 * уходят в скринридер.
 */
function ExpandToggle({ expanded, onPress }: { expanded: boolean; onPress: (event: GestureResponderEvent) => void }) {
  const theme = useTheme();
  const hover = useHover();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      accessibilityLabel={expanded ? 'Свернуть текст поста' : 'Показать текст поста полностью'}
      hitSlop={8}
      {...hover.hoverProps}
      style={({ pressed }) => [
        styles.moreBtn,
        {
          backgroundColor: hover.hovered ? theme.surfacePressed : 'transparent',
          opacity: pressed ? 0.55 : 1,
        },
      ]}
    >
      <Text style={{ color: theme.accent, fontSize: 13, fontWeight: '700' }}>
        {expanded ? 'Свернуть' : 'Показать больше'}
      </Text>
      <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={13} color={theme.accent} />
    </Pressable>
  );
}

export const FeedPostCard = React.memo(function FeedPostCard({
  post,
  expanded = false,
  onToggleExpand,
  onOpenChannel,
  onOpenComments,
  onSubscribe,
  onShowLess,
  onHideChannel,
  onToggleReaction,
}: FeedPostCardProps) {
  const theme = useTheme();
  const { channel } = post;
  // Ключ по каналу: FlashList переиспользует ячейку под другой пост, и
  // «идёт подписка» не должно переехать на чужую карточку.
  const [subscribingId, setSubscribingId] = React.useState<string | null>(null);
  const subscribing = subscribingId === channel.id;
  const [subscribeHover, setSubscribeHover] = React.useState(false);
  // Меню действий канала: открывается из «…» в шапке карточки.
  const [menuOpen, setMenuOpen] = React.useState(false);
  const closeMenu = React.useCallback(() => setMenuOpen(false), []);
  const handleShowLess = React.useCallback(() => {
    setMenuOpen(false);
    onShowLess(channel);
  }, [channel, onShowLess]);
  const handleHideChannel = React.useCallback(() => {
    setMenuOpen(false);
    onHideChannel(channel);
  }, [channel, onHideChannel]);

  // Строка канала: подписчики/тема форматируются один раз на пост.
  const meta = React.useMemo(() => channelMetaLine(channel), [channel]);

  // ПК: подсветка наведения на действиях карточки (на телефоне не срабатывает).
  const menuHover = useHover();
  const commentsHover = useHover();

  /**
   * Двойной тап по содержимому поста: как в Instagram, ставит ❤️ (или снимает
   * его вторым двойным тапом). Координаты вспышки берём из события: locationX/Y
   * отсчитываются от зоны контента, поэтому сердце появляется под пальцем или
   * курсором, а не в фиксированном месте.
   */
  const burst = React.useRef(new Animated.Value(0)).current;
  const lastTapAt = React.useRef(0);
  const zoneRef = React.useRef<View | null>(null);
  const [burstAt, setBurstAt] = React.useState<{ x: number; y: number; on: boolean } | null>(null);
  // FlashList переиспользует ячейку под другой пост: тап и вспышка не должны
  // переезжать на соседнюю карточку.
  React.useEffect(() => {
    lastTapAt.current = 0;
    setBurstAt(null);
  }, [post.id]);
  const playBurst = React.useCallback(
    (x: number, y: number, on: boolean) => {
      setBurstAt({ x, y, on });
      burst.stopAnimation();
      burst.setValue(0);
      Animated.timing(burst, {
        toValue: 1,
        duration: BURST_MS,
        easing: Easing.out(Easing.quad),
        // На web нативный драйвер не поддерживается: анимация идёт на JS, но
        // она короткая и не блокирует скролл (только transform/opacity).
        useNativeDriver: Platform.OS !== 'web',
      }).start();
    },
    [burst],
  );
  // Реакции Hub принимает только от участников канала: у неподписанного поста
  // двойной тап ничего не делает (как и чипсы реакций без onToggle).
  const canReact = channel.subscribed === true;
  const handleContentPress = React.useCallback(
    (event: GestureResponderEvent) => {
      const now = Date.now();
      const doubleTap = now - lastTapAt.current <= DOUBLE_TAP_MS;
      lastTapAt.current = doubleTap ? 0 : now;
      if (!doubleTap || !canReact) return;
      const hadHeart = post.reactions.some((r) => r.emoji === HEART && r.mine);
      const { pageX, pageY, locationX, locationY } = event.nativeEvent;
      if (Platform.OS === 'web') {
        // react-native-web считает locationX/Y от самого Pressable.
        playBurst(Number.isFinite(locationX) ? locationX : 24, Number.isFinite(locationY) ? locationY : 24, !hadHeart);
      } else if (zoneRef.current && Number.isFinite(pageX) && Number.isFinite(pageY)) {
        // Нативно locationX/Y считаются от дочернего target (Text, подпись):
        // переводим оконные координаты в координаты зоны контента.
        zoneRef.current.measureInWindow((x, y, width, height) => {
          const clamp = (v: number, max: number) => Math.max(0, Math.min(v, max));
          playBurst(clamp(pageX - x, width), clamp(pageY - y, height), !hadHeart);
        });
      } else {
        playBurst(24, 24, !hadHeart);
      }
      // PUT /reactions — toggle: Hub сам решает, поставить или снять реакцию.
      onToggleReaction(post, HEART);
    },
    [canReact, onToggleReaction, playBurst, post],
  );
  const burstStyle = React.useMemo(
    () => ({
      opacity: burst.interpolate({ inputRange: [0, 0.12, 0.72, 1], outputRange: [0, 1, 1, 0] }),
      transform: [
        { scale: burst.interpolate({ inputRange: [0, 0.22, 0.6, 1], outputRange: [0.45, 1.28, 1.02, 1.45] }) },
        { translateY: burst.interpolate({ inputRange: [0, 1], outputRange: [0, -26] }) },
      ],
    }),
    [burst],
  );

  const handleSubscribe = React.useCallback(() => {
    if (subscribing || !channel.id) return;
    setSubscribingId(channel.id);
    void onSubscribe(channel.id).finally(() => setSubscribingId((cur) => (cur === channel.id ? null : cur)));
  }, [channel.id, onSubscribe, subscribing]);

  const showSubscribe = channel.subscribed !== true;
  // Реакции доступны только подписчикам: Hub требует членство в канале.
  const handleToggle = React.useCallback(
    (emoji: string) => onToggleReaction(post, emoji),
    [onToggleReaction, post],
  );
  const commentsLabel =
    post.commentsCount !== undefined
      ? `Комментарии, ${post.commentsCount}`
      : 'Открыть обсуждение поста';

  /* --------------------------------------------------- раскрытие текста --
   * Длина считается по кодовым точкам один раз на пост: свёрнутая карточка
   * показывает первые ~200 символов, раскрытая - весь текст. Состояние
   * раскрытия у поста одно: кнопка под текстом раскрывает и подпись тоже
   * (второй такой же кнопки под медиа не появляется). */
  const textLong = post.text ? Array.from(post.text).length > FEED_TEXT_PREVIEW_CHARS : false;
  const captionLong = post.caption ? Array.from(post.caption).length > FEED_TEXT_PREVIEW_CHARS : false;
  const canExpand = textLong || captionLong;
  const isExpanded = expanded && canExpand;
  const handleExpandPress = React.useCallback(
    (event: GestureResponderEvent) => {
      // Кнопка живёт внутри зоны двойного тапа: не даём нажатию дойти до неё,
      // иначе два быстрых нажатия по «Показать больше» поставили бы ❤️.
      event.stopPropagation?.();
      onToggleExpand?.(post.id);
    },
    [onToggleExpand, post.id],
  );

  return (
    <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.line }]}>
      {/* ------------------------------------------------------ шапка канала -- */}
      <View style={styles.channelRow}>
        <Pressable
          onPress={() => channel.id && onOpenChannel(channel.id)}
          disabled={!channel.id}
          accessibilityRole="button"
          accessibilityLabel={`Канал ${channel.name}`}
          hitSlop={4}
        >
          <Avatar name={channel.name} avatar={channel.avatarRef ?? null} size={38} squircle hasModule={false} />
        </Pressable>
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={styles.nameRow}>
            <Text numberOfLines={1} style={{ color: theme.textPrimary, fontSize: 15, fontWeight: '800', flexShrink: 1 }}>
              {channel.name}
            </Text>
            {/* Подписка: маленькая полупрозрачная галочка рядом с именем канала. */}
            {channel.subscribed === true ? (
              <Ionicons name="checkmark-circle" size={14} color={theme.accent} style={{ opacity: 0.55 }} />
            ) : null}
          </View>
          {meta ? (
            <Text numberOfLines={1} style={{ color: theme.textSecondary, fontSize: 12, marginTop: 1 }}>
              {meta}
            </Text>
          ) : null}
        </View>
        {showSubscribe ? (
          <PressableScale
            pressedScale={0.94}
            onPress={handleSubscribe}
            onHoverIn={() => setSubscribeHover(true)}
            onHoverOut={() => setSubscribeHover(false)}
            disabled={subscribing || !channel.id}
            accessibilityRole="button"
            accessibilityLabel={`Подписаться на ${channel.name}`}
            style={({ pressed }) => [
              styles.subscribe,
              {
                backgroundColor: subscribeHover ? theme.accent : theme.accentSoft,
                opacity: subscribing || !channel.id ? 0.5 : pressed ? 0.7 : 1,
              },
            ]}
          >
            <Text style={{ color: subscribeHover ? theme.onAccent : theme.accent, fontSize: 12.5, fontWeight: '800' }}>
              {subscribing ? '…' : 'Подписаться'}
            </Text>
          </PressableScale>
        ) : null}
        <Pressable
          onPress={() => setMenuOpen(true)}
          accessibilityRole="button"
          accessibilityLabel={`Действия с каналом ${channel.name}`}
          hitSlop={6}
          {...menuHover.hoverProps}
          style={({ pressed }) => [
            styles.menuBtn,
            {
              opacity: pressed ? 0.55 : 1,
              backgroundColor: menuHover.hovered ? theme.surfacePressed : 'transparent',
            },
          ]}
        >
          <Ionicons name="ellipsis-horizontal" size={18} color={theme.textSecondary} />
        </Pressable>
      </View>

      {/* ------------------------------------------------------- содержимое --
          Вся зона контента — детектор двойного тапа. Вложенные кнопки медиа
          остаются кликабельными: в RN жест забирает ближайший Pressable. */}
      <Pressable
        ref={zoneRef}
        onPress={handleContentPress}
        accessibilityHint={canReact ? 'Двойное нажатие ставит или снимает сердечко' : undefined}
        style={styles.contentZone}
      >
        {post.text ? (
          <View style={styles.textBlock}>
            <Text style={[styles.body, { color: theme.textPrimary }]} selectable>
              {isExpanded || !textLong ? post.text : feedTextPreview(post.text)}
            </Text>
            {textLong ? <ExpandToggle expanded={isExpanded} onPress={handleExpandPress} /> : null}
          </View>
        ) : null}
        {post.poll ? (
          <View style={[styles.poll, { backgroundColor: theme.surfaceElevated, borderColor: theme.line }]}>
            <Ionicons name="stats-chart-outline" size={15} color={theme.accent} />
            <Text numberOfLines={2} style={{ flex: 1, color: theme.textPrimary, fontSize: 13.5, fontWeight: '600' }}>
              {post.poll.question && post.poll.question !== post.text ? post.poll.question : 'Опрос'}
            </Text>
          </View>
        ) : null}
        {post.media ? (
          <FeedMedia media={post.media} postId={post.id} createdAt={post.createdAt} channelName={channel.name} />
        ) : null}
        {post.caption ? (
          <View style={styles.textBlock}>
            <Text style={[styles.caption, { color: theme.textSecondary }]} selectable>
              {isExpanded || !captionLong ? post.caption : feedTextPreview(post.caption)}
            </Text>
            {/* Одна кнопка на пост: если текст уже длинный, она стоит под ним. */}
            {captionLong && !textLong ? <ExpandToggle expanded={isExpanded} onPress={handleExpandPress} /> : null}
          </View>
        ) : null}
        {burstAt ? (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.burst,
              { left: burstAt.x - 40, top: burstAt.y - 40 },
              burstStyle,
            ]}
          >
            <Text style={styles.burstHeart}>{burstAt.on ? '❤️' : '🤍'}</Text>
          </Animated.View>
        ) : null}
      </Pressable>

      {/* ----------------------------------------------------------- футер -- */}
      <View style={styles.footer}>
        {post.reactions.length || channel.subscribed === true ? (
          <FeedReactions
            reactions={post.reactions}
            total={post.reactionsTotal}
            onToggle={channel.subscribed === true ? handleToggle : undefined}
          />
        ) : null}
        <View style={{ flex: 1 }} />
        <Pressable
          onPress={() => onOpenComments(post)}
          disabled={!post.chatId}
          accessibilityRole="button"
          accessibilityLabel={commentsLabel}
          hitSlop={6}
          {...commentsHover.hoverProps}
          style={({ pressed }) => [
            styles.commentsBtn,
            {
              backgroundColor: pressed || commentsHover.hovered ? theme.surfacePressed : theme.surfaceElevated,
              borderColor: theme.line,
              opacity: post.chatId ? 1 : 0.45,
            },
          ]}
        >
          <Ionicons name="chatbubble-outline" size={15} color={theme.textSecondary} />
          <Text style={{ color: theme.textSecondary, fontSize: 12.5, fontWeight: '700' }}>
            {post.commentsCount ? formatCount(post.commentsCount) : 'Обсудить'}
          </Text>
        </Pressable>
        {post.views !== undefined ? (
          <View style={styles.views} accessibilityLabel={`Просмотры: ${post.views}`}>
            <Ionicons name="eye-outline" size={14} color={theme.textDisabled} />
            <Text style={{ color: theme.textDisabled, fontSize: 11.5, fontWeight: '600' }}>
              {formatCount(post.views)}
            </Text>
          </View>
        ) : null}
        {post.createdAt ? (
          <Text style={{ color: theme.textDisabled, fontSize: 11.5 }}>{formatPostDate(post.createdAt)}</Text>
        ) : null}
      </View>

      {/* ------------------------------------------------ меню действий канала -- */}
      <Modal visible={menuOpen} transparent animationType="fade" onRequestClose={closeMenu}>
        <View style={styles.menuBackdrop}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={closeMenu}
            accessibilityRole="button"
            accessibilityLabel="Закрыть меню"
          />
          <View style={[styles.menuCard, { backgroundColor: theme.surfaceElevated, borderColor: theme.line }]}>
            <Text numberOfLines={1} style={[styles.menuTitle, { color: theme.textPrimary }]}>
              {channel.name}
            </Text>
            <Pressable
              onPress={handleShowLess}
              accessibilityRole="button"
              accessibilityLabel="Показать меньше такого"
              style={({ pressed }) => [styles.menuRow, { backgroundColor: pressed ? theme.surfacePressed : 'transparent' }]}
            >
              <Ionicons name="remove-circle-outline" size={21} color={theme.accent} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ color: theme.textPrimary, fontSize: 15, fontWeight: '700' }}>Показать меньше такого</Text>
                <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 16 }}>
                  Убрать посты канала и понизить похожие темы
                </Text>
              </View>
            </Pressable>
            <Pressable
              onPress={handleHideChannel}
              accessibilityRole="button"
              accessibilityLabel="Скрыть канал"
              style={({ pressed }) => [styles.menuRow, { backgroundColor: pressed ? theme.dangerSoft : 'transparent' }]}
            >
              <Ionicons name="eye-off-outline" size={21} color={theme.danger} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ color: theme.danger, fontSize: 15, fontWeight: '700' }}>Скрыть канал</Text>
                <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 16 }}>
                  Убрать все посты «{channel.name}» из ленты
                </Text>
              </View>
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
});

const styles = StyleSheet.create({
  card: {
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 14,
    gap: 10,
    marginBottom: 10,
  },
  channelRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 4, minWidth: 0 },
  views: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  subscribe: {
    height: 30,
    paddingHorizontal: 12,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  contentZone: { gap: 10 },
  // Текст и кнопка раскрытия: кнопка идёт вплотную к тексту, а не на общий gap.
  textBlock: { gap: 2, alignItems: 'flex-start' },
  // Ширина карточки может расти, но строка текста остаётся читаемой:
  // на 3 колонках ультраширокого экрана карточка шире комфортных ~70 символов.
  body: { fontSize: 15, lineHeight: 21, maxWidth: 560 },
  caption: { fontSize: 13, lineHeight: 18, marginTop: -2, maxWidth: 560 },
  // Кнопка «Показать больше»: высота не меньше 32, чтобы палец не промахивался.
  moreBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    minHeight: 32,
    paddingHorizontal: 8,
    marginLeft: -8,
    borderRadius: 10,
  },
  burst: {
    position: 'absolute',
    width: 80,
    height: 80,
    alignItems: 'center',
    justifyContent: 'center',
  },
  burstHeart: { fontSize: 54 },
  poll: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    paddingHorizontal: 11,
    paddingVertical: 9,
  },
  footer: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  commentsBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 28,
    paddingHorizontal: 10,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  menuBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  menuBackdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    padding: 14,
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
  menuCard: {
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 8,
    gap: 2,
  },
  menuTitle: {
    fontSize: 12.5,
    fontWeight: '800',
    letterSpacing: 0.3,
    textTransform: 'uppercase',
    paddingHorizontal: 12,
    paddingTop: 8,
    paddingBottom: 6,
  },
  menuRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderRadius: 14,
    minHeight: 48,
  },
});
