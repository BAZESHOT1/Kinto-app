import React from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as api from '../../src/data/api';
import type { ParserBotParser } from '../../src/data/api';
import { useTheme } from '../../src/theme/useTheme';
import { ConfirmDialog } from '../../src/components/chat/ConfirmDialog';
import { KbButton } from '../../src/components/kb/KbButton';
import { PageLoader } from '../../src/components/lottie/PageLoader';

/**
 * Парсер-бот: Reddit/VK → канал. Конфиги и состояние живут в отдельном
 * сервисе services/parser-bot, экран ходит только в Hub
 * (/v1/parser-bot/*): Hub проверяет права в целевом канале и лимит подписки.
 */

/** Быстрая проверка ссылки источника: null — не Reddit/VK. */
function sourceKind(raw: string): 'reddit' | 'vk' | null {
  const s = raw.trim();
  // Короткие формы Reddit и old.reddit.com сервис принимает так же.
  if (/^\/?r\/[A-Za-z0-9_]{2,21}\/?$/i.test(s)) return 'reddit';
  try {
    const u = new URL(s);
    const host = u.hostname.toLowerCase().replace(/^(?:www|m|old|new|np)\./, '');
    if (host === 'reddit.com') return /^\/r\/[A-Za-z0-9_]{2,21}(\/|$)/.test(u.pathname) ? 'reddit' : null;
    if (host === 'vk.com' || host === 'vkontakte.ru') return u.pathname.replace(/\/+$/, '') ? 'vk' : null;
  } catch {
    /* не URL */
  }
  return null;
}

