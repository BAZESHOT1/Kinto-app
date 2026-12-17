/**
 * Комментарий под постом канала: линии ветки слева, аватар, имя в цвете
 * роли или имя канала, бейдж «админ»/«мод»/«автор», цитата ответа, текст и
 * время справа снизу.
 *
 * Владелец и админы канала не подписываются личным ником: Hub помечает их
 * `asChannel`, и строка показывает название и аватар канала. Модераторы и
 * участники остаются личными (у модератора бейдж «мод»).
 *
 * Отдельной ветки комментариев Hub не хранит: цитата ответа едет снимком
 * внутри зашифрованного payload (`reply`), поэтому после перезагрузки
 * страницы блок ответа остаётся, а старые клиенты видят только текст.
 */
import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { AvatarInfo } from '../../../data/api';
import { Avatar } from '../../Avatar';
import { useTheme } from '../../../theme/useTheme';
import { roleColor } from '../roles';
import { DateChip, OpBadge, RoleBadge, ThreadLines, UnreadDivider } from './Pills';
import { CommentReactions } from './CommentReactions';
import {
  commentReactionsTotal,
  displayCommentText,
  fmtTime,
  loadCommentBody,
  peekCommentBody,
  type CommentBody,
  type CommentRow,
} from './model';

/** Тело комментария с ленивой расшифровкой и общим кэшем по objectId. */
function useCommentBody(
  comment: CommentRow,
  chatId: string,
  onDecoded?: (id: string, body: CommentBody) => void,
): CommentBody | null {
  const [body, setBody] = React.useState<CommentBody | null>(() => peekCommentBody(comment));
  const decodedRef = React.useRef(onDecoded);
  decodedRef.current = onDecoded;

  React.useEffect(() => {
    let cancelled = false;
    const known = peekCommentBody(comment);
    if (known !== null) {
      setBody(known);
      decodedRef.current?.(comment.id, known);
      return undefined;
    }
    setBody(null);
    void loadCommentBody(comment, chatId)
      .then((value) => {
        if (cancelled) return;
        setBody(value);
        decodedRef.current?.(comment.id, value);
      })
      .catch(() => {
        if (!cancelled) setBody(null);
      });
    return () => {
      cancelled = true;
    };
    // Строка пересоздаётся при рефетче: слушаем поля, а не идентичность объекта.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [comment.id, comment.text, comment.objectId, comment.nonce, comment.header, chatId]);

  return body;
}

/** Подсветка совпадений поиска внутри текста (один Text, без вложенных контейнеров). */
function highlight(text: string, query: string, color: string, background: string): React.ReactNode {
  const q = query.trim();
  if (!q) return text;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const parts = text.split(new RegExp(`(${escaped})`, 'ig'));
  if (parts.length === 1) return text;
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      <Text key={i} style={{ color, backgroundColor: background, fontWeight: '700' }}>
        {part}
      </Text>
    ) : (
      part
    ),
  );
}

