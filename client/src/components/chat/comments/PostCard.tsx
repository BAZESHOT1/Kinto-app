/**
 * Карточка поста в обсуждении в духе поста Telegram-канала: аватар канала,
 * имя и время, текст, медиа и нижняя строка с реакциями и просмотрами.
 * Реакции - компактные чипсы «эмодзи + число»; тап открывает список
 * отреагировавших (onReact), как в ленте канала.
 *
 * Данные поста берём из кэша ленты (`messages`) или одиночного `getMessage`,
 * реакции обновляются теми же WS-патчами, что и в ленте канала.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { Avatar } from '../../Avatar';
import { useTheme } from '../../../theme/useTheme';
import type { Chat } from '../../../data/api';
import type { ViewMessage } from '../../../data/messaging';
import { formatDuration, formatSize } from '../MediaMessage';
import { getCachedMediaUri, loadMediaUri } from '../mediaCache';
import { bubblePalette } from '../bubbleTokens';
import { ReactionGlyph } from '../ReactionRow';
import { SkeletonBlock } from '../../skeletons/Skeleton';
import { fmtTime, fmtViews } from './model';
import { LinkedText } from '../../LinkedText';

/** Миниатюра медиа поста: картинка, видео/голос с длительностью или документ. */
function PostMedia({ post }: { post: ViewMessage }) {
  const theme = useTheme();
  const file = post.file ?? post.files?.[0];
  const extra = Math.max(0, (post.files?.length ?? 0) - 1);
  const mime = (file?.mime ?? '').toLowerCase();
  const isImage = mime.startsWith('image/') || Boolean(post.localPreview);
  const isVideo = mime.startsWith('video/');
  const isAudio = mime.startsWith('audio/');
  const imageItem = React.useMemo<ViewMessage | null>(() => (file ? { ...post, file } : null), [post, file]);
  const [uri, setUri] = React.useState<string | null>(() => (imageItem ? getCachedMediaUri(imageItem) : null));

  React.useEffect(() => {
    if (!imageItem || !isImage) return undefined;
    let alive = true;
    const cached = getCachedMediaUri(imageItem);
    if (cached) {
      setUri(cached);
      return undefined;
    }
    setUri(null);
    void loadMediaUri(imageItem)
      .then((value) => {
        if (alive && value) setUri(value);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
    // Кэш-ключ определяется id и ключом файла, остальные поля поста не важны.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [post.id, file?.id, file?.key, isImage]);

  if (!file) return null;

  const duration = formatDuration(file.duration);
  const badge = extra > 0 ? `+${extra}` : duration || '';

  if (isImage) {
    return (
      <View style={styles.mediaWrap}>
        {uri ? (
          <Image source={uri} style={[styles.media, { backgroundColor: theme.surfacePressed }]} contentFit="cover" transition={140} />
        ) : (
          <SkeletonBlock width="100%" height={160} radius={12} />
        )}
        {(duration || extra > 0) && badge ? (
          <View style={styles.mediaBadge}>
            <Ionicons name={extra > 0 ? 'copy-outline' : 'videocam-outline'} size={10.5} color="#fff" />
            <Text style={styles.mediaBadgeText}>{badge}</Text>
          </View>
        ) : null}
      </View>
    );
  }

  if (isVideo) {
    return (
      <View style={[styles.mediaTile, { backgroundColor: theme.surfacePressed, borderColor: theme.line }]}>
        <Ionicons name="play-circle" size={36} color={theme.textPrimary} />
        <Text style={[styles.mediaTileText, { color: theme.textSecondary }]} numberOfLines={1}>
          Видео{duration ? ` · ${duration}` : ''}
        </Text>
        {extra > 0 ? <Text style={[styles.mediaTileText, { color: theme.textDisabled }]}>ещё {extra}</Text> : null}
      </View>
    );
  }

  if (isAudio) {
    return (
      <View style={[styles.docRow, { backgroundColor: theme.surfacePressed, borderColor: theme.line }]}>
        <Ionicons name="mic-outline" size={18} color={theme.accent} />
        <Text style={[styles.docName, { color: theme.textPrimary }]} numberOfLines={1}>
          {file.name || 'Голосовое'}
        </Text>
        <Text style={[styles.docMeta, { color: theme.textSecondary }]}>{duration}</Text>
      </View>
    );
  }

  return (
    <View style={[styles.docRow, { backgroundColor: theme.surfacePressed, borderColor: theme.line }]}>
      <Ionicons name="document-text-outline" size={18} color={theme.accent} />
      <Text style={[styles.docName, { color: theme.textPrimary }]} numberOfLines={1}>
        {file.name || 'Вложение'}
      </Text>
      <Text style={[styles.docMeta, { color: theme.textSecondary }]}>{formatSize(file.size)}</Text>
    </View>
  );
}

/** Нижняя строка поста: чипсы реакций слева, просмотры справа. */
function PostReactions({ post, onReact }: { post: ViewMessage; onReact: (emoji?: string) => void }) {
  const theme = useTheme();
  const reactions = post.reactions ?? [];
  return (
    <View style={styles.footRow}>
      {reactions.map((r) => (
        <Pressable
          key={r.emoji}
          onPress={() => onReact(r.emoji)}
          accessibilityRole="button"
          accessibilityLabel={`Реакция ${r.emoji}, ${r.count}. Показать, кто отреагировал`}
          style={({ pressed }) => [
            styles.reactionChip,
            {
              backgroundColor: r.mine ? theme.accentSoft : theme.surfacePressed,
              borderColor: r.mine ? theme.accent : theme.line,
              opacity: pressed ? 0.7 : 1,
            },
          ]}
        >
          <ReactionGlyph emoji={r.emoji} playOnce={false} />
          <Text style={[styles.reactionCount, { color: r.mine ? theme.accent : theme.textSecondary }]}>{r.count}</Text>
        </Pressable>
      ))}
      <View style={{ flex: 1 }} />
      <View style={styles.views}>
        <Ionicons name="eye-outline" size={13} color={theme.textDisabled} />
        <Text style={{ color: theme.textDisabled, fontSize: 11.5, fontWeight: '600' }}>{fmtViews(post.viewsCount)}</Text>
        {post.edited ? <Text style={{ color: theme.textDisabled, fontSize: 11.5 }}>· изменён</Text> : null}
      </View>
    </View>
  );
}

export function PostCard({
  post,
  chat,
  loading,
  onReact,
}: {
  post: ViewMessage | null;
  chat: Chat | null;
  loading?: boolean;
  onReact: (emoji?: string) => void;
}) {
  const theme = useTheme();
  const palette = bubblePalette(theme, { post: true });
  const [expanded, setExpanded] = React.useState(false);
  const [collapsed, setCollapsed] = React.useState(false);

  if (loading && !post) {
    return (
      <View style={[styles.card, { backgroundColor: palette.background, borderColor: palette.border }]}>
        <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
          <SkeletonBlock width={30} height={30} radius={15} />
          <View style={{ flex: 1, gap: 6 }}>
            <SkeletonBlock width="38%" height={11} radius={5} />
            <SkeletonBlock width="64%" height={11} radius={5} />
          </View>
        </View>
      </View>
    );
  }

  if (!post) {
    return (
      <View style={[styles.card, styles.missing, { backgroundColor: palette.background, borderColor: palette.border }]}>
        <Ionicons name="chatbox-ellipses-outline" size={22} color={theme.textDisabled} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '700' }}>Пост недоступен</Text>
          <Text style={{ color: theme.textSecondary, fontSize: 12 }} numberOfLines={2}>
            Возможно, он удалён или лента ещё не загрузилась.
          </Text>
        </View>
      </View>
    );
  }

  const longText = (post.text?.length ?? 0) > 240;
  // В канале лицо поста — сам канал, а не личный аккаунт автора публикации.
  const authorName = chat?.title || post.senderUsername || 'Канал';
  return (
    <View style={[styles.card, { backgroundColor: palette.background, borderColor: palette.border }]}>
      <View style={styles.head}>
        <Avatar
          name={authorName}
          size={32}
          avatar={chat?.type === 'channel' ? chat?.avatar : undefined}
          hasModule={false}
        />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '800' }} numberOfLines={1}>
            {authorName}
          </Text>
          <Text style={{ color: theme.textDisabled, fontSize: 11 }} numberOfLines={1}>
            {post.asChannel ? 'от имени канала' : 'пост канала'} · {fmtTime(post.createdAt)}
          </Text>
        </View>
        <Pressable
          onPress={() => setCollapsed((v) => !v)}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={collapsed ? 'Развернуть пост' : 'Свернуть пост'}
          style={({ pressed }) => [{ opacity: pressed ? 0.5 : 1 }]}
        >
          <Ionicons name={collapsed ? 'chevron-down' : 'chevron-up'} size={16} color={theme.textDisabled} />
        </Pressable>
      </View>

      {collapsed ? (
        post.text ? (
          <Text style={{ color: theme.textSecondary, fontSize: 12.5, marginTop: 5 }} numberOfLines={1}>
            {post.text}
          </Text>
        ) : null
      ) : (
        <>
          {post.text ? (
            <View>
              <LinkedText
                text={post.text}
                style={{ color: theme.textPrimary, fontSize: 14.5, lineHeight: 20, marginTop: 7 }}
                numberOfLines={expanded || !longText ? undefined : 4}
              />
              {longText ? (
                <Pressable
                  onPress={() => setExpanded((v) => !v)}
                  accessibilityRole="button"
                  accessibilityLabel={expanded ? 'Свернуть пост' : 'Показать пост полностью'}
                  hitSlop={6}
                >
                  <Text style={{ color: theme.accent, fontSize: 12.5, fontWeight: '700', marginTop: 3 }}>
                    {expanded ? 'Свернуть' : 'Показать полностью'}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}

          <View style={{ marginTop: 7 }}>
            <PostMedia post={post} />
          </View>

          <PostReactions post={post} onReact={onReact} />
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12, paddingVertical: 10 },
  missing: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  mediaWrap: { borderRadius: 12, overflow: 'hidden' },
  media: { width: '100%', height: 160, borderRadius: 12 },
  mediaBadge: {
    position: 'absolute',
    right: 7,
    bottom: 7,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    borderRadius: 8,
    paddingHorizontal: 6,
    paddingVertical: 2,
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  mediaBadgeText: { color: '#fff', fontSize: 10.5, fontWeight: '700' },
  mediaTile: { height: 120, borderRadius: 12, borderWidth: 1, alignItems: 'center', justifyContent: 'center', gap: 4 },
  mediaTileText: { fontSize: 12, fontWeight: '600' },
  docRow: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 12, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 9 },
  docName: { flex: 1, minWidth: 0, fontSize: 13, fontWeight: '600' },
  docMeta: { fontSize: 11.5, fontWeight: '600' },
  footRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 5, marginTop: 8 },
  reactionChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 2,
    minHeight: 24,
  },
  reactionCount: { fontSize: 11, fontWeight: '800' },
  views: { flexDirection: 'row', alignItems: 'center', gap: 4 },
});
