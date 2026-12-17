/**
 * Админ → kMesh: флот модулей (владелец, статус, батарея, прошивка, чип),
 * проблемные узлы с массовыми уведомлениями/OTA и карточка модуля.
 */
import React, { useEffect, useState } from 'react';
import { Pressable, Text, useWindowDimensions, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../data/api';
import type { AdminFleetModule } from '../../../data/api';
import { humanError } from '../../../data/queries';
import { useStore } from '../../../state/useStore';
import { useTheme } from '../../../theme/useTheme';
import { Btn } from '../../Btn';
import { CardsSkeleton } from '../../skeletons/PageSkeletons';
import { GlassCard, SettingsSection } from '../../settings/SettingsUI';
import {
  ProgressBar,
  SettingsInput,
  StatusBadge,
  SummaryGrid,
  SummaryTile,
  formatRelative,
} from '../../settings/SettingsWidgets';
import { KMeshModuleSheet } from './KMeshModuleSheet';

const PAGE = 40;
type SubTab = 'fleet' | 'problems';

function statusText(m: AdminFleetModule): string {
  if (m.blocked) return 'заблокирован';
  return m.online ? 'онлайн' : 'офлайн';
}

export function KMeshFleetPanel() {
  const theme = useTheme();
  const qc = useQueryClient();
  const { width } = useWindowDimensions();
  const cardW = width >= 1500 ? '33.33%' : width >= 900 ? '50%' : '100%';
  const toast = (kind: 'success' | 'error', message: string) => useStore.getState().pushToast({ kind, message });
  const [tab, setTab] = useState<SubTab>('fleet');
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [status, setStatus] = useState('');
  const [sort, setSort] = useState('');
  const [offset, setOffset] = useState(0);
  const [active, setActive] = useState<AdminFleetModule | null>(null);
  const [offlineMinutes, setOfflineMinutes] = useState('60');
  const [batteryMax, setBatteryMax] = useState('20');
  const [bulkConfirm, setBulkConfirm] = useState<null | 'notify' | 'ota'>(null);
  const [bulkTitle, setBulkTitle] = useState('Состояние вашего kMesh-модуля');
  const [bulkText, setBulkText] = useState('Проверьте заряд и обновите прошивку — модуль давно не выходил на связь.');
  const [bulkBusy, setBulkBusy] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebounced(search.trim());
      setOffset(0);
    }, 350);
    return () => clearTimeout(timer);
  }, [search]);

  const map = useQuery({ queryKey: ['admin-kmesh-map'], queryFn: () => api.adminKmeshMap(), refetchInterval: 20_000 });
  const fleet = useQuery({
    queryKey: ['admin-kmesh-fleet', debounced, status, sort, offset],
    queryFn: () => api.adminKmeshFleet({ q: debounced, status, sort, limit: PAGE, offset }),
    enabled: tab === 'fleet',
    placeholderData: (prev) => prev,
  });
  const problems = useQuery({
    queryKey: ['admin-kmesh-problems', offlineMinutes, batteryMax],
    queryFn: () =>
      api.adminKmeshProblems({
        offlineMinutes: Math.max(5, Number(offlineMinutes) || 60),
        batteryMax: Math.max(0, Number(batteryMax) || 20),
      }),
    enabled: tab === 'problems',
    placeholderData: (prev) => prev,
  });

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['admin-kmesh-map'] });
    void qc.invalidateQueries({ queryKey: ['admin-kmesh-fleet'] });
    void qc.invalidateQueries({ queryKey: ['admin-kmesh-problems'] });
  };

  const rows = fleet.data?.modules ?? [];
  const total = fleet.data?.total ?? 0;
  const m = map.data;

  const problemIds = (problems.data?.modules ?? [])
    .map((p) => p.moduleId)
    .filter((id): id is string => Boolean(id));

  const runBulk = async (kind: 'notify' | 'ota') => {
    if (!problemIds.length) return;
    setBulkBusy(true);
    try {
      if (kind === 'notify') {
        const r = await api.adminKmeshBulkNotify(problemIds, bulkTitle.trim(), bulkText.trim());
        toast('success', `В «Поддержку» владельцам: модулей ${r.modules}, владельцев ${r.owners}`);
      } else {
        const r = await api.adminKmeshOtaPush({ moduleIds: problemIds, reason: 'bulk problems OTA' });
        toast('success', `OTA поставлена: ${r.queued} из ${r.requested}`);
      }
      setBulkConfirm(null);
      refresh();
    } catch (e) {
      toast('error', humanError(e));
    } finally {
      setBulkBusy(false);
    }
  };

  return (
    <View>
      <SummaryGrid>
        <SummaryTile
          icon="radio-outline"
          label="Модули онлайн"
          value={m ? `${m.fleet.online}/${m.fleet.total}` : '…'}
          sub={m ? `заблокировано ${m.fleet.blocked}` : undefined}
          tone="success"
        />
        <SummaryTile
          icon="wifi-outline"
          label="Шлюзы"
          value={m ? `${m.gateways.online}/${m.gateways.total}` : '…'}
          sub={m ? `presence ${m.presence.online}` : undefined}
          tone="accent"
        />
        <SummaryTile
          icon="git-network-outline"
          label="Кластеры"
          value={m ? String(m.clusters.length) : '…'}
          sub="активные за 30 мин"
          tone="warning"
        />
        <SummaryTile
          icon="cloud-download-outline"
          label="OTA"
          value={m?.ota.targetBuild ? `#${m.ota.targetBuild}` : '—'}
          sub={m ? `активных раскаток ${m.ota.activeRollouts}` : undefined}
          tone="accent"
        />
      </SummaryGrid>

      {m ? (
        <GlassCard>
          <View style={{ padding: 12, gap: 7 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
              <Ionicons name="git-network-outline" size={15} color={theme.accent} />
              <Text style={{ color: theme.textPrimary, fontSize: 13, fontWeight: '700' }}>Карта сети</Text>
              <Text style={{ color: theme.textDisabled, fontSize: 10.5, marginLeft: 'auto' }}>{formatRelative(m.generatedAt)}</Text>
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {m.chips.map((c) => (
                <StatusBadge key={c.chip} text={`${c.chip}: ${c.count}`} tone="accent" />
              ))}
              {m.chips.length === 0 ? <Text style={{ color: theme.textSecondary, fontSize: 11.5 }}>Телеметрии узлов пока нет.</Text> : null}
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {m.clusters.slice(0, 10).map((c) => (
                <StatusBadge key={c.gatewayId} text={`GW ${c.gatewayId}: ${c.nodes} узлов`} tone="success" />
              ))}
              {m.clusters.length === 0 ? <Text style={{ color: theme.textSecondary, fontSize: 11.5 }}>Кластеры не активны за последние 30 минут.</Text> : null}
            </View>
          </View>
        </GlassCard>
      ) : null}

      <View
        style={{
          flexDirection: 'row', gap: 4, padding: 4, borderRadius: 14, borderWidth: 1,
          borderColor: theme.glassBorder, backgroundColor: theme.glass, marginBottom: 12,
        }}
      >
        {([
          { id: 'fleet' as const, label: 'Флот', icon: 'hardware-chip-outline' as const },
          { id: 'problems' as const, label: 'Проблемные узлы', icon: 'warning-outline' as const },
        ]).map((item) => {
          const activeTab = tab === item.id;
          return (
            <Pressable
              key={item.id}
              onPress={() => setTab(item.id)}
              accessibilityRole="tab"
              accessibilityState={{ selected: activeTab }}
              style={({ pressed }) => ({
                flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
                paddingVertical: 8, borderRadius: 10,
                backgroundColor: activeTab ? theme.accentSoft : pressed ? theme.surfacePressed : 'transparent',
              })}
            >
              <Ionicons name={item.icon} size={15} color={activeTab ? theme.accent : theme.textSecondary} />
              <Text style={{ color: activeTab ? theme.accent : theme.textSecondary, fontSize: 12.5, fontWeight: '700' }}>
                {item.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {tab === 'fleet' ? (
        <SettingsSection
          title="Флот модулей"
          right={
            <Text style={{ color: theme.textDisabled, fontSize: 11.5, fontWeight: '600' }}>
              {fleet.isLoading ? 'загрузка…' : `${total} модулей`}
            </Text>
          }
        >
          <SettingsInput
            value={search}
            onChangeText={setSearch}
            placeholder="Поиск: владелец, имя модуля, mod6 или MAC"
            accessibilityLabel="Поиск по флоту"
            autoCapitalize="none"
            maxLength={64}
          />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
            {[
              { id: '', label: 'Все' },
              { id: 'online', label: 'Онлайн' },
              { id: 'offline', label: 'Офлайн' },
              { id: 'blocked', label: 'Заблокированы' },
            ].map((item) => {
              const on = status === item.id;
              return (
                <Pressable
                  key={item.id || 'all'}
                  onPress={() => {
                    setStatus(item.id);
                    setOffset(0);
                  }}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  style={({ pressed }) => ({
                    paddingHorizontal: 11, paddingVertical: 7, borderRadius: 999, borderWidth: 1,
                    borderColor: on ? theme.accent : theme.line,
                    backgroundColor: on ? theme.accentSoft : pressed ? theme.surfacePressed : 'transparent',
                  })}
                >
                  <Text style={{ color: on ? theme.accent : theme.textSecondary, fontSize: 12, fontWeight: '600' }}>{item.label}</Text>
                </Pressable>
              );
            })}
            {[
              { id: '', label: 'По связи' },
              { id: 'username', label: 'По владельцу' },
              { id: 'battery', label: 'По заряду' },
            ].map((item) => {
              const on = sort === item.id;
              return (
                <Pressable
                  key={`sort-${item.id || 'seen'}`}
                  onPress={() => setSort(item.id)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  style={({ pressed }) => ({
                    paddingHorizontal: 11, paddingVertical: 7, borderRadius: 999, borderWidth: 1,
                    borderColor: on ? theme.warning : theme.line,
                    backgroundColor: on ? theme.warningSoft : pressed ? theme.surfacePressed : 'transparent',
                  })}
                >
                  <Text style={{ color: on ? theme.warning : theme.textSecondary, fontSize: 12, fontWeight: '600' }}>{item.label}</Text>
                </Pressable>
              );
            })}
          </View>

          {fleet.error ? (
            <GlassCard><View style={{ padding: 12 }}><Text style={{ color: theme.danger, fontSize: 12.5 }}>{humanError(fleet.error)}</Text></View></GlassCard>
          ) : fleet.isLoading ? (
            <CardsSkeleton count={4} />
          ) : rows.length === 0 ? (
            <GlassCard><View style={{ padding: 14 }}><Text style={{ color: theme.textSecondary, fontSize: 13 }}>Модулей не найдено.</Text></View></GlassCard>
          ) : (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -4 }}>
              {rows.map((mod) => (
                <View key={mod.moduleMac} style={{ width: cardW as never, padding: 4 }}>
                  <GlassCard style={{ marginBottom: 0, flex: 1 }}>
                    <Pressable
                      onPress={() => setActive(mod)}
                      accessibilityRole="button"
                      accessibilityLabel={`Открыть модуль ${mod.mod6}`}
                      style={({ pressed }) => ({ padding: 12, gap: 8, opacity: pressed ? 0.85 : 1 })}
                    >
                      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 9 }}>
                        <View
                          style={{
                            width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center',
                            backgroundColor: mod.blocked ? theme.dangerSoft : mod.online ? theme.successSoft : theme.surfacePressed,
                          }}
                        >
                          <Ionicons
                            name="hardware-chip-outline"
                            size={17}
                            color={mod.blocked ? theme.danger : mod.online ? theme.success : theme.textSecondary}
                          />
                        </View>
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text style={{ color: theme.textPrimary, fontSize: 14.5, fontWeight: '700' }} numberOfLines={1}>
                            {mod.mod6} · {mod.customName || mod.moduleMac}
                          </Text>
                          <Text style={{ color: theme.textSecondary, fontSize: 12, marginTop: 2 }} numberOfLines={1}>
                            @{mod.ownerUsername} · {mod.role || 'роль неизвестна'}
                          </Text>
                        </View>
                        <StatusBadge text={statusText(mod)} tone={mod.blocked ? 'danger' : mod.online ? 'success' : 'neutral'} />
                      </View>

                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        <StatusBadge text={`чип ${mod.chip}`} tone={mod.chip === 'unknown' ? 'neutral' : 'accent'} />
                        <StatusBadge text={`прошивка ${mod.firmwareVersion || mod.firmwareBuild || '—'}`} tone="neutral" />
                        {mod.gatewayId ? <StatusBadge text={`шлюз ${mod.gatewayId}`} tone="success" /> : null}
                        {mod.ownerStatus !== 'active' ? <StatusBadge text="владелец заблокирован" tone="danger" /> : null}
                        {mod.otaState === 4 ? <StatusBadge text="OTA: сбой" tone="danger" /> : null}
                      </View>

                      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <Text style={{ color: theme.textSecondary, fontSize: 11.5 }}>Заряд</Text>
                        <Text style={{ color: theme.textPrimary, fontSize: 11.5, fontWeight: '700', fontVariant: ['tabular-nums'] as never }}>
                          {mod.batteryPct === null ? '—' : `${mod.batteryPct}%`}
                        </Text>
                      </View>
                      <ProgressBar
                        pct={mod.batteryPct ?? 0}
                        tone={(mod.batteryPct ?? 100) <= 20 ? 'danger' : (mod.batteryPct ?? 100) <= 50 ? 'warning' : 'success'}
                      />
                      <Text style={{ color: theme.textDisabled, fontSize: 11.5 }} numberOfLines={2}>
                        Связь {formatRelative(mod.lastSeenAt)}
                        {mod.blockReason ? ` · причина: ${mod.blockReason}` : ''}
                      </Text>
                    </Pressable>
                  </GlassCard>
                </View>
              ))}
            </View>
          )}

          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 8 }}>
            <Btn title="Назад" size="s" variant="ghost" disabled={offset === 0 || fleet.isFetching} onPress={() => setOffset(Math.max(0, offset - PAGE))} />
            <Text style={{ color: theme.textSecondary, fontSize: 12, fontVariant: ['tabular-nums'] as never }}>
              {offset + 1}–{Math.min(offset + PAGE, total)} из {total}
            </Text>
            <Btn title="Дальше" size="s" variant="ghost" disabled={offset + PAGE >= total || fleet.isFetching} onPress={() => setOffset(offset + PAGE)} />
          </View>
        </SettingsSection>
      ) : (
        <SettingsSection
          title="Проблемные узлы"
          right={
            <Text style={{ color: theme.textDisabled, fontSize: 11.5, fontWeight: '600' }}>
              {problems.isLoading ? 'загрузка…' : `${problems.data?.totalProblems ?? 0} проблем`}
            </Text>
          }
        >
          <View style={{ flexDirection: 'row', gap: 8, marginBottom: 8 }}>
            <View style={{ flex: 1 }}>
              <SettingsInput
                value={offlineMinutes}
                onChangeText={setOfflineMinutes}
                placeholder="Офлайн, минут"
                accessibilityLabel="Порог офлайна в минутах"
                keyboardType="number-pad"
              />
            </View>
            <View style={{ flex: 1 }}>
              <SettingsInput
                value={batteryMax}
                onChangeText={setBatteryMax}
                placeholder="Заряд ниже, %"
                accessibilityLabel="Порог заряда"
                keyboardType="number-pad"
              />
            </View>
          </View>

          {problems.data ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
              <StatusBadge text={`офлайн ${problems.data.counts.offline}`} tone="danger" />
              <StatusBadge text={`заряд ${problems.data.counts.lowBattery}`} tone="warning" />
              <StatusBadge text={`старая прошивка ${problems.data.counts.outdated}`} tone="accent" />
              <StatusBadge text={`OTA сбой ${problems.data.counts.otaFailed}`} tone="danger" />
              <StatusBadge text={`бан ${problems.data.counts.blocked}`} tone="neutral" />
              <StatusBadge text={`проверено ${problems.data.scanned}`} tone="neutral" />
            </View>
          ) : null}

          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
            <Btn
              title={`Уведомить (${problemIds.length})`}
              size="s"
              variant="ghost"
              disabled={!problemIds.length}
              onPress={() => setBulkConfirm('notify')}
            />
            <Btn
              title={`OTA всем (${problemIds.length})`}
              size="s"
              variant="primary"
              disabled={!problemIds.length}
              onPress={() => setBulkConfirm('ota')}
            />
          </View>

          {bulkConfirm ? (
            <GlassCard>
              <View style={{ padding: 12, gap: 8 }}>
                <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '700' }}>
                  {bulkConfirm === 'notify'
                    ? 'Массовое сообщение владельцам в чат «Поддержка»'
                    : 'OTA на все проблемные модули'}
                </Text>
                {bulkConfirm === 'notify' ? (
                  <>
                    <SettingsInput value={bulkTitle} onChangeText={setBulkTitle} placeholder="Заголовок" accessibilityLabel="Заголовок уведомления" maxLength={80} />
                    <SettingsInput value={bulkText} onChangeText={setBulkText} placeholder="Текст" accessibilityLabel="Текст уведомления" maxLength={500} multiline />
                  </>
                ) : (
                  <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17 }}>
                    Будет поставлена OTA последней готовой app-сборки на {problemIds.length} модулей. Владельцы получат уведомление.
                  </Text>
                )}
                <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
                  <Btn title="Отмена" size="s" variant="ghost" onPress={() => setBulkConfirm(null)} />
                  <Btn
                    title="Подтвердить"
                    size="s"
                    variant={bulkConfirm === 'ota' ? 'primary' : 'danger'}
                    loading={bulkBusy}
                    onPress={() => void runBulk(bulkConfirm)}
                  />
                </View>
              </View>
            </GlassCard>
          ) : null}

          {problems.error ? (
            <GlassCard><View style={{ padding: 12 }}><Text style={{ color: theme.danger, fontSize: 12.5 }}>{humanError(problems.error)}</Text></View></GlassCard>
          ) : problems.isLoading ? (
            <CardsSkeleton count={3} />
          ) : (problems.data?.modules ?? []).length === 0 ? (
            <GlassCard><View style={{ padding: 14 }}><Text style={{ color: theme.textSecondary, fontSize: 13 }}>Проблем не найдено.</Text></View></GlassCard>
          ) : (
            (problems.data?.modules ?? []).map((p) => (
              <GlassCard key={p.moduleMac} style={{ marginBottom: 8 }}>
                <Pressable onPress={() => setActive(p)} style={({ pressed }) => ({ padding: 12, gap: 7, opacity: pressed ? 0.85 : 1 })}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Ionicons name="warning-outline" size={17} color={theme.warning} />
                    <Text style={{ flex: 1, color: theme.textPrimary, fontSize: 13.5, fontWeight: '700' }} numberOfLines={1}>
                      {p.mod6} · @{p.ownerUsername}
                    </Text>
                    <StatusBadge text={p.chip} tone="neutral" />
                    <StatusBadge text={formatRelative(p.lastSeenAt)} tone="neutral" />
                  </View>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {p.reasons.map((r) => (
                      <StatusBadge key={r.code} text={r.label} tone={r.severity === 'high' ? 'danger' : r.severity === 'medium' ? 'warning' : 'neutral'} />
                    ))}
                  </View>
                </Pressable>
              </GlassCard>
            ))
          )}
        </SettingsSection>
      )}

      <KMeshModuleSheet module={active} onClose={() => setActive(null)} onChanged={refresh} />
    </View>
  );
}
