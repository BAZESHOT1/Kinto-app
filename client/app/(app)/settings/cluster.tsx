/**
 * «Сервер и сеть»: живой статус всего флота серверов.
 *
 * Честность и приватность:
 *  - клиент знает только свой base URL, поэтому Hub сам опрашивает соседей и
 *    отдаёт санитизированный ответ GET /v1/status/fleet: без адресов, доменов и
 *    имён узлов, только нейтральные метки «Сервер 1..N»;
 *  - по каждому серверу: Hub (онлайн, версия, задержка), база (роль, состояние,
 *    лаг реплики в МБ); отдельно — сборщик прошивок (доступен, платы, очередь);
 *  - опрос идёт только пока экран в фокусе и приложение активно (15 с);
 *    кнопка в шапке обновляет вручную.
 */
import React from 'react';
import { AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useIsFocused } from '@react-navigation/native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTheme } from '../../../src/theme/useTheme';
import { GlassCard, SettingsPage, SettingsSection } from '../../../src/components/settings/SettingsUI';
import { HeaderIconButton, SettingsDivider } from '../../../src/components/settings/SettingsWidgets';
import { SkeletonBlock } from '../../../src/components/skeletons/Skeleton';
import { api, type FleetServerStatus, type FleetStatus } from '../../../src/data/api';

type Tone = 'ok' | 'warn' | 'bad' | 'idle';

function toneColor(theme: ReturnType<typeof useTheme>, tone: Tone): string {
  switch (tone) {
    case 'ok':
      return theme.success;
    case 'warn':
      return theme.warning;
    case 'bad':
      return theme.danger;
    default:
      return theme.textDisabled;
  }
}

/** Цветная точка статуса: единственный «светофор» строки. */
function StatusDot({ tone }: { tone: Tone }) {
  const theme = useTheme();
  return <View style={[styles.dot, { backgroundColor: toneColor(theme, tone) }]} />;
}

/** Строка карточки: иконка, подпись и значение с цветной точкой. */
function FleetRow({
  icon,
  title,
  subtitle,
  tone,
  value,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  subtitle?: string;
  tone: Tone;
  value: string;
}) {
  const theme = useTheme();
  return (
    <View style={styles.row}>
      <View style={[styles.rowIcon, { backgroundColor: theme.accentSoft }]}>
        <Ionicons name={icon} size={16} color={theme.accent} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: theme.textPrimary, fontSize: 14, fontWeight: '600' }}>
          {title}
        </Text>
        {subtitle ? (
          <Text numberOfLines={2} style={{ color: theme.textSecondary, fontSize: 11.5, marginTop: 1.5 }}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      <View style={styles.valueWrap}>
        <StatusDot tone={tone} />
        <Text numberOfLines={2} style={{ color: theme.textPrimary, fontSize: 12.5, fontWeight: '700', flexShrink: 1 }}>
          {value}
        </Text>
      </View>
    </View>
  );
}

const DB_STATE: Record<string, string> = {
  primary: 'основная',
  streaming: 'поток',
  lagging: 'отстаёт',
  running: 'работает',
  unknown: 'неизвестно',
};

function dbTone(server: FleetServerStatus): Tone {
  if (!server.db) return 'idle';
  if (server.db.role === 'leader') return 'ok';
  if (server.db.state === 'lagging') return 'warn';
  if (server.db.role === 'replica') return 'ok';
  return 'idle';
}

function dbValue(server: FleetServerStatus): string {
  const db = server.db;
  if (!db) return 'нет данных';
  const role = db.role === 'leader' ? 'лидер' : db.role === 'replica' ? 'реплика' : db.role || 'роль?';
  const state = DB_STATE[db.state] ?? db.state;
  // Лаг показываем только реплике: у лидера он всегда нулевой и только шумит.
  const lag = db.role === 'replica' && db.lagMb !== null ? ` · лаг ${db.lagMb} МБ` : '';
  return `${role} · ${state}${lag}`;
}

