/** Админка Mini: очередь модерации и переключатель автоодобрения. */
import React from 'react';
import { Pressable, Switch, Text, TextInput, View } from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as api from '../../data/api';
import { useTheme } from '../../theme/useTheme';
import { ConfirmDialog } from '../chat/ConfirmDialog';

export function MiniPanel() {
  const [section, setSection] = React.useState<'moderation' | 'collections'>('moderation');
  const theme = useTheme();
  return (
    <View style={{ gap: 12 }}>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {([['moderation', 'Модерация'], ['collections', 'Подборки']] as const).map(([k, l]) => (
          <Pressable key={k} onPress={() => setSection(k)} style={{ paddingHorizontal: 14, height: 36, borderRadius: 18, justifyContent: 'center', backgroundColor: section === k ? theme.accent : theme.surface }}>
            <Text style={{ color: section === k ? theme.onAccent : theme.textPrimary, fontWeight: '800' }}>{l}</Text>
          </Pressable>
        ))}
      </View>
      {section === 'moderation' ? <ModerationSection /> : <CollectionsSection />}
    </View>
  );
}

function ModerationSection() {
  const theme = useTheme();
  const qc = useQueryClient();
  const [status, setStatus] = React.useState('pending');
  const settings = useQuery({ queryKey: ['admin', 'mini', 'settings'], queryFn: () => api.api.adminMiniSettings() });
  const apps = useQuery({ queryKey: ['admin', 'mini', 'apps', status], queryFn: () => api.api.adminMiniApps(status), refetchInterval: 20_000 });
  const review = async (id: string, st: string) => {
    await api.api.adminMiniReview(id, st);
    void qc.invalidateQueries({ queryKey: ['admin', 'mini'] });
  };
  return (
    <View style={{ gap: 12 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 14, borderRadius: 16, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surface }}>
        <View style={{ flex: 1, paddingRight: 10 }}>
          <Text style={{ color: theme.textPrimary, fontWeight: '800' }}>Автоодобрение</Text>
          <Text style={{ color: theme.textSecondary, fontSize: 12 }}>Новые приложения публикуются без проверки</Text>
        </View>
        <Switch
          value={settings.data?.autoApprove === true}
          onValueChange={(v) => void api.api.adminMiniSetAutoApprove(v).then(() => qc.invalidateQueries({ queryKey: ['admin', 'mini', 'settings'] }))}
        />
      </View>
      <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
        {[['pending', 'Очередь'], ['approved', 'Опубликованы'], ['rejected', 'Отклонены'], ['suspended', 'Приостановлены']].map(([k, l]) => (
          <Pressable key={k} onPress={() => setStatus(k!)} style={{ paddingHorizontal: 12, height: 34, borderRadius: 17, justifyContent: 'center', backgroundColor: status === k ? theme.accent : theme.surface }}>
            <Text style={{ color: status === k ? theme.onAccent : theme.textPrimary, fontWeight: '700' }}>{l}</Text>
          </Pressable>
        ))}
      </View>
      {(apps.data?.apps ?? []).map((a) => (
        <View key={a.id} style={{ padding: 14, borderRadius: 16, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surface, gap: 4 }}>
          <Text style={{ color: theme.textPrimary, fontWeight: '800', fontSize: 16 }}>{a.name}</Text>
          <Text style={{ color: theme.textSecondary }}>{a.description || 'Без описания'}</Text>
          <Text style={{ color: theme.textDisabled, fontSize: 12 }}>{a.url}</Text>
          <Text style={{ color: theme.textDisabled, fontSize: 12 }}>Права: {a.scopes.join(', ') || 'нет'}</Text>
          <View style={{ flexDirection: 'row', gap: 16, marginTop: 8 }}>
            {a.status !== 'approved' ? <Pressable onPress={() => void review(a.id, 'approved')}><Text style={{ color: theme.success, fontWeight: '700' }}>Одобрить</Text></Pressable> : null}
            {a.status !== 'rejected' ? <Pressable onPress={() => void review(a.id, 'rejected')}><Text style={{ color: theme.danger, fontWeight: '700' }}>Отклонить</Text></Pressable> : null}
            {a.status === 'approved' ? <Pressable onPress={() => void review(a.id, 'suspended')}><Text style={{ color: theme.warning, fontWeight: '700' }}>Приостановить</Text></Pressable> : null}
          </View>
        </View>
      ))}
      {apps.data && !apps.data.apps.length ? <Text style={{ color: theme.textSecondary }}>Пусто</Text> : null}
    </View>
  );
}

