/** Админка «Стикеры и GIF»: паки, отдельные стикеры, GIF, блокировка с причиной, набор стикеров для реакций. */
import React from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as api from '../../data/api';
import { loadStickerDataUri } from '../../data/stickers';
import { useTheme } from '../../theme/useTheme';
import { ConfirmDialog } from '../chat/ConfirmDialog';
import { StickerView } from '../stickers/StickerView';

type Section = 'packs' | 'gifs' | 'reactions';
/** Цель блокировки: пак, стикер или GIF; reason вводится в карточке, затем подтверждается в ConfirmDialog. */
type BlockTarget = { kind: 'pack' | 'sticker' | 'gif'; id: string; title: string };

/** Админ видит файл даже заблокированного стикера — снимаем флаг только для предпросмотра. */
function Preview({ s, size }: { s: api.AdminSticker; size: number }) {
  const theme = useTheme();
  return (
    <View>
      <StickerView sticker={{ ...s, blocked: false }} size={size} />
      {s.blocked || s.packBlocked ? (
        <View style={{ position: 'absolute', right: 0, top: 0, backgroundColor: theme.surface, borderRadius: 10 }}>
          <Ionicons name="ban-outline" size={Math.max(14, size * 0.3)} color={theme.danger} />
        </View>
      ) : null}
    </View>
  );
}

function GifPreview({ g, size }: { g: api.AdminGif; size: number }) {
  const [uri, setUri] = React.useState<string | null>(null);
  React.useEffect(() => {
    let alive = true;
    void loadStickerDataUri({ objectId: g.objectId, key: g.key, format: 'webp' })
      .then((u) => alive && setUri(u.replace('image/webp', g.mime.startsWith('image/') ? g.mime : 'image/gif')))
      .catch(() => undefined);
    return () => { alive = false; };
  }, [g]);
  return uri ? <Image source={{ uri }} style={{ width: size, height: size, borderRadius: 10 }} contentFit="cover" /> : <View style={{ width: size, height: size, borderRadius: 10, backgroundColor: '#1C1C1E' }} />;
}

