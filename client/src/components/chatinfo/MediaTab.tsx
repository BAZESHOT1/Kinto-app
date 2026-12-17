import React from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { MotiView } from 'moti';
import { Image as ExpoImage } from 'expo-image';
import { useTheme } from '../../theme/useTheme';
import { useIsWide } from '../../theme/useIsWide';
import { useReducedMotion } from '../useReducedMotion';
import { type ViewMessage } from '../../data/messaging';
import { getCachedMediaUri, loadMediaUri } from '../chat/mediaCache';
import { isAutoLoadAllowed, useDataSaverActive } from '../../data/dataSaver';
import { SkeletonBlock } from '../skeletons/Skeleton';
import { GlassCard } from '../profile/Glass';

/** Сколько миниатюр грузим сразу: 3 ряда телефона / 2 ряда широкого экрана. */
const MEDIA_BATCH = 9;

/**
 * Вкладка «Медиа»: сетка изображений из сообщений и полноэкранный просмотр.
 *
 * Полный размер берём из общего LRU-кэша медиа и только для окна первых
 * MEDIA_BATCH плиток; остальные показывают blurhash, пока пользователь не
 * пролистает/нажмёт «Показать ещё». В режиме экономии трафика не грузим
 * ничего без тапа по плитке.
 */
export function MediaTab({ messages }: { messages: ViewMessage[] }) {
  const theme = useTheme();
  const wide = useIsWide();
  const reduced = useReducedMotion();
  const saverActive = useDataSaverActive();
  const [uris, setUris] = React.useState<Record<string, string>>({});
  const [failed, setFailed] = React.useState<Record<string, true>>({});
  const [requested, setRequested] = React.useState<Record<string, true>>({});
  const [windowCount, setWindowCount] = React.useState(MEDIA_BATCH);
  const [viewer, setViewer] = React.useState<{ uri: string; name: string } | null>(null);

  const media = React.useMemo(
    () => messages.filter((m) => m.kind === 'media' && m.file && (m.file.mime || '').startsWith('image/')).slice(-60),
    [messages],
  );
  const mediaKey = media.map((m) => `${m.id}:${m.file?.mime ?? ''}`).join('|');
  const requestedKey = Object.keys(requested).sort().join('|');

  React.useEffect(() => {
    let cancelled = false;
    const auto = isAutoLoadAllowed();
    const windowed = media.slice(0, windowCount);
    // Синхронные хиты LRU: уже расшифрованное показываем без загрузки.
    const hits: Record<string, string> = {};
    for (const m of windowed) {
      const hit = getCachedMediaUri(m);
      if (hit) hits[m.id] = hit;
    }
    if (Object.keys(hits).length) setUris((prev) => ({ ...prev, ...hits }));
    void (async () => {
      for (const message of windowed) {
        if (cancelled) return;
        if (hits[message.id] || failed[message.id]) continue;
        if (!auto && !requested[message.id]) continue;
        try {
          const uri = await loadMediaUri(message);
          if (cancelled) return;
          if (!uri) {
            setFailed((prev) => ({ ...prev, [message.id]: true }));
            continue;
          }
          setUris((prev) => ({ ...prev, [message.id]: uri }));
        } catch {
          if (!cancelled) setFailed((prev) => ({ ...prev, [message.id]: true }));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // uris/failed намеренно не в зависимостях — догружаем одним проходом на окно.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mediaKey, windowCount, saverActive, requestedKey]);

  if (!media.length) {
    return (
      <GlassCard>
        <View style={{ alignItems: 'center', gap: 8, paddingVertical: 22 }}>
          <Ionicons name="images-outline" size={34} color={theme.textDisabled} />
          <Text style={{ color: theme.textSecondary, fontSize: 13 }}>В этом чате пока нет изображений</Text>
        </View>
      </GlassCard>
    );
  }

  return (
    <>
      <GlassCard padding={8}>
        <View style={styles.grid}>
          {media.map((m, index) => {
            const uri = uris[m.id];
            const width = wide ? '16%' : '24%';
            const inWindow = index < windowCount || Boolean(requested[m.id]);
            return (
              <MotiView
                key={m.id}
                from={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.94 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ type: 'timing', duration: reduced ? 0 : 200, delay: reduced ? 0 : Math.min(index, 10) * 22 }}
                style={{ width: width as `${number}%`, aspectRatio: 1, padding: 3 }}
              >
                <Pressable
                  onPress={() => {
                    if (uri) setViewer({ uri, name: m.file?.name ?? 'Изображение' });
                    else if (saverActive) setRequested((prev) => (prev[m.id] ? prev : { ...prev, [m.id]: true }));
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={
                    uri ? `Открыть ${m.file?.name ?? 'изображение'}` : `Загрузить ${m.file?.name ?? 'изображение'}`
                  }
                  style={({ pressed }) => [styles.tile, { backgroundColor: theme.surfacePressed, borderColor: theme.line, opacity: pressed ? 0.82 : 1 }]}
                >
                  {uri ? (
                    <ExpoImage
                      source={{ uri }}
                      style={StyleSheet.absoluteFill as never}
                      contentFit="cover"
                      cachePolicy="memory-disk"
                      recyclingKey={m.id}
                      transition={0}
                    />
                  ) : failed[m.id] ? (
                    <Ionicons name="alert-circle-outline" size={22} color={theme.warning} />
                  ) : (
                    <>
                      {m.file?.blur ? (
                        <ExpoImage
                          source={null}
                          placeholder={{ blurhash: m.file.blur, width: 24, height: 24 }}
                          placeholderContentFit="cover"
                          style={StyleSheet.absoluteFill as never}
                        />
                      ) : null}
                      {inWindow ? (
                        <SkeletonBlock fill radius={9} />
                      ) : (
                        <Ionicons name="image-outline" size={20} color={theme.textSecondary} />
                      )}
                    </>
                  )}
                </Pressable>
              </MotiView>
            );
          })}
        </View>
        {windowCount < media.length ? (
          <Pressable
            onPress={() => setWindowCount((count) => Math.min(media.length, count + MEDIA_BATCH))}
            accessibilityRole="button"
            accessibilityLabel="Показать ещё изображения"
            style={({ pressed }) => [styles.moreBtn, { backgroundColor: theme.surfacePressed, borderColor: theme.line, opacity: pressed ? 0.75 : 1 }]}
          >
            <Ionicons name="chevron-down" size={15} color={theme.textSecondary} />
            <Text style={{ color: theme.textSecondary, fontSize: 12.5, fontWeight: '600' }}>
              Показать ещё {Math.min(MEDIA_BATCH, media.length - windowCount)}
            </Text>
          </Pressable>
        ) : null}
      </GlassCard>

      <Modal visible={Boolean(viewer)} transparent animationType="fade" onRequestClose={() => setViewer(null)}>
        <View style={styles.viewer}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setViewer(null)} accessibilityRole="button" accessibilityLabel="Закрыть просмотр" />
          {viewer ? <ExpoImage source={{ uri: viewer.uri }} style={styles.viewerImage} contentFit="contain" cachePolicy="memory-disk" transition={0} /> : null}
          <Pressable
            onPress={() => setViewer(null)}
            accessibilityRole="button"
            accessibilityLabel="Закрыть"
            style={[styles.viewerClose, { backgroundColor: 'rgba(0,0,0,0.55)' }]}
          >
            <Ionicons name="close" size={24} color="#fff" />
          </Pressable>
          {viewer ? (
            <Text style={styles.viewerName} numberOfLines={1}>
              {viewer.name}
            </Text>
          ) : null}
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  tile: { flex: 1, borderRadius: 9, borderWidth: 1, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  moreBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    marginTop: 8,
    borderWidth: 1,
    borderRadius: 11,
    paddingVertical: 9,
  },
  viewer: { flex: 1, backgroundColor: 'rgba(0,0,0,0.94)', alignItems: 'center', justifyContent: 'center' },
  viewerImage: { width: '100%', height: '100%' },
  viewerClose: { position: 'absolute', top: 44, right: 16, width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  viewerName: { position: 'absolute', bottom: 30, left: 20, right: 20, color: 'rgba(255,255,255,0.8)', fontSize: 13, textAlign: 'center' },
});
