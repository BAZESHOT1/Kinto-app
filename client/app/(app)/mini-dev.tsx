import React from 'react';
import { Image as RNImage, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as api from '../../src/data/api';
import { MINI_CATEGORY_LIST, MINI_SCOPES, miniImageUrl, type MiniApp } from '../../src/data/api';
import { prepareMiniImage } from '../../src/data/miniImage';
import { pickFiles } from '../../src/components/stickers/pickFiles';
import { useTheme } from '../../src/theme/useTheme';
import { DocButton } from '../../src/components/DocView';
import { ConfirmDialog } from '../../src/components/chat/ConfirmDialog';
import { AppIcon } from '../../src/components/mini/AppIcon';
import { MINI_API_DOC } from '../../src/docs/miniApi';

const STATUS: Record<string, string> = { pending: 'На проверке', approved: 'Опубликовано', rejected: 'Отклонено', suspended: 'Приостановлено' };

interface FormState {
  name: string; description: string; category: string; url: string; scopes: Record<string, boolean>;
  /** undefined — не менять; null — удалить; строка — новое изображение (base64). */
  icon?: string | null; cover?: string | null;
}
const emptyForm = (): FormState => ({ name: '', description: '', category: 'other', url: 'https://', scopes: { username: true } });

/** Кабинет разработчика: свои мини-приложения, секрет приложения, отправка на модерацию. */
export default function MiniDevScreen() {
  const theme = useTheme();
  const qc = useQueryClient();
  const mine = useQuery({ queryKey: ['mini', 'my'], queryFn: () => api.api.miniMy() });
  const [form, setForm] = React.useState<FormState>(emptyForm());
  const [secret, setSecret] = React.useState<{ name: string; value: string } | null>(null);
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [editing, setEditing] = React.useState<string | null>(null);
  const [removing, setRemoving] = React.useState<MiniApp | null>(null);

  const create = async () => {
    setError('');
    setBusy(true);
    try {
      const r = await api.api.miniCreate({
        name: form.name.trim(), description: form.description.trim(), category: form.category, url: form.url.trim(),
        scopes: Object.keys(form.scopes).filter((k) => form.scopes[k]),
        ...(form.icon ? { icon: form.icon } : {}), ...(form.cover ? { cover: form.cover } : {}),
      });
      setSecret({ name: r.name, value: r.secret });
      setForm(emptyForm());
      void qc.invalidateQueries({ queryKey: ['mini'] });
    } catch (e) {
      setError(String((e as Error)?.message ?? 'Не удалось создать'));
    } finally {
      setBusy(false);
    }
  };
  const rotate = async (a: MiniApp) => {
    const r = await api.api.miniRotateSecret(a.id);
    setSecret({ name: a.name, value: r.secret });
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
        <AppForm value={form} onChange={setForm} />
        {error ? <Text style={{ color: theme.danger }}>{error}</Text> : null}
        <Pressable onPress={() => void create()} disabled={busy} accessibilityRole="button" style={{ height: 46, borderRadius: 14, backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center', opacity: busy ? 0.6 : 1 }}>
          <Text style={{ color: theme.onAccent, fontWeight: '800' }}>{busy ? 'Отправка…' : 'Отправить на проверку'}</Text>
        </Pressable>
      </View>

      {(mine.data?.apps ?? []).map((a) => (
        <View key={a.id} style={{ padding: 14, borderRadius: 18, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surface, gap: 4 }}>
          <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
            <AppIcon app={a} size={52} />
            <View style={{ flex: 1 }}>
              <Text style={{ color: theme.textPrimary, fontWeight: '800', fontSize: 16 }}>{a.name}</Text>
              <Text style={{ color: a.status === 'approved' ? theme.success : theme.textSecondary, fontWeight: '700' }}>{STATUS[a.status ?? 'pending']}</Text>
            </View>
          </View>
          {a.reviewNote ? <Text style={{ color: theme.textSecondary }}>Комментарий модератора: {a.reviewNote}</Text> : null}
          <Text style={{ color: theme.textDisabled, fontSize: 12 }}>{a.url}</Text>
          <Text style={{ color: theme.textSecondary, fontSize: 12 }}>Категория: {MINI_CATEGORY_LIST.find((c) => c.id === a.category)?.label ?? 'Другое'} · Права: {a.scopes.map((x) => MINI_SCOPES.find((m) => m.id === x)?.label ?? x).join(', ') || 'нет'}</Text>
          <Pressable onPress={() => setEditing(editing === a.id ? null : a.id)}><Text style={{ color: theme.accent, fontWeight: '700' }}>{editing === a.id ? 'Свернуть' : 'Изменить приложение'}</Text></Pressable>
          {editing === a.id ? <EditApp app={a} onSaved={() => { setEditing(null); void qc.invalidateQueries({ queryKey: ['mini'] }); }} /> : null}
          <View style={{ flexDirection: 'row', gap: 16, marginTop: 8 }}>
            <Pressable onPress={() => router.push({ pathname: '/mini-app', params: { id: a.id } } as never)}><Text style={{ color: theme.accent, fontWeight: '700' }}>Тест</Text></Pressable>
            <Pressable onPress={() => void rotate(a)}><Text style={{ color: theme.textPrimary, fontWeight: '700' }}>Новый секрет</Text></Pressable>
            <Pressable onPress={() => setRemoving(a)}><Text style={{ color: theme.danger, fontWeight: '700' }}>Удалить</Text></Pressable>
          </View>
        </View>
      ))}

      <ConfirmDialog
        visible={removing !== null}
        title="Удалить приложение?"
        message={`«${removing?.name ?? ''}» исчезнет из магазина, а пользователи потеряют выданные ему разрешения. Действие необратимо.`}
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          const a = removing;
          setRemoving(null);
          if (a) void api.api.miniDelete(a.id).then(() => qc.invalidateQueries({ queryKey: ['mini'] }));
        }}
      />
    </ScrollView>
  );
}

/** Выбор картинки: центрированная обрезка под нужные пропорции происходит автоматически. */
function ImagePick({ kind, value, existing, onChange }: { kind: 'icon' | 'cover'; value: string | null | undefined; existing?: string | null; onChange: (v: string | null) => void }) {
  const theme = useTheme();
  const [err, setErr] = React.useState('');
  const uri = value ? `data:image/${kind === 'icon' ? 'png' : 'jpeg'};base64,${value}` : value === null ? null : miniImageUrl(existing);
  const pick = async () => {
    setErr('');
    try {
      const [f] = await pickFiles(['image/png', 'image/jpeg', 'image/webp'], false);
      if (!f) return;
      onChange(await prepareMiniImage(f.bytes, f.mime, kind));
    } catch (e) {
      setErr(String((e as Error)?.message ?? 'Не удалось обработать изображение'));
    }
  };
  const isIcon = kind === 'icon';
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>{isIcon ? 'Иконка приложения' : 'Обложка (горизонтальная, 1920×400 px)'}</Text>
      <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
        <Pressable onPress={() => void pick()} accessibilityRole="button" accessibilityLabel={isIcon ? 'Выбрать иконку' : 'Выбрать обложку'}
          style={{ width: isIcon ? 76 : 240, height: isIcon ? 76 : 50, borderRadius: isIcon ? 18 : 12, borderWidth: 1, borderStyle: 'dashed', borderColor: theme.line, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: theme.background }}>
          {uri ? <RNImage source={{ uri }} style={{ width: '100%', height: '100%' }} resizeMode="cover" /> : <Ionicons name="image-outline" size={24} color={theme.textDisabled} />}
        </Pressable>
        <View style={{ gap: 6 }}>
          <Pressable onPress={() => void pick()}><Text style={{ color: theme.accent, fontWeight: '700' }}>{uri ? 'Заменить' : 'Загрузить'}</Text></Pressable>
          {uri ? <Pressable onPress={() => onChange(null)}><Text style={{ color: theme.danger, fontWeight: '700' }}>Убрать</Text></Pressable> : null}
        </View>
      </View>
      {!isIcon ? <Text style={{ color: theme.textDisabled, fontSize: 12 }}>Обложка нужна для показа в карусели магазина. Изображение будет обрезано по центру под 1920×400.</Text> : null}
      {err ? <Text style={{ color: theme.danger, fontSize: 12 }}>{err}</Text> : null}
    </View>
  );
}