export function StickersPanel() {
  const theme = useTheme();
  const qc = useQueryClient();
  const [section, setSection] = React.useState<Section>('packs');
  const [q, setQ] = React.useState('');
  const [openPack, setOpenPack] = React.useState<string | null>(null);
  const [block, setBlock] = React.useState<BlockTarget | null>(null);
  const [reason, setReason] = React.useState('');
  const [confirm, setConfirm] = React.useState(false);
  const [err, setErr] = React.useState('');

  const packs = useQuery({ queryKey: ['admin', 'stickers', 'packs', q], queryFn: () => api.api.adminStickerPacks(q), enabled: section === 'packs' && !openPack });
  const gifs = useQuery({ queryKey: ['admin', 'stickers', 'gifs', q], queryFn: () => api.api.adminGifs(q), enabled: section === 'gifs' });
  const reactions = useQuery({ queryKey: ['admin', 'stickers', 'reactions'], queryFn: () => api.api.adminStickerReactions(), enabled: section === 'reactions' });
  const pack = useQuery({ queryKey: ['admin', 'stickers', 'pack', openPack], queryFn: () => api.api.adminStickerPack(openPack!), enabled: openPack !== null });

  const refresh = () => qc.invalidateQueries({ queryKey: ['admin', 'stickers'] });
  const card = { padding: 14, borderRadius: 16, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surface, gap: 8 } as const;
  const input = { backgroundColor: theme.background, color: theme.textPrimary, borderColor: theme.line, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, height: 42 } as const;
  const link = (color: string) => ({ color, fontWeight: '700' as const });

  const startBlock = (t: BlockTarget) => { setBlock(t); setReason(''); setErr(''); };
  const runBlock = async () => {
    const t = block;
    setConfirm(false);
    if (!t) return;
    try {
      if (t.kind === 'pack') await api.api.adminStickerPackBlock(t.id, true, reason.trim());
      else if (t.kind === 'sticker') await api.api.adminStickerBlock(t.id, true, reason.trim());
      else await api.api.adminGifBlock(t.id, true, reason.trim());
      setBlock(null);
      void refresh();
    } catch (e) { setErr(String((e as Error)?.message ?? 'Не удалось заблокировать')); }
  };
  const unblock = async (t: BlockTarget) => {
    try {
      if (t.kind === 'pack') await api.api.adminStickerPackBlock(t.id, false, '');
      else if (t.kind === 'sticker') await api.api.adminStickerBlock(t.id, false, '');
      else await api.api.adminGifBlock(t.id, false, '');
      void refresh();
    } catch (e) { setErr(String((e as Error)?.message ?? 'Не удалось разблокировать')); }
  };

  const BlockCard = block ? (
    <View style={[card, { borderColor: theme.danger }]}>
      <Text style={{ color: theme.textPrimary, fontWeight: '800' }}>Блокировка: {block.title}</Text>
      <Text style={{ color: theme.textSecondary, fontSize: 12 }}>Причину увидит автор в уведомлении. Обязательное поле.</Text>
      <TextInput value={reason} onChangeText={setReason} placeholder="Причина блокировки" placeholderTextColor={theme.textSecondary} style={input} maxLength={300} />
      {err ? <Text style={{ color: theme.danger }}>{err}</Text> : null}
      <View style={{ flexDirection: 'row', gap: 16 }}>
        <Pressable disabled={reason.trim().length < 3} onPress={() => setConfirm(true)} style={{ opacity: reason.trim().length < 3 ? 0.4 : 1 }}><Text style={link(theme.danger)}>Заблокировать</Text></Pressable>
        <Pressable onPress={() => setBlock(null)}><Text style={link(theme.textSecondary)}>Отмена</Text></Pressable>
      </View>
    </View>
  ) : null;

  const savePack = async (id: string, title: string, description: string) => {
    try { await api.api.adminStickerPackEdit(id, { title: title.trim(), description: description.trim() }); void refresh(); setErr(''); }
    catch (e) { setErr(String((e as Error)?.message ?? 'Не удалось сохранить')); }
  };
  const toggleReaction = async (s: api.AdminSticker) => {
    try { await api.api.adminStickerReaction(s.id, !s.reactionAllowed); void refresh(); }
    catch (e) { setErr(String((e as Error)?.message ?? 'Не удалось изменить')); }
  };

  return (
    <View style={{ gap: 12 }}>
      <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
        {([['packs', 'Паки'], ['gifs', 'GIF'], ['reactions', 'Реакции']] as const).map(([k, l]) => (
          <Pressable key={k} onPress={() => { setSection(k); setOpenPack(null); setBlock(null); setErr(''); }} style={{ paddingHorizontal: 14, height: 36, borderRadius: 18, justifyContent: 'center', backgroundColor: section === k ? theme.accent : theme.surface }}>
            <Text style={{ color: section === k ? theme.onAccent : theme.textPrimary, fontWeight: '800' }}>{l}</Text>
          </Pressable>
        ))}
      </View>

      {section !== 'reactions' && !openPack ? (
        <TextInput value={q} onChangeText={setQ} placeholder={section === 'packs' ? 'Поиск по названию, описанию, автору' : 'Поиск по тегам и автору'} placeholderTextColor={theme.textSecondary} style={{ ...input, backgroundColor: theme.surface }} />
      ) : null}
      {BlockCard}

      {section === 'packs' && !openPack ? (
        <>
          {(packs.data?.packs ?? []).map((p) => (
            <Pressable key={p.id} onPress={() => { setOpenPack(p.id); setErr(''); }} style={[card, { flexDirection: 'row', alignItems: 'center', gap: 12 }]}>
              {p.preview ? <Preview s={p.preview} size={52} /> : <View style={{ width: 52, height: 52 }} />}
              <View style={{ flex: 1 }}>
                <Text style={{ color: theme.textPrimary, fontWeight: '800' }} numberOfLines={1}>{p.title}</Text>
                <Text style={{ color: theme.textSecondary, fontSize: 12 }} numberOfLines={1}>{p.count} стикеров · @{p.ownerUsername}</Text>
                {p.blocked ? <Text style={{ color: theme.danger, fontSize: 12 }} numberOfLines={1}>Заблокирован: {p.blockedReason}</Text> : null}
              </View>
              <Ionicons name="chevron-forward" size={18} color={theme.textDisabled} />
            </Pressable>
          ))}
          {packs.data && !packs.data.packs.length ? <Text style={{ color: theme.textSecondary }}>Ничего не найдено</Text> : null}
        </>
      ) : null}

      {section === 'packs' && openPack && pack.data ? (
        <PackDetail
          key={pack.data.id}
          pack={pack.data}
          err={err}
          onBack={() => { setOpenPack(null); setBlock(null); }}
          onSave={savePack}
          onBlock={startBlock}
          onUnblock={unblock}
          onToggleReaction={toggleReaction}
        />
      ) : null}

      {section === 'gifs' ? (
        <>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
            {(gifs.data?.gifs ?? []).map((g) => (
              <View key={g.id} style={[card, { width: 150, padding: 8, gap: 6 }]}>
                <View>
                  <GifPreview g={g} size={132} />
                  {g.blocked ? <Ionicons name="ban-outline" size={22} color={theme.danger} style={{ position: 'absolute', right: 4, top: 4 }} /> : null}
                </View>
                <Text style={{ color: theme.textSecondary, fontSize: 11.5 }} numberOfLines={1}>{g.tags || 'без тегов'} · @{g.ownerUsername}</Text>
                {g.blocked ? <Text style={{ color: theme.danger, fontSize: 11.5 }} numberOfLines={2}>{g.blockedReason}</Text> : null}
                {g.blocked
                  ? <Pressable onPress={() => void unblock({ kind: 'gif', id: g.id, title: g.tags })}><Text style={link(theme.success)}>Разблокировать</Text></Pressable>
                  : <Pressable onPress={() => startBlock({ kind: 'gif', id: g.id, title: g.tags || 'GIF' })}><Text style={link(theme.danger)}>Заблокировать</Text></Pressable>}
              </View>
            ))}
          </View>
          {gifs.data && !gifs.data.gifs.length ? <Text style={{ color: theme.textSecondary }}>GIF не найдены</Text> : null}
        </>
      ) : null}

      {section === 'reactions' ? (
        <View style={card}>
          <Text style={{ color: theme.textPrimary, fontWeight: '800' }}>Стикеры для реакций</Text>
          <Text style={{ color: theme.textSecondary, fontSize: 12 }}>Только эти стикеры пользователи могут ставить реакцией. Добавить стикер можно в составе пака (кнопка «В реакции»).</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
            {(reactions.data?.stickers ?? []).map((s) => (
              <View key={s.id} style={{ alignItems: 'center', gap: 4 }}>
                <Preview s={s} size={56} />
                <Pressable onPress={() => void toggleReaction(s)}><Text style={link(theme.danger)}>Убрать</Text></Pressable>
              </View>
            ))}
          </View>
          {reactions.data && !reactions.data.stickers.length ? <Text style={{ color: theme.textSecondary }}>Список пуст</Text> : null}
          {err ? <Text style={{ color: theme.danger }}>{err}</Text> : null}
        </View>
      ) : null}

      <ConfirmDialog
        visible={confirm}
        title="Заблокировать контент?"
        message={`«${block?.title ?? ''}» станет недоступен всем пользователям. Автору придёт уведомление с причиной.`}
        confirmLabel="Заблокировать"
        onCancel={() => setConfirm(false)}
        onConfirm={() => void runBlock()}
      />
    </View>
  );
}

