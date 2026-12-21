/**
 * Вкладка «Галерея»: медиа-сетка окна вложений.
 *
 * Native: сетка фото и видео прямо с устройства (expo-media-library) с
 * альбомами/папками, мультивыбором, превью и честным запасным путём
 * «Системная галерея» (expo-image-picker). Web: обычный <input type="file">.
 * Ничего не отправляет: копит очередь, отправка — кнопкой «Прикрепить» в шелле.
 */
import React from 'react';
import {
  AppState,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type DimensionValue,
} from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { MotiView } from 'moti';
import { useTheme } from '../../../theme/useTheme';
import { useIsWide } from '../../../theme/useIsWide';
import { useReducedMotion } from '../../useReducedMotion';
import { motion } from '../../../theme/motion';
import type { PickedFile } from '../../file';
import { bytesToDataUri } from '../MediaMessage';
import { captureVideoPoster } from '../mediaCache';
import { MAX_ATTACH_FILES } from './attachTypes';
import { formatDuration, formatFileSize, mimeGroup, readWebInput } from './helpers';
import { WebInput } from './WebInput';
import { SkeletonBlock } from '../../skeletons/Skeleton';
import { LottieLoader } from '../../lottie/LottieLoader';
import type { Album, Asset } from 'expo-media-library';
import {
  GALLERY_PAGE_SIZE,
  MAX_BATCH_BYTES,
  VIDEO_HINT_BYTES,
  assetToPickedFile,
  pickFromSystemGallery,
} from './deviceGallery';

export interface MediaTabProps {
  queue: PickedFile[];
  onAdd: (files: PickedFile[]) => void;
  onRemove: (index: number) => void;
  onOpenCamera: () => void;
  onError?: (message: string) => void;
}

export function MediaTab(props: MediaTabProps) {
  return Platform.OS === 'web' ? <WebGallery {...props} /> : <NativeGallery {...props} />;
}

/* ------------------------------------------------------------------- web --- */

/** Web: плитки камеры/галереи и очередь выбранного; галерея — file input. */
function WebGallery({ queue, onAdd, onRemove, onOpenCamera, onError }: MediaTabProps) {
  const theme = useTheme();
  const wide = useIsWide();
  const reduced = useReducedMotion();
  const galleryRef = React.useRef<HTMLInputElement | null>(null);
  const remaining = Math.max(0, MAX_ATTACH_FILES - queue.length);

  const pickGallery = () => {
    if (remaining <= 0) {
      onError?.(`Максимум ${MAX_ATTACH_FILES} файлов`);
      return;
    }
    galleryRef.current?.click();
  };

  const tileWidth: DimensionValue = wide ? '23%' : '31%';
  // data-URI для превью считаем один раз на изменение очереди, а не на каждый рендер.
  const previews = React.useMemo(
    () => queue.map((f) => (mimeGroup(f.mime, f.name) === 'image' ? bytesToDataUri(f.bytes, f.mime) : null)),
    [queue],
  );

  return (
    <View style={styles.root}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.webGrid}>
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
            hint="Телефон или ПК"
            onPress={pickGallery}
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
      <WebInput
        ref={galleryRef}
        type="file"
        // Явные расширения - для пикеров, которые игнорируют image/*,video/*
        // (часть Android/десктопных браузеров не знает HEIC/AVIF/MKV).
        accept="image/*,video/*,.heic,.heif,.avif,.webp,.gif,.bmp,.tif,.tiff,.mov,.m4v,.mkv,.avi,.3gp,.webm"
        multiple
        hidden
        onChange={() => void readWebInput(galleryRef.current).then((files) => files.length && onAdd(files))}
      />
    </View>
  );
}

/* ---------------------------------------------------------------- native --- */

type PermissionState = 'checking' | 'granted' | 'denied' | 'unavailable';
type AccessPrivileges = 'all' | 'limited' | 'none';

/**
 * Один системный запрос доступа за запуск приложения: вкладка перемонтируется
 * при каждом переключении, и без этого диалог возвращался бы после отказа.
 */
let permissionAskedThisLaunch = false;

/**
 * Сетка медиа устройства: альбомы, пагинация, мультивыбор.
 *
 * Права: expo-media-library спрашивает photo+video (Android 13+ гранулярно,
 * iOS - доступ к фото). Отказ не запирает пользователя: остаются системный
 * пикер и камера.
 */