function hubTone(server: FleetServerStatus): Tone {
  if (server.hub.online === null) return 'idle';
  return server.hub.online ? 'ok' : 'bad';
}

function hubValue(server: FleetServerStatus): string {
  if (server.hub.online === null) return 'не проверялся';
  if (!server.hub.online) return 'недоступен';
  const parts = [
    server.hub.version ? `v${server.hub.version}` : null,
    server.hub.latencyMs !== null ? `${server.hub.latencyMs} мс` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'онлайн';
}

function ServerCard({ server }: { server: FleetServerStatus }) {
  const theme = useTheme();
  const roleTone = dbTone(server);
  const roleLabel = server.db?.role === 'leader' ? 'ЛИДЕР БД' : server.db?.role === 'replica' ? 'РЕПЛИКА' : 'СЕРВЕР';
  return (
    <GlassCard style={styles.card}>
      <View style={styles.cardHead}>
        <View style={[styles.dot, { backgroundColor: toneColor(theme, hubTone(server)) }]} />
        <Text numberOfLines={1} style={{ color: theme.textPrimary, fontSize: 15, fontWeight: '800', flex: 1 }}>
          {server.label}
        </Text>
        <View
          style={[
            styles.roleChip,
            { backgroundColor: roleTone === 'ok' ? theme.accentSoft : theme.surfacePressed },
          ]}
        >
          <Text
            style={{
              color: roleTone === 'ok' ? theme.accent : theme.textSecondary,
              fontSize: 9.5,
              fontWeight: '800',
              letterSpacing: 0.4,
            }}
          >
            {roleLabel}
          </Text>
        </View>
      </View>
      <SettingsDivider />
      <FleetRow
        icon="server-outline"
        title="Hub"
        subtitle="Версия и время ответа"
        tone={hubTone(server)}
        value={hubValue(server)}
      />
      <SettingsDivider />
      <FleetRow
        icon="layers-outline"
        title="База данных"
        subtitle="Роль, состояние и лаг репликации"
        tone={dbTone(server)}
        value={dbValue(server)}
      />
    </GlassCard>
  );
}

function BuilderCard({ builder }: { builder: FleetStatus['builder'] }) {
  const theme = useTheme();
  const boards = builder.boards.length ? builder.boards.join(', ') : 'нет данных';
  return (
    <GlassCard style={styles.card}>
      <View style={styles.cardHead}>
        <View style={[styles.dot, { backgroundColor: toneColor(theme, builder.available ? 'ok' : 'bad') }]} />
        <Text numberOfLines={1} style={{ color: theme.textPrimary, fontSize: 15, fontWeight: '800', flex: 1 }}>
          Сборщик прошивок
        </Text>
        <Text style={{ color: theme.textSecondary, fontSize: 11.5, fontWeight: '700' }}>
          {builder.available ? 'ДОСТУПЕН' : 'НЕДОСТУПЕН'}
        </Text>
      </View>
      <SettingsDivider />
      <FleetRow
        icon="hardware-chip-outline"
        title="Платы"
        subtitle="Чипы, которые умеет собирать флот"
        tone={builder.boards.length ? 'ok' : 'idle'}
        value={boards}
      />
      <SettingsDivider />
      <FleetRow
        icon="layers-outline"
        title="Очередь"
        subtitle="Активные сборки и ожидающие"
        tone={builder.queue.active > 0 ? 'warn' : builder.available ? 'ok' : 'bad'}
        value={`${builder.queue.active} в работе · ${builder.queue.queued} ждут`}
      />
    </GlassCard>
  );
}

function FleetSkeleton() {
  return (
    <>
      {[0, 1].map((i) => (
        <GlassCard key={i} style={styles.card}>
          <View style={{ padding: 14, gap: 10 }}>
            <SkeletonBlock width="36%" height={14} radius={7} />
            <SkeletonBlock width="74%" height={11} radius={6} />
            <SkeletonBlock width="58%" height={11} radius={6} />
          </View>
        </GlassCard>
      ))}
    </>
  );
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

  const fleet = useQuery({
    queryKey: ['cluster', 'fleet'],
    queryFn: () => api.fleetStatus(),
    enabled: visible,
    refetchInterval: visible ? 15_000 : false,
    retry: 1,
    staleTime: 10_000,
  });

  const servers = fleet.data?.servers ?? [];

  return (
    <>
      <SettingsSection title="Серверы">
        {fleet.isLoading ? (
          <FleetSkeleton />
        ) : fleet.isError && !fleet.data ? (
          <GlassCard style={styles.card}>
            <View style={styles.state}>
              <Ionicons name="cloud-offline-outline" size={26} color={theme.warning} />
              <Text style={{ color: theme.textPrimary, fontSize: 14, fontWeight: '700' }}>Статус недоступен</Text>
              <Text style={{ color: theme.textSecondary, fontSize: 12.5, textAlign: 'center', lineHeight: 17 }}>
                Hub не ответил на запрос статуса. Проверьте соединение и повторите.
              </Text>
              <Pressable
                onPress={() => void fleet.refetch()}
                accessibilityRole="button"
                accessibilityLabel="Повторить запрос статуса"
                style={({ pressed }) => [
                  styles.retry,
                  { borderColor: theme.line, backgroundColor: pressed ? theme.surfacePressed : theme.surface },
                ]}
              >
                <Ionicons name="refresh-outline" size={16} color={theme.accent} />
                <Text style={{ color: theme.accent, fontSize: 13, fontWeight: '700' }}>Повторить</Text>
              </Pressable>
            </View>
          </GlassCard>
        ) : servers.length ? (
          servers.map((server) => <ServerCard key={server.label} server={server} />)
        ) : (
          <GlassCard style={styles.card}>
            <View style={styles.state}>
              <Ionicons name="server-outline" size={26} color={theme.textDisabled} />
              <Text style={{ color: theme.textSecondary, fontSize: 12.5, textAlign: 'center' }}>
                Hub не вернул ни одного сервера.
              </Text>
            </View>
          </GlassCard>
        )}
      </SettingsSection>

      <SettingsSection title="Сборщик прошивок">
        {fleet.isLoading ? (
          <FleetSkeleton />
        ) : fleet.data ? (
          <BuilderCard builder={fleet.data.builder} />
        ) : (
          <GlassCard style={styles.card}>
            <View style={styles.state}>
              <Text style={{ color: theme.textSecondary, fontSize: 12.5 }}>Данных о сборщике нет.</Text>
            </View>
          </GlassCard>
        )}
      </SettingsSection>

      <Text style={[styles.note, { color: theme.textSecondary }]}>
        Адреса серверов не показываются: Hub проверяет весь флот сам и отдаёт только версии, роли и цифры.
        Список обновляется каждые 15 секунд, пока экран открыт и приложение активно.
        {fleet.data?.checkedAt ? ` Проверено: ${new Date(fleet.data.checkedAt).toLocaleTimeString('ru-RU')}.` : ''}
      </Text>
    </>
  );
}

export default function ClusterScreen() {
  return (
    <SettingsPage
      title="Сервер и сеть"
      subtitle="Статус серверов, базы данных и сборщика прошивок"
      right={<ClusterRefresh />}
    >
      <ClusterContent />
    </SettingsPage>
  );
}

/** Кнопка обновления в шапке: перечитывает статус флота. */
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
  card: { marginBottom: 10 },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: 9, padding: 12 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 11, paddingHorizontal: 10, paddingVertical: 10, minHeight: 48 },
  rowIcon: { width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  valueWrap: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '58%' },
  dot: { width: 9, height: 9, borderRadius: 4.5 },
  roleChip: { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 },
  state: { alignItems: 'center', gap: 7, padding: 18 },
  retry: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 16,
    marginTop: 4,
  },
  note: { fontSize: 11.5, lineHeight: 16, paddingHorizontal: 4, marginTop: -4 },
});
