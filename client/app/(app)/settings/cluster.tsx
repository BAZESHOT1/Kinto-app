/**
 * «Сервер и сеть»: живой статус текущего Hub.
 *
 * Честность данных:
 *  - проверяем только тот сервер, к которому реально подключён клиент
 *    (`apiBase`): другие узлы кластера клиенту неизвестны, их здоровье
 *    смотрит сам Hub;
 *  - «доступен» = GET /health ответил 2xx и `ok:true` (Hub проверяет БД);
 *  - задержка измерена вокруг самого запроса, версия и время — из ответа;
 *  - «последняя успешная связь» — время последнего удачного опроса, а не
 *    выдуманная метка синхронизации;
 *  - опрос идёт только пока карточка на экране: react-query refetchInterval
 *    30 с, `enabled` привязан к фокусу экрана.
 */
import React from 'react';
import { AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useIsFocused } from '@react-navigation/native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTheme } from '../../../src/theme/useTheme';
import { GlassCard, SettingsPage, SettingsRow, SettingsSection } from '../../../src/components/settings/SettingsUI';
import { HeaderIconButton, SettingsDivider } from '../../../src/components/settings/SettingsWidgets';
import { api, apiBase } from '../../../src/data/api';
import { useStore } from '../../../src/state/useStore';

interface HubHealth {
  ok: boolean;
  service?: string;
  version?: string;
  serverTime?: string;
  latencyMs: number;
  checkedAt: number;
}

/** GET /health с жёстким таймаутом 6 с: зависший Hub не должен держать спиннер. */
async function fetchHubHealth(signal?: AbortSignal): Promise<HubHealth> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6_000);
  const onAbort = () => controller.abort();
  signal?.addEventListener?.('abort', onAbort);
  const started = Date.now();
  try {
    const res = await fetch(`${apiBase}/health`, {
      cache: 'no-store',
      signal: controller.signal,
    });
    const latencyMs = Date.now() - started;
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new Error(`health_${res.status}`);
    return {
      ok: body.ok === true,
      service: typeof body.service === 'string' ? body.service : undefined,
      version: typeof body.version === 'string' ? body.version : undefined,
      serverTime: typeof body.time === 'string' ? body.time : undefined,
      latencyMs,
      checkedAt: Date.now(),
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', onAbort);
  }
}

function formatClock(ms: number): string {
  if (!ms) return 'ещё не было';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatNumber(n: number): string {
  try {
    return new Intl.NumberFormat('ru-RU').format(n);
  } catch {
    return String(n);
  }
}

/** Приложение на переднем плане: в фоне опрос останавливаем, даже если экран «виден» стеку. */
function useAppActive(): boolean {
  const [active, setActive] = React.useState(AppState.currentState === 'active');
  React.useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => setActive(state === 'active'));
    return () => sub.remove();
  }, []);
  return active;
}

