import React from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Image as ExpoImage } from 'expo-image';
import { MotiView } from 'moti';
import { useTheme } from '../../theme/useTheme';
import { LottieLoader } from '../lottie/LottieLoader';
import { useEffectiveReduceMotion } from '../../theme/perf';
import { useIsWide } from '../../theme/useIsWide';
import { type ViewMessage } from '../../data/messaging';
import { getCachedMediaUri, loadMediaUri, mediaCacheKey } from './mediaCache';
import { isAutoLoadAllowed, useDataSaverActive } from '../../data/dataSaver';

/** Ключ записи галереи: сообщение + файл (смена файла не показывает прежнюю картинку). */
const galKey = (m: ViewMessage) => `${m.id}:${m.file?.id ?? ''}:${m.file?.key ?? ''}`;

interface MediaThumb {
  id: string;
  message: ViewMessage;
  name: string;
}

/** Галерея вложений: сетка изображений из сообщений + полноэкранный просмотр. */
export function AttachmentsGallery({
  visible,
  messages,
  onClose,
}: {
  visible: boolean;
  messages: ViewMessage[];
  onClose: () => void;
}) {
  const theme = useTheme();
  const wide = useIsWide();
  const reduced = useEffectiveReduceMotion();
  const [uris, setUris] = React.useState<Record<string, string>>({});
  const [failed, setFailed] = React.useState<Record<string, true>>({});
  const [loading, setLoading] = React.useState(false);
  const [viewer, setViewer] = React.useState<{ uri: string; name: string; id: string } | null>(null);
  // Экономия трафика: недостающие превью грузим только по нажатию на плитку.
  const saverActive = useDataSaverActive();
  const [requested, setRequested] = React.useState<Record<string, true>>({});
  const requestedKey = Object.keys(requested).sort().join('|');
  // Окно автозагрузки: открытая галерея не качает все 48 превью разом.
  // Первые две строки грузятся сразу, остальные — по мере прокрутки.
  const GALLERY_BATCH = 12;
  const [windowCount, setWindowCount] = React.useState(GALLERY_BATCH);
  React.useEffect(() => {
    if (!visible) setWindowCount(GALLERY_BATCH);
  }, [visible]);

  const media = React.useMemo<MediaThumb[]>(
    () =>
      messages
        .filter((m) => m.kind === 'media' && m.file && m.file.mime.startsWith('image/'))
        .map((m) => ({ id: m.id, message: m, name: m.file?.name ?? 'Изображение' }))
        .slice(-48),
    [messages],
  );
  const mediaKey = media.map((m) => `${m.id}:${m.message.file?.id ?? ''}:${m.message.file?.mime ?? ''}`).join('|');

  React.useEffect(() => {
    if (!visible) return undefined;
    let cancelled = false;
    // Повторное открытие галереи: всё уже в общем кэше — показываем сразу, без загрузок.
    const hits: Record<string, string> = {};
    for (const m of media) {
      const hit = getCachedMediaUri(m.message);
      if (hit) hits[galKey(m.message)] = hit;
    }
    if (Object.keys(hits).length) setUris((prev) => ({ ...prev, ...hits }));
    const autoAllowed = isAutoLoadAllowed();
    const windowed = media.slice(0, windowCount);
    const missing = windowed.filter((m) => {
      const k = galKey(m.message);
      return !hits[k] && !failed[k] && (autoAllowed || requested[k]);
    });
    if (!missing.length) return undefined;
    setLoading(true);
    void (async () => {
      for (const m of missing) {
        if (cancelled) return;
        const k = galKey(m.message);
        try {
          const uri = await loadMediaUri(m.message);
          if (cancelled) return;
          if (!uri) {
            setFailed((prev) => ({ ...prev, [k]: true }));
            continue;
          }
          setUris((prev) => ({ ...prev, [k]: uri }));
        } catch {
          if (!cancelled) setFailed((prev) => ({ ...prev, [k]: true }));
        }
      }
      if (!cancelled) setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
    // uris/failed намеренно не в зависимостях — догрузка идёт одним проходом
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, mediaKey, saverActive, requestedKey, windowCount]);

  React.useEffect(() => {
    if (!visible) {
      setViewer(null);
    }
  }, [visible]);

  const title = viewer ? 'Фото' : 'Вложения';

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={[styles.root, { backgroundColor: theme.background }]}>
        <View style={[styles.topBar, { borderBottomColor: theme.line }]}>
          <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Закрыть галерею" hitSlop={8} style={styles.iconBtn}>
            <Ionicons name="close" size={24} color={theme.textPrimary} />
          </Pressable>
          <View style={{ flex: 1 }}>
            <Text style={{ color: theme.textPrimary, fontWeight: '700', fontSize: 16 }} numberOfLines={1}>
              {title}
            </Text>
            <Text style={{ color: theme.textSecondary, fontSize: 12 }}>
              {media.length ? `${media.length} изображений` : 'Нет изображений'}
            </Text>
          </View>
        </View>

        <ScrollView
          contentContainerStyle={styles.grid}
          scrollEventThrottle={120}
          onScroll={(e) => {
            const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
            if (contentOffset.y + layoutMeasurement.height < contentSize.height - 240) return;
            setWindowCount((count) => (count >= media.length ? count : Math.min(media.length, count + GALLERY_BATCH)));
          }}
        >
          {media.length === 0 ? (
            <View style={styles.empty}>
              <Ionicons name="images-outline" size={42} color={theme.textDisabled} />
              <Text style={{ color: theme.textSecondary, marginTop: 10, fontSize: 14 }}>В этом чате пока нет вложений</Text>
            </View>
          ) : (
            media.map((m, index) => {
              const key = galKey(m.message);
              const uri = uris[key] ?? getCachedMediaUri(m.message);
              const gatedThumb = !uri && saverActive && !requested[key] && !failed[key];
              const inWindow = index < windowCount;
              return (
                <MotiView
                  key={m.id}
                  from={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.94 }}
                  animate={{ opacity: 1, scale: 1 }}
                  transition={
                    reduced
                      ? { type: 'timing', duration: 0 }
                      : { type: 'timing', duration: 180, delay: Math.min(index, 12) * 18 }
                  }
                  style={[styles.tileWrap, { width: wide ? '24%' : '31.5%' }]}
                >
                  <Pressable
                    onPress={() => {
                      if (gatedThumb) setRequested((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
                      else if (uri) setViewer({ uri, name: m.name, id: m.id });
                    }}
                    accessibilityRole="button"
                    accessibilityLabel="Открыть фотографию"
                    style={({ pressed }) => [styles.tile, { backgroundColor: theme.surface, borderColor: theme.line, opacity: pressed ? 0.85 : 1 }]}
                  >
                    {uri ? (
                      <ExpoImage
                        source={{ uri }}
                        style={StyleSheet.absoluteFill as never}
                        contentFit="cover"
                        cachePolicy="memory-disk"
                        recyclingKey={mediaCacheKey(m.message) ?? m.id}
                        transition={0}
                        autoplay={false}
                        placeholder={m.message.file?.blur ? { blurhash: m.message.file.blur, width: 24, height: 24 } : undefined}
                        placeholderContentFit="cover"
                      />
                    ) : failed[key] ? (
                      <Ionicons name="alert-circle-outline" size={24} color={theme.warning} />
                    ) : gatedThumb ? (
                      <>
                        {m.message.file?.blur ? (
                          <ExpoImage source={null} placeholder={{ blurhash: m.message.file.blur, width: 24, height: 24 }} placeholderContentFit="cover" style={StyleSheet.absoluteFill as never} />
                        ) : null}
                        <Ionicons name="image-outline" size={24} color={theme.textSecondary} />
                      </>
                    ) : inWindow ? (
                      <ActivityIndicator color={theme.accent} />
                    ) : (
                      <>
                        {m.message.file?.blur ? (
                          <ExpoImage source={null} placeholder={{ blurhash: m.message.file.blur, width: 24, height: 24 }} placeholderContentFit="cover" style={StyleSheet.absoluteFill as never} />
                        ) : (
                          <Ionicons name="image-outline" size={24} color={theme.textSecondary} />
                        )}
                      </>
                    )}
                  </Pressable>
                </MotiView>
              );
            })
          )}
        </ScrollView>

        {viewer ? (
          <MotiView from={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ type: 'timing', duration: 180 }} style={styles.viewer}>
            <Pressable style={StyleSheet.absoluteFill as never} onPress={() => setViewer(null)} accessibilityRole="button" accessibilityLabel="Закрыть просмотр" />
            <ExpoImage source={{ uri: viewer.uri }} style={styles.viewerImage} contentFit="contain" cachePolicy="memory-disk" recyclingKey={viewer.id} transition={0} />
            <Pressable onPress={() => setViewer(null)} accessibilityRole="button" accessibilityLabel="Закрыть" style={[styles.viewerClose, { backgroundColor: theme.overlay }]}>
              <Ionicons name="close" size={24} color="#fff" />
            </Pressable>
          </MotiView>
        ) : null}

        {loading && media.length > 0 && !viewer ? (
          <View style={[styles.loadingPill, { backgroundColor: theme.surfaceElevated, borderColor: theme.line }]}>
            <LottieLoader size={20} />
            <Text style={{ color: theme.textSecondary, fontSize: 12 }}>Загружаем превью…</Text>
          </View>
        ) : null}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  topBar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 44, paddingBottom: 10, paddingHorizontal: 12, borderBottomWidth: 1 },
  iconBtn: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', padding: 8, paddingBottom: 40 },
  tileWrap: { aspectRatio: 1, padding: 3 },
  tile: { flex: 1, borderRadius: 10, borderWidth: 1, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  empty: { width: '100%', paddingVertical: 80, alignItems: 'center', justifyContent: 'center' },
  viewer: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.94)', alignItems: 'center', justifyContent: 'center' },
  viewerImage: { width: '100%', height: '100%' },
  viewerClose: { position: 'absolute', top: 44, right: 16, width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  loadingPill: {
    position: 'absolute',
    bottom: 20,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
});
