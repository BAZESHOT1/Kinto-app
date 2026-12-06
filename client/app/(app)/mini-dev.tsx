import React from 'react';
import { Alert, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as api from '../../src/data/api';
import { MINI_SCOPES, type MiniApp } from '../../src/data/api';
import { useTheme } from '../../src/theme/useTheme';
import { DocButton } from '../../src/components/DocView';
import { MINI_API_DOC } from '../../src/docs/miniApi';

const STATUS: Record<string, string> = { pending: 'На проверке', approved: 'Опубликовано', rejected: 'Отклонено', suspended: 'Приостановлено' };

/** Кабинет разработчика: свои мини-приложения, секрет приложения, отправка на модерацию. */
export default function MiniDevScreen() {
  const theme = useTheme();
  const qc = useQueryClient();
  const mine = useQuery({ queryKey: ['mini', 'my'], queryFn: () => api.api.miniMy() });
  const [name, setName] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [url, setUrl] = React.useState('https://');
  const [scopes, setScopes] = React.useState<Record<string, boolean>>({ username: true });
  const [secret, setSecret] = React.useState<{ name: string; value: string } | null>(null);
  const [error, setError] = React.useState('');
  const [editing, setEditing] = React.useState<string | null>(null);

  const input = { backgroundColor: theme.surface, color: theme.textPrimary, borderColor: theme.line, borderWidth: 1, borderRadius: 14, paddingHorizontal: 14, height: 46, fontSize: 15 } as const;

  const create = async () => {
    setError('');
    try {
      const r = await api.api.miniCreate({ name: name.trim(), description: description.trim(), url: url.trim(), scopes: Object.keys(scopes).filter((k) => scopes[k]) });
      setSecret({ name: r.name, value: r.secret });
      setName('');
      setDescription('');
      setUrl('https://');
      void qc.invalidateQueries({ queryKey: ['mini'] });
    } catch (e) {
      setError(String((e as Error)?.message ?? 'Не удалось создать'));
    }
  };
  const rotate = async (a: MiniApp) => {
    const r = await api.api.miniRotateSecret(a.id);
    setSecret({ name: a.name, value: r.secret });
  };
  const remove = async (a: MiniApp) => {
    const ok = Platform.OS === 'web' ? window.confirm(`Удалить «${a.name}»?`) : await new Promise<boolean>((res) => Alert.alert('Удалить приложение?', a.name, [{ text: 'Отмена', onPress: () => res(false) }, { text: 'Удалить', style: 'destructive', onPress: () => res(true) }]));
    if (!ok) return;
    await api.api.miniDelete(a.id);
    void qc.invalidateQueries({ queryKey: ['mini'] });
  };

  return (
    <ScrollView contentContainerStyle={{ paddingBottom: 120, gap: 12 }}>
      <Pressable onPress={() => router.back()} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }} accessibilityRole="button">
        <Ionicons name="chevron-back" size={22} color={theme.textPrimary} />
        <Text style={{ color: theme.textPrimary, fontSize: 22, fontWeight: '800' }}>Мои приложения</Text>
      </Pressable>

      <DocButton title="Документация Mini: разработчикам и пользователям" source={MINI_API_DOC} />

      {secret ? (
        <View style={{ padding: 14, borderRadius: 16, borderWidth: 1, borderColor: theme.accent, backgroundColor: theme.surface, gap: 6 }}>
          <Text style={{ color: theme.textPrimary, fontWeight: '800' }}>Секрет «{secret.name}» — сохраните сейчас</Text>
          <Text selectable style={{ color: theme.accent, fontFamily: Platform.OS === 'web' ? 'monospace' : undefined }}>{secret.value}</Text>
          <Text style={{ color: theme.textSecondary, fontSize: 12 }}>
            Он показывается один раз и нужен только вашему серверу для проверки билетов (POST /v1/mini/v1/verify). Не кладите его в код страницы.
          </Text>
          <Pressable onPress={() => setSecret(null)}><Text style={{ color: theme.textSecondary, fontWeight: '700' }}>Скрыть</Text></Pressable>
        </View>
      ) : null}

      <View style={{ padding: 14, borderRadius: 18, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surface, gap: 10 }}>
        <Text style={{ color: theme.textPrimary, fontWeight: '800', fontSize: 16 }}>Новое приложение</Text>
        <TextInput value={name} onChangeText={setName} placeholder="Название" placeholderTextColor={theme.textSecondary} style={input} />
        <TextInput value={description} onChangeText={setDescription} placeholder="Описание" placeholderTextColor={theme.textSecondary} style={input} />
        <TextInput value={url} onChangeText={setUrl} autoCapitalize="none" autoCorrect={false} placeholder="https://адрес-приложения" placeholderTextColor={theme.textSecondary} style={input} />
        <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>Какие данные и функции API включить</Text>
        <ScopePicker value={scopes} onChange={setScopes} />
        {error ? <Text style={{ color: theme.danger }}>{error}</Text> : null}
        <Pressable onPress={() => void create()} accessibilityRole="button" style={{ height: 46, borderRadius: 14, backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ color: theme.onAccent, fontWeight: '800' }}>Отправить на проверку</Text>
        </Pressable>
      </View>

      {(mine.data?.apps ?? []).map((a) => (
        <View key={a.id} style={{ padding: 14, borderRadius: 18, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surface, gap: 4 }}>
          <Text style={{ color: theme.textPrimary, fontWeight: '800', fontSize: 16 }}>{a.name}</Text>
          <Text style={{ color: a.status === 'approved' ? theme.success : theme.textSecondary, fontWeight: '700' }}>{STATUS[a.status ?? 'pending']}</Text>
          {a.reviewNote ? <Text style={{ color: theme.textSecondary }}>Комментарий модератора: {a.reviewNote}</Text> : null}
          <Text style={{ color: theme.textDisabled, fontSize: 12 }}>{a.url}</Text>
          <Text style={{ color: theme.textSecondary, fontSize: 12 }}>Права: {a.scopes.map((x) => MINI_SCOPES.find((m) => m.id === x)?.label ?? x).join(', ') || 'нет'}</Text>
          <Pressable onPress={() => setEditing(editing === a.id ? null : a.id)}><Text style={{ color: theme.accent, fontWeight: '700' }}>Изменить права API</Text></Pressable>
          {editing === a.id ? <EditScopes app={a} onSaved={() => { setEditing(null); void qc.invalidateQueries({ queryKey: ['mini'] }); }} /> : null}
          <View style={{ flexDirection: 'row', gap: 16, marginTop: 8 }}>
            <Pressable onPress={() => router.push({ pathname: '/mini-app', params: { id: a.id } } as never)}><Text style={{ color: theme.accent, fontWeight: '700' }}>Тест</Text></Pressable>
            <Pressable onPress={() => void rotate(a)}><Text style={{ color: theme.textPrimary, fontWeight: '700' }}>Новый секрет</Text></Pressable>
            <Pressable onPress={() => void remove(a)}><Text style={{ color: theme.danger, fontWeight: '700' }}>Удалить</Text></Pressable>
          </View>
        </View>
      ))}
    </ScrollView>
  );
}

