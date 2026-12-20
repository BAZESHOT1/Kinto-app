import React from 'react';
import { Image as RNImage, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as api from '../../src/data/api';
import { MINI_CATEGORY_LIST, MINI_SCOPES, miniImageUrl, type BotCommand, type BotInfo, type BotScenario, type BotScenarioInput, type Chat, type MiniAnalyticsSummary, type MiniApp } from '../../src/data/api';
import { copyText } from '../../src/utils/clipboard';
import { prepareMiniImage } from '../../src/data/miniImage';
import { pickImage, uploadImage } from '../../src/data/imageUpload';
import { Avatar } from '../../src/components/Avatar';
import { pickFiles } from '../../src/components/stickers/pickFiles';
import { useTheme } from '../../src/theme/useTheme';
import { ConfirmDialog } from '../../src/components/chat/ConfirmDialog';
import { AppIcon } from '../../src/components/mini/AppIcon';
import { KbButton } from '../../src/components/kb/KbButton';
import { PageLoader } from '../../src/components/lottie/PageLoader';
import { LottieRefreshControl, RefreshLottieOverlay } from '../../src/components/lottie/LottieRefreshControl';
import { MiniAppButton, resolveMenuButtonColors } from '../../src/components/chat/MiniAppButton';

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
  // Сводка аналитики (7 дней) для списка; старый Hub без эндпоинта просто не покажет цифры.
  const summary = useQuery({ queryKey: ['mini', 'analytics', 'summary'], queryFn: () => api.api.miniAnalyticsSummary(), retry: false });
  const [refreshing, setRefreshing] = React.useState(false);
  const onRefresh = React.useCallback(() => {
    setRefreshing(true);
    void qc.invalidateQueries({ queryKey: ['mini'] }).finally(() => setRefreshing(false));
  }, [qc]);
  const [form, setForm] = React.useState<FormState>(emptyForm());
  const [secret, setSecret] = React.useState<{ name: string; value: string; bot?: boolean } | null>(null);
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [editing, setEditing] = React.useState<string | null>(null);
  const [removing, setRemoving] = React.useState<MiniApp | null>(null);
  const [rotatingBot, setRotatingBot] = React.useState<BotInfo | null>(null);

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
    <View style={{ flex: 1 }}>
    <ScrollView
      contentContainerStyle={{ paddingBottom: 120, gap: 12 }}
      refreshControl={<LottieRefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
    >
      <Pressable onPress={() => router.back()} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }} accessibilityRole="button">
        <Ionicons name="chevron-back" size={22} color={theme.textPrimary} />
        <Text style={{ color: theme.textPrimary, fontSize: 22, fontWeight: '800' }}>Мои приложения</Text>
      </Pressable>

      {/* Единая База знаний: Mini Apps, Bots, kMesh и клиентский API в одном месте. */}
      <KbButton title="Документация Mini и Bots" section="mini-api" />

      {secret ? (
        <View style={{ padding: 14, borderRadius: 16, borderWidth: 1, borderColor: theme.accent, backgroundColor: theme.surface, gap: 6 }}>
          <Text style={{ color: theme.textPrimary, fontWeight: '800' }}>Секрет «{secret.name}» — сохраните сейчас</Text>
          <Text selectable style={{ color: theme.accent, fontFamily: Platform.OS === 'web' ? 'monospace' : undefined }}>{secret.value}</Text>
          <Text style={{ color: theme.textSecondary, fontSize: 12 }}>
            {secret.bot
              ? 'Токен бота показывается один раз: старый токен сразу перестаёт работать. Храните его только на своём сервере.'
              : 'Он показывается один раз и нужен только вашему серверу для проверки билетов (POST /v1/mini/v1/verify). Не кладите его в код страницы.'}
          </Text>
          <View style={{ flexDirection: 'row', gap: 16 }}>
            <Pressable onPress={() => void copyText(secret.value)} accessibilityRole="button"><Text style={{ color: theme.accent, fontWeight: '700' }}>Копировать</Text></Pressable>
            <Pressable onPress={() => setSecret(null)}><Text style={{ color: theme.textSecondary, fontWeight: '700' }}>Скрыть</Text></Pressable>
          </View>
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
          <AppAnalytics app={a} summary={summary.data?.apps.find((s) => s.id === a.id)} />
        </View>
      ))}

      <BotsSection
        apps={mine.data?.apps ?? []}
        onRotateRequest={(b) => setRotatingBot(b)}
      />

      <ConfirmDialog
        visible={rotatingBot !== null}
        title="Выпустить новый токен бота?"
        message={`Токен бота @${rotatingBot?.username ?? ''} будет заменён: старый сразу перестанет работать, и ваш сервер нужно будет переключить на новый.`}
        confirmLabel="Новый токен"
        onCancel={() => setRotatingBot(null)}
        onConfirm={() => {
          const b = rotatingBot;
          setRotatingBot(null);
          if (!b) return;
          void api.api
            .botRotateToken(b.id)
            .then((token) => setSecret({ name: `токен бота @${b.username}`, value: token, bot: true }))
            .catch((e) => setError(String((e as Error)?.message ?? 'Не удалось обновить токен бота')));
        }}
      />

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
    <RefreshLottieOverlay visible={refreshing} top={6} />
    </View>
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

/* ---------------------------------------------------------- аналитика -- */

const fmtNum = (n: number): string => (Number.isFinite(n) ? Math.round(n).toLocaleString('ru-RU') : '0');

function StatBox({ label, value, tone }: { label: string; value: number; tone?: string }) {
  const theme = useTheme();
  return (
    <View style={{ flex: 1, paddingVertical: 10, paddingHorizontal: 10, borderRadius: 12, backgroundColor: theme.background, borderWidth: 1, borderColor: theme.line, gap: 2 }}>
      <Text style={{ color: tone ?? theme.textPrimary, fontWeight: '800', fontSize: 18 }} numberOfLines={1}>{fmtNum(value)}</Text>
      <Text style={{ color: theme.textSecondary, fontSize: 11.5 }} numberOfLines={1}>{label}</Text>
    </View>
  );
}

