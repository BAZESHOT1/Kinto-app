/** Вкладка «Магазин прошивок»: каталог, загрузка своих исходников (zip) или бинарников, сборка/скачивание. */
import React from 'react';
import { Alert, Platform, Pressable, Switch, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type FwStoreItem } from '../../data/api';
import { fromB64, toB64 } from '../../crypto/core';
import { pickFiles } from '../stickers/pickFiles';
import { GlassCard, SettingsRow, SettingsSection } from '../settings/SettingsUI';
import { StatusBadge } from '../settings/SettingsWidgets';
import { Btn } from '../Btn';
import { useTheme } from '../../theme/useTheme';

const CHIPS = [['', 'Все'], ['esp32', 'ESP32'], ['esp32c3', 'C3'], ['esp32s3', 'S3'], ['esp32c6', 'C6']] as const;
const KIND_TEXT = { source: 'Исходники', binary: 'Бинарник', builtin: 'Встроенная' } as const;
const STATUS: Record<string, { text: string; tone: 'success' | 'warning' | 'danger' | 'neutral' }> = {
  approved: { text: 'Одобрено', tone: 'success' }, pending: { text: 'На модерации', tone: 'warning' },
  rejected: { text: 'Отклонено', tone: 'danger' }, suspended: { text: 'Приостановлено', tone: 'danger' },
};

function saveFile(name: string, bytes: Uint8Array) {
  if (Platform.OS !== 'web') { Alert.alert('Готово', 'Скачивание файла поддерживается в веб- и ПК-клиенте.'); return; }
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/octet-stream' }));
  const a = document.createElement('a'); a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function FirmwareStore() {
  const theme = useTheme();
  const qc = useQueryClient();
  const [chip, setChip] = React.useState('');
  const [q, setQ] = React.useState('');
  const [mine, setMine] = React.useState(false);
  const [upload, setUpload] = React.useState(false);
  const [busy, setBusy] = React.useState<string | null>(null);
  const list = useQuery({ queryKey: ['fw-store', chip, q, mine], queryFn: () => api.fwStoreList({ chip, q, mine }) });

  const act = async (it: FwStoreItem) => {
    if (it.kind === 'builtin') { router.push({ pathname: '/firmware', params: { board: it.board } } as never); return; }
    setBusy(it.id);
    try {
      if (it.kind === 'source') {
        const r = await api.fwStoreBuild(it.id);
        saveFile(`${it.title}.bin`, fromB64(r.appBase64));
      } else {
        const r = await api.fwStoreDownload(it.id);
        saveFile(`${it.title}.bin`, fromB64(r.dataB64));
      }
    } catch (e) {
      Alert.alert('Ошибка', e instanceof Error ? e.message : 'Не удалось получить прошивку');
    } finally { setBusy(null); }
  };

  const remove = (it: FwStoreItem) => {
    api.fwStoreDelete(it.id).then(() => qc.invalidateQueries({ queryKey: ['fw-store'] })).catch(() => undefined);
  };

  return (
    <View style={{ gap: 12 }}>
      <TextInput value={q} onChangeText={setQ} placeholder="Поиск прошивки" placeholderTextColor={theme.textDisabled}
        style={{ color: theme.textPrimary, backgroundColor: theme.surface, borderRadius: 14, paddingHorizontal: 14, minHeight: 44 }} />
      <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        {CHIPS.map(([id, label]) => (
          <Pressable key={id} onPress={() => setChip(id)} style={{ paddingHorizontal: 12, minHeight: 34, justifyContent: 'center', borderRadius: 10, backgroundColor: chip === id ? theme.accent : theme.surfacePressed }}>
            <Text style={{ color: chip === id ? theme.onAccent : theme.textSecondary, fontWeight: '700' }}>{label}</Text>
          </Pressable>
        ))}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginLeft: 'auto' }}>
          <Text style={{ color: theme.textSecondary }}>Мои</Text>
          <Switch value={mine} onValueChange={setMine} />
        </View>
      </View>

      <SettingsSection title={mine ? 'Мои прошивки' : 'Каталог'}>
        <GlassCard>
          {(list.data ?? []).map((it) => {
            const st = STATUS[it.status] ?? STATUS.pending!;
            return (
              <SettingsRow key={it.id} icon="hardware-chip-outline" title={`${it.title} · ${it.version}`}
                subtitle={`${KIND_TEXT[it.kind]} · ${it.chip}${it.isPublic ? ' · публичная' : ' · приватная'}${it.reviewNote ? ` · ${it.reviewNote}` : ''}`}
                right={it.mine ? <StatusBadge text={st.text} tone={st.tone} /> : undefined}
                disabled={busy === it.id}
                onPress={() => act(it)}
              />
            );
          })}
          {!(list.data ?? []).length ? (
            <Text style={{ color: theme.textSecondary, padding: 18, textAlign: 'center' }}>
              {list.isLoading ? 'Загружаем…' : 'Прошивок не найдено'}
            </Text>
          ) : null}
        </GlassCard>
        {mine ? (list.data ?? []).filter((i) => i.mine).map((it) => (
          <Pressable key={it.id} onPress={() => remove(it)}><Text style={{ color: theme.danger, padding: 6 }}>Удалить «{it.title}»</Text></Pressable>
        )) : null}
      </SettingsSection>

      {upload ? <UploadForm onDone={() => { setUpload(false); setMine(true); qc.invalidateQueries({ queryKey: ['fw-store'] }); }} /> : (
        <Btn title="Загрузить прошивку" onPress={() => setUpload(true)} />
      )}
      <Text style={{ color: theme.textDisabled, fontSize: 12.5, lineHeight: 18 }}>
        Исходники собираются на сервере в изолированной среде: архив распаковывается только на время сборки и сразу удаляется. Публичные прошивки проходят модерацию.
        Пользовательские прошивки не получают сетевых ключей kMesh и обновляются по радио только частичными патчами.
      </Text>
    </View>
  );
}