function NativeGallery({ queue, onAdd, onRemove, onOpenCamera, onError }: MediaTabProps) {
  const theme = useTheme();
  const wide = useIsWide();
  const { width: winW } = useWindowDimensions();
  const [permission, setPermission] = React.useState<PermissionState>('checking');
  const [privileges, setPrivileges] = React.useState<AccessPrivileges>('none');
  const [albums, setAlbums] = React.useState<Album[]>([]);
  const [albumId, setAlbumId] = React.useState<string | null>(null);
  const [assets, setAssets] = React.useState<Asset[]>([]);
  const [cursor, setCursor] = React.useState<string | undefined>(undefined);
  const [hasNext, setHasNext] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [loadError, setLoadError] = React.useState('');
  const [selected, setSelected] = React.useState<Asset[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [preview, setPreview] = React.useState<Asset | null>(null);
  const [reloadKey, setReloadKey] = React.useState(0);
  // Токен защищает от гонки: ответ старого альбома не перетирает новый.
  const reqRef = React.useRef(0);

  const remaining = Math.max(0, MAX_ATTACH_FILES - queue.length);
  const selectedIds = React.useMemo(() => new Set(selected.map((a) => a.id)), [selected]);

  const cols = wide ? 5 : 4;
  const GAP = 6;
  const panelW = wide ? Math.min(480, winW - 40) : winW;
  const gridW = Math.max(160, panelW - 28); // content окна вложений: padding 14×2
  const tile = Math.max(44, Math.floor((gridW - GAP * (cols - 1)) / cols));

  /* --- разрешение --- */
  React.useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const ML = await import('expo-media-library');
        if (!(await ML.isAvailableAsync())) {
          if (alive) setPermission('unavailable');
          return;
        }
        let p = await ML.getPermissionsAsync(false, ['photo', 'video']);
        if (!p.granted && p.canAskAgain && !permissionAskedThisLaunch) {
          permissionAskedThisLaunch = true;
          p = await ML.requestPermissionsAsync(false, ['photo', 'video']);
        }
        if (!alive) return;
        setPrivileges(p.accessPrivileges ?? (p.granted ? 'all' : 'none'));
        setPermission(p.granted ? 'granted' : 'denied');
      } catch {
        if (alive) setPermission('unavailable');
      }
    })();
    return () => {
      alive = false;
    };
  }, [reloadKey]);

  // Вернулись из настроек — перепроверяем доступ без ручного «Обновить».
  const permissionRef = React.useRef(permission);
  permissionRef.current = permission;
  React.useEffect(() => {
    let last = AppState.currentState;
    const sub = AppState.addEventListener('change', (next) => {
      const back = /inactive|background/.test(last) && next === 'active';
      last = next;
      if (back && permissionRef.current !== 'granted') setReloadKey((k) => k + 1);
    });
    return () => sub.remove();
  }, []);

  /* --- альбомы --- */
  React.useEffect(() => {
    if (permission !== 'granted') return undefined;
    let alive = true;
    void (async () => {
      try {
        const ML = await import('expo-media-library');
        const list = await ML.getAlbumsAsync({ includeSmartAlbums: true });
        if (alive) setAlbums(albumChips(list));
      } catch {
        /* без альбомов сетка «Все» продолжает работать */
      }
    })();
    return () => {
      alive = false;
    };
  }, [permission, reloadKey]);

  /* --- первая страница ассетов --- */
  React.useEffect(() => {
    if (permission !== 'granted') return undefined;
    let alive = true;
    const token = ++reqRef.current;
    // Другая папка/обновление: старое содержимое не показываем как новое.
    setAssets([]);
    setCursor(undefined);
    setHasNext(false);
    setLoading(true);
    setLoadError('');
    void (async () => {
      try {
        const ML = await import('expo-media-library');
        const page = await ML.getAssetsAsync({
          first: GALLERY_PAGE_SIZE,
          mediaType: [ML.MediaType.photo, ML.MediaType.video],
          sortBy: [ML.SortBy.creationTime],
          ...(albumId ? { album: albumId } : {}),
        });
        if (!alive || token !== reqRef.current) return;
        setAssets(page.assets);
        setCursor(page.endCursor);
        setHasNext(page.hasNextPage);
      } catch (e) {
        if (alive && token === reqRef.current) {
          setLoadError(e instanceof Error ? e.message : 'Не удалось открыть галерею');
        }
      } finally {
        if (alive && token === reqRef.current) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [permission, albumId, reloadKey]);

  const loadMore = React.useCallback(() => {
    if (!hasNext || loading || loadingMore || !cursor) return;
    setLoadingMore(true);
    const token = reqRef.current;
    void (async () => {
      try {
        const ML = await import('expo-media-library');
        const page = await ML.getAssetsAsync({
          first: GALLERY_PAGE_SIZE,
          after: cursor,
          mediaType: [ML.MediaType.photo, ML.MediaType.video],
          sortBy: [ML.SortBy.creationTime],
          ...(albumId ? { album: albumId } : {}),
        });
        if (token !== reqRef.current) return;
        setAssets((prev) => {
          const seen = new Set(prev.map((a) => a.id));
          return [...prev, ...page.assets.filter((a) => !seen.has(a.id))];
        });
        setCursor(page.endCursor);
        setHasNext(page.hasNextPage);
      } catch {
        setHasNext(false);
      } finally {
        setLoadingMore(false);
      }
    })();
  }, [hasNext, loading, loadingMore, cursor, albumId]);

  const openSystemGallery = React.useCallback(async () => {
    if (remaining <= 0) {
      onError?.(`Максимум ${MAX_ATTACH_FILES} файлов`);
      return;
    }
    try {
      const files = await pickFromSystemGallery(Math.max(1, remaining));
      if (files.length) onAdd(files);
    } catch (e) {
      onError?.(e instanceof Error ? e.message : 'Не удалось открыть галерею');
    }
  }, [remaining, onAdd, onError]);

  const toggle = React.useCallback(
    (asset: Asset) => {
      if (selectedIds.has(asset.id)) {
        setSelected((prev) => prev.filter((a) => a.id !== asset.id));
        return;
      }
      if (selected.length >= remaining) {
        onError?.(`Можно добавить не больше ${MAX_ATTACH_FILES} файлов`);
        return;
      }
      setSelected((prev) => (prev.some((a) => a.id === asset.id) ? prev : [...prev, asset]));
    },
    [selectedIds, selected.length, remaining, onError],
  );

  const addSelected = React.useCallback(async () => {
    if (busy || !selected.length) return;
    setBusy(true);
    const files: PickedFile[] = [];
    const failed: string[] = [];
    // Бюджет на одно добавление: 10 больших видео разом не должны убить память.
    let budget = MAX_BATCH_BYTES;
    for (const asset of selected) {
      if (budget <= 0) {
        failed.push('достигнут лимит объёма за одно добавление');
        break;
      }
      try {
        const f = await assetToPickedFile(asset, budget);
        files.push(f);
        budget -= f.bytes.length;
      } catch (e) {
        failed.push(e instanceof Error ? e.message : `Не удалось прочитать ${asset.filename}`);
      }
    }
    setBusy(false);
    if (files.length) {
      onAdd(files);
      setSelected([]);
    }
    if (failed.length) onError?.(failed.length === 1 ? failed[0]! : `${failed[0]} (и ещё ${failed.length - 1})`);
  }, [busy, selected, onAdd, onError]);

  const expandAccess = React.useCallback(async () => {
    try {
      const ML = await import('expo-media-library');
      await ML.presentPermissionsPickerAsync(['photo', 'video']);
    } catch {
      /* старый Android/симулятор: остаётся «Открыть настройки» */
    }
    setReloadKey((k) => k + 1);
  }, []);

  const previews = React.useMemo(
    () => queue.map((f) => (mimeGroup(f.mime, f.name) === 'image' ? bytesToDataUri(f.bytes, f.mime) : null)),
    [queue],
  );
  const bigVideo = queue.find((f) => mimeGroup(f.mime, f.name) === 'video' && f.bytes.length > VIDEO_HINT_BYTES);

  const renderItem = React.useCallback(
    ({ item, index }: { item: Asset; index: number }) => {
      const order = selected.findIndex((a) => a.id === item.id);
      return (
        <AssetTile
          asset={item}
          size={tile}
          gapRight={(index + 1) % cols === 0 ? 0 : GAP}
          order={order}
          onPress={toggle}
          onLongPress={setPreview}
        />
      );
    },
    [tile, cols, selected, toggle],
  );

  return (
    <View style={styles.root}>
      <View style={styles.toolbar}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chips}
          keyboardShouldPersistTaps="handled"
        >
          <Chip icon="camera" label="Камера" primary onPress={onOpenCamera} />
          {permission === 'granted' ? (
            <>
              <Chip label="Все" active={albumId === null} onPress={() => setAlbumId(null)} />
              {albums.map((a) => (
                <Chip key={a.id} label={a.title} active={albumId === a.id} onPress={() => setAlbumId(a.id)} />
              ))}
            </>
          ) : null}
        </ScrollView>
        {permission === 'granted' ? (
          <Pressable
            onPress={() => setReloadKey((k) => k + 1)}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Обновить галерею"
            style={styles.refresh}
          >
            <Ionicons name="refresh" size={16} color={theme.textSecondary} />
          </Pressable>
        ) : null}
      </View>

      {permission === 'granted' && privileges === 'limited' ? (
        <Pressable
          onPress={() => void expandAccess()}
          accessibilityRole="button"
          accessibilityLabel="Доступ к части медиа: выбрать ещё"
          style={[styles.banner, { backgroundColor: theme.accentSoft, borderColor: theme.accent }]}
        >
          <Ionicons name="images-outline" size={14} color={theme.accent} />
          <Text style={{ flex: 1, color: theme.textPrimary, fontSize: 11.5 }}>Доступ к части медиа</Text>
          <Text style={{ color: theme.accent, fontSize: 11.5, fontWeight: '700' }}>Выбрать ещё</Text>
        </Pressable>
      ) : null}

      {queue.length ? <QueueStrip queue={queue} previews={previews} onRemove={onRemove} /> : null}

      <View style={{ flex: 1, minHeight: 0 }}>
        {permission === 'checking' ? (
          <SkeletonGrid cols={cols} tile={tile} gap={GAP} />
        ) : permission === 'denied' || permission === 'unavailable' ? (
          <StateView
            icon="images-outline"
            title={permission === 'unavailable' ? 'Галерея недоступна' : 'Нет доступа к галерее'}
            text={
              permission === 'unavailable'
                ? 'На этом устройстве нет встроенной галереи. Можно выбрать файлы системным способом.'
                : 'Разрешите доступ к фото и видео, чтобы открывать папки и выбирать несколько файлов прямо в Kinto.'
            }
            actions={[
              ...(permission === 'denied'
                ? [{ label: 'Открыть настройки', icon: 'settings-outline' as const, primary: true, onPress: () => void Linking.openSettings() }]
                : []),
              { label: 'Системная галерея', icon: 'folder-open-outline' as const, primary: permission === 'unavailable', onPress: () => void openSystemGallery() },
            ]}
          />
        ) : loading && !assets.length ? (
          <SkeletonGrid cols={cols} tile={tile} gap={GAP} />
        ) : loadError && !assets.length ? (
          <StateView
            icon="alert-circle-outline"
            title="Не удалось открыть галерею"
            text={loadError}
            actions={[
              { label: 'Повторить', icon: 'refresh' as const, primary: true, onPress: () => setReloadKey((k) => k + 1) },
              { label: 'Системная галерея', icon: 'folder-open-outline' as const, onPress: () => void openSystemGallery() },
            ]}
          />
        ) : (
          <FlashList
            data={assets}
            key={cols}
            numColumns={cols}
            keyExtractor={(a) => a.id}
            renderItem={renderItem}
            estimatedItemSize={tile}
            onEndReached={loadMore}
            onEndReachedThreshold={0.6}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingBottom: 6 }}
            ListEmptyComponent={
              <StateView
                icon="cloud-offline-outline"
                title="Здесь пусто"
                text={albumId ? 'В этой папке нет фото или видео.' : 'На устройстве нет фото и видео.'}
                actions={[{ label: 'Системная галерея', icon: 'folder-open-outline' as const, onPress: () => void openSystemGallery() }]}
              />
            }
            ListFooterComponent={
              loadingMore ? (
                <View style={{ paddingVertical: 12, alignItems: 'center' }}>
                  <LottieLoader size={44} />
                </View>
              ) : null
            }
          />
        )}
      </View>

      {selected.length ? (
        <View style={[styles.selectBar, { backgroundColor: theme.surfaceElevated, borderColor: theme.line }]}>
          <Text style={{ color: theme.textPrimary, fontSize: 12.5, fontWeight: '700' }}>Выбрано {selected.length}</Text>
          <Pressable onPress={() => setSelected([])} hitSlop={6} accessibilityRole="button" accessibilityLabel="Сбросить выбор">
            <Text style={{ color: theme.textSecondary, fontSize: 12 }}>Сбросить</Text>
          </Pressable>
          <Pressable
            onPress={() => void addSelected()}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel={`Добавить ${selected.length} вложений`}
            style={({ pressed }) => [styles.addBtn, { backgroundColor: theme.accent, opacity: busy ? 0.6 : pressed ? 0.85 : 1 }]}
          >
            {busy ? <LottieLoader size={20} color={theme.onAccent} mutedColor={theme.onAccent} /> : <Ionicons name="add" size={16} color={theme.onAccent} />}
            <Text style={{ color: theme.onAccent, fontSize: 12.5, fontWeight: '700' }}>Добавить</Text>
          </Pressable>
        </View>
      ) : null}

      {bigVideo ? (
        <Text style={[styles.limitHint, { color: theme.textDisabled }]}>
          Видео {formatFileSize(bigVideo.bytes.length)}: сервер по умолчанию принимает до {formatFileSize(VIDEO_HINT_BYTES)}, загрузка может не пройти
        </Text>
      ) : null}

      {/* Превью рисуем оверлеем внутри листа, а не вторым Modal: вложенные
          модалки на iOS конфликтуют за презентацию. */}
      {preview ? (
        <View style={[StyleSheet.absoluteFill, styles.previewBackdrop]}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setPreview(null)}
            accessibilityRole="button"
            accessibilityLabel="Закрыть превью"
          />
          <Pressable onPress={(e) => e.stopPropagation()} style={styles.previewCard}>
            <Image source={{ uri: preview.uri }} style={styles.previewImage} contentFit="contain" />
            <Text style={{ color: '#fff', fontSize: 13, fontWeight: '700' }} numberOfLines={2}>
              {preview.filename}
            </Text>
            <Text style={{ color: 'rgba(255,255,255,0.7)', fontSize: 11.5 }}>
              {preview.mediaType === 'video'
                ? `Видео${formatDuration(preview.duration) ? ` · ${formatDuration(preview.duration)}` : ''}`
                : 'Фото'}
              {preview.width && preview.height ? ` · ${preview.width}×${preview.height}` : ''}
            </Text>
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
              <Pressable
                onPress={() => {
                  toggle(preview);
                  setPreview(null);
                }}
                accessibilityRole="button"
                style={[styles.previewBtn, { backgroundColor: theme.accent }]}
              >
                <Ionicons name={selectedIds.has(preview.id) ? 'checkmark' : 'add'} size={16} color={theme.onAccent} />
                <Text style={{ color: theme.onAccent, fontSize: 12.5, fontWeight: '700' }}>
                  {selectedIds.has(preview.id) ? 'Убрать' : 'Выбрать'}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => setPreview(null)}
                accessibilityRole="button"
                style={[styles.previewBtn, { backgroundColor: 'rgba(255,255,255,0.14)' }]}
              >
                <Text style={{ color: '#fff', fontSize: 12.5, fontWeight: '600' }}>Закрыть</Text>
              </Pressable>
            </View>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

/* ------------------------------------------------------------- native UI --- */

type ChipProps = {
  label: string;
  active?: boolean;
  primary?: boolean;
  icon?: keyof typeof Ionicons.glyphMap;
  onPress: () => void;
};

function Chip({ label, active, primary, icon, onPress }: ChipProps) {
  const theme = useTheme();
  const lit = Boolean(active || primary);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: Boolean(active) }}
      style={({ pressed }) => [
        styles.chip,
        {
          backgroundColor: lit ? theme.accentSoft : theme.surface,
          borderColor: lit ? theme.accent : theme.line,
          opacity: pressed ? 0.7 : 1,
        },
      ]}
    >
      {icon ? <Ionicons name={icon} size={13} color={lit ? theme.accent : theme.textSecondary} /> : null}
      <Text
        numberOfLines={1}
        style={{ color: lit ? theme.accent : theme.textSecondary, fontSize: 11.5, fontWeight: active ? '700' : '600', maxWidth: 118 }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/** Плитка ассета: превью, бейдж видео с длительностью, номер выбора. */
function AssetTile({
  asset,
  size,
  gapRight,
  order,
  onPress,
  onLongPress,
}: {
  asset: Asset;
  size: number;
  gapRight: number;
  /** Индекс в выборе (0-based) или -1. */
  order: number;
  onPress: (asset: Asset) => void;
  onLongPress: (asset: Asset) => void;
}) {
  const theme = useTheme();
  const video = asset.mediaType === 'video';
  const duration = formatDuration(asset.duration);
  const selected = order >= 0;
  return (
    <Pressable
      onPress={() => onPress(asset)}
      onLongPress={() => onLongPress(asset)}
      delayLongPress={280}
      accessibilityRole="button"
      accessibilityLabel={`${video ? 'Видео' : 'Фото'} ${asset.filename}${selected ? `, выбрано ${order + 1}` : ''}`}
      style={{ width: size, height: size, marginRight: gapRight, marginBottom: 6 }}
    >
      <View
        style={[
          styles.asset,
          {
            borderColor: selected ? theme.accent : 'transparent',
            backgroundColor: theme.surface,
          },
        ]}
      >
        <Image
          source={{ uri: asset.uri }}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          recyclingKey={asset.id}
          transition={120}
        />
        {video ? (
          <>
            <View style={styles.videoPlay}>
              <Ionicons name="play" size={13} color="#fff" />
            </View>
            {duration ? (
              <View style={styles.videoDuration}>
                <Text style={styles.videoDurationText}>{duration}</Text>
              </View>
            ) : null}
          </>
        ) : null}
        <View
          style={[
            styles.check,
            selected
              ? { backgroundColor: theme.accent, borderColor: theme.accent }
              : { backgroundColor: 'rgba(0,0,0,0.30)', borderColor: 'rgba(255,255,255,0.85)' },
          ]}
        >
          {selected ? (
            <Text style={{ color: theme.onAccent, fontSize: 10.5, fontWeight: '800' }}>{order + 1}</Text>
          ) : null}
        </View>
      </View>
    </Pressable>
  );
}

function SkeletonGrid({ cols, tile, gap }: { cols: number; tile: number; gap: number }) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
      {Array.from({ length: cols * 4 }).map((_, i) => (
        <View key={i} style={{ marginRight: (i + 1) % cols === 0 ? 0 : gap, marginBottom: gap }}>
          <SkeletonBlock width={tile} height={tile} radius={12} />
        </View>
      ))}
    </View>
  );
}