function fmtDate(v: string | null | undefined): string {
  if (!v) return '—';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

interface FormState {
  id: string | null;
  source: string;
  targetChatId: string;
  captionTemplate: string;
  cloneMedia: boolean;
  intervalMinutes: string;
}

const emptyForm = (): FormState => ({
  id: null,
  source: '',
  targetChatId: '',
  captionTemplate: '{{title}}\n\n{{text}}\n\nИсточник: {{source}}',
  cloneMedia: true,
  intervalMinutes: '60',
});

export default function ParserBotScreen() {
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
  const cfg = useQuery({ queryKey: ['parser-bot', 'config'], queryFn: () => api.api.parserBotConfig(), retry: false });
  const list = useQuery({ queryKey: ['parser-bot', 'parsers'], queryFn: () => api.api.parserBotList(), retry: false });
  const channels = useQuery({ queryKey: ['parser-bot', 'channels'], queryFn: () => api.api.parserBotChannels(), retry: false });

  const [form, setForm] = React.useState<FormState | null>(null);
  const [removing, setRemoving] = React.useState<ParserBotParser | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');

  const refresh = React.useCallback(() => {
    void qc.invalidateQueries({ queryKey: ['parser-bot'] });
  }, [qc]);

  const parsers = list.data?.parsers ?? [];
  const limit = list.data?.limit ?? cfg.data?.limit ?? 5;
  const plan = (cfg.data?.plans ?? list.data?.plans ?? [])[0];
  const sub = cfg.data?.subscription ?? list.data?.subscription ?? null;
  const price = plan?.amount ?? 100;
  const proMax = plan?.maxUnits ?? cfg.data?.proMax ?? 15;
  const botId = cfg.data?.botId ?? null;
  const chatTitle = (id: string) => channels.data?.find((c) => c.id === id)?.title ?? `${id.slice(0, 8)}…`;

  const openCreate = () => {
    setError('');
    setNotice('');
    setForm({ ...emptyForm(), targetChatId: channels.data?.[0]?.id ?? '' });
  };

  const openEdit = (p: ParserBotParser) => {
    setError('');
    setNotice('');
    setForm({
      id: p.id,
      source: p.source,
      targetChatId: p.targetChatId,
      captionTemplate: p.captionTemplate,
      cloneMedia: p.cloneMedia,
      intervalMinutes: String(p.intervalMinutes),
    });
  };

  const save = async () => {
    if (!form) return;
    setError('');
    setNotice('');
    const kind = sourceKind(form.source);
    if (!kind) {
      setError('Ссылка должна быть на сабреддит Reddit (reddit.com/r/…) или сообщество VK (vk.com/…)');
      return;
    }
    if (!form.targetChatId) {
      setError('Выберите канал или группу, куда публиковать');
      return;
    }
    setBusy(true);
    try {
      const body: api.ParserBotInput = {
        source: form.source.trim(),
        targetChatId: form.targetChatId,
        captionTemplate: form.captionTemplate,
        cloneMedia: form.cloneMedia,
        intervalMinutes: Number(form.intervalMinutes) || 60,
      };
      if (form.id) await api.api.parserBotUpdate(form.id, body);
      else await api.api.parserBotCreate(body as api.ParserBotInput & { source: string; targetChatId: string });
      setNotice(form.id ? 'Парсер сохранён' : 'Парсер создан: первый запуск запомнит текущие посты и начнёт публиковать новые');
      setForm(null);
      refresh();
    } catch (e) {
      setError(String((e as Error)?.message ?? 'Не удалось сохранить парсер'));
    } finally {
      setBusy(false);
    }
  };

  const checkNow = async (p: ParserBotParser) => {
    setError('');
    setNotice('');
    try {
      await api.api.parserBotCheck(p.id);
      setNotice('Проверка запущена — результат появится в списке через несколько секунд');
      refresh();
    } catch (e) {
      setError(String((e as Error)?.message ?? 'Не удалось запустить проверку'));
    }
  };

  const toggle = async (p: ParserBotParser) => {
    setError('');
    try {
      await api.api.parserBotUpdate(p.id, { enabled: !p.enabled });
      refresh();
    } catch (e) {
      setError(String((e as Error)?.message ?? 'Не удалось переключить парсер'));
    }
  };

  const remove = async () => {
    if (!removing) return;
    setBusy(true);
    setError('');
    try {
      await api.api.parserBotDelete(removing.id);
      setRemoving(null);
      setNotice('Парсер удалён');
      refresh();
    } catch (e) {
      setError(String((e as Error)?.message ?? 'Не удалось удалить парсер'));
    } finally {
      setBusy(false);
    }
  };

  const subscribe = async () => {
    if (!botId) return;
    setError('');
    setNotice('');
    setBusy(true);
    try {
      await api.api.botSubscribe(botId, 'pro');
      setNotice(`Подписка оплачена: ${price} Koin списаны с баланса`);
      refresh();
      void qc.invalidateQueries({ queryKey: ['koin'] });
    } catch (e) {
      setError(String((e as Error)?.message ?? 'Не удалось оплатить подписку'));
    } finally {
      setBusy(false);
    }
  };

  const cancelSub = async () => {
    if (!botId) return;
    setBusy(true);
    setError('');
    try {
      await api.api.botCancelSubscription(botId);
      setNotice('Автопродление отключено: подписка действует до конца оплаченного периода');
      refresh();
    } catch (e) {
      setError(String((e as Error)?.message ?? 'Не удалось отключить подписку'));
    } finally {
      setBusy(false);
    }
  };

  const resumeSub = async () => {
    if (!botId) return;
    setBusy(true);
    setError('');
    try {
      await api.api.botResumeSubscription(botId);
      setNotice('Автопродление включено');
      refresh();
    } catch (e) {
      setError(String((e as Error)?.message ?? 'Не удалось включить автопродление'));
    } finally {
      setBusy(false);
    }
  };

  const retrySub = async () => {
    if (!botId) return;
    setBusy(true);
    setError('');
    try {
      await api.api.botRetrySubscription(botId);
      setNotice('Платёж повторён');
      refresh();
    } catch (e) {
      setError(String((e as Error)?.message ?? 'Не удалось повторить платёж'));
    } finally {
      setBusy(false);
    }
  };

  const subActive = Boolean(sub?.active);
  const subUntil = sub?.active ? (sub.status === 'past_due' ? sub.graceUntil : sub.periodEnd) : null;

  return (
    <ScrollView contentContainerStyle={{ paddingBottom: 120, gap: 12 }}>
      <Pressable onPress={() => router.back()} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }} accessibilityRole="button">
        <Ionicons name="chevron-back" size={22} color={theme.textPrimary} />
        <Text style={{ color: theme.textPrimary, fontSize: 22, fontWeight: '800' }}>Парсер-бот</Text>
      </Pressable>

      <Text style={{ color: theme.textSecondary, fontSize: 13 }}>
        @{cfg.data?.botUsername ?? 'kinto_parser_bot'} следит за Reddit и VK и публикует новые посты в ваш канал или группу. Основной интерфейс — мини-приложение «Kinto Parser» (кнопка у бота); этот экран остаётся deep link'ом. Добавьте бота в канал и выдайте право публикации.
      </Text>
      <Text style={{ color: theme.textSecondary, fontSize: 12 }}>
        Ключи источников (Reddit OAuth, VK-токен) задаются в мини-приложении «Kinto Parser» → «Ключи источников»: они хранятся зашифрованными на сервере парсера и не показываются после сохранения.
      </Text>

      <KbButton title="Документация парсер-бота" section="parser-bot" />

      {/* Подписка и счётчик */}
      <View style={{ padding: 14, borderRadius: 18, borderWidth: 1, borderColor: subActive ? theme.accent : theme.line, backgroundColor: theme.surface, gap: 8 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Ionicons name="diamond-outline" size={18} color={theme.accent} />
          <Text style={{ color: theme.textPrimary, fontWeight: '800', fontSize: 16, flex: 1 }}>
            Подписка {price} KOIN/мес · {proMax} парсеров
          </Text>
        </View>
        <Text style={{ color: theme.textSecondary, fontSize: 12.5 }}>
          Бесплатно — до {cfg.data?.freeMax ?? 5} парсеров. Подписка поднимает лимит до {proMax} и оплачивается с баланса Koin.
        </Text>
        <Text style={{ color: subActive ? theme.success : theme.textSecondary, fontWeight: '700', fontSize: 12.5 }}>
          {subActive
            ? sub?.status === 'past_due'
              ? `Оплата не прошла · доступ до ${fmtDate(subUntil)}`
              : `Активна до ${fmtDate(sub?.periodEnd)}${sub?.autoRenew ? ' · автопродление' : ' · без автопродления'}`
            : 'Подписка не оформлена'}
        </Text>
        <Text style={{ color: theme.textPrimary, fontWeight: '700', fontSize: 12.5 }}>
          {parsers.length} из {limit} парсеров
        </Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 14 }}>
          {!subActive || sub?.status === 'past_due' ? (
            <Pressable onPress={() => void (sub?.status === 'past_due' ? retrySub() : subscribe())} disabled={busy || !botId} accessibilityRole="button">
              <Text style={{ color: theme.accent, fontWeight: '800' }}>{sub?.status === 'past_due' ? 'Повторить платёж' : `Оплатить ${price} KOIN`}</Text>
            </Pressable>
          ) : null}
          {subActive && sub?.autoRenew ? (
            <Pressable onPress={() => void cancelSub()} disabled={busy} accessibilityRole="button">
              <Text style={{ color: theme.danger, fontWeight: '700' }}>Отключить автопродление</Text>
            </Pressable>
          ) : null}
          {subActive && !sub?.autoRenew ? (
            <Pressable onPress={() => void resumeSub()} disabled={busy} accessibilityRole="button">
              <Text style={{ color: theme.accent, fontWeight: '700' }}>Возобновить автопродление</Text>
            </Pressable>
          ) : null}
        </View>
      </View>

      {error ? <Text style={{ color: theme.danger }}>{error}</Text> : null}
      {notice ? <Text style={{ color: theme.success, fontSize: 12.5 }}>{notice}</Text> : null}
      {list.data && !list.data.serviceOnline ? (
        <Text style={{ color: theme.warning, fontSize: 12.5 }}>
          Сервис парсинга недоступен: контейнер parser-bot не запущен или Hub не видит его по PARSER_BOT_URL.
        </Text>
      ) : null}
      {!list.isLoading && parsers.some((p) => p.sourceType === 'vk') && list.data && !list.data.vkConfigured ? (
        <Text style={{ color: theme.warning, fontSize: 12.5 }}>
          VK-источники без общего токена: сохраните свой VK-токен в «Ключи источников» мини-приложения или задайте VK_API_TOKEN на сервере.
        </Text>
      ) : null}

      <Pressable
        onPress={openCreate}
        disabled={parsers.length >= limit}
        accessibilityRole="button"
        style={{
          height: 48,
          borderRadius: 14,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: theme.accent,
          opacity: parsers.length >= limit ? 0.45 : 1,
        }}
      >
        <Text style={{ color: theme.onAccent, fontWeight: '800' }}>{parsers.length >= limit ? 'Лимит парсеров исчерпан' : 'Добавить парсер'}</Text>
      </Pressable>

      {/* Форма */}
      {form ? (
        <View style={{ padding: 14, borderRadius: 18, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surface, gap: 10 }}>
          <Text style={{ color: theme.textPrimary, fontWeight: '800', fontSize: 16 }}>{form.id ? 'Настройки парсера' : 'Новый парсер'}</Text>
          <Text style={{ color: theme.textSecondary, fontSize: 12 }}>Ссылка на сообщество Reddit или VK</Text>
          <TextInput
            value={form.source}
            onChangeText={(source) => setForm({ ...form, source })}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder="https://www.reddit.com/r/programming или https://vk.com/klinto"
            placeholderTextColor={theme.textSecondary}
            style={input}
          />
          {form.source.trim() ? (
            <Text style={{ color: sourceKind(form.source) ? theme.success : theme.danger, fontSize: 12 }}>
              {sourceKind(form.source) === 'reddit'
                ? 'Reddit: публичный JSON сабреддита'
                : sourceKind(form.source) === 'vk'
                  ? list.data?.vkConfigured
                    ? 'VK: публичный API сообщества'
                    : 'VK: сохраните свой токен в мини-приложении или задайте VK_API_TOKEN на сервере'
                  : 'Поддерживаются только Reddit и VK'}
            </Text>
          ) : null}

          <Text style={{ color: theme.textSecondary, fontSize: 12 }}>Куда публиковать (канал или группа, где бот участник)</Text>
          {(channels.data ?? []).length === 0 ? (
            <Text style={{ color: theme.warning, fontSize: 12 }}>
              Нет доступных чатов. Сначала добавьте @{cfg.data?.botUsername ?? 'kinto_parser_bot'} в канал через «Добавить участников» и выдайте право публикации.
            </Text>
          ) : (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {(channels.data ?? []).map((c) => {
                const on = form.targetChatId === c.id;
                return (
                  <Pressable
                    key={c.id}
                    onPress={() => setForm({ ...form, targetChatId: c.id })}
                    accessibilityRole="button"
                    accessibilityState={{ selected: on }}
                    style={{
                      paddingHorizontal: 12,
                      height: 34,
                      borderRadius: 17,
                      alignItems: 'center',
                      justifyContent: 'center',
                      backgroundColor: on ? theme.accent : theme.background,
                      borderWidth: 1,
                      borderColor: on ? theme.accent : theme.line,
                    }}
                  >
                    <Text style={{ color: on ? theme.onAccent : theme.textPrimary, fontWeight: '700', fontSize: 12.5 }}>
                      {c.type === 'channel' ? '#' : '@'}
                      {c.title}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}

          <Text style={{ color: theme.textSecondary, fontSize: 12 }}>Шаблон подписи: {'{{title}}'}, {'{{text}}'}, {'{{url}}'}, {'{{source}}'}, {'{{author}}'}, {'{{date}}'}</Text>
          <TextInput
            value={form.captionTemplate}
            onChangeText={(captionTemplate) => setForm({ ...form, captionTemplate })}
            multiline
            maxLength={1000}
            placeholderTextColor={theme.textSecondary}
            style={[input, { height: 96, paddingVertical: 10, textAlignVertical: 'top' }]}
          />

          <Pressable
            onPress={() => setForm({ ...form, cloneMedia: !form.cloneMedia })}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: form.cloneMedia }}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}
          >
            <Ionicons name={form.cloneMedia ? 'checkbox' : 'square-outline'} size={22} color={form.cloneMedia ? theme.accent : theme.textSecondary} />
            <View style={{ flex: 1 }}>
              <Text style={{ color: theme.textPrimary }}>Клонировать медиа</Text>
              <Text style={{ color: theme.textSecondary, fontSize: 11.5 }}>
                Картинки и видео скачиваются и загружаются объектом в Kinto. Выключено или не получилось (размер, HLS) — публикуется текст со ссылкой.
              </Text>
            </View>
          </Pressable>

          <Text style={{ color: theme.textSecondary, fontSize: 12 }}>Интервал проверки, минуты (минимум 15)</Text>
          <TextInput
            value={form.intervalMinutes}
            onChangeText={(intervalMinutes) => setForm({ ...form, intervalMinutes })}
            keyboardType="number-pad"
            placeholder="60"
            placeholderTextColor={theme.textSecondary}
            style={input}
          />

          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Pressable
              onPress={() => void save()}
              disabled={busy}
              accessibilityRole="button"
              style={{ flex: 1, height: 44, borderRadius: 12, backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center', opacity: busy ? 0.6 : 1 }}
            >
              <Text style={{ color: theme.onAccent, fontWeight: '800' }}>{busy ? 'Сохраняем…' : 'Сохранить'}</Text>
            </Pressable>
            <Pressable
              onPress={() => setForm(null)}
              accessibilityRole="button"
              style={{ height: 44, paddingHorizontal: 18, borderRadius: 12, borderWidth: 1, borderColor: theme.line, alignItems: 'center', justifyContent: 'center' }}
            >
              <Text style={{ color: theme.textSecondary, fontWeight: '700' }}>Отмена</Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      {/* Список парсеров */}
      {list.isLoading ? <PageLoader label="Загружаем парсеры…" size={72} /> : null}
      {!list.isLoading && parsers.length === 0 ? (
        <View style={{ padding: 14, borderRadius: 18, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surface, gap: 4 }}>
          <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>Парсеров пока нет</Text>
          <Text style={{ color: theme.textSecondary, fontSize: 12.5 }}>Добавьте Reddit- или VK-сообщество и выберите канал: новые посты начнут публиковаться автоматически.</Text>
        </View>
      ) : null}

      {parsers.map((p) => {
        const status = !p.enabled
          ? 'выключен'
          : p.state.pausedReason === 'no_vk_token'
            ? 'нужен токен VK'
            : p.state.lastError
              ? `ошибка: ${p.state.lastError}`
              : p.state.lastPostAt
                ? `опубликовано ${fmtDate(p.state.lastPostAt)}`
                : p.state.primed
                  ? 'ждёт новых постов'
                  : 'ещё не запускался';
        return (
          <View key={p.id} style={{ padding: 14, borderRadius: 18, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surface, gap: 5 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Ionicons name={p.sourceType === 'reddit' ? 'logo-reddit' : 'globe-outline'} size={18} color={theme.accent} />
              <Text style={{ color: theme.textPrimary, fontWeight: '800', fontSize: 15, flex: 1 }} numberOfLines={1}>
                {p.sourceLabel}
              </Text>
              <Text style={{ color: p.enabled ? theme.success : theme.textDisabled, fontSize: 11.5, fontWeight: '700' }}>{p.enabled ? 'вкл' : 'выкл'}</Text>
            </View>
            <Text style={{ color: theme.textSecondary, fontSize: 12.5 }} numberOfLines={1}>
              → {chatTitle(p.targetChatId)} · каждые {p.intervalMinutes} мин · {p.cloneMedia ? 'с медиа' : 'текст'}
            </Text>
            <Text style={{ color: p.state.lastError ? theme.danger : theme.textSecondary, fontSize: 12 }}>{status}</Text>
            <Text style={{ color: theme.textDisabled, fontSize: 11 }}>
              Проверка: {fmtDate(p.state.lastRunAt)} · следующая {fmtDate(p.state.nextRunAt)}
              {p.state.errorCount ? ` · ошибок подряд: ${p.state.errorCount}` : ''}
            </Text>
            <Text style={{ color: theme.textDisabled, fontSize: 11 }} numberOfLines={1}>{p.source}</Text>
            {p.log.length ? (
              <View style={{ gap: 2, paddingTop: 4 }}>
                {p.log.slice(-3).map((e, i) => (
                  <Text key={`${e.at}-${i}`} style={{ color: e.level === 'error' ? theme.danger : theme.textSecondary, fontSize: 11 }} numberOfLines={1}>
                    {fmtDate(e.at)} · {e.message}
                  </Text>
                ))}
              </View>
            ) : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16, marginTop: 6 }}>
              <Pressable onPress={() => openEdit(p)} accessibilityRole="button">
                <Text style={{ color: theme.accent, fontWeight: '700', fontSize: 12.5 }}>Настроить</Text>
              </Pressable>
              <Pressable onPress={() => void checkNow(p)} accessibilityRole="button">
                <Text style={{ color: theme.accent, fontWeight: '700', fontSize: 12.5 }}>Проверить сейчас</Text>
              </Pressable>
              <Pressable onPress={() => void toggle(p)} accessibilityRole="button">
                <Text style={{ color: theme.textPrimary, fontWeight: '700', fontSize: 12.5 }}>{p.enabled ? 'Выключить' : 'Включить'}</Text>
              </Pressable>
              <Pressable onPress={() => setRemoving(p)} accessibilityRole="button">
                <Text style={{ color: theme.danger, fontWeight: '700', fontSize: 12.5 }}>Удалить</Text>
              </Pressable>
            </View>
          </View>
        );
      })}

      <ConfirmDialog
        visible={removing !== null}
        title="Удалить парсер?"
        message={`«${removing?.sourceLabel ?? ''}» перестанет публиковать посты в «${removing ? chatTitle(removing.targetChatId) : ''}». Уже опубликованное останется в канале.`}
        confirmLabel="Удалить"
        busy={busy}
        onCancel={() => setRemoving(null)}
        onConfirm={() => void remove()}
      />
    </ScrollView>
  );
}
