/**
 * Вкладка «Галерея»: медиа-сетка окна вложений.
 * Первая плитка — камера (открывает экран съёмки), дальше галерея телефона/ПК
 * и уже выбранные файлы как превью. Ничего не отправляет: копит очередь,
 * отправка — кнопкой «Прикрепить» в шелле.
 */
import React from 'react';
import { Image, Platform, Pressable, ScrollView, StyleSheet, Text, View, type DimensionValue } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { MotiView } from 'moti';
import { useTheme } from '../../../theme/useTheme';
import { useIsWide } from '../../../theme/useIsWide';
import { useReducedMotion } from '../../useReducedMotion';
import { motion } from '../../../theme/motion';
import type { PickedFile } from '../../file';
import { bytesToDataUri } from '../MediaMessage';
import { MAX_ATTACH_FILES } from './attachTypes';
import { formatFileSize, mimeGroup, readWebInput } from './helpers';
import { WebInput } from './WebInput';

export function MediaTab({
  queue,
  onAdd,
  onRemove,
  onOpenCamera,
  onError,
}: {
  queue: PickedFile[];
  onAdd: (files: PickedFile[]) => void;
  onRemove: (index: number) => void;
  onOpenCamera: () => void;
  onError?: (message: string) => void;
}) {
  const theme = useTheme();
  const wide = useIsWide();
  const reduced = useReducedMotion();
  const galleryRef = React.useRef<HTMLInputElement | null>(null);
  const web = Platform.OS === 'web';
  const remaining = Math.max(0, MAX_ATTACH_FILES - queue.length);

  const pickGallery = async () => {
    if (remaining <= 0) {
      onError?.(`Максимум ${MAX_ATTACH_FILES} файлов`);
      return;
    }
    if (web) {
      galleryRef.current?.click();
      return;
    }
    try {
      const { pickManyFromGallery } = await import('../../../data/galleryPicker');
      const files = await pickManyFromGallery({ videos: true, limit: Math.max(1, remaining) });
      if (files.length) onAdd(files);
    } catch (e) {
      onError?.(e instanceof Error ? e.message : 'Не удалось открыть галерею');
    }
  };

  const tileWidth: DimensionValue = wide ? '23%' : '31%';
  // data-URI для превью считаем один раз на изменение очереди, а не на каждый рендер.
  const previews = React.useMemo(
    () => queue.map((f) => (mimeGroup(f.mime) === 'image' ? bytesToDataUri(f.bytes, f.mime) : null)),
    [queue],
  );

  return (
    <View style={styles.root}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.grid}>
          {/* Камера всегда первая: «снять сейчас» — самый частый сценарий. */}
          <Tile
            width={tileWidth}
            icon="camera"
            label="Камера"
            primary
            onPress={onOpenCamera}
            delay={0}
            reduced={reduced}
          />
          <Tile
            width={tileWidth}
            icon="images-outline"
            label="Галерея"
            hint={web ? 'Телефон или ПК' : 'Фото и видео'}
            onPress={() => void pickGallery()}
            delay={1}
            reduced={reduced}
          />
          {queue.map((file, index) => (
            <QueueTile
              key={`${file.name}-${index}`}
              file={file}
              preview={previews[index] ?? null}
              width={tileWidth}
              onRemove={() => onRemove(index)}
              delay={index + 2}
              reduced={reduced}
            />
          ))}
        </View>
        <Text style={[styles.hint, { color: theme.textSecondary }]}>
          {queue.length
            ? `Выбрано ${queue.length} из ${MAX_ATTACH_FILES} · отправьте кнопкой «Прикрепить»`
            : `Медиа из галереи телефона или компьютера · до ${MAX_ATTACH_FILES} файлов`}
        </Text>
      </ScrollView>
      {web ? (
        <WebInput
          ref={galleryRef}
          type="file"
          accept="image/*,video/*"
          multiple
          hidden
          onChange={() => void readWebInput(galleryRef.current).then((files) => files.length && onAdd(files))}
        />
      ) : null}
    </View>
  );
}