/** Подборки редакции: создание, публикация, состав и порядок приложений. */
function CollectionsSection() {
  const theme = useTheme();
  const qc = useQueryClient();
  const cols = useQuery({ queryKey: ['admin', 'mini', 'collections'], queryFn: () => api.api.adminMiniCollections() });
  const approved = useQuery({ queryKey: ['admin', 'mini', 'apps', 'approved'], queryFn: () => api.api.adminMiniApps('approved') });
  const [title, setTitle] = React.useState('');
  const [subtitle, setSubtitle] = React.useState('');
  const [open, setOpen] = React.useState<string | null>(null);
  const [removing, setRemoving] = React.useState<{ id: string; title: string } | null>(null);
  const [err, setErr] = React.useState('');
  const refresh = () => qc.invalidateQueries({ queryKey: ['admin', 'mini', 'collections'] });
  const input = { backgroundColor: theme.surface, color: theme.textPrimary, borderColor: theme.line, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, height: 42 } as const;

  const create = async () => {
    setErr('');
    try {
      await api.api.adminMiniCollectionCreate({ title: title.trim(), subtitle: subtitle.trim() });
      setTitle(''); setSubtitle('');
      void refresh();
    } catch (e) { setErr(String((e as Error)?.message ?? 'Не удалось создать')); }
  };
  const move = async (c: api.MiniCollectionAdmin, appId: string, dir: -1 | 1) => {
    const ids = c.apps.map((a) => a.id);
    const i = ids.indexOf(appId);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    await api.api.adminMiniCollectionUpdate(c.id, { appIds: ids });
    void refresh();
  };

  return (
    <View style={{ gap: 12 }}>
      <View style={{ padding: 14, borderRadius: 16, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surface, gap: 8 }}>
        <Text style={{ color: theme.textPrimary, fontWeight: '800' }}>Новая подборка</Text>
        <TextInput value={title} onChangeText={setTitle} placeholder="Заголовок (например, «Выбор редакции»)" placeholderTextColor={theme.textSecondary} style={input} maxLength={60} />
        <TextInput value={subtitle} onChangeText={setSubtitle} placeholder="Подзаголовок (необязательно)" placeholderTextColor={theme.textSecondary} style={input} maxLength={120} />
        {err ? <Text style={{ color: theme.danger }}>{err}</Text> : null}
        <Pressable onPress={() => void create()} style={{ height: 42, borderRadius: 12, backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ color: theme.onAccent, fontWeight: '800' }}>Создать</Text>
        </Pressable>
      </View>

      {(cols.data?.collections ?? []).map((c) => {
        const inSet = new Set(c.apps.map((a) => a.id));
        return (
          <View key={c.id} style={{ padding: 14, borderRadius: 16, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surface, gap: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: theme.textPrimary, fontWeight: '800', fontSize: 16 }}>{c.title}</Text>
                {c.subtitle ? <Text style={{ color: theme.textSecondary, fontSize: 12 }}>{c.subtitle}</Text> : null}
              </View>
              <Text style={{ color: theme.textSecondary, fontSize: 12 }}>{c.published ? 'Опубликована' : 'Черновик'}</Text>
              <Switch value={c.published} onValueChange={(v) => void api.api.adminMiniCollectionUpdate(c.id, { published: v }).then(refresh)} />
            </View>
            {c.apps.map((a, i) => (
              <View key={a.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Text style={{ color: theme.textDisabled, width: 20 }}>{i + 1}</Text>
                <Text style={{ color: theme.textPrimary, flex: 1 }} numberOfLines={1}>{a.name}</Text>
                <Pressable onPress={() => void move(c, a.id, -1)} hitSlop={6}><Text style={{ color: theme.textSecondary, fontSize: 16 }}>↑</Text></Pressable>
                <Pressable onPress={() => void move(c, a.id, 1)} hitSlop={6}><Text style={{ color: theme.textSecondary, fontSize: 16 }}>↓</Text></Pressable>
                <Pressable onPress={() => void api.api.adminMiniCollectionUpdate(c.id, { appIds: c.apps.filter((x) => x.id !== a.id).map((x) => x.id) }).then(refresh)} hitSlop={6}><Text style={{ color: theme.danger, fontWeight: '700' }}>Убрать</Text></Pressable>
              </View>
            ))}
            <View style={{ flexDirection: 'row', gap: 16, marginTop: 4 }}>
              <Pressable onPress={() => setOpen(open === c.id ? null : c.id)}><Text style={{ color: theme.accent, fontWeight: '700' }}>{open === c.id ? 'Скрыть список' : 'Добавить приложения'}</Text></Pressable>
              <Pressable onPress={() => setRemoving({ id: c.id, title: c.title })}><Text style={{ color: theme.danger, fontWeight: '700' }}>Удалить подборку</Text></Pressable>
            </View>
            {open === c.id ? (
              <View style={{ gap: 6 }}>
                {(approved.data?.apps ?? []).filter((a) => !inSet.has(a.id)).map((a) => (
                  <Pressable key={a.id} onPress={() => void api.api.adminMiniCollectionUpdate(c.id, { appIds: [...c.apps.map((x) => x.id), a.id] }).then(refresh)} style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                    <Text style={{ color: theme.accent, fontWeight: '800' }}>＋</Text>
                    <Text style={{ color: theme.textPrimary }}>{a.name}</Text>
                  </Pressable>
                ))}
                {approved.data && !(approved.data.apps ?? []).filter((a) => !inSet.has(a.id)).length ? <Text style={{ color: theme.textSecondary }}>Нет опубликованных приложений для добавления</Text> : null}
              </View>
            ) : null}
          </View>
        );
      })}
      {cols.data && !cols.data.collections.length ? <Text style={{ color: theme.textSecondary }}>Подборок пока нет</Text> : null}

      <ConfirmDialog
        visible={removing !== null}
        title="Удалить подборку?"
        message={`Подборка «${removing?.title ?? ''}» исчезнет с витрины. Сами приложения останутся в магазине.`}
        onCancel={() => setRemoving(null)}
        onConfirm={() => { const r = removing; setRemoving(null); if (r) void api.api.adminMiniCollectionDelete(r.id).then(refresh); }}
      />
    </View>
  );
}