function UploadForm({ onDone }: { onDone: () => void }) {
  const theme = useTheme();
  const [title, setTitle] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [chip, setChip] = React.useState('esp32s3');
  const [isPublic, setPublic] = React.useState(false);
  const [file, setFile] = React.useState<{ name: string; bytes: Uint8Array } | null>(null);
  const [error, setError] = React.useState('');
  const m = useMutation({
    mutationFn: () => {
      if (!file) throw new Error('Выберите файл');
      const kind = file.name.toLowerCase().endsWith('.zip') ? 'source' : 'binary';
      return api.fwStoreUpload({ title, description, chip, kind, version: '1.0', isPublic, dataB64: toB64(file.bytes) });
    },
    onSuccess: onDone,
    onError: (e) => setError(e instanceof Error ? e.message : 'Не удалось загрузить'),
  });
  const input = { color: theme.textPrimary, backgroundColor: theme.surface, borderRadius: 14, paddingHorizontal: 14, minHeight: 44 } as const;
  return (
    <GlassCard>
      <View style={{ padding: 14, gap: 10 }}>
        <TextInput value={title} onChangeText={setTitle} placeholder="Название" placeholderTextColor={theme.textDisabled} style={input} />
        <TextInput value={description} onChangeText={setDescription} placeholder="Описание" placeholderTextColor={theme.textDisabled} style={input} />
        <View style={{ flexDirection: 'row', gap: 6 }}>
          {CHIPS.slice(1).map(([id, label]) => (
            <Pressable key={id} onPress={() => setChip(id)} style={{ paddingHorizontal: 12, minHeight: 34, justifyContent: 'center', borderRadius: 10, backgroundColor: chip === id ? theme.accent : theme.surfacePressed }}>
              <Text style={{ color: chip === id ? theme.onAccent : theme.textSecondary, fontWeight: '700' }}>{label}</Text>
            </Pressable>
          ))}
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <Text style={{ color: theme.textPrimary }}>Публичная (после модерации)</Text>
          <Switch value={isPublic} onValueChange={setPublic} />
        </View>
        <Btn title={file ? `${file.name} (${Math.round(file.bytes.length / 1024)} КБ)` : 'Выбрать .zip (исходники) или .bin'}
          onPress={async () => { const [f] = await pickFiles(['.zip', '.bin'], false); if (f) setFile(f); }} />
        {error ? <Text style={{ color: theme.danger }}>{error}</Text> : null}
        <Btn title="Опубликовать" onPress={() => { setError(''); m.mutate(); }} disabled={m.isPending || !file || title.trim().length < 3} />
      </View>
    </GlassCard>
  );
}
