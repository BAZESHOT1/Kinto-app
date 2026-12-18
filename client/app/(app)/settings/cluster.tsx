/**
 * «Сервер и сеть»: живой статус всего флота серверов.
 *
 * Честность и приватность:
 *  - клиент знает только свой base URL, поэтому Hub сам опрашивает соседей и
 *    отдаёт санитизированный ответ GET /v1/status/fleet: без адресов, доменов и
 *    имён узлов, только нейтральные метки «Сервер 1..N»;
 *  - по каждому серверу: Hub (онлайн, версия, задержка), база (роль, состояние,
 *    лаг реплики), Patroni (версия, число узлов, виден ли лидер), сборщик;
 *  - «видимость» - честная локальная точка зрения: что ЭТОТ Hub видит у соседей;
 *  - «доступ» - какие серверы сейчас отвечают пользователю через общий адрес;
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
  stopped: 'остановлена',
  unknown: 'неизвестно',
};

/** ISO-код страны -> эмодзи-флаг (региональные индикаторы). Пусто, если код неверный. */
function flagEmoji(countryCode?: string | null): string {
  const code = (countryCode ?? '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) return '';
  return String.fromCodePoint(...Array.from(code, (ch) => 0x1f1e6 + ch.charCodeAt(0) - 65));
}

/** Подпись локации: флаг + город (или страна). Неизвестная локация - пустая строка. */
function locationText(location?: FleetServerStatus['location']): string {
  if (!location) return '';
  const flag = flagEmoji(location.countryCode);
  const label = location.city?.trim() || location.country?.trim() || '';
  if (label) return flag ? `${flag} ${label}` : label;
  return flag;
}

/** Маленький чип локации: флаг и город, без IP и домена. */
function LocationChip({ location }: { location?: FleetServerStatus['location'] }) {
  const theme = useTheme();
  const text = locationText(location);
  if (!text) return null;
  return (
    <View style={[styles.locationChip, { backgroundColor: theme.surfacePressed }]}>
      <Text numberOfLines={1} style={{ color: theme.textSecondary, fontSize: 9.5, fontWeight: '800', letterSpacing: 0.3 }}>
        {text}
      </Text>
    </View>
  );
}

function dbTone(server: FleetServerStatus): Tone {
  if (!server.db) return 'idle';
  if (server.db.state === 'lagging') return 'warn';
  if (server.db.role === 'leader') return 'ok';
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

function patroniTone(server: FleetServerStatus): Tone {
  const db = server.db;
  if (!db) return 'idle';
  if (db.seesLeader === false) return 'warn';
  if (db.patroniVersion || db.clusterMembers !== null) return 'ok';
  return 'idle';
}

function patroniValue(server: FleetServerStatus): string {
  const db = server.db;
  if (!db) return 'нет данных';
  const parts: string[] = [];
  if (db.patroniVersion) parts.push(`v${db.patroniVersion}`);
  if (db.clusterMembers !== null && db.clusterMembers !== undefined) parts.push(`${db.clusterMembers} узл.`);
  if (db.seesLeader === true) parts.push('лидер виден');
  else if (db.seesLeader === false) parts.push('лидера не видит');
  return parts.length ? parts.join(' · ') : 'нет данных';
}

function builderTone(builder: FleetServerStatus['builder']): Tone {
  if (builder === null || builder === undefined) return 'idle';
  if (!builder.available) return 'bad';
  return builder.queue.active > 0 ? 'warn' : 'ok';
}

function builderValue(builder: FleetServerStatus['builder']): string {
  if (builder === null || builder === undefined) return 'нет данных';
  if (!builder.available) return 'недоступен';
  return `${builder.queue.active} в работе · ${builder.queue.queued} ждут`;
}

function builderSubtitle(builder: FleetServerStatus['builder']): string {
  if (builder === null || builder === undefined) return 'Сборщик этого сервера не сообщил о себе';
  if (!builder.available) return 'Сборщик этого сервера не отвечает';
  return builder.boards.length ? builder.boards.join(', ') : 'Платы не сообщены';
}

function stateTone(server: FleetServerStatus): Tone {
  switch (server.state) {
    case 'ok':
      return 'ok';
    case 'warn':
      return 'warn';
    case 'bad':
      return 'bad';
    default:
      return server.hub.online === false ? 'bad' : 'idle';
  }
}

function ServerCard({ server }: { server: FleetServerStatus }) {
  const theme = useTheme();
  const roleTone = dbTone(server);
  const roleLabel = server.db?.role === 'leader' ? 'ЛИДЕР БД' : server.db?.role === 'replica' ? 'РЕПЛИКА' : 'СЕРВЕР';
  return (
    <GlassCard style={styles.card}>
      <View style={styles.cardHead}>
        <View style={[styles.dot, { backgroundColor: toneColor(theme, stateTone(server)) }]} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={{ color: theme.textPrimary, fontSize: 15, fontWeight: '800' }}>
            {server.label}
          </Text>
          <LocationChip location={server.location} />
        </View>
        {server.current ? (
          <View style={[styles.roleChip, { backgroundColor: theme.accentSoft }]}>
            <Text style={{ color: theme.accent, fontSize: 9.5, fontWeight: '800', letterSpacing: 0.4 }}>
              ВАШ СЕРВЕР
            </Text>
          </View>
        ) : (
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
        )}
      </View>
      <SettingsDivider />
      <FleetRow icon="server-outline" title="Hub" subtitle="Версия и время ответа" tone={hubTone(server)} value={hubValue(server)} />
      <SettingsDivider />
      <FleetRow
        icon="layers-outline"
        title="База данных"
        subtitle="Роль, состояние и лаг репликации"
        tone={dbTone(server)}
        value={dbValue(server)}
      />
      <SettingsDivider />
      <FleetRow
        icon="git-network-outline"
        title="Patroni"
        subtitle="REST-статус узла и кластера"
        tone={patroniTone(server)}
        value={patroniValue(server)}
      />
      <SettingsDivider />
      <FleetRow
        icon="hardware-chip-outline"
        title="Сборщик"
        subtitle={builderSubtitle(server.builder)}
        tone={builderTone(server.builder)}
        value={builderValue(server.builder)}
      />
    </GlassCard>
  );
}

function SessionCard({ data }: { data: FleetStatus }) {
  const current = data.session?.current ?? data.servers.find((s) => s.current)?.label ?? 'Сервер 1';
  const currentServer = data.servers.find((s) => s.current) ?? data.servers.find((s) => s.label === current) ?? null;
  const currentLocation = locationText(currentServer?.location);
  const total = data.servers.length;
  // Старый Hub мог не прислать access: честно выводим его из статусов серверов.
  const available = data.access?.available ?? data.servers.filter((s) => s.hub.online === true && s.state !== 'warn').map((s) => s.label);
  const degraded = data.access?.degraded ?? data.servers.filter((s) => s.hub.online === true && s.state === 'warn').map((s) => s.label);
  const unavailable = data.access?.unavailable ?? data.servers.filter((s) => s.hub.online !== true).map((s) => s.label);
  const reachable = available.length + degraded.length;
  const accessTone: Tone = reachable === total ? 'ok' : reachable > 0 ? 'warn' : 'bad';
  return (
    <GlassCard style={styles.card}>
      <FleetRow
        icon="phone-portrait-outline"
        title="Ваш сервер"
        subtitle="Обслуживает текущую сессию"
        tone="ok"
        value={currentLocation ? `${current} · ${currentLocation}` : current}
      />
      <SettingsDivider />
      <FleetRow
        icon="lock-open-outline"
        title="Доступ к серверам"
        subtitle="Отвечают через общий адрес"
        tone={accessTone}
        value={`${reachable} из ${total}`}
      />
      {degraded.length ? (
        <>
          <SettingsDivider />
          <FleetRow
            icon="alert-circle-outline"
            title="С замечаниями"
            subtitle="Отвечают, но часть служб сбоит"
            tone="warn"
            value={degraded.join(', ')}
          />
        </>
      ) : null}
      {unavailable.length ? (
        <>
          <SettingsDivider />
          <FleetRow
            icon="cloud-offline-outline"
            title="Недоступны"
            subtitle="Не ответили на проверку"
            tone="bad"
            value={unavailable.join(', ')}
          />
        </>
      ) : null}
    </GlassCard>
  );
}

function visibilityTone(server: FleetServerStatus): Tone {
  const seen = server.seenFromHere;
  if (!seen) return 'idle';
  if (seen.hub && seen.db && seen.builder !== false) return 'ok';
  if (seen.hub || seen.db) return 'warn';
  return 'bad';
}

function visibilityValue(server: FleetServerStatus): string {
  const seen = server.seenFromHere;
  if (!seen) return 'нет данных';
  const mark = (v: boolean | null) => (v === null ? '–' : v ? '✓' : '✕');
  return `Hub ${mark(seen.hub)} · БД ${mark(seen.db)} · Сб. ${mark(seen.builder)}`;
}

function VisibilityCard({ data }: { data: FleetStatus }) {
  const cluster = data.dbCluster;
  const clusterValueText = cluster
    ? cluster.members === null
      ? 'Patroni не ответил'
      : `${cluster.members} узл. · лидер видят ${cluster.serversSeeingLeader}/${cluster.patroniReachable}`
    : 'нет данных';
  return (
    <GlassCard style={styles.card}>
      {data.servers.map((server, index) => (
        <React.Fragment key={server.label}>
          {index > 0 ? <SettingsDivider /> : null}
          <FleetRow
            icon="eye-outline"
            title={server.label}
            subtitle="Что этот Hub видит у соседа"
            tone={visibilityTone(server)}
            value={visibilityValue(server)}
          />
        </React.Fragment>
      ))}
      <SettingsDivider />
      <FleetRow
        icon="git-network-outline"
        title="Кластер БД"
        subtitle="Что узлы Patroni видят сами"
        tone={cluster && cluster.members !== null ? (cluster.serversSeeingLeader > 0 ? 'ok' : 'warn') : 'idle'}
        value={clusterValueText}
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

function FleetSkeleton({ cards = 2 }: { cards?: number }) {
  return (
    <>
      {Array.from({ length: cards }, (_, i) => (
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
      <SettingsSection title="Ваша сессия">
        {fleet.isLoading ? (
          <FleetSkeleton cards={1} />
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
        ) : fleet.data ? (
          <SessionCard data={fleet.data} />
        ) : null}
      </SettingsSection>

      {fleet.data ? (
        <SettingsSection title="Видимость">
          <VisibilityCard data={fleet.data} />
        </SettingsSection>
      ) : null}

      <SettingsSection title="Серверы">
        {fleet.isLoading ? (
          <FleetSkeleton />
        ) : servers.length ? (
          servers.map((server) => <ServerCard key={server.label} server={server} />)
        ) : fleet.isError ? null : (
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
          <FleetSkeleton cards={1} />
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
        «Видимость» - честная точка зрения этого Hub'а: виден ли сосед отсюда, а не из другого сервера.
        Все серверы Kinto доступны по общему адресу, поэтому «доступ» означает, какие из них сейчас отвечают.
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
  locationChip: { borderRadius: 999, paddingHorizontal: 7, paddingVertical: 1.5, alignSelf: 'flex-start', marginTop: 3, maxWidth: 150 },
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
