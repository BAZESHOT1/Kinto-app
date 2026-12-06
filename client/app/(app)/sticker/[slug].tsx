import React from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as api from '../../../src/data/api';
import { useTheme } from '../../../src/theme/useTheme';
import { StickerView } from '../../../src/components/stickers/StickerView';
import { ConfirmDialog } from '../../../src/components/chat/ConfirmDialog';

/** Окно добавления стикерпака — открывается по ссылке /sticker/<код>. */
export default function StickerPackScreen() {
  const theme = useTheme();
  const qc = useQueryClient();
  const { slug } = useLocalSearchParams<{ slug: string }>();
  const pack = useQuery({ queryKey: ['stickers', 'pack', slug], queryFn: () => api.api.stickerPackBySlug(String(slug)) });
  const mine = useQuery({ queryKey: ['stickers', 'mine'], queryFn: () => api.api.stickerMine() });
  const has = Boolean(pack.data && mine.data?.packs.some((p) => p.id === pack.data!.id));
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const toggle = async () => {
    if (!pack.data) return;
    if (has) await api.api.stickerRemovePack(pack.data.id);
    else await api.api.stickerAddPack(pack.data.id);
    await qc.invalidateQueries({ queryKey: ['stickers', 'mine'] });
  };
  return (
    <ScrollView contentContainerStyle={{ paddingBottom: 120, gap: 12 }}>
      <Pressable onPress={() => router.back()} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }} accessibilityRole="button">
        <Ionicons name="chevron-back" size={22} color={theme.textPrimary} />
        <Text style={{ color: theme.textPrimary, fontSize: 22, fontWeight: '800' }} numberOfLines={1}>{pack.data?.title ?? 'Стикерпак'}</Text>
      </Pressable>
      {pack.isError ? <Text style={{ color: theme.danger }}>Набор не найден</Text> : null}
      {pack.data ? (
        <>
          {pack.data.description ? <Text style={{ color: theme.textSecondary }}>{pack.data.description}</Text> : null}
          <Text style={{ color: theme.textDisabled, fontSize: 12 }}>{pack.data.count} стикеров · автор @{pack.data.ownerUsername}</Text>
          <Pressable onPress={() => (has ? setConfirmOpen(true) : void toggle())} accessibilityRole="button" style={{ height: 48, borderRadius: 14, backgroundColor: has ? theme.surface : theme.accent, alignItems: 'center', justifyContent: 'center' }}>
            <Text style={{ color: has ? theme.textPrimary : theme.onAccent, fontWeight: '800' }}>{has ? 'Убрать из моих' : 'Добавить стикеры'}</Text>
          </Pressable>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
            {pack.data.stickers.map((s) => (
              <View key={s.id} style={{ width: '25%', alignItems: 'center', padding: 4 }}><StickerView sticker={s} size={84} /></View>
            ))}
          </View>
        </>
      ) : null}
      <ConfirmDialog visible={confirmOpen} title="Убрать стикерпак?" message="Набор исчезнет из ваших стикеров. Вернуть его можно по ссылке." confirmLabel="Убрать" onCancel={() => setConfirmOpen(false)} onConfirm={() => { setConfirmOpen(false); void toggle(); }} />
    </ScrollView>
  );
}
