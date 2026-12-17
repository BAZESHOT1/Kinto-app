/** Окно просмотра стикера, GIF или эмодзи: открывается по центру с размытым фоном. */
import React from 'react';
import { Modal, Platform, Pressable, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as api from '../../data/api';
import type { StickerInfo } from '../../data/api';
import { stickerPackLink } from '../../data/stickers';
import { closePreview, usePreview, type PreviewItem } from '../../state/previewBus';
import { useTheme } from '../../theme/useTheme';
import { Glass } from '../Glass';
import { StickerView } from './StickerView';

/**
 * Единственный подписчик шины предпросмотра. Окно получает элемент пропом:
 * раньше PreviewModal сам подписывался на ту же шину через usePreview(), и
 * при closePreview() успевал отрендериться с item === null, падая на
 * item.kind («Cannot read property 'kind' of null»). Каждое падение роняло
 * глобальную границу ошибок и перемонтировало всё поддерево приложения.
 */
export function PreviewHost() {
  const item = usePreview();
  if (!item) return null;
  const key = item.kind === 'sticker' ? `sticker:${item.sticker.id}` : item.kind === 'gif' ? `gif:${item.uri}` : `emoji:${item.emoji}`;
  return <PreviewModal key={key} item={item} />;
}

function PreviewModal({ item }: { item: PreviewItem }) {
  const theme = useTheme();
  const qc = useQueryClient();
  const [active, setActive] = React.useState<StickerInfo | null>(item.kind === 'sticker' ? item.sticker : null);
  const [done, setDone] = React.useState(false);
  const p = useSharedValue(0);
  // Таймер закрытия: без очистки при размонтировании он мог закрыть уже
  // открытый следующий предпросмотр.
  const closeTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  React.useEffect(() => {
    p.value = withSpring(1, { damping: 18, stiffness: 220, mass: 0.8 });
  }, [p]);
  React.useEffect(
    () => () => {
      if (closeTimer.current) clearTimeout(closeTimer.current);
      closeTimer.current = null;
    },
    [],
  );
  const close = () => {
    p.value = withTiming(0, { duration: 160 });
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null;
      closePreview();
    }, 150);
  };
  const cardStyle = useAnimatedStyle(() => ({ opacity: p.value, transform: [{ scale: 0.7 + 0.3 * p.value }, { translateY: (1 - p.value) * 24 }] }));

  const packId = item.kind === 'sticker' ? item.sticker.packId : null;
  const pack = useQuery({ queryKey: ['stickers', 'pack', packId], queryFn: () => api.api.stickerPack(packId!), enabled: Boolean(packId) });
  const mine = useQuery({ queryKey: ['stickers', 'mine'], queryFn: () => api.api.stickerMine(), enabled: item.kind === 'sticker' });
  const has = Boolean(pack.data && mine.data?.packs.some((x) => x.id === pack.data!.id));

  const add = async () => {
    try {
      if (item.kind === 'sticker' && pack.data) {
        await api.api.stickerAddPack(pack.data.id);
        await qc.invalidateQueries({ queryKey: ['stickers', 'mine'] });
      } else if (item.kind === 'gif' && item.objectId && item.key) {
        const key = item.key.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        await api.api.gifAdd({ objectId: item.objectId, key, mime: item.mime });
        await qc.invalidateQueries({ queryKey: ['gifs'] });
      }
      setDone(true);
    } catch {
      /* кнопка останется активной */
    }
  };

  const share = async () => {
    try {
      if (item.kind === 'sticker' && pack.data) {
        const link = stickerPackLink(pack.data.slug);
        if (Platform.OS === 'web') {
          const nav = navigator as Navigator & { share?: (d: { url?: string; title?: string }) => Promise<void> };
          if (nav.share) await nav.share({ url: link, title: pack.data.title });
          else await navigator.clipboard?.writeText(link);
        } else await Share.share({ message: link });
      } else if (item.kind === 'gif') {
        if (Platform.OS === 'web') {
          const blob = await (await fetch(item.uri)).blob();
          const file = new File([blob], item.mime === 'image/webp' ? 'kinto.webp' : 'kinto.gif', { type: item.mime });
          const nav = navigator as Navigator & { canShare?: (d: unknown) => boolean; share?: (d: unknown) => Promise<void> };
          if (nav.share && nav.canShare?.({ files: [file] })) await nav.share({ files: [file] });
          else {
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = file.name;
            a.click();
          }
        } else await Share.share({ url: item.uri });
      }
    } catch {
      /* пользователь закрыл меню «Поделиться» */
    }
  };

  const author = item.kind === 'sticker' ? pack.data?.ownerUsername : item.kind === 'gif' || item.kind === 'emoji' ? item.sender : undefined;
  const canAdd = item.kind === 'sticker' ? !has && Boolean(pack.data) : item.kind === 'gif' && Boolean(item.objectId && item.key);
  const canShare = (item.kind === 'sticker' && Boolean(pack.data)) || item.kind === 'gif';

  return (
    <Modal visible transparent animationType="none" onRequestClose={close}>
      <Pressable style={StyleSheet.absoluteFill} onPress={close} accessibilityLabel="Закрыть">
        <Glass radius={0} borderWidth={0} intensity={70} fill="rgba(0,0,0,0.55)" style={StyleSheet.absoluteFill} />
      </Pressable>
      <View pointerEvents="box-none" style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 16 }}>
        <Animated.View style={[{ width: '100%', maxWidth: 420, maxHeight: '92%', borderRadius: 24, padding: 16, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.line }, cardStyle]}>
          {item.kind === 'sticker' ? (
            <View style={{ marginBottom: 8 }}>
              <Text style={{ color: theme.textPrimary, fontSize: 18, fontWeight: '800', textAlign: 'center' }} numberOfLines={1}>{pack.data?.title ?? 'Стикерпак'}</Text>
              {author ? (
                <Pressable onPress={() => { close(); router.push(`/user/${author}` as never); }} accessibilityRole="link">
                  <Text style={{ color: theme.accent, fontSize: 13, textAlign: 'center', marginTop: 2 }}>@{author}</Text>
                </Pressable>
              ) : null}
            </View>
          ) : author ? (
            <Pressable onPress={() => { close(); router.push(`/user/${author}` as never); }} accessibilityRole="link" style={{ marginBottom: 8 }}>
              <Text style={{ color: theme.accent, fontSize: 14, fontWeight: '700', textAlign: 'center' }}>@{author}</Text>
            </Pressable>
          ) : null}

          <View style={{ alignItems: 'center', justifyContent: 'center', paddingVertical: 8 }}>
            {item.kind === 'sticker' && active ? <StickerView sticker={active} size={220} animate /> : null}
            {item.kind === 'emoji' ? <Text style={{ fontSize: 140, lineHeight: 170 }}>{item.emoji}</Text> : null}
            {item.kind === 'gif' ? <Image source={{ uri: item.uri }} style={{ width: 280, height: 280 }} contentFit="contain" /> : null}
          </View>

          {item.kind === 'sticker' && pack.data ? (
            <ScrollView style={{ maxHeight: 190, marginTop: 6 }} contentContainerStyle={{ flexDirection: 'row', flexWrap: 'wrap' }}>
              {pack.data.stickers.map((s) => (
                <Pressable key={s.id} onPress={() => setActive(s)} style={{ width: '25%', alignItems: 'center', padding: 4, opacity: active?.id === s.id ? 1 : 0.8 }}>
                  <StickerView sticker={s} size={64} />
                </Pressable>
              ))}
            </ScrollView>
          ) : null}

          {canAdd || canShare || done || has ? (
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 12 }}>
              {canAdd || done || has ? (
                <Pressable onPress={() => void add()} disabled={done || has} accessibilityRole="button" style={{ flex: 1, height: 46, borderRadius: 14, backgroundColor: done || has ? theme.surfacePressed : theme.accent, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6 }}>
                  <Ionicons name={done || has ? 'checkmark' : 'add'} size={20} color={done || has ? theme.textPrimary : theme.onAccent} />
                  <Text style={{ color: done || has ? theme.textPrimary : theme.onAccent, fontWeight: '800' }}>{done || has ? 'Добавлено' : 'Добавить'}</Text>
                </Pressable>
              ) : null}
              {canShare ? (
                <Pressable onPress={() => void share()} accessibilityRole="button" style={{ flex: 1, height: 46, borderRadius: 14, backgroundColor: theme.surfacePressed, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6 }}>
                  <Ionicons name="share-outline" size={20} color={theme.textPrimary} />
                  <Text style={{ color: theme.textPrimary, fontWeight: '800' }}>Поделиться</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </Animated.View>
      </View>
    </Modal>
  );
}