function ScopePicker({ value, onChange }: { value: Record<string, boolean>; onChange: (v: Record<string, boolean>) => void }) {
  const theme = useTheme();
  return (
    <View style={{ gap: 8 }}>
      {MINI_SCOPES.map((m) => (
        <Pressable key={m.id} onPress={() => onChange({ ...value, [m.id]: !value[m.id] })} style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }} accessibilityRole="checkbox" accessibilityState={{ checked: Boolean(value[m.id]) }}>
          <Ionicons name={value[m.id] ? 'checkbox' : 'square-outline'} size={22} color={value[m.id] ? theme.accent : theme.textSecondary} />
          <View style={{ flex: 1 }}>
            <Text style={{ color: theme.textPrimary }}>{m.label}{m.locked ? ' · обязательное для пользователя' : ''}</Text>
            {m.hint ? <Text style={{ color: theme.textSecondary, fontSize: 12 }}>{m.hint}</Text> : null}
          </View>
        </Pressable>
      ))}
      <Text style={{ color: theme.textDisabled, fontSize: 12 }}>
        Пользователь может отказать в любом праве, кроме username и почты. Вызовы без разрешения Kinto отклонит; приложение само решает, работать ли без права. Новые права при следующем запуске будут показаны пользователю отдельно.
      </Text>
    </View>
  );
}

function EditScopes({ app, onSaved }: { app: MiniApp; onSaved: () => void }) {
  const theme = useTheme();
  const [v, setV] = React.useState<Record<string, boolean>>(Object.fromEntries(app.scopes.map((s) => [s, true])));
  return (
    <View style={{ gap: 8, marginTop: 6 }}>
      <ScopePicker value={v} onChange={setV} />
      <Pressable onPress={() => void api.api.miniUpdate(app.id, { scopes: Object.keys(v).filter((k) => v[k]) }).then(onSaved)} style={{ height: 42, borderRadius: 12, backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center' }}>
        <Text style={{ color: theme.onAccent, fontWeight: '800' }}>Сохранить</Text>
      </Pressable>
    </View>
  );
}
