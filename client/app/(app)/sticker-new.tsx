import React from 'react';
import { Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import * as api from '../../src/data/api';
import { stickerFormatOf, stickerPackLink, uploadStickerFile } from '../../src/data/stickers';
import { useTheme } from '../../src/theme/useTheme';
import { pickFiles } from '../../src/components/stickers/pickFiles';
import { StickerView } from '../../src/components/stickers/StickerView';
import { EmojiPickerModal } from '../../src/components/stickers/EmojiPickerModal';
import { guessEmoji } from '../../src/data/emoji';
import { StickerEditor } from '../../src/components/stickers/StickerEditor';
import { STICKER_MAX_BYTES, STICKER_SOURCE_MAX_BYTES, convertBytesToStickerWebp, isAnimatedWebp, rasterMimeOf, type StickerImageResult } from '../../src/components/stickers/stickerImage';

interface Draft {
  uid: string;
  name: string;
  bytes: Uint8Array;
  /** Формат на Hub: у растровых всегда webp (исходные JPEG/PNG конвертируются редактором или при создании). */
  format: 'webp' | 'lottie' | 'dotlottie';
  /** Фактический MIME исходника (image/jpeg, image/png, image/webp, application/json…) */
  mime: string;
  emoji: string;
  /** Растровую картинку можно открыть в редакторе (кроме анимированного WebP — он потерял бы анимацию). */
  raster: boolean;
  /** Байты уже валидный WebP-стикер: исходный webp как есть, либо результат редактора. */
  converted: boolean;
  width: number;
  height: number;
}
let draftSeq = 0;
const MAX_BYTES = STICKER_MAX_BYTES;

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
  const [pickFor, setPickFor] = React.useState<number | null>(null);
  const [editFor, setEditFor] = React.useState<number | null>(null);

  const input = { backgroundColor: theme.surface, color: theme.textPrimary, borderColor: theme.line, borderWidth: 1, borderRadius: 14, paddingHorizontal: 14, height: 46, fontSize: 15 } as const;

  const add = async () => {
    setError('');
    const picked = await pickFiles(['.webp', '.jpg', '.jpeg', '.png', '.json', '.lottie', 'image/webp', 'image/jpeg', 'image/png', 'application/json'], true);
    const next: Draft[] = [];
    for (const f of picked) {
      const fmt = stickerFormatOf(f.name, f.mime);
      const rasterMime = rasterMimeOf(f.name, f.mime);
      if (fmt === 'lottie' || fmt === 'dotlottie') {
        if (f.bytes.length > MAX_BYTES) { setError(`«${f.name}» больше 600 КБ`); continue; }
        draftSeq += 1;
        next.push({ uid: `d${draftSeq}`, name: f.name, bytes: f.bytes, format: fmt, mime: f.mime || 'application/octet-stream', emoji: guessEmoji(f.name, items.length + next.length), raster: false, converted: true, width: 512, height: 512 });
        continue;
      }
      if (!rasterMime) { setError(`«${f.name}»: поддерживаются WebP, JPEG, PNG, Lottie JSON и dotLottie`); continue; }
      // Исходный WebP едет на Hub как есть (лимит 600 КБ прежний), а фото JPEG/PNG редактор
      // или создание пака обрежет в квадрат 512×512 и сожмёт в WebP — им даём запас до 12 МБ.
      const isWebpSource = rasterMime === 'image/webp' && fmt === 'webp';
      if (isWebpSource && f.bytes.length > MAX_BYTES) { setError(`«${f.name}» больше 600 КБ`); continue; }
      if (!isWebpSource && f.bytes.length > STICKER_SOURCE_MAX_BYTES) { setError(`«${f.name}» больше 12 МБ — выберите изображение поменьше`); continue; }
      draftSeq += 1;
      next.push({
        uid: `d${draftSeq}`,
        name: f.name,
        bytes: f.bytes,
        format: 'webp',
        mime: rasterMime,
        emoji: guessEmoji(f.name, items.length + next.length),
        raster: true,
        converted: isWebpSource,
        width: 512,
        height: 512,
      });
    }
    setItems((cur) => [...cur, ...next].slice(0, 120));
  };

  const applyEdited = (r: StickerImageResult) => {
    if (editFor === null) return;
    const idx = editFor;
    setItems((cur) =>
      cur.map((x, j) => {
        if (j !== idx) return x;
        const base = x.name.replace(/\.(jpe?g|png|webp)$/i, '');
        return { ...x, bytes: r.bytes, mime: 'image/webp', format: 'webp' as const, converted: true, width: r.width, height: r.height, name: `${base}.webp` };
      }),
    );
    setEditFor(null);
  };

  const create = async () => {
    setError('');
    if (title.trim().length < 2) return setError('Укажите название набора');
    if (!items.length) return setError('Добавьте хотя бы один стикер');
    setBusy(true);
    try {
      const stickers = [];
      for (const it of items) {
        // Неотредактированные фото (JPEG/PNG) здесь становятся квадратом 512×512 WebP;
        // исходные WebP и Lottie едут без изменений и без лишнего прохода манипулятора.
        let bytes = it.bytes;
        if (it.raster && !it.converted) {
          bytes = (await convertBytesToStickerWebp(it.bytes, it.mime)).bytes;
        }
        if (bytes.length > MAX_BYTES) throw new Error(`«${it.name}» больше 600 КБ после обработки`);
        const up = await uploadStickerFile(bytes);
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
          {items.length ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -4 }}>
              {items.map((it, i) => (
                <View key={it.uid} style={{ width: '33.33%', padding: 4 }}>
                  <View style={{ borderRadius: 16, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.line, alignItems: 'center', paddingVertical: 10, gap: 6 }}>
                    <StickerView sticker={{ id: it.uid, packId: '', objectId: '', key: '', format: it.format, emoji: it.emoji, width: it.width, height: it.height }} bytes={it.bytes} size={88} />
                    <Text style={{ color: theme.textDisabled, fontSize: 11 }} numberOfLines={1}>{it.name}</Text>
                    <Pressable onPress={() => setPickFor(i)} accessibilityRole="button" accessibilityLabel="Изменить эмодзи-ассоциацию" style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, height: 30, borderRadius: 15, backgroundColor: theme.accentSoft }}>
                      <Text style={{ fontSize: 17 }}>{it.emoji}</Text>
                      <Ionicons name="chevron-down" size={12} color={theme.textSecondary} />
                    </Pressable>
                    {it.raster && !isAnimatedWebp(it.bytes) ? (
                      <Pressable onPress={() => setEditFor(i)} accessibilityRole="button" accessibilityLabel="Редактировать стикер" style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, minHeight: 44, borderRadius: 15, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.line }}>
                        <Ionicons name="pencil-outline" size={14} color={theme.textPrimary} />
                        <Text style={{ color: theme.textPrimary, fontSize: 12, fontWeight: '700' }}>Редактировать</Text>
                      </Pressable>
                    ) : null}
                    <Pressable onPress={() => setItems((cur) => cur.filter((_, j) => j !== i))} hitSlop={8} accessibilityLabel="Убрать" style={{ position: 'absolute', top: 6, right: 6 }}>
                      <Ionicons name="close-circle" size={22} color={theme.textDisabled} />
                    </Pressable>
                  </View>
                </View>
              ))}
            </View>
          ) : null}
          <Text style={{ color: theme.textDisabled, fontSize: 12 }}>Эмодзи подобраны автоматически по имени файла — нажмите на него, чтобы выбрать другой. Он показывается там, где стикер нарисовать нельзя, и участвует в поиске. Фото JPEG и PNG при создании обрежутся в квадрат 512×512 и сохранятся как WebP; кнопка «Редактировать» открывает редактор (поворот, отражение, на вебе — текст).</Text>
          {error ? <Text style={{ color: theme.danger }}>{error}</Text> : null}
          <Pressable onPress={() => void create()} disabled={busy} accessibilityRole="button" style={{ height: 48, borderRadius: 14, backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center', opacity: busy ? 0.6 : 1 }}>
            <Text style={{ color: theme.onAccent, fontWeight: '800' }}>{busy ? 'Загрузка на узлы…' : 'Создать набор'}</Text>
          </Pressable>
        </>
      )}
      <EmojiPickerModal visible={pickFor !== null} current={pickFor !== null ? items[pickFor]?.emoji : undefined} onPick={(e) => setItems((cur) => cur.map((x, j) => (j === pickFor ? { ...x, emoji: e } : x)))} onClose={() => setPickFor(null)} />
      {editFor !== null && items[editFor] ? (
        <StickerEditor
          key={items[editFor].uid}
          bytes={items[editFor].bytes}
          mime={items[editFor].mime}
          name={items[editFor].name}
          onApply={applyEdited}
          onClose={() => setEditFor(null)}
        />
      ) : null}
    </ScrollView>
  );
}
