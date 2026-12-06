import React from 'react';
import { Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import * as api from '../../src/data/api';
import { stickerFormatOf, stickerPackLink, uploadStickerFile } from '../../src/data/stickers';
import { useTheme } from '../../src/theme/useTheme';
import { pickFiles } from '../../src/components/stickers/pickFiles';

interface Draft { name: string; bytes: Uint8Array; format: 'webp' | 'lottie' | 'dotlottie'; emoji: string }
const MAX_BYTES = 600 * 1024;

/** Создание стикерпака: название, описание, файлы (WebP / Lottie JSON / dotLottie) и эмодзи-ассоциация для каждого. */
export default function StickerNewScreen() {
  const theme = useTheme();
  const qc = useQueryClient();
  const [title, setTitle] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [items, setItems] = React.useState<Draft[]>([]);
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [link, setLink] = React.useState('');

  const input = { backgroundColor: theme.surface, color: theme.textPrimary, borderColor: theme.line, borderWidth: 1, borderRadius: 14, paddingHorizontal: 14, height: 46, fontSize: 15 } as const;

  const add = async () => {
    setError('');
    const picked = await pickFiles(['.webp', '.json', '.lottie', 'image/webp', 'application/json'], true);
    const next: Draft[] = [];
    for (const f of picked) {
      const format = stickerFormatOf(f.name, f.mime);
      if (!format) { setError(`«${f.name}»: поддерживаются WebP, Lottie JSON и dotLottie`); continue; }
      if (f.bytes.length > MAX_BYTES) { setError(`«${f.name}» больше 600 КБ`); continue; }
      next.push({ name: f.name, bytes: f.bytes, format, emoji: '' });
    }
    setItems((cur) => [...cur, ...next].slice(0, 120));
  };

  const create = async () => {
    setError('');
    if (title.trim().length < 2) return setError('Укажите название набора');
    if (!items.length) return setError('Добавьте хотя бы один стикер');
    if (items.some((i) => !i.emoji.trim())) return setError('Для каждого стикера укажите эмодзи-ассоциацию');
    setBusy(true);
    try {
      const stickers = [];
      for (const it of items) {
        const up = await uploadStickerFile(it.bytes);
        stickers.push({ objectId: up.objectId, key: up.key, format: it.format, emoji: it.emoji.trim() });
      }
      const pack = await api.api.stickerCreatePack({ title: title.trim(), description: description.trim(), stickers });
      await qc.invalidateQueries({ queryKey: ['stickers'] });
      setLink(stickerPackLink(pack.slug));
    } catch (e) {
      setError(String((e as Error)?.message ?? 'Не удалось создать набор'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView contentContainerStyle={{ paddingBottom: 120, gap: 12 }}>
      <Pressable onPress={() => router.back()} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }} accessibilityRole="button">
        <Ionicons name="chevron-back" size={22} color={theme.textPrimary} />
        <Text style={{ color: theme.textPrimary, fontSize: 22, fontWeight: '800' }}>Новый стикерпак</Text>
      </Pressable>
      {link ? (
        <View style={{ padding: 14, borderRadius: 16, borderWidth: 1, borderColor: theme.accent, gap: 6 }}>
          <Text style={{ color: theme.textPrimary, fontWeight: '800' }}>Набор создан</Text>
          <Text selectable style={{ color: theme.accent }}>{link}</Text>
          {Platform.OS === 'web' ? <Pressable onPress={() => void navigator.clipboard?.writeText(link)}><Text style={{ color: theme.textPrimary, fontWeight: '700' }}>Копировать ссылку</Text></Pressable> : null}
          <Pressable onPress={() => router.back()}><Text style={{ color: theme.textSecondary, fontWeight: '700' }}>Готово</Text></Pressable>
        </View>
      ) : (
        <>
          <TextInput value={title} onChangeText={setTitle} placeholder="Название (видно всем, участвует в поиске)" placeholderTextColor={theme.textSecondary} maxLength={48} style={input} />
          <TextInput value={description} onChangeText={setDescription} placeholder="Описание (необязательно, видно всем)" placeholderTextColor={theme.textSecondary} maxLength={300} style={input} />
          <Pressable onPress={() => void add()} accessibilityRole="button" style={{ height: 46, borderRadius: 14, borderWidth: 1, borderColor: theme.line, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8 }}>
            <Ionicons name="images-outline" size={20} color={theme.textPrimary} />
            <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>Добавить стикеры ({items.length}/120)</Text>
          </Pressable>
          {items.map((it, i) => (
            <View key={`${it.name}-${i}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10, borderRadius: 14, backgroundColor: theme.surface }}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: theme.textPrimary }} numberOfLines={1}>{it.name}</Text>
                <Text style={{ color: theme.textDisabled, fontSize: 12 }}>{it.format} · {Math.round(it.bytes.length / 1024)} КБ</Text>
              </View>
              <TextInput value={it.emoji} onChangeText={(t) => setItems((cur) => cur.map((x, j) => (j === i ? { ...x, emoji: t } : x)))} placeholder="😀" placeholderTextColor={theme.textDisabled} maxLength={16} accessibilityLabel="Эмодзи-ассоциация" style={{ width: 64, height: 40, textAlign: 'center', fontSize: 22, color: theme.textPrimary, borderRadius: 10, borderWidth: 1, borderColor: it.emoji ? theme.line : theme.danger }} />
              <Pressable onPress={() => setItems((cur) => cur.filter((_, j) => j !== i))} hitSlop={8} accessibilityLabel="Убрать"><Ionicons name="close-circle" size={22} color={theme.textDisabled} /></Pressable>
            </View>
          ))}
          <Text style={{ color: theme.textDisabled, fontSize: 12 }}>Эмодзи показывается там, где стикер нарисовать нельзя (например, в уведомлении), и участвует в поиске.</Text>
          {error ? <Text style={{ color: theme.danger }}>{error}</Text> : null}
          <Pressable onPress={() => void create()} disabled={busy} accessibilityRole="button" style={{ height: 48, borderRadius: 14, backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center', opacity: busy ? 0.6 : 1 }}>
            <Text style={{ color: theme.onAccent, fontWeight: '800' }}>{busy ? 'Загрузка на узлы…' : 'Создать набор'}</Text>
          </Pressable>
        </>
      )}
    </ScrollView>
  );
}