/** Простые столбики по дням: высота пропорциональна значению, нулевые дни - точка. */
function DayBars({ values, color, label }: { values: number[]; color: string; label: string }) {
  const theme = useTheme();
  const max = Math.max(1, ...values);
  const H = 42;
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ color: theme.textSecondary, fontSize: 11.5, fontWeight: '700' }}>{label}</Text>
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: values.length > 14 ? 1 : 2, height: H }}>
        {values.map((v, i) => (
          <View
            key={i}
            accessibilityLabel={`${i + 1}: ${v}`}
            style={{ flex: 1, height: v > 0 ? Math.max(3, Math.round((v / max) * H)) : 2, borderRadius: 2, backgroundColor: v > 0 ? color : theme.line, opacity: v > 0 ? 1 : 0.6 }}
          />
        ))}
      </View>
    </View>
  );
}

/**
 * Карточка аналитики приложения в кабинете: сводка 7 дней видна сразу,
 * детали (период, дневной ряд, коды ошибок, согласия) - по раскрытию.
 * Hub отдаёт только агрегаты: заголовки ошибок - коды, не тексты.
 */
function AppAnalytics({ app, summary }: { app: MiniApp; summary?: MiniAnalyticsSummary }) {
  const theme = useTheme();
  const [open, setOpen] = React.useState(false);
  const [days, setDays] = React.useState<7 | 30>(7);
  const q = useQuery({
    queryKey: ['mini', 'analytics', app.id, days],
    queryFn: () => api.api.miniAnalytics(app.id, days),
    enabled: open,
    retry: false,
  });
  const d = q.data;
  const chip = (n: 7 | 30, label: string) => (
    <Pressable
      key={n}
      onPress={() => setDays(n)}
      accessibilityRole="button"
      accessibilityState={{ selected: days === n }}
      style={{ paddingHorizontal: 12, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: days === n ? theme.accent : theme.background, borderWidth: 1, borderColor: days === n ? theme.accent : theme.line }}
    >
      <Text style={{ color: days === n ? theme.onAccent : theme.textPrimary, fontWeight: '700', fontSize: 12.5 }}>{label}</Text>
    </Pressable>
  );
  return (
    <View style={{ marginTop: 8, paddingTop: 8, borderTopWidth: 1, borderTopColor: theme.line, gap: 8 }}>
      <Pressable onPress={() => setOpen(!open)} accessibilityRole="button" accessibilityState={{ expanded: open }} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Ionicons name="stats-chart-outline" size={17} color={theme.accent} />
        <Text style={{ color: theme.textPrimary, fontWeight: '800', flex: 1 }}>Аналитика</Text>
        <Text style={{ color: theme.textSecondary, fontSize: 12, fontWeight: '600' }} numberOfLines={1}>
          {summary ? `7 дн: ${fmtNum(summary.launches7d)} зап. · ${fmtNum(summary.users7d)} чел. · ${fmtNum(summary.errors7d)} ош.` : open ? '' : 'Показать'}
        </Text>
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={16} color={theme.textSecondary} />
      </Pressable>
      {open ? (
        <View style={{ gap: 10 }}>
          <View style={{ flexDirection: 'row', gap: 6 }}>{chip(7, '7 дней')}{chip(30, '30 дней')}</View>
          {q.isLoading ? <PageLoader label="Загружаем аналитику…" size={56} /> : null}
          {q.isError ? (
            <Pressable onPress={() => void q.refetch()} accessibilityRole="button">
              <Text style={{ color: theme.danger, fontSize: 12.5 }}>Аналитика недоступна. Повторить</Text>
            </Pressable>
          ) : null}
          {d ? (
            <>
              <View style={{ flexDirection: 'row', gap: 6 }}>
                <StatBox label="запуски" value={d.totals.launches} />
                <StatBox label="люди" value={d.totals.users} />
                <StatBox label="ошибки" value={d.totals.errors} tone={d.totals.errors ? theme.danger : undefined} />
              </View>
              <Text style={{ color: theme.textDisabled, fontSize: 11.5 }}>
                В среднем за день: {d.totals.avgLaunchesPerDay} зап. · {d.totals.avgUsersPerDay} чел. Активные: {d.active.dau} сегодня · {d.active.wau} за неделю.
              </Text>
              <DayBars label="Запуски по дням" values={d.series.map((x) => x.launches)} color={theme.accent} />
              {d.series.some((x) => x.errors > 0) ? <DayBars label="Ошибки по дням" values={d.series.map((x) => x.errors)} color={theme.danger} /> : null}
              <View style={{ gap: 4 }}>
                <Text style={{ color: theme.textSecondary, fontSize: 11.5, fontWeight: '700' }}>Коды ошибок</Text>
                {d.topErrors.length ? d.topErrors.map((e) => (
                  <View key={e.code} style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                    <Text style={{ color: theme.textPrimary, fontSize: 12.5, flex: 1 }} numberOfLines={1}>{e.code}</Text>
                    <Text style={{ color: theme.danger, fontWeight: '800', fontSize: 12.5 }}>{fmtNum(e.count)}</Text>
                  </View>
                )) : <Text style={{ color: theme.textDisabled, fontSize: 12 }}>Ошибок за период нет.</Text>}
              </View>
              {d.consent.granted.length || d.consent.denied.length ? (
                <View style={{ gap: 2 }}>
                  <Text style={{ color: theme.textSecondary, fontSize: 11.5, fontWeight: '700' }}>Согласия пользователей</Text>
                  {d.consent.granted.length ? (
                    <Text style={{ color: theme.textPrimary, fontSize: 12 }} numberOfLines={2}>
                      Разрешили: {d.consent.granted.slice(0, 5).map((c) => `${c.scope} — ${c.users}`).join(', ')}
                    </Text>
                  ) : null}
                  {d.consent.denied.length ? (
                    <Text style={{ color: theme.textSecondary, fontSize: 12 }} numberOfLines={2}>
                      Запретили: {d.consent.denied.slice(0, 5).map((c) => `${c.scope} — ${c.users}`).join(', ')}
                    </Text>
                  ) : null}
                </View>
              ) : null}
            </>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/* --------------------------------------------------------------- Боты -- */

/** Раздел «Боты» кабинета: создание — в чате @KintoBots_app, здесь только управление. */
function BotsSection({ apps, onRotateRequest }: { apps: MiniApp[]; onRotateRequest: (b: BotInfo) => void }) {
  const theme = useTheme();
  const qc = useQueryClient();
  const bots = useQuery({ queryKey: ['bots', 'my'], queryFn: () => api.api.botsMy(), retry: false });
  // Чаты для выбора получателя сценария автопостинга (группы/каналы, где бот участник;
  // серверную проверку членства делает Hub при создании сценария).
  const chats = useQuery({ queryKey: ['chats', 'bot-cabinet'], queryFn: () => api.api.listChats(), retry: false });
  const [chatError, setChatError] = React.useState('');
  const refresh = React.useCallback(() => void qc.invalidateQueries({ queryKey: ['bots', 'my'] }), [qc]);

  const openBotsChat = async () => {
    setChatError('');
    try {
      const chat = await api.api.createChat({ type: 'direct', username: 'kintobots_app' });
      router.push(`/chat/${chat.id}` as never);
    } catch (e) {
      setChatError(String((e as Error)?.message ?? 'Не удалось открыть чат создания ботов'));
    }
  };

  return (
    <View style={{ gap: 12 }}>
      <Text style={{ color: theme.textPrimary, fontWeight: '800', fontSize: 18 }}>Боты</Text>

      {/* Документация Bots API живёт в общей Базе знаний вместе с Mini и kMesh. */}
      <KbButton title="Документация Bots API" section="bots-api" />

      <Pressable
        onPress={() => void openBotsChat()}
        accessibilityRole="button"
        style={{ padding: 14, borderRadius: 18, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surface, gap: 4 }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Ionicons name="hardware-chip-outline" size={18} color={theme.accent} />
          <Text style={{ color: theme.textPrimary, fontWeight: '800', fontSize: 15 }}>Создать бота</Text>
        </View>
        <Text style={{ color: theme.textSecondary, fontSize: 13 }}>
          Создание ботов — в чате @KintoBots_app: напишите ему /newbot, и он выдаст токен. Ниже — настройки уже созданных ботов.
        </Text>
        {chatError ? <Text style={{ color: theme.danger, fontSize: 12 }}>{chatError}</Text> : null}
      </Pressable>

      <Pressable
        onPress={() => router.push('/parser' as never)}
        accessibilityRole="button"
        style={{ padding: 14, borderRadius: 18, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surface, gap: 4 }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Ionicons name="sync-outline" size={18} color={theme.accent} />
          <Text style={{ color: theme.textPrimary, fontWeight: '800', fontSize: 15 }}>Парсер-бот Reddit/VK</Text>
        </View>
        <Text style={{ color: theme.textSecondary, fontSize: 13 }}>
          Автопубликация постов из сообществ Reddit и VK в ваши каналы: источники, шаблон подписи, медиа и подписка.
        </Text>
      </Pressable>

      {bots.isLoading ? <PageLoader label="Загружаем ваших ботов…" size={72} /> : null}
      {bots.isError ? (
        <View style={{ padding: 14, borderRadius: 18, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surface, gap: 4 }}>
          <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>Список ботов недоступен</Text>
          <Text style={{ color: theme.textSecondary, fontSize: 13 }}>
            Сервер ещё не отдаёт список ботов (GET /v1/bots/my) или нет соединения. Попробуйте обновить экран позже.
          </Text>
        </View>
      ) : null}
      {!bots.isLoading && !bots.isError && (bots.data?.length ?? 0) === 0 ? (
        <Text style={{ color: theme.textSecondary, fontSize: 13 }}>У вас пока нет ботов. Создайте первого в чате @KintoBots_app.</Text>
      ) : null}

      {(bots.data ?? []).map((b) => (
        <BotCard key={b.id} bot={b} apps={apps} chats={chats.data ?? []} onChanged={refresh} onRotateRequest={onRotateRequest} />
      ))}
    </View>
  );
}

function BotCard({
  bot,
  apps,
  chats,
  onChanged,
  onRotateRequest,
}: {
  bot: BotInfo;
  apps: MiniApp[];
  chats: Chat[];
  onChanged: () => void;
  onRotateRequest: (b: BotInfo) => void;
}) {
  const theme = useTheme();
  const input = { backgroundColor: theme.background, color: theme.textPrimary, borderColor: theme.line, borderWidth: 1, borderRadius: 14, paddingHorizontal: 14, height: 46, fontSize: 15 } as const;
  const [description, setDescription] = React.useState(bot.description ?? bot.bio ?? '');
  const [welcomeText, setWelcomeText] = React.useState(bot.welcomeText ?? '');
  const [avatarPreview, setAvatarPreview] = React.useState<string | null>(null);
  const [avatarBusy, setAvatarBusy] = React.useState(false);
  const [webhookUrl, setWebhookUrl] = React.useState(bot.webhookUrl ?? '');
  const [webhookSecret, setWebhookSecret] = React.useState(bot.webhookSecret ?? '');
  const [commands, setCommands] = React.useState<BotCommand[]>(bot.commands ?? []);
  // Меню-кнопка мини-приложения (mig 125): текст ≤32 и цвет-пресет/hex.
  const [menuText, setMenuText] = React.useState(bot.menuButton?.text ?? '');
  const [menuColor, setMenuColor] = React.useState(bot.menuButton?.color ?? 'accent');
  const [menuHex, setMenuHex] = React.useState(/^#/.test(bot.menuButton?.color ?? '') ? bot.menuButton!.color : '');
  const [newCmd, setNewCmd] = React.useState('');
  const [newCmdDesc, setNewCmdDesc] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [done, setDone] = React.useState('');

  const patch = async (parts: Parameters<typeof api.api.botUpdate>[1], okText: string) => {
    setBusy(true);
    setError('');
    setDone('');
    try {
      await api.api.botUpdate(bot.id, parts);
      setDone(okText);
      onChanged();
    } catch (e) {
      setError(String((e as Error)?.message ?? 'Не удалось сохранить'));
    } finally {
      setBusy(false);
    }
  };

  /**
   * Аватар бота: тот же путь, что у аватара профиля, — изображение сжимается
   * и шифруется на устройстве, загружается объектом сессией владельца
   * (uploadImage), затем Hub ставит его в users.avatar_* бота
   * (POST /bots/:id/avatar). Загрузка в father-app недоступна (нет binary
   * пути) — аватар меняется только здесь, в кабинете.
   */
  const uploadBotAvatar = async () => {
    if (avatarBusy) return;
    setError('');
    setDone('');
    try {
      const picked = await pickImage();
      if (!picked) return;
      if (!picked.mime.startsWith('image/')) {
        setError('Нужен файл изображения (JPEG, PNG, WebP).');
        return;
      }
      setAvatarBusy(true);
      const uploaded = await uploadImage(picked, { maxDim: 512 });
      setAvatarPreview(uploaded.preview);
      await api.api.botSetAvatar(bot.id, { objectId: uploaded.objectId, key: uploaded.key, mime: uploaded.mime });
      setDone('Аватар бота обновлён');
      onChanged();
    } catch (e) {
      setAvatarPreview(null);
      setError(String((e as Error)?.message ?? 'Не удалось загрузить аватар бота'));
    } finally {
      setAvatarBusy(false);
    }
  };

  const removeBotAvatar = async () => {
    setBusy(true);
    setError('');
    setDone('');
    try {
      await api.api.botDeleteAvatar(bot.id);
      setAvatarPreview(null);
      setDone('Аватар бота убран');
      onChanged();
    } catch (e) {
      setError(String((e as Error)?.message ?? 'Не удалось убрать аватар бота'));
    } finally {
      setBusy(false);
    }
  };

  const linkMini = async (miniAppId: string | null) => {
    setBusy(true);
    setError('');
    setDone('');
    try {
      if (miniAppId) {
        // Hub не перепривязывает молча: сначала снимаем старую связку.
        if (bot.miniAppId && bot.miniAppId !== miniAppId) await api.api.botUnlinkMini(bot.id);
        await api.api.botLinkMini(bot.id, miniAppId);
        setDone('Мини-приложение привязано');
      } else {
        await api.api.botUnlinkMini(bot.id);
        setDone('Привязка снята');
      }
      onChanged();
    } catch (e) {
      setError(String((e as Error)?.message ?? 'Не удалось изменить привязку'));
    } finally {
      setBusy(false);
    }
  };

  const linkedMini = apps.find((a) => a.id === bot.miniAppId);
  const miniStatus = linkedMini
    ? `закреплено: ${linkedMini.name} (${STATUS[linkedMini.status ?? 'pending']})`
    : bot.miniAppId
      ? 'закреплённое приложение не в вашем списке'
      : 'мини-приложение не закреплено';

  const addCommand = () => {
    const cmd = newCmd.trim().replace(/^\//, '').toLowerCase();
    if (!/^[a-z0-9_]+$/.test(cmd)) {
      setError('Команда — только латиница, цифры и подчёркивание, например: start');
      return;
    }
    if (commands.some((c) => c.command === cmd)) {
      setError('Такая команда уже есть');
      return;
    }
    setCommands([...commands, { command: cmd, ...(newCmdDesc.trim() ? { description: newCmdDesc.trim() } : {}) }]);
    setNewCmd('');
    setNewCmdDesc('');
    setError('');
  };

  return (
    <View style={{ padding: 14, borderRadius: 18, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surface, gap: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        {avatarPreview ? (
          <RNImage source={{ uri: avatarPreview }} style={{ width: 44, height: 44, borderRadius: 14 }} resizeMode="cover" />
        ) : (
          <Avatar name={bot.displayName || bot.username} size={44} squircle avatar={bot.avatar ?? null} />
        )}
        <View style={{ flex: 1 }}>
          <Text style={{ color: theme.textPrimary, fontWeight: '800', fontSize: 16 }}>{bot.displayName || bot.username}</Text>
          <Text style={{ color: theme.textSecondary, fontSize: 12 }}>@{bot.username}</Text>
        </View>
        <Pressable onPress={() => onRotateRequest(bot)} accessibilityRole="button" style={{ paddingHorizontal: 10, paddingVertical: 6 }}>
          <Text style={{ color: theme.accent, fontWeight: '700', fontSize: 13 }}>Новый токен</Text>
        </Pressable>
      </View>
      <Text style={{ color: theme.textSecondary, fontSize: 12.5 }}>Закреплённое мини-приложение: {bot.miniAppName ?? miniStatus}</Text>

      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View style={{ flex: 1, gap: 6 }}>
          <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>Аватар бота</Text>
          <Text style={{ color: theme.textSecondary, fontSize: 12 }}>Загружается в кабинет — в father-приложении смены аватара нет.</Text>
          <View style={{ flexDirection: 'row', gap: 14 }}>
            <Pressable onPress={() => void uploadBotAvatar()} disabled={avatarBusy || busy} accessibilityRole="button">
              <Text style={{ color: theme.accent, fontWeight: '700' }}>{avatarBusy ? 'Загружаем…' : bot.avatar || avatarPreview ? 'Заменить аватар' : 'Загрузить аватар'}</Text>
            </Pressable>
            {bot.avatar || avatarPreview ? (
              <Pressable onPress={() => void removeBotAvatar()} disabled={busy || avatarBusy} accessibilityRole="button">
                <Text style={{ color: theme.danger, fontWeight: '700' }}>Убрать</Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      </View>

      <Text style={{ color: theme.textPrimary, fontWeight: '700', marginTop: 4 }}>Описание бота</Text>
      <TextInput value={description} onChangeText={setDescription} placeholder="Что умеет бот" placeholderTextColor={theme.textSecondary} style={input} maxLength={280} />
      <Pressable
        onPress={() => void patch({ description: description.trim() }, 'Описание сохранено')}
        disabled={busy}
        accessibilityRole="button"
        style={{ height: 42, borderRadius: 12, backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center', opacity: busy ? 0.6 : 1 }}
      >
        <Text style={{ color: theme.onAccent, fontWeight: '800' }}>Сохранить описание</Text>
      </Pressable>

      <Text style={{ color: theme.textPrimary, fontWeight: '700', marginTop: 4 }}>Приветствие</Text>
      <Text style={{ color: theme.textSecondary, fontSize: 12 }}>
        Показывается карточкой в незапущенном прямом чате с ботом — над кнопкой «Старт», до первого сообщения пользователя. До 500 символов, пустое поле — без карточки.
      </Text>
      <TextInput
        value={welcomeText}
        onChangeText={setWelcomeText}
        placeholder="Здравствуйте! Я помогу с…"
        placeholderTextColor={theme.textSecondary}
        multiline
        maxLength={500}
        style={[input, { height: 84, paddingVertical: 10, textAlignVertical: 'top' }]}
      />
      <Pressable
        onPress={() => void patch({ welcomeText: welcomeText.trim() || null }, 'Приветствие сохранено')}
        disabled={busy}
        accessibilityRole="button"
        style={{ height: 42, borderRadius: 12, backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center', opacity: busy ? 0.6 : 1 }}
      >
        <Text style={{ color: theme.onAccent, fontWeight: '800' }}>Сохранить приветствие</Text>
      </Pressable>

      <Text style={{ color: theme.textPrimary, fontWeight: '700', marginTop: 4 }}>Webhook</Text>
      <TextInput value={webhookUrl} onChangeText={setWebhookUrl} placeholder="https://ваш-сервер/webhook" placeholderTextColor={theme.textSecondary} autoCapitalize="none" autoCorrect={false} style={input} />
      <TextInput value={webhookSecret} onChangeText={setWebhookSecret} placeholder="Новый секрет webhook (пусто — не менять)" placeholderTextColor={theme.textSecondary} autoCapitalize="none" autoCorrect={false} secureTextEntry style={input} />
      <Pressable
        onPress={() =>
          void patch(
            { webhookUrl: webhookUrl.trim() || null, ...(webhookSecret.trim() ? { webhookSecret: webhookSecret.trim() } : {}) },
            'Webhook сохранён',
          )}
        disabled={busy}
        accessibilityRole="button"
        style={{ height: 42, borderRadius: 12, backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center', opacity: busy ? 0.6 : 1 }}
      >
        <Text style={{ color: theme.onAccent, fontWeight: '800' }}>Сохранить webhook</Text>
      </Pressable>

      <Pressable
        onPress={() => void patch({ canReadAll: !bot.canReadAll }, 'Настройка сохранена')}
        disabled={busy}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: Boolean(bot.canReadAll) }}
        style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}
      >
        <Ionicons name={bot.canReadAll ? 'checkbox' : 'square-outline'} size={22} color={bot.canReadAll ? theme.accent : theme.textSecondary} />
        <View style={{ flex: 1 }}>
          <Text style={{ color: theme.textPrimary }}>Читать все сообщения в чатах</Text>
          <Text style={{ color: theme.textSecondary, fontSize: 12 }}>Бот видит каждое сообщение в группах, где состоит, включая сообщения людей. Без флага ему приходят только команды и обращения к нему.</Text>
        </View>
      </Pressable>

      <Text style={{ color: theme.textPrimary, fontWeight: '700', marginTop: 4 }}>Команды бота</Text>
      {commands.length === 0 ? <Text style={{ color: theme.textSecondary, fontSize: 13 }}>Команд пока нет.</Text> : null}
      {commands.map((c) => (
        <View key={c.command} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text style={{ color: theme.accent, fontWeight: '800' }} numberOfLines={1}>/{c.command}</Text>
          <Text style={{ color: theme.textSecondary, fontSize: 13, flex: 1 }} numberOfLines={1}>{c.description ?? ''}</Text>
          <Pressable onPress={() => setCommands(commands.filter((x) => x.command !== c.command))} accessibilityRole="button" accessibilityLabel={`Убрать команду ${c.command}`} style={{ padding: 4 }}>
            <Ionicons name="trash-outline" size={17} color={theme.danger} />
          </Pressable>
        </View>
      ))}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <TextInput value={newCmd} onChangeText={setNewCmd} placeholder="команда" placeholderTextColor={theme.textSecondary} autoCapitalize="none" autoCorrect={false} style={[input, { flex: 1 }]} />
        <TextInput value={newCmdDesc} onChangeText={setNewCmdDesc} placeholder="описание" placeholderTextColor={theme.textSecondary} style={[input, { flex: 1.4 }]} />
        <Pressable onPress={addCommand} accessibilityRole="button" style={{ height: 46, paddingHorizontal: 16, borderRadius: 14, backgroundColor: theme.background, borderWidth: 1, borderColor: theme.line, alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ color: theme.accent, fontWeight: '800' }}>Добавить</Text>
        </Pressable>
      </View>
      <Pressable
        onPress={() => void patch({ commands }, 'Команды сохранены')}
        disabled={busy}
        accessibilityRole="button"
        style={{ height: 42, borderRadius: 12, backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center', opacity: busy ? 0.6 : 1 }}
      >
        <Text style={{ color: theme.onAccent, fontWeight: '800' }}>Сохранить команды</Text>
      </Pressable>

      <Text style={{ color: theme.textPrimary, fontWeight: '700', marginTop: 4 }}>Закреплённое мини-приложение (pinned)</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Pressable
          onPress={() => void linkMini(null)}
          disabled={busy}
          accessibilityRole="button"
          accessibilityState={{ selected: !bot.miniAppId }}
          style={{ paddingHorizontal: 12, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: !bot.miniAppId ? theme.accent : theme.background, borderWidth: 1, borderColor: !bot.miniAppId ? theme.accent : theme.line }}
        >
          <Text style={{ color: !bot.miniAppId ? theme.onAccent : theme.textPrimary, fontWeight: '700' }}>Нет</Text>
        </Pressable>
        {apps.map((a) => {
          const on = bot.miniAppId === a.id;
          return (
            <Pressable
              key={a.id}
              onPress={() => void linkMini(a.id)}
              disabled={busy}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              style={{ flexDirection: 'row', gap: 5, paddingHorizontal: 12, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? theme.accent : theme.background, borderWidth: 1, borderColor: on ? theme.accent : theme.line }}
            >
              {on ? <Ionicons name="pin-outline" size={13} color={theme.onAccent} /> : null}
              <Text style={{ color: on ? theme.onAccent : theme.textPrimary, fontWeight: '700' }}>{a.name}</Text>
            </Pressable>
          );
        })}
      </View>

      <Text style={{ color: theme.textPrimary, fontWeight: '700', marginTop: 4 }}>Меню-кнопка мини-приложения</Text>
      <Text style={{ color: theme.textSecondary, fontSize: 12 }}>
        Пилюля над полем ввода в прямом чате с ботом (как menu button в Telegram). Нужно привязанное мини-приложение. Текст до 32 символов, цвет - пресет или #RRGGBB. Пустой текст - «Открыть приложение».
      </Text>
      {!bot.miniAppId ? (
        <Text style={{ color: theme.warning, fontSize: 12 }}>Сначала привяжите мини-приложение выше.</Text>
      ) : null}
      <TextInput
        value={menuText}
        onChangeText={setMenuText}
        placeholder="Открыть приложение"
        placeholderTextColor={theme.textSecondary}
        maxLength={32}
        style={input}
      />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {api.BOT_MENU_BUTTON_COLOR_PRESETS.map((c) => {
          const on = menuColor === c;
          const colors = resolveMenuButtonColors(c, theme);
          return (
            <Pressable
              key={c}
              onPress={() => {
                setMenuColor(c);
                setMenuHex('');
              }}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              style={{ paddingHorizontal: 12, height: 32, borderRadius: 16, justifyContent: 'center', backgroundColor: colors.background, borderWidth: 2, borderColor: on ? theme.textPrimary : 'transparent' }}
            >
              <Text style={{ color: colors.text, fontWeight: '700', fontSize: 12 }}>{c}</Text>
            </Pressable>
          );
        })}
      </View>
      <TextInput
        value={menuHex}
        onChangeText={(v) => {
          setMenuHex(v);
          if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v.trim())) setMenuColor(v.trim());
        }}
        placeholder="Свой цвет: #RRGGBB"
        placeholderTextColor={theme.textSecondary}
        autoCapitalize="characters"
        autoCorrect={false}
        maxLength={7}
        style={input}
      />
      <MiniAppButton button={{ text: menuText.trim() || 'Открыть приложение', color: menuColor }} onPress={() => {}} style={{ paddingHorizontal: 0, paddingBottom: 0 }} />
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Pressable
          onPress={() => void patch({ menuButton: { text: menuText.trim() || null, color: menuColor } }, 'Меню-кнопка сохранена')}
          disabled={busy || !bot.miniAppId}
          accessibilityRole="button"
          style={{ flex: 1, height: 42, borderRadius: 12, backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center', opacity: busy || !bot.miniAppId ? 0.6 : 1 }}
        >
          <Text style={{ color: theme.onAccent, fontWeight: '800' }}>Сохранить кнопку</Text>
        </Pressable>
        <Pressable
          onPress={() => void patch({ menuButton: null }, 'Меню-кнопка сброшена')}
          disabled={busy}
          accessibilityRole="button"
          style={{ height: 42, paddingHorizontal: 16, borderRadius: 12, backgroundColor: theme.background, borderWidth: 1, borderColor: theme.line, alignItems: 'center', justifyContent: 'center' }}
        >
          <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>Сбросить</Text>
        </Pressable>
      </View>

      <ScenariosEditor bot={bot} chats={chats} />

      {error ? <Text style={{ color: theme.danger, fontSize: 12.5 }}>{error}</Text> : null}
      {done ? <Text style={{ color: theme.success, fontSize: 12.5 }}>{done}</Text> : null}
    </View>
  );
}

/* --------------------------------------------------- автопостинг бота -- */

const SCENARIO_LABEL: Record<BotScenario['type'], string> = {
  schedule: 'Расписание',
  command: 'Команда',
  moderation: 'Модерация',
  giveaway: 'Розыгрыш',
};

/**
 * Сценарии автопостинга бота (боты в группах/каналах): список с вкл/выкл и
 * удалением + простая форма создания. Все проверки (бот в чате, права в
 * канале, лимиты) делает Hub — UI только собирает понятное тело.
 */
function ScenariosEditor({ bot, chats }: { bot: BotInfo; chats: Chat[] }) {
  const theme = useTheme();
  const qc = useQueryClient();
  const input = {
    backgroundColor: theme.background,
    color: theme.textPrimary,
    borderColor: theme.line,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 14,
    height: 46,
    fontSize: 15,
  } as const;
  const list = useQuery({ queryKey: ['bot-scenarios', bot.id], queryFn: () => api.api.botScenarios(bot.id), retry: false });
  const [open, setOpen] = React.useState(false);
  const [type, setType] = React.useState<BotScenario['type']>('schedule');
  const [chatId, setChatId] = React.useState('');
  const [template, setTemplate] = React.useState('');
  const [scheduleMode, setScheduleMode] = React.useState<'interval' | 'cron'>('interval');
  const [intervalMinutes, setIntervalMinutes] = React.useState('60');
  const [cron, setCron] = React.useState('*/30 * * * *');
  const [command, setCommand] = React.useState('post');
  const [words, setWords] = React.useState('');
  const [blockLinks, setBlockLinks] = React.useState(false);
  const [endsHours, setEndsHours] = React.useState('24');
  const [winnerCount, setWinnerCount] = React.useState('1');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');

  const eligible = chats.filter((c) => c.type === 'group' || c.type === 'channel');
  const selectedChat = chatId || eligible[0]?.id || '';
  const selectedChatObj = chats.find((c) => c.id === selectedChat);
  // Бот уже участник выбранного чата? (members списка чатов может быть неполным у
  // больших каналов — повторный invite безопасен: Hub вернёт added:false.)
  const botInChat = Boolean(selectedChatObj?.members?.some((m) => m.userId === bot.id || m.username === bot.username));
  const chatTitle = (id: string) => chats.find((c) => c.id === id)?.title ?? `${id.slice(0, 8)}…`;
  const refresh = React.useCallback(() => void qc.invalidateQueries({ queryKey: ['bot-scenarios', bot.id] }), [qc, bot.id]);

  const addToChat = async () => {
    if (!selectedChat) return;
    setError('');
    setNotice('');
    try {
      const r = await api.api.directInvite(selectedChat, bot.username);
      setNotice(r.added ? `@${bot.username} добавлен в «${chatTitle(selectedChat)}»` : `@${bot.username} уже в этом чате`);
      void qc.invalidateQueries({ queryKey: ['chats', 'bot-cabinet'] });
    } catch (e) {
      setError(String((e as Error)?.message ?? 'Не удалось добавить бота в чат'));
    }
  };

  const create = async () => {
    setError('');
    if (!selectedChat) {
      setError('Сначала добавьте бота в группу или канал');
      return;
    }
    const body: BotScenarioInput = { type, chatId: selectedChat };
    if (template.trim()) body.template = template.trim();
    if (type === 'schedule') {
      if (scheduleMode === 'interval') body.intervalMinutes = Number(intervalMinutes) || 60;
      else body.cron = cron.trim();
    }
    if (type === 'command') {
      body.command = command.trim().replace(/^\//, '');
      if (!body.template) body.template = '{args}';
    }
    if (type === 'moderation') {
      body.bannedWords = words.split(',').map((w) => w.trim()).filter(Boolean);
      body.blockLinks = blockLinks;
    }
    if (type === 'giveaway') {
      body.endsAt = new Date(Date.now() + Math.max(1, Number(endsHours) || 24) * 3_600_000).toISOString();
      body.winnerCount = Math.max(1, Number(winnerCount) || 1);
    }
    setBusy(true);
    try {
      await api.api.botScenarioCreate(bot.id, body);
      refresh();
      setOpen(false);
      setTemplate('');
    } catch (e) {
      setError(String((e as Error)?.message ?? 'Не удалось создать сценарий'));
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (s: BotScenario) => {
    setError('');
    try {
      await api.api.botScenarioUpdate(bot.id, s.id, { enabled: !s.enabled });
      refresh();
    } catch (e) {
      setError(String((e as Error)?.message ?? 'Не удалось изменить сценарий'));
    }
  };

  const remove = async (s: BotScenario) => {
    setError('');
    try {
      await api.api.botScenarioDelete(bot.id, s.id);
      refresh();
    } catch (e) {
      setError(String((e as Error)?.message ?? 'Не удалось удалить сценарий'));
    }
  };

  const chip = (label: string, active: boolean, onPress: () => void) => (
    <Pressable
      key={label}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      style={{
        paddingHorizontal: 12,
        height: 32,
        borderRadius: 16,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: active ? theme.accent : theme.background,
        borderWidth: 1,
        borderColor: active ? theme.accent : theme.line,
      }}
    >
      <Text style={{ color: active ? theme.onAccent : theme.textPrimary, fontWeight: '700', fontSize: 12.5 }}>{label}</Text>
    </Pressable>
  );

  return (
    <View style={{ gap: 8, marginTop: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <Text style={{ color: theme.textPrimary, fontWeight: '700', flex: 1 }}>Автопостинг и сценарии</Text>
        <Pressable onPress={() => setOpen(!open)} accessibilityRole="button">
          <Text style={{ color: theme.accent, fontWeight: '700' }}>{open ? 'Свернуть' : 'Добавить'}</Text>
        </Pressable>
      </View>
      <Text style={{ color: theme.textSecondary, fontSize: 12 }}>
        Расписание публикует посты, команда отвечает на /команду, модерация удаляет сообщения по правилам, розыгрыш выбирает победителя.
        В группе бот пишет от своего имени, в канале — от имени канала, если он администратор с правом публикации. Модерации нужно право удалять сообщения.
      </Text>

      {list.isLoading ? <PageLoader label="Загружаем сценарии…" size={56} /> : null}
      {list.isError ? <Text style={{ color: theme.textSecondary, fontSize: 13 }}>Сценарии недоступны: нет соединения с Hub.</Text> : null}
      {!list.isLoading && !list.isError && (list.data ?? []).length === 0 ? (
        <Text style={{ color: theme.textSecondary, fontSize: 13 }}>Сценариев пока нет.</Text>
      ) : null}

      {(list.data ?? []).map((s) => (
        <View key={s.id} style={{ padding: 10, borderRadius: 12, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.background, gap: 4 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Text style={{ color: theme.textPrimary, fontWeight: '800', fontSize: 13 }}>{SCENARIO_LABEL[s.type]}</Text>
            <Text style={{ color: theme.textSecondary, fontSize: 12, flex: 1 }} numberOfLines={1}>
              {chatTitle(s.chatId)}
            </Text>
            <Text style={{ color: s.enabled ? theme.success : theme.textDisabled, fontSize: 11, fontWeight: '700' }}>{s.enabled ? 'вкл' : 'выкл'}</Text>
          </View>
          {s.template ? <Text style={{ color: theme.textSecondary, fontSize: 12.5 }} numberOfLines={2}>{s.template}</Text> : null}
          {s.type === 'command' && s.command ? <Text style={{ color: theme.accent, fontSize: 12 }}>/{s.command}</Text> : null}
          {s.nextRunAt ? (
            <Text style={{ color: theme.textDisabled, fontSize: 11 }}>
              Следующий запуск: {new Date(s.nextRunAt).toLocaleString('ru-RU')}
            </Text>
          ) : null}
          {s.lastError ? <Text style={{ color: theme.danger, fontSize: 11 }}>Ошибка: {s.lastError}</Text> : null}
          <View style={{ flexDirection: 'row', gap: 16 }}>
            <Pressable onPress={() => void toggle(s)} accessibilityRole="button">
              <Text style={{ color: theme.accent, fontWeight: '700', fontSize: 12.5 }}>{s.enabled ? 'Выключить' : 'Включить'}</Text>
            </Pressable>
            <Pressable onPress={() => void remove(s)} accessibilityRole="button">
              <Text style={{ color: theme.danger, fontWeight: '700', fontSize: 12.5 }}>Удалить</Text>
            </Pressable>
          </View>
        </View>
      ))}

      {open ? (
        <View style={{ gap: 8, padding: 10, borderRadius: 12, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.background }}>
          <Text style={{ color: theme.textPrimary, fontWeight: '700', fontSize: 13 }}>Новый сценарий</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {(Object.keys(SCENARIO_LABEL) as BotScenario['type'][]).map((t) => chip(SCENARIO_LABEL[t], type === t, () => setType(t)))}
          </View>
          {eligible.length === 0 ? (
            <Text style={{ color: theme.warning, fontSize: 12 }}>
              У вас нет групп или каналов. Добавьте бота в чат через «Добавить участников» в настройках чата.
            </Text>
          ) : (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {eligible.map((c) => chip(`${c.type === 'channel' ? '#' : '@'}${c.title}`, selectedChat === c.id, () => setChatId(c.id)))}
            </View>
          )}
          {selectedChat && !botInChat ? (
            <Pressable onPress={() => void addToChat()} accessibilityRole="button">
              <Text style={{ color: theme.accent, fontWeight: '700', fontSize: 12.5 }}>Добавить @{bot.username} в выбранный чат</Text>
            </Pressable>
          ) : null}
          {notice ? <Text style={{ color: theme.success, fontSize: 12 }}>{notice}</Text> : null}
          {type === 'schedule' ? (
            <>
              <View style={{ flexDirection: 'row', gap: 6 }}>
                {chip('Интервал', scheduleMode === 'interval', () => setScheduleMode('interval'))}
                {chip('Cron (UTC)', scheduleMode === 'cron', () => setScheduleMode('cron'))}
              </View>
              {scheduleMode === 'interval' ? (
                <TextInput value={intervalMinutes} onChangeText={setIntervalMinutes} keyboardType="number-pad" placeholder="Минуты между постами (мин. 5)" placeholderTextColor={theme.textSecondary} style={input} />
              ) : (
                <TextInput value={cron} onChangeText={setCron} autoCapitalize="none" autoCorrect={false} placeholder="*/30 * * * *" placeholderTextColor={theme.textSecondary} style={input} />
              )}
            </>
          ) : null}
          {type === 'command' ? (
            <TextInput value={command} onChangeText={setCommand} autoCapitalize="none" autoCorrect={false} placeholder="Команда без /, например post" placeholderTextColor={theme.textSecondary} style={input} />
          ) : null}
          {type === 'moderation' ? (
            <>
              <TextInput value={words} onChangeText={setWords} placeholder="Запрещённые слова через запятую" placeholderTextColor={theme.textSecondary} style={input} />
              <Pressable onPress={() => setBlockLinks(!blockLinks)} accessibilityRole="checkbox" accessibilityState={{ checked: blockLinks }} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Ionicons name={blockLinks ? 'checkbox' : 'square-outline'} size={20} color={blockLinks ? theme.accent : theme.textSecondary} />
                <Text style={{ color: theme.textPrimary, fontSize: 13 }}>Удалять сообщения со ссылками</Text>
              </Pressable>
            </>
          ) : null}
          {type === 'giveaway' ? (
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <TextInput value={endsHours} onChangeText={setEndsHours} keyboardType="number-pad" placeholder="Часов до итогов" placeholderTextColor={theme.textSecondary} style={[input, { flex: 1 }]} />
              <TextInput value={winnerCount} onChangeText={setWinnerCount} keyboardType="number-pad" placeholder="Победителей" placeholderTextColor={theme.textSecondary} style={[input, { flex: 1 }]} />
            </View>
          ) : null}
          <TextInput
            value={template}
            onChangeText={setTemplate}
            multiline
            maxLength={2000}
            placeholder={
              type === 'moderation'
                ? 'Текст предупреждения (необязательно): {user}'
                : type === 'giveaway'
                  ? 'Текст розыгрыша и кнопки «Участвовать»'
                  : 'Текст поста: {args}, {user}, {chat}'
            }
            placeholderTextColor={theme.textSecondary}
            style={[input, { height: 84, paddingVertical: 10, textAlignVertical: 'top' }]}
          />
          {error ? <Text style={{ color: theme.danger, fontSize: 12 }}>{error}</Text> : null}
          <Pressable
            onPress={() => void create()}
            disabled={busy}
            accessibilityRole="button"
            style={{ height: 42, borderRadius: 12, backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center', opacity: busy ? 0.6 : 1 }}
          >
            <Text style={{ color: theme.onAccent, fontWeight: '800' }}>{busy ? 'Сохраняем…' : 'Создать сценарий'}</Text>
          </Pressable>
        </View>
      ) : error ? (
        <Text style={{ color: theme.danger, fontSize: 12 }}>{error}</Text>
      ) : null}
    </View>
  );
}