export const CommentBubble = React.memo(function CommentBubble({
  comment,
  chatId,
  channel,
  role,
  myUserId,
  myUsername,
  deleting,
  dateLabel,
  unread,
  searchQuery,
  depth = 0,
  vdepth = 0,
  hasChildren = false,
  collapsed = false,
  onDelete,
  onReply,
  onToggleReaction,
  onToggleCollapse,
  onDecoded,
}: {
  comment: CommentRow;
  chatId: string;
  /** Идентичность канала: имя и аватар для комментариев от имени канала. */
  channel?: { title: string; avatar?: AvatarInfo | null } | null;
  /** Роль автора из chatInfo.members. */
  role?: string | null;
  myUserId: string;
  myUsername: string;
  deleting: boolean;
  /** Пилюля даты над первым комментарием дня. */
  dateLabel?: string | null;
  /** Разделитель «Новые» над первым непрочитанным. */
  unread?: boolean;
  searchQuery?: string;
  /** Логическая глубина в ветке. */
  depth?: number;
  /** Визуальная глубина: число линий слева (отступ не растёт после 4). */
  vdepth?: number;
  hasChildren?: boolean;
  collapsed?: boolean;
  onDelete: (comment: CommentRow) => void;
  onReply: (comment: CommentRow, body: string) => void;
  onToggleReaction?: (comment: CommentRow, emoji: string) => void;
  onToggleCollapse?: (id: string) => void;
  onDecoded?: (id: string, body: CommentBody) => void;
}) {
  const theme = useTheme();
  const body = useCommentBody(comment, chatId, onDecoded);
  const mine = comment.userId === myUserId || comment.username === myUsername;
  const removable = comment.canDelete ?? mine;
  // Админ/владелец канала говорит от имени канала: личный ник и бейдж не нужны.
  const asChannel = Boolean(comment.asChannel && channel?.title);
  const authorName = asChannel ? channel!.title : comment.username || 'Участник';
  const authorAvatar = asChannel ? channel!.avatar : undefined;
  const nameColor = asChannel
    ? theme.textPrimary
    : mine
      ? theme.accent
      : role && role !== 'member'
        ? roleColor(theme, role)
        : theme.textPrimary;
  const bubbleBg = mine ? theme.accentSoft : theme.surface;
  const bubbleBorder = mine ? theme.accent : theme.line;
  const score = commentReactionsTotal(comment);

  return (
    <View>
      {dateLabel ? <DateChip label={dateLabel} /> : null}
      {unread ? <UnreadDivider /> : null}
      <View style={styles.row}>
        <ThreadLines depth={vdepth} />
        <Avatar name={authorName} avatar={authorAvatar} size={depth > 0 ? 26 : 32} hasModule={false} />
        <View style={styles.column}>
          <Pressable
            onLongPress={() => onReply(comment, body?.text ?? '')}
            delayLongPress={320}
            accessibilityRole="button"
            accessibilityLabel={`Комментарий ${authorName}`}
            accessibilityHint="Долгое нажатие — ответить"
            style={[styles.bubble, { backgroundColor: bubbleBg, borderColor: bubbleBorder }]}
          >
            {/* Хвостик пузыря к аватару. */}
            <View style={[styles.tail, { backgroundColor: bubbleBg, borderColor: bubbleBorder }]} />
            <View style={styles.nameRow}>
              {hasChildren ? (
                <Pressable
                  onPress={() => onToggleCollapse?.(comment.id)}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel={collapsed ? 'Развернуть ответы' : 'Свернуть ответы'}
                  style={({ pressed }) => [{ opacity: pressed ? 0.55 : 1 }]}
                >
                  <Ionicons
                    name={collapsed ? 'chevron-forward' : 'chevron-down'}
                    size={13}
                    color={theme.textSecondary}
                  />
                </Pressable>
              ) : null}
              <Text style={[styles.name, { color: nameColor }]} numberOfLines={1}>
                {authorName}
              </Text>
              {asChannel ? (
                <Ionicons name="megaphone-outline" size={12} color={theme.accent} />
              ) : (
                <RoleBadge role={role} />
              )}
              {comment.isPostAuthor ? <OpBadge /> : null}
            </View>
            {body?.reply ? (
              <View
                style={[
                  styles.quote,
                  { backgroundColor: theme.surfacePressed, borderColor: theme.line },
                ]}
              >
                <View style={[styles.quoteBar, { backgroundColor: theme.accent }]} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={{ color: theme.accent, fontSize: 11.5, fontWeight: '800' }} numberOfLines={1}>
                    @{body.reply.username}
                  </Text>
                  <Text style={{ color: theme.textSecondary, fontSize: 12.5 }} numberOfLines={2}>
                    {body.reply.text || '…'}
                  </Text>
                </View>
              </View>
            ) : null}
            <Text style={[styles.body, { color: theme.textPrimary }]}>
              {body ? highlight(displayCommentText(body), searchQuery ?? '', theme.accent, theme.accentSoft) : '…'}
            </Text>
            <View style={styles.footer}>
              <View style={styles.footerSide}>
                <Pressable
                  onPress={() => onReply(comment, body?.text ?? '')}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel={`Ответить ${authorName}`}
                  style={({ pressed }) => [styles.footerBtn, { opacity: pressed ? 0.55 : 1 }]}
                >
                  <Ionicons name="arrow-undo-outline" size={13} color={theme.textDisabled} />
                </Pressable>
                {score > 0 ? (
                  <View
                    style={styles.footerBtn}
                    accessible
                    accessibilityLabel={`Реакций: ${score}`}
                  >
                    <Ionicons name="happy-outline" size={12} color={theme.textDisabled} />
                    <Text style={[styles.time, { color: theme.textDisabled }]}>{score}</Text>
                  </View>
                ) : null}
              </View>
              <View style={styles.footerSide}>
                <Text style={[styles.time, { color: theme.textDisabled }]}>{fmtTime(comment.createdAt)}</Text>
                {removable ? (
                  <Pressable
                    onPress={() => onDelete(comment)}
                    disabled={deleting}
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel="Удалить комментарий"
                    style={({ pressed }) => [styles.footerBtn, { opacity: deleting ? 0.5 : pressed ? 0.55 : 1 }]}
                  >
                    {deleting ? (
                      <ActivityIndicator size="small" color={theme.danger} />
                    ) : (
                      <Ionicons name="trash-outline" size={13} color={theme.textDisabled} />
                    )}
                  </Pressable>
                ) : null}
              </View>
            </View>
          </Pressable>
          {onToggleReaction ? (
            <CommentReactions
              reactions={comment.reactions ?? []}
              onToggle={(emoji) => onToggleReaction(comment, emoji)}
            />
          ) : null}
        </View>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, paddingVertical: 4, paddingHorizontal: 2 },
  column: { flex: 1, minWidth: 0 },
  bubble: {
    borderRadius: 16,
    borderTopLeftRadius: 6,
    borderWidth: 1,
    paddingHorizontal: 11,
    paddingTop: 7,
    paddingBottom: 5,
    maxWidth: 620,
  },
  tail: {
    position: 'absolute',
    left: -5,
    top: 5,
    width: 9,
    height: 9,
    borderLeftWidth: 1,
    borderBottomWidth: 1,
    transform: [{ rotate: '45deg' }],
  },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingRight: 2 },
  name: { fontSize: 13, fontWeight: '800', flexShrink: 1, minWidth: 0 },
  quote: {
    flexDirection: 'row',
    gap: 7,
    borderRadius: 9,
    borderWidth: 1,
    paddingRight: 7,
    paddingVertical: 5,
    marginTop: 4,
    overflow: 'hidden',
  },
  quoteBar: { width: 3, alignSelf: 'stretch', borderRadius: 2, marginLeft: 1 },
  body: { fontSize: 14.5, lineHeight: 20, marginTop: 2 },
  footer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 2 },
  footerSide: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  footerBtn: { minWidth: 20, height: 20, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 3 },
  time: { fontSize: 10.5, fontWeight: '600' },
});