function PackDetail({ pack, err, onBack, onSave, onBlock, onUnblock, onToggleReaction }: {
  pack: api.AdminStickerPack;
  err: string;
  onBack: () => void;
  onSave: (id: string, title: string, description: string) => void;
  onBlock: (t: BlockTarget) => void;
  onUnblock: (t: BlockTarget) => void;
  onToggleReaction: (s: api.AdminSticker) => void;
}) {
  const theme = useTheme();
  const [title, setTitle] = React.useState(pack.title);
  const [description, setDescription] = React.useState(pack.description);
  const card = { padding: 14, borderRadius: 16, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surface, gap: 8 } as const;
  const input = { backgroundColor: theme.background, color: theme.textPrimary, borderColor: theme.line, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, height: 42 } as const;
  const link = (color: string) => ({ color, fontWeight: '700' as const });
  return (
    <View style={{ gap: 12 }}>
      <Pressable onPress={onBack} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Ionicons name="chevron-back" size={20} color={theme.textPrimary} />
        <Text style={{ color: theme.textPrimary, fontWeight: '800' }}>К списку паков</Text>
      </Pressable>
      <View style={card}>
        <Text style={{ color: theme.textSecondary, fontSize: 12 }}>Автор @{pack.ownerUsername} · {pack.count} стикеров</Text>
        <TextInput value={title} onChangeText={setTitle} placeholder="Название" placeholderTextColor={theme.textSecondary} style={input} maxLength={48} />
        <TextInput value={description} onChangeText={setDescription} placeholder="Описание" placeholderTextColor={theme.textSecondary} style={input} maxLength={300} />
        {err ? <Text style={{ color: theme.danger }}>{err}</Text> : null}
        <View style={{ flexDirection: 'row', gap: 16 }}>
          <Pressable disabled={title.trim().length < 2} onPress={() => onSave(pack.id, title, description)}><Text style={link(theme.accent)}>Сохранить</Text></Pressable>
          {pack.blocked
            ? <Pressable onPress={() => onUnblock({ kind: 'pack', id: pack.id, title: pack.title })}><Text style={link(theme.success)}>Разблокировать пак</Text></Pressable>
            : <Pressable onPress={() => onBlock({ kind: 'pack', id: pack.id, title: pack.title })}><Text style={link(theme.danger)}>Заблокировать пак</Text></Pressable>}
        </View>
        {pack.blocked ? <Text style={{ color: theme.danger, fontSize: 12 }}>Заблокирован: {pack.blockedReason}</Text> : null}
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
        {pack.stickers.map((s) => (
          <View key={s.id} style={[card, { width: 130, padding: 8, alignItems: 'center', gap: 6 }]}>
            <Preview s={s} size={84} />
            <Text style={{ fontSize: 16 }}>{s.emoji}</Text>
            {s.blocked ? <Text style={{ color: theme.danger, fontSize: 11 }} numberOfLines={2}>{s.blockedReason}</Text> : null}
            {s.blocked
              ? <Pressable onPress={() => onUnblock({ kind: 'sticker', id: s.id, title: s.emoji })}><Text style={link(theme.success)}>Разблокировать</Text></Pressable>
              : <Pressable onPress={() => onBlock({ kind: 'sticker', id: s.id, title: `${s.emoji} из «${pack.title}»` })}><Text style={link(theme.danger)}>Заблокировать</Text></Pressable>}
            <Pressable onPress={() => onToggleReaction(s)}><Text style={link(s.reactionAllowed ? theme.warning : theme.accent)}>{s.reactionAllowed ? 'Убрать из реакций' : 'В реакции'}</Text></Pressable>
          </View>
        ))}
      </View>
    </View>
  );
}
