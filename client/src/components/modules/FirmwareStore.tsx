/**
 * Вкладка «Магазин прошивок»: поиск, фильтры по чипу, каталог и загрузка
 * своих исходников (zip) или бинарников. Сборка исходников и скачивание
 * бинарников идут через Hub; встроенные прошивки открывают визард /firmware.
 */
import React from 'react';
import { Alert, Platform, Pressable, Switch, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type FwStoreItem } from '../../data/api';
import { fromB64, toB64 } from '../../crypto/core';
import { pickFiles } from '../stickers/pickFiles';
import { GlassCard, SettingsSection } from '../settings/SettingsUI';
import { SettingsConfirm, StatusBadge } from '../settings/SettingsWidgets';
import { Btn } from '../Btn';
import { useTheme } from '../../theme/useTheme';
import { LottieLoader } from '../lottie/LottieLoader';
import { motion } from '../../theme/motion';
import { useEffectiveReduceMotion } from '../../theme/perf';
import { MotiView } from 'moti';

const CHIPS = [['', 'Все'], ['esp32', 'ESP32'], ['esp32c3', 'C3'], ['esp32s3', 'S3'], ['esp32c6', 'C6']] as const;
const KIND_TEXT = { source: 'Исходники', binary: 'Бинарник', builtin: 'Встроенная' } as const;
const KIND_ICON = { source: 'code-slash-outline', binary: 'cube-outline', builtin: 'hardware-chip-outline' } as const;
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

function Chip({ label, on, onPress, icon }: { label: string; on: boolean; onPress: () => void; icon?: keyof typeof Ionicons.glyphMap }) {
  const theme = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: on }} hitSlop={3}
      style={{ minHeight: 32, flexDirection: 'row', alignItems: 'center', gap: 5, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 999, borderWidth: 1, borderColor: on ? theme.accent : theme.line, backgroundColor: on ? theme.accentSoft : 'transparent' }}>
      {icon ? <Ionicons name={icon} size={13} color={on ? theme.accent : theme.textSecondary} /> : null}
      <Text style={{ color: on ? theme.accent : theme.textSecondary, fontSize: 12.5, fontWeight: '700' }}>{label}</Text>
    </Pressable>
  );
}

function Skeleton({ width = '60%', height = 12 }: { width?: number | `${number}%`; height?: number }) {
  const theme = useTheme();
  return <View style={{ width, height, borderRadius: 7, backgroundColor: theme.surfacePressed }} />;
}

function Empty({ icon, title, text }: { icon: keyof typeof Ionicons.glyphMap; title: string; text: string }) {
  const theme = useTheme();
  return (
    <GlassCard>
      <View style={{ padding: 24, alignItems: 'center', gap: 8 }}>
        <View style={{ width: 52, height: 52, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.surfacePressed }}>
          <Ionicons name={icon} size={24} color={theme.textSecondary} />
        </View>
        <Text style={{ color: theme.textPrimary, fontSize: 15.5, fontWeight: '700', textAlign: 'center' }}>{title}</Text>
        <Text style={{ color: theme.textSecondary, fontSize: 13, lineHeight: 18, textAlign: 'center', maxWidth: 380 }}>{text}</Text>
      </View>
    </GlassCard>
  );
}