/** Пустое состояние/нет прав: иконка, объяснение и явные действия. */
function StateView({
  icon,
  title,
  text,
  actions,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  text: string;
  actions: { label: string; onPress: () => void; primary?: boolean; icon?: keyof typeof Ionicons.glyphMap }[];
}) {
  const theme = useTheme();
  return (
    <View style={styles.state}>
      <View style={[styles.stateIcon, { backgroundColor: theme.accentSoft }]}>
        <Ionicons name={icon} size={26} color={theme.accent} />
      </View>
      <Text style={[styles.stateTitle, { color: theme.textPrimary }]}>{title}</Text>
      <Text style={[styles.stateText, { color: theme.textSecondary }]}>{text}</Text>
      <View style={{ gap: 8, alignSelf: 'stretch', maxWidth: 320 }}>
        {actions.map((a) => (
          <Pressable
            key={a.label}
            onPress={a.onPress}
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.stateBtn,
              {
                backgroundColor: a.primary ? theme.accent : theme.surface,
                borderColor: a.primary ? theme.accent : theme.line,
                opacity: pressed ? 0.8 : 1,
              },
            ]}
          >
            {a.icon ? <Ionicons name={a.icon} size={15} color={a.primary ? theme.onAccent : theme.textPrimary} /> : null}
            <Text style={{ color: a.primary ? theme.onAccent : theme.textPrimary, fontSize: 13, fontWeight: '700' }}>{a.label}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

/** Кэш первого кадра видео из выбранных байтов: web <video>+canvas, native expo-video-thumbnails. */

/**
 * Обложка выбранного видео по стабильному ключу файла (имя + mime + размер):
 * повторное открытие листа вложений не пересчитывает кадр. Значение — промис,
 * чтобы несколько плиток одного файла ждали одну генерацию, а не считали параллельно.
 * Записи ограничены по числу; при вытеснении/удалении из очереди native-файл миниатюры удаляется.
 */
interface VideoCoverEntry {
  promise: Promise<string | null>;
  uri: string | null;
  refs: number;
  /** Файл убрали из очереди: удалить кадр, как только размонтируются плитки. */
  dropped?: boolean;
}
const videoCoverCache = new Map<string, VideoCoverEntry>();
const VIDEO_COVER_CACHE_MAX = 24;

function videoCoverKey(file: PickedFile): string {
  return `${file.name}:${file.mime}:${file.bytes.length}`;
}

/** Удалить сгенерированную native-миниатюру (data-URI web не трогаем). */
function deleteCoverFile(uri: string | null): void {
  if (!uri || uri.startsWith('data:')) return;
  void import('expo-file-system')
    .then((FS) => FS.deleteAsync(uri, { idempotent: true }))
    .catch(() => undefined);
}

function trimVideoCoverCache(): void {
  if (videoCoverCache.size <= VIDEO_COVER_CACHE_MAX) return;
  for (const key of [...videoCoverCache.keys()]) {
    if (videoCoverCache.size <= VIDEO_COVER_CACHE_MAX) break;
    const entry = videoCoverCache.get(key);
    // Занятые записи не трогаем: их удалит release, когда плитки размонтируются.
    if (!entry || entry.refs > 0) continue;
    videoCoverCache.delete(key);
    void entry.promise.then(deleteCoverFile).catch(() => undefined);
  }
}

/** Снять первый кадр выбранного видео и положить в кэш по ключу файла. */
function generateVideoCover(file: PickedFile): Promise<string | null> {
  if (Platform.OS === 'web') {
    const url = URL.createObjectURL(new Blob([file.bytes as unknown as BlobPart], { type: file.mime || 'video/mp4' }));
    return captureVideoPoster(url)
      .catch(() => null)
      .finally(() => URL.revokeObjectURL(url));
  }
  return (async () => {
    let FS: any;
    try {
      FS = await import('expo-file-system');
    } catch {
      return null;
    }
    const dir: string | undefined = FS.cacheDirectory;
    if (!dir) return null;
    const ext = (file.name.includes('.') ? file.name.slice(file.name.lastIndexOf('.') + 1) : '').replace(/[^a-z0-9]/gi, '').slice(0, 5) || 'mp4';
    const src = `${dir}sg-vthumb-src-${Date.now()}-${Math.floor(Math.random() * 1e6)}.${ext}`;
    try {
      const { toB64 } = await import('../../../crypto/core');
      await FS.writeAsStringAsync(src, toB64(file.bytes), { encoding: FS.EncodingType?.Base64 ?? 'base64' });
      const VT = await import('expo-video-thumbnails');
      // time 0 = первый кадр; файл миниатюры лежит в cacheDirectory приложения.
      const res = await VT.getThumbnailAsync(src, { time: 0, quality: 0.6 });
      return res?.uri ?? null;
    } catch {
      return null;
    } finally {
      void FS.deleteAsync(src, { idempotent: true }).catch(() => undefined);
    }
  })();
}

/** Убрать обложку из кэша вместе с файлом (файл убрали из очереди — кадр больше не нужен). */
function dropVideoCover(file: PickedFile): void {
  const key = videoCoverKey(file);
  const entry = videoCoverCache.get(key);
  if (!entry) return;
  entry.dropped = true;
  if (entry.refs > 0) return; // удалит release после размонтирования плиток
  videoCoverCache.delete(key);
  void entry.promise.then(deleteCoverFile).catch(() => undefined);
}

/**
 * Кадр видео для очереди: хит кэша мгновенный, промах генерируется один раз на файл.
 * На native путь ведёт в expo-video-thumbnails (зависимость уже в проекте), на web
 * остаётся прежний captureVideoPoster. null — кадр не готов/не получился: иконка.
 */
function useVideoCover(file: PickedFile): string | null {
  const key = videoCoverKey(file);
  const fileRef = React.useRef(file);
  fileRef.current = file;
  const [uri, setUri] = React.useState<string | null>(() => videoCoverCache.get(key)?.uri ?? null);

  React.useEffect(() => {
    let alive = true;
    let entry = videoCoverCache.get(key);
    if (!entry) {
      entry = { promise: generateVideoCover(fileRef.current), uri: null, refs: 0 };
      videoCoverCache.set(key, entry);
      trimVideoCoverCache();
    }
    const mine = entry;
    mine.refs += 1;
    // Компонент мог переиспользоваться под другой файл (ключ списка по индексу):
    // не показываем чужой кадр, пока считается новый.
    setUri(mine.uri);
    void mine.promise
      .then((made) => {
        if (videoCoverCache.get(key) === mine) mine.uri = made;
        if (alive && made) setUri(made);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      mine.refs = Math.max(0, mine.refs - 1);
      if (mine.refs === 0 && mine.dropped) {
        if (videoCoverCache.get(key) === mine) videoCoverCache.delete(key);
        void mine.promise.then(deleteCoverFile).catch(() => undefined);
      }
    };
  }, [key]);

  return uri;
}

/**
 * Обложка видео в очереди выбранного: первый кадр (web и native), пока кадр
 * не готов или не получился — прежняя иконка видеокамеры.
 */
function VideoCover({ file, iconSize = 18 }: { file: PickedFile; iconSize?: number }) {
  const theme = useTheme();
  const uri = useVideoCover(file);
  if (!uri) return <Ionicons name="videocam-outline" size={iconSize} color={theme.textSecondary} />;
  return <Image source={{ uri }} style={StyleSheet.absoluteFill as never} contentFit="cover" />;
}

/** Очередь выбранного: тап по миниатюре убирает файл. */
function QueueStrip({ queue, previews, onRemove }: { queue: PickedFile[]; previews: (string | null)[]; onRemove: (index: number) => void }) {
  const theme = useTheme();
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.queueStrip}>
      {queue.map((f, i) => {
        const group = mimeGroup(f.mime, f.name);
        return (
          <Pressable
            key={`${f.name}-${i}`}
            onPress={() => {
              if (group === 'video') dropVideoCover(f);
              onRemove(i);
            }}
            accessibilityRole="button"
            accessibilityLabel={`Убрать ${f.name}`}
            style={[styles.queueItem, { borderColor: theme.line, backgroundColor: theme.surface }]}
          >
            {previews[i] ? (
              <Image source={{ uri: previews[i]! }} style={StyleSheet.absoluteFill} contentFit="cover" />
            ) : group === 'video' ? (
              <>
                <VideoCover file={f} iconSize={16} />
                <View style={styles.queuePlayMini}>
                  <Ionicons name="play" size={8} color="#fff" />
                </View>
              </>
            ) : (
              <Ionicons
                name={(group === 'audio' ? 'musical-notes-outline' : 'document-outline') as keyof typeof Ionicons.glyphMap}
                size={18}
                color={theme.textSecondary}
              />
            )}
            <View style={styles.queueRemove}>
              <Ionicons name="close" size={9} color="#fff" />
            </View>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

/** Альбомы для чипов: без пустых дублей, системные подборки первыми. */
function albumChips(list: Album[]): Album[] {
  const seen = new Set<string>();
  const out: Album[] = [];
  for (const a of list) {
    if (!a?.id || !a.title || seen.has(a.id) || (a.assetCount ?? 0) <= 0) continue;
    seen.add(a.id);
    out.push(a);
  }
  out.sort((a, b) => Number(b.type === 'smartAlbum') - Number(a.type === 'smartAlbum'));
  return out.slice(0, 40);
}

/* -------------------------------------------------------------- web tile --- */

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
  const group = mimeGroup(file.mime, file.name);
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
        ) : group === 'video' ? (
          <>
            <VideoCover file={file} iconSize={22} />
            <View style={styles.queuePlayBadge}>
              <Ionicons name="play" size={12} color="#fff" />
            </View>
          </>
        ) : (
          <View style={{ alignItems: 'center', gap: 5, paddingHorizontal: 4 }}>
            <Ionicons
              name={(group === 'audio' ? 'musical-notes-outline' : 'document-outline') as keyof typeof Ionicons.glyphMap}
              size={22}
              color={theme.textSecondary}
            />
            <Text style={{ color: theme.textSecondary, fontSize: 10 }} numberOfLines={1}>
              {formatFileSize(file.bytes.length) || file.name}
            </Text>
          </View>
        )}
        <Pressable
          onPress={() => {
            if (group === 'video') dropVideoCover(file);
            onRemove();
          }}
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
  webGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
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

  // native gallery
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingBottom: 6 },
  chips: { gap: 6, alignItems: 'center', paddingRight: 2 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderWidth: 1,
    borderRadius: 11,
    paddingHorizontal: 9,
    minHeight: 28,
  },
  refresh: { width: 28, height: 28, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: 11,
    paddingHorizontal: 10,
    paddingVertical: 7,
    marginBottom: 6,
  },
  queueStrip: { gap: 6, paddingBottom: 6, alignItems: 'center' },
  queueItem: {
    width: 46,
    height: 46,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  queueRemove: {
    position: 'absolute',
    top: 2,
    right: 2,
    width: 15,
    height: 15,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.6)',
  },
  queuePlayMini: {
    position: 'absolute',
    left: 2,
    bottom: 2,
    width: 14,
    height: 14,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  queuePlayBadge: {
    position: 'absolute',
    left: 4,
    bottom: 4,
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  asset: { flex: 1, borderRadius: 11, borderWidth: 2, overflow: 'hidden' },
  videoPlay: {
    position: 'absolute',
    left: 4,
    top: 4,
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  videoDuration: {
    position: 'absolute',
    left: 4,
    bottom: 4,
    borderRadius: 6,
    paddingHorizontal: 4,
    paddingVertical: 1,
    backgroundColor: 'rgba(0,0,0,0.6)',
  },
  videoDurationText: { color: '#fff', fontSize: 9.5, fontWeight: '700', fontVariant: ['tabular-nums'] as never },
  check: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 19,
    height: 19,
    borderRadius: 10,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  selectBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 7,
    marginTop: 4,
  },
  addBtn: {
    marginLeft: 'auto',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderRadius: 10,
    paddingHorizontal: 11,
    paddingVertical: 7,
    minHeight: 32,
  },
  limitHint: { fontSize: 10.5, lineHeight: 14, textAlign: 'center', marginTop: 4 },
  state: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 9, paddingHorizontal: 10, paddingVertical: 14 },
  stateIcon: { width: 54, height: 54, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  stateTitle: { fontSize: 15, fontWeight: '800', textAlign: 'center' },
  stateText: { fontSize: 12, lineHeight: 17, textAlign: 'center', maxWidth: 340 },
  stateBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: 12,
    minHeight: 40,
    paddingHorizontal: 14,
  },
  previewBackdrop: {
    backgroundColor: 'rgba(0,0,0,0.88)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
    borderRadius: 18,
    zIndex: 20,
    elevation: 20,
  },
  previewCard: { width: '100%', maxWidth: 420, gap: 6, alignItems: 'center' },
  previewImage: { width: '100%', height: 320, borderRadius: 14 },
  previewBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderRadius: 11,
    paddingHorizontal: 13,
    minHeight: 36,
  },
});
