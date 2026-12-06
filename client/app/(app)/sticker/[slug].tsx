import React from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as api from '../../../src/data/api';
import { useTheme } from '../../../src/theme/useTheme';
import { StickerView } from '../../../src/components/stickers/StickerView';
import { ConfirmDialog } from '../../../src/components/chat/ConfirmDialog';
import { EmojiPickerModal } from '../../../src/components/stickers/EmojiPickerModal';
import { pickFiles } from '../../../src/components/stickers/pickFiles';
import { stickerFormatOf, uploadStickerFile } from '../../../src/data/stickers';
import { guessEmoji } from '../../../src/data/emoji';
import { useMe } from '../../../src/data/queries';
import { BLOCKED_TEXT } from '../../../src/components/stickers/BlockedMark';

/** Окно добавления стикерпака — открывается по ссылке /sticker/<код>. */
export default function StickerPackScreen() {
  const theme = useTheme();
  const qc = useQueryClient();
  const { slug } = useLocalSearchParams<{ slug: string }>();
  const pack = useQuery({ queryKey: ['stickers', 'pack', slug], queryFn: () => api.api.stickerPackBySlug(String(slug)) });
  const mine = useQuery({ queryKey: ['stickers', 'mine'], queryFn: () => api.api.stickerMine() });
  const has = Boolean(pack.data && mine.data?.packs.some((p) => p.id === pack.data!.id));
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const me = useMe().data?.username;
  const isOwner = Boolean(pack.data && me && pack.data.ownerUsername === me);
  const [manage, setManage] = React.useState(false);
  const [title, setTitle] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [emojiFor, setEmojiFor] = React.useState<string | null>(null);
  const [delSticker, setDelSticker] = React.useState<string | null>(null);
  const [delPack, setDelPack] = React.useState(false);
  const [adding, setAdding] = React.useState<{ uid: string; name: string; bytes: Uint8Array; format: 'webp' | 'lottie' | 'dotlottie'; emoji: string }[]>([]);
  const refresh = () => qc.invalidateQueries({ queryKey: ['stickers'] });
  const run = async (fn: () => Promise<unknown>) => {
    setError(''); setBusy(true);
    try { await fn(); await refresh(); } catch (e) { setError(String((e as Error)?.message ?? 'Не удалось выполнить')); } finally { setBusy(false); }
  };
  const startManage = () => { setTitle(pack.data?.title ?? ''); setDescription(pack.data?.description ?? ''); setAdding([]); setError(''); setManage(true); };
  const input = { backgroundColor: theme.surface, color: theme.textPrimary, borderColor: theme.line, borderWidth: 1, borderRadius: 14, paddingHorizontal: 14, height: 46, fontSize: 15 } as const;
  const pickNew = async () => {
    setError('');
    const picked = await pickFiles(['.webp', '.json', '.lottie', 'image/webp', 'application/json'], true);
    const next: typeof adding = [];
    for (const f of picked) {
      const format = stickerFormatOf(f.name, f.mime);
      if (!format) { setError(`«${f.name}»: поддерживаются WebP, Lottie JSON и dotLottie`); continue; }
      if (f.bytes.length > 600 * 1024) { setError(`«${f.name}» больше 600 КБ`); continue; }
      next.push({ uid: `n${Date.now()}${next.length}`, name: f.name, bytes: f.bytes, format, emoji: guessEmoji(f.name, (pack.data?.count ?? 0) + adding.length + next.length) });
    }
    setAdding((cur) => [...cur, ...next].slice(0, 120 - (pack.data?.count ?? 0)));
  };
  const saveAll = () => run(async () => {
    if (!pack.data) return;
    if (title.trim().length < 2) throw new Error('Укажите название набора');
    await api.api.stickerUpdatePack(pack.data.id, { title: title.trim(), description: description.trim() });
    if (adding.length) {
      const list = [];
      for (const it of adding) {
        const up = await uploadStickerFile(it.bytes);
        list.push({ objectId: up.objectId, key: up.key, format: it.format, emoji: it.emoji });
      }
      await api.api.stickerAddStickers(pack.data.id, list);
    }
    setAdding([]); setManage(false);
  });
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
          {pack.data.blocked ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: 14, borderWidth: 1, borderColor: theme.danger }}>
              <Ionicons name="ban-outline" size={24} color={theme.danger} />
              <Text style={{ color: theme.textPrimary, flex: 1 }}>{BLOCKED_TEXT}</Text>
            </View>
          ) : null}
          <Pressable disabled={pack.data.blocked && !has} onPress={() => (has ? setConfirmOpen(true) : void toggle())} accessibilityRole="button" style={{ height: 48, borderRadius: 14, backgroundColor: has ? theme.surface : theme.accent, alignItems: 'center', justifyContent: 'center' }}>
            <Text style={{ color: has ? theme.textPrimary : theme.onAccent, fontWeight: '800' }}>{has ? 'Убрать из моих' : 'Добавить стикеры'}</Text>
          </Pressable>
          {isOwner && !manage ? (
            <Pressable onPress={startManage} accessibilityRole="button" style={{ height: 46, borderRadius: 14, borderWidth: 1, borderColor: theme.line, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8 }}>
              <Ionicons name="create-outline" size={20} color={theme.textPrimary} />
              <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>Управлять набором</Text>
            </Pressable>
          ) : null}
          {isOwner && manage ? (
            <View style={{ gap: 10 }}>
              <TextInput value={title} onChangeText={setTitle} placeholder="Название" placeholderTextColor={theme.textSecondary} maxLength={48} style={input} />
              <TextInput value={description} onChangeText={setDescription} placeholder="Описание (необязательно)" placeholderTextColor={theme.textSecondary} maxLength={300} style={input} />
              <Pressable onPress={() => void pickNew()} accessibilityRole="button" style={{ height: 46, borderRadius: 14, borderWidth: 1, borderColor: theme.line, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8 }}>
                <Ionicons name="images-outline" size={20} color={theme.textPrimary} />
                <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>Добавить стикеры ({pack.data.count + adding.length}/120)</Text>
              </Pressable>
              {adding.length ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -4 }}>
                  {adding.map((it) => (
                    <View key={it.uid} style={{ width: '33.33%', padding: 4 }}>
                      <View style={{ borderRadius: 16, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.accent, alignItems: 'center', paddingVertical: 10, gap: 6 }}>
                        <StickerView sticker={{ id: it.uid, packId: '', objectId: '', key: '', format: it.format, emoji: it.emoji, width: 512, height: 512 }} bytes={it.bytes} size={72} />
                        <Text style={{ color: theme.textDisabled, fontSize: 11 }} numberOfLines={1}>{it.name}</Text>
                        <Text style={{ fontSize: 17 }}>{it.emoji}</Text>
                        <Pressable onPress={() => setAdding((cur) => cur.filter((x) => x.uid !== it.uid))} hitSlop={8} accessibilityLabel="Убрать" style={{ position: 'absolute', top: 6, right: 6 }}>
                          <Ionicons name="close-circle" size={22} color={theme.textDisabled} />
                        </Pressable>
                      </View>
                    </View>
                  ))}
                </View>
              ) : null}
              {error ? <Text style={{ color: theme.danger }}>{error}</Text> : null}
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <Pressable onPress={() => setManage(false)} disabled={busy} accessibilityRole="button" style={{ flex: 1, height: 46, borderRadius: 14, backgroundColor: theme.surface, alignItems: 'center', justifyContent: 'center' }}>
                  <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>Готово</Text>
                </Pressable>
                <Pressable onPress={() => void saveAll()} disabled={busy} accessibilityRole="button" style={{ flex: 1, height: 46, borderRadius: 14, backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center', opacity: busy ? 0.6 : 1 }}>
                  <Text style={{ color: theme.onAccent, fontWeight: '800' }}>{busy ? 'Сохранение…' : 'Сохранить'}</Text>
                </Pressable>
              </View>
              <Pressable onPress={() => setDelPack(true)} disabled={busy} accessibilityRole="button" style={{ height: 46, borderRadius: 14, borderWidth: 1, borderColor: theme.danger, alignItems: 'center', justifyContent: 'center' }}>
                <Text style={{ color: theme.danger, fontWeight: '800' }}>Удалить набор</Text>
              </Pressable>
            </View>
          ) : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
            {pack.data.stickers.map((s) => (
              <View key={s.id} style={{ width: '25%', alignItems: 'center', padding: 4, gap: 4 }}>
                <StickerView sticker={s} size={84} />
                {isOwner && manage ? (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Pressable onPress={() => setEmojiFor(s.id)} accessibilityLabel="Изменить эмодзи" style={{ flexDirection: 'row', alignItems: 'center', gap: 2, paddingHorizontal: 8, height: 28, borderRadius: 14, backgroundColor: theme.accentSoft }}>
                      <Text style={{ fontSize: 15 }}>{s.emoji}</Text>
                      <Ionicons name="chevron-down" size={11} color={theme.textSecondary} />
                    </Pressable>
                    <Pressable onPress={() => setDelSticker(s.id)} hitSlop={8} accessibilityLabel="Удалить стикер">
                      <Ionicons name="trash-outline" size={20} color={theme.danger} />
                    </Pressable>
                  </View>
                ) : null}
              </View>
            ))}
          </View>
        </>
      ) : null}
      <ConfirmDialog visible={confirmOpen} title="Убрать стикерпак?" message="Набор исчезнет из ваших стикеров. Вернуть его можно по ссылке." confirmLabel="Убрать" onCancel={() => setConfirmOpen(false)} onConfirm={() => { setConfirmOpen(false); void toggle(); }} />
      <EmojiPickerModal visible={emojiFor !== null} current={pack.data?.stickers.find((x) => x.id === emojiFor)?.emoji} onPick={(e) => { const sid = emojiFor; setEmojiFor(null); if (sid && pack.data) void run(() => api.api.stickerSetEmoji(pack.data!.id, sid, e)); }} onClose={() => setEmojiFor(null)} />
      <ConfirmDialog visible={delSticker !== null} title="Удалить стикер?" message="Стикер исчезнет из набора у всех, кто его добавил." onCancel={() => setDelSticker(null)} onConfirm={() => { const sid = delSticker; setDelSticker(null); if (sid && pack.data) void run(() => api.api.stickerDelete(pack.data!.id, sid)); }} />
      <ConfirmDialog visible={delPack} title="Удалить набор?" message="Набор и все его стикеры будут удалены навсегда, а у тех, кто его добавил, он пропадёт." onCancel={() => setDelPack(false)} onConfirm={() => { setDelPack(false); if (pack.data) void run(async () => { await api.api.stickerDeletePack(pack.data!.id); router.back(); }); }} />
    </ScrollView>
  );
}
