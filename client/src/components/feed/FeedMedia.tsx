/**
 * Медиа поста в ленте.
 *
 * Компактный контракт ленты отдаёт только вид медиа (и, возможно, готовые
 * url/blurhash элементов) — без ключей расшифровки и файловых дескрипторов,
 * поэтому тяжёлые MediaMessage/MediaAlbum из чата здесь не переиспользуются:
 * им нужен ViewMessage с file/key/viewer-контекстом. Вместо этого честная
 * витрина:
 *  - фото/альбом/GIF: сетка до 4 картинок (если Hub дал url) или плейсхолдер;
 *  - видео: постер-рамка с кнопкой play и длительностью;
 *  - файлы/аудио/голосовые: строка вложения с именем и размером.
 *
 * Все ветки защитные: неизвестный kind рисует нейтральный чип «Вложение»,
 * отсутствие url не ломает сетку.
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../theme/useTheme';
import { formatBytes, formatDuration } from './feedFormat';
import { isVisualMedia, type FeedMedia as FeedMediaData } from './feedTypes';

const KIND_LABEL: Record<string, string> = {
  image: 'Фото',
  photo: 'Фото',
  picture: 'Фото',
  album: 'Альбом',
  gif: 'GIF',
  sticker: 'Стикер',
  video: 'Видео',
  media: 'Медиа',
  file: 'Файл',
  audio: 'Аудио',
  voice: 'Голосовое',
  document: 'Документ',
};

function labelOf(kind: string): string {
  return KIND_LABEL[kind] ?? 'Вложение';
}

function fileIcon(kind: string): keyof typeof Ionicons.glyphMap {
  if (kind === 'voice') return 'mic-outline';
  if (kind === 'audio') return 'musical-notes-outline';
  if (kind === 'video') return 'videocam-outline';
  if (kind === 'media') return 'attach-outline';
  return 'document-outline';
}

export const FeedMedia = React.memo(function FeedMedia({ media }: { media: FeedMediaData }) {
  // Hub отдаёт общий kind 'media' без mime: blurhash есть только у картинки,
  // поэтому он и решает, рисовать визуальную витрину или строку вложения.
  const visual = isVisualMedia(media.kind) || (media.kind === 'media' && media.items.some((i) => i.blurhash));
  if (visual) return <FeedVisual media={media} />;
  if (media.kind === 'video') return <FeedVideo media={media} />;
  return <FeedFile media={media} />;
});

function FeedVisual({ media }: { media: FeedMediaData }) {
  const theme = useTheme();
  const items = media.items.filter((i) => i.url);
  const blur = media.items.find((i) => i.blurhash)?.blurhash;
  if (!items.length) {
    const count = media.items.length;
    const label = `${labelOf(media.kind)}${count > 1 ? ` · ${count}` : ''}`;
    // Hub отдал blurhash — рисуем размытый набросок вместо пустой иконки.
    if (blur) {
      return (
        <View style={[styles.placeholder, styles.blurTile, { backgroundColor: theme.surfaceElevated }]} accessibilityLabel={label}>
          <Image
            source={null}
            placeholder={{ blurhash: blur, width: 24, height: 24 }}
            placeholderContentFit="cover"
            style={{ width: '100%', height: '100%' }}
          />
          <View style={[styles.kindBadge, { backgroundColor: 'rgba(0,0,0,0.55)' }]}>
            <Ionicons name="images-outline" size={13} color="#FFFFFF" />
            <Text style={{ color: '#FFFFFF', fontSize: 11.5, fontWeight: '700' }}>{label}</Text>
          </View>
        </View>
      );
    }
    return (
      <View
        style={[styles.placeholder, { backgroundColor: theme.surfaceElevated, borderColor: theme.line }]}
        accessibilityLabel={label}
      >
        <Ionicons name="images-outline" size={26} color={theme.textSecondary} />
        <Text style={{ color: theme.textSecondary, fontSize: 12.5, fontWeight: '600' }}>{label}</Text>
      </View>
    );
  }
  const shown = items.slice(0, 4);
  const single = shown.length === 1;
  const tileH = single ? 220 : 120;
  const hidden = items.length - shown.length;
  return (
    <View style={styles.grid}>
      {shown.map((item, i) => (
        <View
          key={`${item.url ?? 'item'}-${i}`}
          style={[
            styles.tile,
            { width: single ? '100%' : '49.4%', height: tileH, backgroundColor: theme.surfaceElevated },
          ]}
        >
          <Image
            source={{ uri: item.url }}
            style={{ width: '100%', height: '100%' }}
            contentFit="cover"
            placeholder={item.blurhash ? { blurhash: item.blurhash, width: 24, height: 24 } : undefined}
            placeholderContentFit="cover"
            transition={120}
          />
          {i === shown.length - 1 && hidden > 0 ? (
            <View style={[StyleSheet.absoluteFill, styles.moreOverlay]}>
              <Text style={styles.moreText}>+{hidden}</Text>
            </View>
          ) : null}
        </View>
      ))}
    </View>
  );
}

function FeedVideo({ media }: { media: FeedMediaData }) {
  const theme = useTheme();
  const duration = formatDuration(media.durationSec);
  return (
    <View
      style={[styles.video, { backgroundColor: theme.bubbleOther, borderColor: theme.line }]}
      accessibilityLabel={`Видео${duration ? `, ${duration}` : ''}`}
    >
      <View style={[styles.playCircle, { backgroundColor: theme.accent }]}>
        <Ionicons name="play" size={22} color={theme.onAccent} />
      </View>
      {duration ? (
        <View style={styles.durationBadge}>
          <Text style={styles.durationText}>{duration}</Text>
        </View>
      ) : null}
    </View>
  );
}

function FeedFile({ media }: { media: FeedMediaData }) {
  const theme = useTheme();
  const label = labelOf(media.kind);
  const size = formatBytes(media.sizeBytes);
  return (
    <View
      style={[styles.fileRow, { backgroundColor: theme.surfaceElevated, borderColor: theme.line }]}
      accessibilityLabel={`${label}${media.name ? `: ${media.name}` : ''}${size ? `, ${size}` : ''}`}
    >
      <View style={[styles.fileIcon, { backgroundColor: theme.accentSoft }]}>
        <Ionicons name={fileIcon(media.kind)} size={18} color={theme.accent} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '700' }}>
          {media.name ?? label}
        </Text>
        <Text numberOfLines={1} style={{ color: theme.textSecondary, fontSize: 11.5 }}>
          {[label, size].filter(Boolean).join(' · ')}
        </Text>
      </View>
      <Ionicons name="download-outline" size={18} color={theme.textDisabled} />
    </View>
  );
}

const styles = StyleSheet.create({
  placeholder: {
    height: 150,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  blurTile: { overflow: 'hidden', borderColor: 'transparent' },
  kindBadge: {
    position: 'absolute',
    left: 8,
    bottom: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 22,
    paddingHorizontal: 8,
    borderRadius: 11,
  },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 3 },
  tile: { borderRadius: 12, overflow: 'hidden' },
  moreOverlay: { backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center' },
  moreText: { color: '#FFFFFF', fontSize: 18, fontWeight: '800' },
  video: {
    height: 190,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playCircle: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', paddingLeft: 3 },
  durationBadge: {
    position: 'absolute',
    right: 8,
    bottom: 8,
    paddingHorizontal: 7,
    height: 20,
    borderRadius: 10,
    backgroundColor: 'rgba(0,0,0,0.6)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  durationText: { color: '#FFFFFF', fontSize: 11, fontWeight: '700' },
  fileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 10,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  fileIcon: { width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
});