function FwCard({ item, index, busy, wide, onAct, onDelete }: {
  item: FwStoreItem; index: number; busy: boolean; wide: boolean;
  onAct: (item: FwStoreItem) => void; onDelete: (item: FwStoreItem) => void;
}) {
  const theme = useTheme();
  const reduced = useEffectiveReduceMotion();
  const status = STATUS[item.status] ?? STATUS.pending!;
  const action = item.kind === 'builtin' ? 'Открыть' : item.kind === 'source' ? 'Собрать' : 'Скачать';
  return (
    <MotiView
      from={reduced ? { opacity: 0 } : { opacity: 0, translateY: 8 }}
      animate={{ opacity: 1, translateY: 0 }}
      transition={reduced ? { type: 'timing', duration: 0 } : { ...motion.spring, delay: Math.min(index, 6) * motion.staggerStepMs }}
      style={{ marginBottom: 10, ...(wide ? { flexBasis: '48%', flexGrow: 1 } : null) } as never}
    >
      <GlassCard>
        <Pressable onPress={() => onAct(item)} disabled={busy} accessibilityRole="button" accessibilityLabel={`${item.title}, ${action}`}
          style={({ pressed }) => ({ opacity: pressed || busy ? 0.75 : 1 })}>
          <View style={{ padding: 14, gap: 10 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 11 }}>
              <View style={{ width: 42, height: 42, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: item.kind === 'builtin' ? theme.warningSoft : theme.accentSoft }}>
                <Ionicons name={KIND_ICON[item.kind]} size={20} color={item.kind === 'builtin' ? theme.warning : theme.accent} />
              </View>
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text style={{ color: theme.textPrimary, fontSize: 15, fontWeight: '700' }} numberOfLines={1}>{item.title}</Text>
                <Text style={{ color: theme.textSecondary, fontSize: 12 }} numberOfLines={1}>
                  v{item.version} · {KIND_TEXT[item.kind]} · {item.chip}{item.isPublic ? ' · публичная' : ' · приватная'}
                </Text>
              </View>
              {busy ? <LottieLoader size={20} /> : (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 9, paddingVertical: 6, borderRadius: 10, backgroundColor: theme.surfacePressed }}>
                  <Ionicons name={item.kind === 'builtin' ? 'open-outline' : item.kind === 'source' ? 'construct-outline' : 'download-outline'} size={14} color={theme.accent} />
                  <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '700' }}>{action}</Text>
                </View>
              )}
            </View>
            {item.description ? <Text style={{ color: theme.textSecondary, fontSize: 12.5, lineHeight: 17 }} numberOfLines={2}>{item.description}</Text> : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
              {item.mine ? <StatusBadge text={status.text} tone={status.tone} /> : null}
              {item.mine ? <StatusBadge text="мой" tone="neutral" /> : null}
              {item.downloads > 0 ? <Text style={{ color: theme.textDisabled, fontSize: 11 }}>{item.downloads} скачиваний</Text> : null}
              {item.reviewNote ? <Text style={{ color: theme.warning, fontSize: 11, flexShrink: 1 }} numberOfLines={1}>{item.reviewNote}</Text> : null}
              <View style={{ flex: 1 }} />
              {item.mine && item.kind !== 'builtin' ? (
                <Pressable onPress={() => onDelete(item)} hitSlop={10} accessibilityRole="button" accessibilityLabel={`Удалить ${item.title}`}>
                  <Ionicons name="trash-outline" size={15} color={theme.danger} />
                </Pressable>
              ) : null}
            </View>
          </View>
        </Pressable>
      </GlassCard>
    </MotiView>
  );
}

export function FirmwareStore() {
  const theme = useTheme();
  const qc = useQueryClient();
  const { width } = useWindowDimensions();
  const wide = width >= 640;
  const [chip, setChip] = React.useState('');
  const [q, setQ] = React.useState('');
  const [mine, setMine] = React.useState(false);
  const [upload, setUpload] = React.useState(false);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [deleting, setDeleting] = React.useState<FwStoreItem | null>(null);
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

  const remove = async (it: FwStoreItem) => {
    setDeleting(null);
    try {
      await api.fwStoreDelete(it.id);
      void qc.invalidateQueries({ queryKey: ['fw-store'] });
    } catch (e) {
      Alert.alert('Ошибка', e instanceof Error ? e.message : 'Не удалось удалить');
    }
  };

  const items = list.data ?? [];

  return (
    <View style={{ gap: 12 }}>
      <View style={{ gap: 4 }}>
        <Text style={{ color: theme.textPrimary, fontSize: 20, fontWeight: '800' }}>Магазин прошивок</Text>
        <Text style={{ color: theme.textSecondary, fontSize: 13, lineHeight: 18 }}>
          Готовые сборки Kinto и прошивки участников. Исходники собираются на Hub, бинарники скачиваются файлом.
        </Text>
      </View>

      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 42, paddingHorizontal: 12, borderRadius: 14, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surface }}>
        <Ionicons name="search-outline" size={17} color={theme.textDisabled} />
        <TextInput value={q} onChangeText={setQ} placeholder="Поиск прошивки" placeholderTextColor={theme.textDisabled}
          accessibilityLabel="Поиск прошивки"
          style={{ flex: 1, minWidth: 0, color: theme.textPrimary, fontSize: 14.5, paddingVertical: 8 }} />
        {q ? (
          <Pressable onPress={() => setQ('')} hitSlop={10} accessibilityRole="button" accessibilityLabel="Очистить поиск">
            <Ionicons name="close-circle" size={17} color={theme.textDisabled} />
          </Pressable>
        ) : null}
      </View>

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
        {CHIPS.map(([id, label]) => <Chip key={id} label={label} on={chip === id} onPress={() => setChip(id)} />)}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginLeft: 'auto' }}>
          <Text style={{ color: theme.textSecondary, fontSize: 12.5, fontWeight: '600' }}>Мои</Text>
          <Switch value={mine} onValueChange={setMine} accessibilityLabel="Только мои прошивки" />
        </View>
      </View>

      <SettingsSection title={mine ? `Мои прошивки${items.length ? ` · ${items.length}` : ''}` : `Каталог${items.length ? ` · ${items.length}` : ''}`}>
        {list.isLoading ? (
          <GlassCard><View style={{ padding: 14, gap: 12 }}>
            {[0, 1, 2].map((i) => (
              <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: 11 }}>
                <View style={{ width: 42, height: 42, borderRadius: 13, backgroundColor: 'rgba(127,127,127,0.14)' }} />
                <View style={{ flex: 1, gap: 6 }}><Skeleton width="52%" height={13} /><Skeleton width="70%" /></View>
                <Skeleton width={58} height={16} />
              </View>
            ))}
          </View></GlassCard>
        ) : list.isError ? (
          <Empty icon="cloud-offline-outline" title="Не удалось загрузить каталог" text="Проверьте связь с Hub и попробуйте ещё раз." />
        ) : !items.length ? (
          <Empty icon="cube-outline" title={mine ? 'У вас пока нет прошивок' : 'Ничего не найдено'}
            text={mine ? 'Загрузите .zip с исходниками или готовый .bin — они появятся здесь.' : 'Измените запрос или фильтр по чипу.'} />
        ) : (
          <View style={wide ? { flexDirection: 'row', flexWrap: 'wrap', gap: 10 } : undefined}>
            {items.map((it, index) => (
              <FwCard key={it.id} item={it} index={index} busy={busy === it.id} wide={wide} onAct={(x) => void act(x)} onDelete={setDeleting} />
            ))}
          </View>
        )}
      </SettingsSection>

      {upload ? (
        <UploadForm onCancel={() => setUpload(false)} onDone={() => { setUpload(false); setMine(true); void qc.invalidateQueries({ queryKey: ['fw-store'] }); }} />
      ) : (
        <Btn title="Загрузить прошивку" onPress={() => setUpload(true)} />
      )}
      <Text style={{ color: theme.textDisabled, fontSize: 12.5, lineHeight: 18 }}>
        Исходники собираются на сервере в изолированной среде: архив распаковывается только на время сборки и сразу удаляется. Публичные прошивки проходят модерацию.
        Пользовательские прошивки не получают сетевых ключей kMesh и обновляются по радио только частичными патчами.
      </Text>

      <SettingsConfirm
        visible={Boolean(deleting)}
        title="Удалить прошивку?"
        message={deleting ? `«${deleting.title}» исчезнет из магазина. Скачанные файлы останутся у тех, кто их уже получил.` : ''}
        confirmLabel="Удалить"
        danger
        onConfirm={() => { if (deleting) void remove(deleting); }}
        onClose={() => setDeleting(null)}
      />
    </View>
  );
}