function Tile({
  width,
  icon,
  label,
  hint,
  onPress,
  primary,
  delay,
  reduced,
}: {
  width: DimensionValue;
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  hint?: string;
  onPress: () => void;
  primary?: boolean;
  delay: number;
  reduced: boolean;
}) {
  const theme = useTheme();
  const color = primary ? theme.accent : theme.textPrimary;
  return (
    <MotiView
      from={reduced ? { opacity: 1 } : { opacity: 0, scale: 0.94 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={reduced ? { type: 'timing', duration: 0 } : { ...motion.spring, delay: Math.min(delay, 8) * motion.staggerStepMs }}
      style={{ width }}
    >
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={hint ? `${label}: ${hint}` : label}
        style={({ pressed }) => [
          styles.tile,
          {
            backgroundColor: pressed ? theme.surfacePressed : theme.surface,
            borderColor: primary ? theme.accent : theme.line,
            borderWidth: primary ? 1.5 : 1,
            opacity: pressed ? 0.9 : 1,
          },
        ]}
      >
        <View style={[styles.tileIcon, { backgroundColor: primary ? theme.accentSoft : theme.surfaceElevated }]}>
          <Ionicons name={icon} size={22} color={color} />
        </View>
        <Text style={[styles.tileLabel, { color }]} numberOfLines={1}>
          {label}
        </Text>
        {hint ? (
          <Text style={[styles.tileHint, { color: theme.textSecondary }]} numberOfLines={1}>
            {hint}
          </Text>
        ) : null}
      </Pressable>
    </MotiView>
  );
}

function QueueTile({
  file,
  preview,
  width,
  onRemove,
  delay,
  reduced,
}: {
  file: PickedFile;
  /** Готовый data-URI превью для изображений (null для остальных). */
  preview: string | null;
  width: DimensionValue;
  onRemove: () => void;
  delay: number;
  reduced: boolean;
}) {
  const theme = useTheme();
  const group = mimeGroup(file.mime);
  return (
    <MotiView
      from={reduced ? { opacity: 1 } : { opacity: 0, scale: 0.94 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={reduced ? { type: 'timing', duration: 0 } : { ...motion.spring, delay: Math.min(delay, 8) * motion.staggerStepMs }}
      style={{ width }}
    >
      <View style={[styles.tile, styles.queueTile, { backgroundColor: theme.surface, borderColor: theme.line }]}>
        {preview ? (
          <Image source={{ uri: preview }} resizeMode="cover" style={StyleSheet.absoluteFill} />
        ) : (
          <View style={{ alignItems: 'center', gap: 5, paddingHorizontal: 4 }}>
            <Ionicons
              name={
                (group === 'video'
                  ? 'videocam-outline'
                  : group === 'audio'
                    ? 'musical-notes-outline'
                    : 'document-outline') as keyof typeof Ionicons.glyphMap
              }
              size={22}
              color={theme.textSecondary}
            />
            <Text style={{ color: theme.textSecondary, fontSize: 10 }} numberOfLines={1}>
              {formatFileSize(file.bytes.length) || file.name}
            </Text>
          </View>
        )}
        <Pressable
          onPress={onRemove}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={`Убрать ${file.name}`}
          style={styles.remove}
        >
          <Ionicons name="close" size={13} color="#fff" />
        </Pressable>
      </View>
    </MotiView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0 },
  scroll: { flex: 1 },
  scrollContent: { paddingTop: 4, paddingBottom: 10 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tile: {
    aspectRatio: 1,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 4,
    overflow: 'hidden',
  },
  queueTile: { borderWidth: 1 },
  tileIcon: { width: 38, height: 38, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  tileLabel: { fontSize: 11.5, fontWeight: '700' },
  tileHint: { fontSize: 9.5, fontWeight: '500' },
  remove: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 20,
    height: 20,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  hint: { fontSize: 11.5, lineHeight: 16, marginTop: 10, textAlign: 'center' },
});