/** Общая форма создания и редактирования приложения. */
function AppForm({ value, onChange, existing }: { value: FormState; onChange: (v: FormState) => void; existing?: MiniApp }) {
  const theme = useTheme();
  const input = { backgroundColor: theme.background, color: theme.textPrimary, borderColor: theme.line, borderWidth: 1, borderRadius: 14, paddingHorizontal: 14, height: 46, fontSize: 15 } as const;
  const set = (patch: Partial<FormState>) => onChange({ ...value, ...patch });
  return (
    <View style={{ gap: 10 }}>
      <TextInput value={value.name} onChangeText={(name) => set({ name })} placeholder="Название" placeholderTextColor={theme.textSecondary} style={input} maxLength={40} />
      <TextInput value={value.description} onChangeText={(description) => set({ description })} placeholder="Описание" placeholderTextColor={theme.textSecondary} style={input} maxLength={500} />
      <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>Категория</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {MINI_CATEGORY_LIST.map((c) => {
          const on = value.category === c.id;
          return (
            <Pressable key={c.id} onPress={() => set({ category: c.id })} accessibilityRole="button" accessibilityState={{ selected: on }}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, height: 34, borderRadius: 17, backgroundColor: on ? theme.accent : theme.background, borderWidth: 1, borderColor: on ? theme.accent : theme.line }}>
              <Ionicons name={c.icon as never} size={15} color={on ? theme.onAccent : theme.textSecondary} />
              <Text style={{ color: on ? theme.onAccent : theme.textPrimary, fontWeight: '600' }}>{c.label}</Text>
            </Pressable>
          );
        })}
      </View>
      <ImagePick kind="icon" value={value.icon} existing={existing?.iconUrl} onChange={(icon) => set({ icon })} />
      <ImagePick kind="cover" value={value.cover} existing={existing?.coverUrl} onChange={(cover) => set({ cover })} />
      <TextInput value={value.url} onChangeText={(url) => set({ url })} autoCapitalize="none" autoCorrect={false} placeholder="https://адрес-приложения" placeholderTextColor={theme.textSecondary} style={input} />
      <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>Какие данные и функции API включить</Text>
      <ScopePicker value={value.scopes} onChange={(scopes) => set({ scopes })} />
    </View>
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