function UploadForm({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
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
  const input = { color: theme.textPrimary, backgroundColor: theme.surface, borderRadius: 14, paddingHorizontal: 14, minHeight: 44, borderWidth: 1, borderColor: theme.line } as const;
  return (
    <GlassCard>
      <View style={{ padding: 14, gap: 10 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text style={{ flex: 1, color: theme.textPrimary, fontSize: 16, fontWeight: '800' }}>Новая прошивка</Text>
          <Pressable onPress={onCancel} hitSlop={10} accessibilityRole="button" accessibilityLabel="Закрыть форму">
            <Ionicons name="close" size={19} color={theme.textSecondary} />
          </Pressable>
        </View>
        <TextInput value={title} onChangeText={setTitle} placeholder="Название" placeholderTextColor={theme.textDisabled} maxLength={60} style={input} />
        <TextInput value={description} onChangeText={setDescription} placeholder="Описание" placeholderTextColor={theme.textDisabled} maxLength={240} multiline style={{ ...input, paddingVertical: 10, minHeight: 66 }} />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {CHIPS.slice(1).map(([id, label]) => <Chip key={id} label={label} on={chip === id} onPress={() => setChip(id)} />)}
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ color: theme.textPrimary, fontSize: 14 }}>Публичная</Text>
            <Text style={{ color: theme.textSecondary, fontSize: 11.5 }}>После модерации её увидят все</Text>
          </View>
          <Switch value={isPublic} onValueChange={setPublic} accessibilityLabel="Публичная прошивка" />
        </View>
        <Btn title={file ? `${file.name} · ${Math.max(1, Math.round(file.bytes.length / 1024))} КБ` : 'Выбрать .zip (исходники) или .bin'}
          variant="ghost"
          onPress={async () => { const [f] = await pickFiles(['.zip', '.bin'], false); if (f) setFile(f); }} />
        {error ? <Text style={{ color: theme.danger, fontSize: 12.5 }}>{error}</Text> : null}
        <Btn title="Опубликовать" onPress={() => { setError(''); m.mutate(); }} disabled={m.isPending || !file || title.trim().length < 3} loading={m.isPending} />
      </View>
    </GlassCard>
  );
}