function ClusterContent() {
  const theme = useTheme();
  const focused = useIsFocused();
  const appActive = useAppActive();
  // «Карточка видима» = экран в фокусе и приложение не свёрнуто.
  const visible = focused && appActive;
  const online = useStore((s) => s.transportOnline);
  const known = useStore((s) => s.transportKnown);
  const moduleLink = useStore((s) => s.transportModule);

  const health = useQuery({
    queryKey: ['cluster', 'health', apiBase],
    queryFn: ({ signal }) => fetchHubHealth(signal),
    enabled: visible,
    refetchInterval: visible ? 30_000 : false,
    retry: 1,
    staleTime: 15_000,
  });

  const stats = useQuery({
    queryKey: ['cluster', 'stats', apiBase],
    queryFn: () => api.stats(),
    enabled: visible && health.data?.ok === true,
    refetchInterval: visible ? 30_000 : false,
    retry: 0,
    staleTime: 15_000,
  });

  const connection = online
    ? 'Интернет (Hub)'
    : moduleLink
      ? moduleLink.gateway
        ? 'kMesh через шлюз'
        : 'kMesh напрямую'
      : known
        ? 'Нет связи'
        : 'Проверяется…';

  const reachable = health.data?.ok === true;
  const statusColor = health.isError || health.data?.ok === false ? theme.danger : reachable ? theme.accent : theme.textDisabled;
  const statusTitle = health.isLoading
    ? 'Проверяем Hub…'
    : health.isError
      ? 'Hub не отвечает'
      : reachable
        ? 'Hub работает'
        : 'Hub отвечает с ошибкой';
  const statusNote = health.isError
    ? 'Нет ответа на /health: проверьте интернет или подключение модуля.'
    : reachable
      ? 'Ответил на /health и подтвердил доступ к базе данных.'
      : health.data
        ? 'Сервер ответил, но сообщил, что база данных недоступна.'
        : 'Ждём первый ответ сервера.';

  return (
    <>
      {/* --------------------------------------------------- статус Hub ---- */}
      <SettingsSection title="Текущий Hub" delay={0}>
        <GlassCard>
          <View style={styles.head}>
            <View style={[styles.dot, { backgroundColor: statusColor }]} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ color: theme.textPrimary, fontSize: 16, fontWeight: '800' }}>{statusTitle}</Text>
              <Text style={{ color: theme.textSecondary, fontSize: 12.5, lineHeight: 17, marginTop: 2 }}>
                {statusNote}
              </Text>
            </View>
          </View>
          <SettingsDivider />
          <SettingsRow
            icon="server-outline"
            title="Адрес"
            subtitle={apiBase}
            right={health.data?.version ? (
              <Text style={{ color: theme.textSecondary, fontSize: 12, fontWeight: '700' }}>v{health.data.version}</Text>
            ) : undefined}
          />
          <SettingsDivider />
          <SettingsRow
            icon="pulse-outline"
            title="Задержка"
            subtitle="Время ответа /health этого сервера"
            right={
              <Text style={{ color: health.isError ? theme.danger : theme.textPrimary, fontSize: 14, fontWeight: '700' }}>
                {health.data ? `${health.data.latencyMs} мс` : '—'}
              </Text>
            }
          />
          <SettingsDivider />
          <SettingsRow
            icon="layers-outline"
            title="База данных"
            subtitle="Проверяется самим Hub в /health"
            right={
              <Text style={{ color: reachable ? theme.accent : theme.danger, fontSize: 13, fontWeight: '700' }}>
                {health.isLoading ? '…' : reachable ? 'OK' : 'Нет'}
              </Text>
            }
          />
          <SettingsDivider />
          <SettingsRow
            icon="wifi-outline"
            title="Режим связи"
            subtitle="Как это устройство сейчас достаёт сервер"
            right={<Text style={{ color: theme.textPrimary, fontSize: 13, fontWeight: '600' }}>{connection}</Text>}
          />
          <SettingsDivider />
          <SettingsRow
            icon="time-outline"
            title="Последняя успешная связь"
            subtitle="Последний удачный опрос Hub (обновляется каждые 30 с)"
            right={
              <Text style={{ color: theme.textSecondary, fontSize: 13 }}>
                {formatClock(health.dataUpdatedAt)}
              </Text>
            }
          />
        </GlassCard>
        <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17, marginTop: 8, paddingHorizontal: 4 }}>
          Показан только сервер, к которому подключён клиент. Остальные узлы кластера проверяет
          сам Hub; с телефона их адреса неизвестны.
        </Text>
      </SettingsSection>

      {/* ------------------------------------------------- статистика ---- */}
      <SettingsSection title="Сеть" delay={40}>
        <GlassCard>
          {stats.isLoading ? (
            <SettingsRow icon="cloud-outline" title="Статистика" subtitle="Запрашиваем у Hub…" />
          ) : stats.isError ? (
            <SettingsRow
              icon="cloud-offline-outline"
              title="Статистика недоступна"
              subtitle="Hub не отдал /v1/stats — статус выше всё равно актуален"
            />
          ) : (
            <>
              <SettingsRow
                icon="people-outline"
                title="Пользователи"
                subtitle="Активные аккаунты"
                right={<Text style={{ color: theme.textPrimary, fontSize: 13, fontWeight: '700' }}>{formatNumber(stats.data?.users ?? 0)}</Text>}
              />
              <SettingsDivider />
              <SettingsRow
                icon="cube-outline"
                title="Узлы хранения"
                subtitle="Онлайн из всех"
                right={
                  <Text style={{ color: theme.textPrimary, fontSize: 13, fontWeight: '700' }}>
                    {stats.data?.nodes.online ?? 0} / {stats.data?.nodes.total ?? 0}
                  </Text>
                }
              />
              <SettingsDivider />
              <SettingsRow
                icon="chatbubbles-outline"
                title="Сообщения"
                subtitle={`${formatNumber(stats.data?.objects ?? 0)} объектов в хранилище`}
                right={<Text style={{ color: theme.textPrimary, fontSize: 13, fontWeight: '700' }}>{formatNumber(stats.data?.messages ?? 0)}</Text>}
              />
            </>
          )}
        </GlassCard>
      </SettingsSection>

      {health.isError ? (
        <Pressable
          onPress={() => void health.refetch()}
          accessibilityRole="button"
          accessibilityLabel="Повторить проверку Hub"
          style={({ pressed }) => [
            styles.retry,
            { borderColor: theme.line, backgroundColor: pressed ? theme.surfacePressed : theme.surface },
          ]}
        >
          <Ionicons name="refresh-outline" size={16} color={theme.accent} />
          <Text style={{ color: theme.accent, fontSize: 13, fontWeight: '700' }}>Проверить ещё раз</Text>
        </Pressable>
      ) : null}
    </>
  );
}

export default function ClusterScreen() {
  return (
    <SettingsPage
      title="Сервер и сеть"
      subtitle="Живой статус Hub, к которому подключено устройство"
      right={<ClusterRefresh />}
    >
      <ClusterContent />
    </SettingsPage>
  );
}

/** Кнопка обновления в шапке: переиспользует refetch обеих карточек. */
function ClusterRefresh() {
  const queryClient = useQueryClient();
  return (
    <HeaderIconButton
      icon="refresh-outline"
      label="Обновить статус"
      onPress={() => {
        void queryClient.invalidateQueries({ queryKey: ['cluster'] });
      }}
    />
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 },
  dot: { width: 12, height: 12, borderRadius: 6 },
  retry: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 12,
  },
});