function EditApp({ app, onSaved }: { app: MiniApp; onSaved: () => void }) {
  const theme = useTheme();
  const [v, setV] = React.useState<FormState>({ name: app.name, description: app.description, category: app.category, url: app.url, scopes: Object.fromEntries(app.scopes.map((s) => [s, true])) });
  const [err, setErr] = React.useState('');
  const save = async () => {
    setErr('');
    try {
      await api.api.miniUpdate(app.id, {
        name: v.name.trim(), description: v.description.trim(), category: v.category, url: v.url.trim(),
        scopes: Object.keys(v.scopes).filter((k) => v.scopes[k]),
        ...(v.icon !== undefined ? { icon: v.icon } : {}), ...(v.cover !== undefined ? { cover: v.cover } : {}),
      });
      onSaved();
    } catch (e) {
      setErr(String((e as Error)?.message ?? 'Не удалось сохранить'));
    }
  };
  return (
    <View style={{ gap: 10, marginTop: 6 }}>
      <AppForm value={v} onChange={setV} existing={app} />
      <Text style={{ color: theme.textDisabled, fontSize: 12 }}>Смена адреса или прав отправит приложение на повторную проверку (если автоодобрение выключено).</Text>
      {err ? <Text style={{ color: theme.danger }}>{err}</Text> : null}
      <Pressable onPress={() => void save()} style={{ height: 42, borderRadius: 12, backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center' }}>
        <Text style={{ color: theme.onAccent, fontWeight: '800' }}>Сохранить</Text>
      </Pressable>
    </View>
  );
}
