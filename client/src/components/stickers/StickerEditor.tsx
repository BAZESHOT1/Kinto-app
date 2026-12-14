/**
 * Встроенный редактор одного растрового стикера: квадрат 512×512, поворот, отражение и (только web) текст.
 *
 * Превью обновляется после каждого действия: rotate/flip/crop идут через expo-image-manipulator
 * по цепочке URI, каждое действие — отдельный асинхронный проход с состоянием загрузки.
 * Текст рисуется только на web и только в момент «Готово»: результат манипулятора грузится
 * в Canvas 2D, поверх пишется текст, остальное кодируется в WebP (см. stickerImage.ts).
 * На native текстового поля нет — вместо него короткая подсказка в подвале редактора.
 *
 * «Готово» без единого действия над WebP-источником ничего не делает: родитель оставляет
 * исходные байты как есть, без лишнего прохода манипулятора. Для JPEG/PNG «Готово» обязано
 * сконвертировать файл в WebP (Hub принимает только webp/lottie/dotlottie), поэтому такие
 * источники при сохранении проходят квадрат 512×512, если пользователь уже не сделал это сам.
 */
import React from 'react';
import { ActivityIndicator, Modal, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../theme/useTheme';
import {
  STICKER_SIZE,
  bytesToSourceUri,
  encodeStickerWebp,
  flipUri,
  probeImageSize,
  releaseUri,
  rotate90Uri,
  square512Uri,
  type StickerImageResult,
  type StickerTextOutline,
} from './stickerImage';

const isWeb = Platform.OS === 'web';

export function StickerEditor({
  bytes,
  mime,
  name,
  onApply,
  onClose,
}: {
  bytes: Uint8Array;
  mime: string;
  name: string;
  onApply: (r: StickerImageResult) => void;
  onClose: () => void;
}) {
  const theme = useTheme();
  const [previewUri, setPreviewUri] = React.useState<string | null>(null);
  const [size, setSize] = React.useState({ width: 0, height: 0 });
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [rotation, setRotation] = React.useState(0);
  const [text, setText] = React.useState('');
  const [outline, setOutline] = React.useState<StickerTextOutline>('dark');
  const [dirty, setDirty] = React.useState(false);
  /** Все созданные временные URI (источник + результаты манипулятора) — для очистки при закрытии. */
  const createdRef = React.useRef<string[]>([]);
  const unmountedRef = React.useRef(false);
  const previewRef = React.useRef<string | null>(null);
  const sizeRef = React.useRef({ width: 0, height: 0 });
  const busyRef = React.useRef(false);
  const dirtyRef = React.useRef(false);

  const track = React.useCallback((uri: string) => {
    if (unmountedRef.current) void releaseUri(uri);
    else createdRef.current.push(uri);
    return uri;
  }, []);

  /** Пока идёт обработка, редактор не закрываем: иначе отменённая операция могла бы примениться после отмены. */
  const cancel = React.useCallback(() => {
    if (!busyRef.current) onClose();
  }, [onClose]);

  React.useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const uri = track(await bytesToSourceUri(bytes, mime));
        const probed = await probeImageSize(uri);
        if (!alive) return;
        previewRef.current = uri;
        sizeRef.current = probed;
        setPreviewUri(uri);
        setSize(probed);
      } catch (e) {
        if (alive) setError(e instanceof Error && e.message && !e.message.includes('_') ? e.message : 'Не удалось открыть изображение');
      }
    })();
    return () => {
      alive = false;
      unmountedRef.current = true;
      const created = createdRef.current;
      createdRef.current = [];
      void Promise.all(created.map((u) => releaseUri(u)));
    };
    // Компонент монтируется заново под каждый стикер (key — uid в родителе), props за время жизни не меняются.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const runManipulation = React.useCallback(
    async (fn: (uri: string) => Promise<{ uri: string; width: number; height: number }>, after?: () => void) => {
      const current = previewRef.current;
      if (!current || busyRef.current) return;
      busyRef.current = true;
      setBusy(true);
      setError('');
      try {
        const res = await fn(current);
        track(res.uri);
        previewRef.current = res.uri;
        sizeRef.current = { width: res.width, height: res.height };
        dirtyRef.current = true;
        setPreviewUri(res.uri);
        setSize({ width: res.width, height: res.height });
        setDirty(true);
        after?.();
      } catch (e) {
        setError(e instanceof Error && e.message && !e.message.includes('_') ? e.message : 'Не удалось обработать изображение');
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [track],
  );

  const apply = React.useCallback(async () => {
    const current = previewRef.current;
    if (!current || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const caption = isWeb ? text.trim() : '';
      const sourceIsWebp = mime.toLowerCase().includes('webp');
      // Пропуск без правок: ни одного прохода манипулятора, родитель оставит исходные байты.
      if (!dirtyRef.current && !caption && sourceIsWebp) {
        onClose();
        return;
      }
      let uri = current;
      let { width, height } = sizeRef.current;
      const alreadySquare512 = width === STICKER_SIZE && height === STICKER_SIZE;
      // JPEG/PNG обязаны стать WebP; квадрат заодно приводит к требуемому виду стикера.
      if (!sourceIsWebp && !alreadySquare512) {
        const square = await square512Uri(uri, width, height);
        track(square.uri);
        uri = square.uri;
        width = square.width;
        height = square.height;
      }
      const out = await encodeStickerWebp(uri, width, height, caption ? { text: caption, outline } : undefined);
      onApply({ bytes: out, width, height });
    } catch (e) {
      setError(e instanceof Error && e.message && !e.message.includes('_') ? e.message : 'Не удалось сохранить стикер');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [mime, onApply, onClose, outline, text, track]);

  const toolBtn = {
    minHeight: 44,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: theme.line,
    backgroundColor: theme.surface,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 6,
    paddingHorizontal: 12,
  } as const;

  const outlineBtn = (active: boolean) =>
    ({
      ...toolBtn,
      flex: 1,
      borderColor: active ? theme.accent : theme.line,
      backgroundColor: active ? theme.accentSoft : theme.surface,
    }) as const;

  // Приближение превью текста: финальный рисунок делает Canvas с автоподбором кегля (stickerImage.drawStickerText).
  const previewTextSize = Math.max(11, Math.min(34, Math.floor(430 / Math.max(1, text.trim().length))));

  return (
    <Modal visible transparent animationType="none" onRequestClose={cancel}>
      <Pressable style={{ flex: 1, backgroundColor: theme.overlay, alignItems: 'center', justifyContent: 'center', padding: 20 }} onPress={cancel}>
        <Pressable
          onPress={() => undefined}
          style={{ width: '100%', maxWidth: 440, maxHeight: '92%', borderRadius: 22, borderWidth: 1, borderColor: theme.glassBorder, backgroundColor: theme.dark ? 'rgba(20,28,42,0.97)' : 'rgba(255,255,255,0.99)', padding: 14 }}
        >
          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 12 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text style={{ color: theme.textPrimary, fontWeight: '800', fontSize: 16, flex: 1 }}>Редактирование стикера</Text>
              <Pressable onPress={cancel} disabled={busy} accessibilityRole="button" accessibilityLabel="Закрыть редактор" hitSlop={6} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
                <Ionicons name="close" size={22} color={theme.textPrimary} />
              </Pressable>
            </View>
            <Text style={{ color: theme.textDisabled, fontSize: 12 }} numberOfLines={1}>
              {name}
              {size.width ? ` · ${size.width}×${size.height}` : ''}
            </Text>

            <View style={{ width: '100%', maxWidth: 320, aspectRatio: 1, alignSelf: 'center', borderRadius: 16, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surface, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }}>
              {previewUri ? (
                <Image source={{ uri: previewUri }} style={{ width: '100%', height: '100%' }} contentFit="contain" accessibilityLabel="Предпросмотр стикера" />
              ) : (
                <ActivityIndicator size="large" color={theme.accent} />
              )}
              {isWeb && text.trim() ? (
                <View pointerEvents="none" style={{ position: 'absolute', left: 8, right: 8, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' }}>
                  <Text
                    numberOfLines={1}
                    style={{
                      fontSize: previewTextSize,
                      fontWeight: '800',
                      color: outline === 'dark' ? '#ffffff' : '#000000',
                      textShadowColor: outline === 'dark' ? '#000000' : '#ffffff',
                      textShadowOffset: { width: 1, height: 1 },
                      textShadowRadius: 0,
                    }}
                  >
                    {text.trim()}
                  </Text>
                </View>
              ) : null}
              {busy ? (
                <View style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.overlay }}>
                  <ActivityIndicator size="large" color={theme.accent} />
                </View>
              ) : null}
            </View>

            {error ? <Text style={{ color: theme.danger, fontSize: 13 }}>{error}</Text> : null}

            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              <Pressable
                onPress={() => void runManipulation((uri) => square512Uri(uri, sizeRef.current.width, sizeRef.current.height))}
                disabled={busy || !previewUri}
                accessibilityRole="button"
                accessibilityLabel="Квадрат 512×512"
                style={{ ...toolBtn, flexBasis: '48%', flexGrow: 1, opacity: busy || !previewUri ? 0.5 : 1 }}
              >
                <Ionicons name="scan-outline" size={18} color={theme.textPrimary} />
                <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>Квадрат 512×512</Text>
              </Pressable>
              <Pressable
                onPress={() => void runManipulation((uri) => rotate90Uri(uri), () => setRotation((r) => (r + 90) % 360))}
                disabled={busy || !previewUri}
                accessibilityRole="button"
                accessibilityLabel="Повернуть"
                style={{ ...toolBtn, flexBasis: '48%', flexGrow: 1, opacity: busy || !previewUri ? 0.5 : 1 }}
              >
                <Ionicons name="refresh-outline" size={18} color={theme.textPrimary} />
                <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>{rotation ? `Повернуть ${rotation}°` : 'Повернуть'}</Text>
              </Pressable>
              <Pressable
                onPress={() => void runManipulation((uri) => flipUri(uri, 'horizontal'))}
                disabled={busy || !previewUri}
                accessibilityRole="button"
                accessibilityLabel="Отразить ↔"
                style={{ ...toolBtn, flexBasis: '48%', flexGrow: 1, opacity: busy || !previewUri ? 0.5 : 1 }}
              >
                <Ionicons name="swap-horizontal-outline" size={18} color={theme.textPrimary} />
                <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>Отразить ↔</Text>
              </Pressable>
              <Pressable
                onPress={() => void runManipulation((uri) => flipUri(uri, 'vertical'))}
                disabled={busy || !previewUri}
                accessibilityRole="button"
                accessibilityLabel="Отразить ↕"
                style={{ ...toolBtn, flexBasis: '48%', flexGrow: 1, opacity: busy || !previewUri ? 0.5 : 1 }}
              >
                <Ionicons name="swap-vertical-outline" size={18} color={theme.textPrimary} />
                <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>Отразить ↕</Text>
              </Pressable>
            </View>

            {isWeb ? (
              <>
                <TextInput
                  value={text}
                  onChangeText={setText}
                  placeholder="Текст на стикере (по центру)"
                  placeholderTextColor={theme.textDisabled}
                  maxLength={40}
                  accessibilityLabel="Текст на стикере"
                  style={{ height: 46, borderRadius: 12, borderWidth: 1, borderColor: theme.line, paddingHorizontal: 14, color: theme.textPrimary, backgroundColor: theme.surface, fontSize: 15 }}
                />
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <Pressable onPress={() => setOutline('dark')} accessibilityRole="button" accessibilityLabel="Чёрная обводка текста" accessibilityState={{ selected: outline === 'dark' }} style={outlineBtn(outline === 'dark')}>
                    <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>Обводка чёрная</Text>
                  </Pressable>
                  <Pressable onPress={() => setOutline('light')} accessibilityRole="button" accessibilityLabel="Белая обводка текста" accessibilityState={{ selected: outline === 'light' }} style={outlineBtn(outline === 'light')}>
                    <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>Обводка белая</Text>
                  </Pressable>
                </View>
              </>
            ) : (
              <Text style={{ color: theme.textDisabled, fontSize: 12 }}>Текст на стикере — в веб-версии</Text>
            )}

            <Pressable
              onPress={() => void apply()}
              disabled={busy || !previewUri}
              accessibilityRole="button"
              accessibilityLabel="Готово"
              style={{ height: 48, borderRadius: 14, backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center', opacity: busy || !previewUri ? 0.6 : 1 }}
            >
              <Text style={{ color: theme.onAccent, fontWeight: '800' }}>{busy ? 'Обработка…' : 'Готово'}</Text>
            </Pressable>
            <Pressable onPress={cancel} disabled={busy} accessibilityRole="button" accessibilityLabel="Отмена" style={{ minHeight: 44, alignItems: 'center', justifyContent: 'center' }}>
              <Text style={{ color: theme.textSecondary, fontWeight: '700' }}>Отмена{dirty ? ' (изменения не сохранятся)' : ''}</Text>
            </Pressable>
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
