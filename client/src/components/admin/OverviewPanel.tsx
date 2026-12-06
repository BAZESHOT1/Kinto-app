/** Дашборд админки: ключевые показатели, нагрузка, парк прошивок, серверы звонков, последние действия. */
import React from 'react';
import { Text, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useQuery } from '@tanstack/react-query';
import * as api from '../../data/api';
import { useTheme } from '../../theme/useTheme';
import { GlassCard, SettingsSection } from '../settings/SettingsUI';
import { formatBytes, formatRelative, ProgressBar } from '../settings/SettingsWidgets';

function Kpi({ icon, label, value, sub, color, width }: {
  icon: keyof typeof Ionicons.glyphMap; label: string; value: string; sub?: string; color: string; width: number | string;
}) {
  const theme = useTheme();
  return (
    <View style={{ width: width as never, padding: 5 }}>
      <View style={{ padding: 12, borderRadius: 16, borderWidth: 1, borderColor: theme.glassBorder, backgroundColor: theme.glass, minHeight: 92 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
          <Ionicons name={icon} size={16} color={color} />
          <Text style={{ color: theme.textSecondary, fontSize: 12, fontWeight: '600', flexShrink: 1 }} numberOfLines={1}>{label}</Text>
        </View>
        <Text style={{ color: theme.textPrimary, fontSize: 26, fontWeight: '800', marginTop: 6 }}>{value}</Text>
        {sub ? <Text style={{ color: theme.textDisabled, fontSize: 11.5, marginTop: 2 }} numberOfLines={1}>{sub}</Text> : null}
      </View>
    </View>
  );
}

export function OverviewPanel({ onOpen }: { onOpen: (tab: string) => void }) {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const q = useQuery({ queryKey: ['admin', 'overview'], queryFn: () => api.api.adminOverview(), refetchInterval: 15_000 });
  const d = q.data;
  const cols = width >= 1100 ? 4 : width >= 700 ? 3 : 2;
  const w = `${100 / cols}%`;
  if (!d) {
    return <Text style={{ color: theme.textSecondary, padding: 12 }}>{q.isError ? 'Не удалось загрузить сводку' : 'Загрузка…'}</Text>;
  }
  const maxMsg = Math.max(1, ...d.messageSeries.map((x) => x.messages));
  const maxFw = Math.max(1, ...d.firmware.map((x) => x.n));
  const usedPct = d.storage.quotaBytes ? Math.min(1, d.storage.usedBytes / d.storage.quotaBytes) : 0;
  const wide = width >= 900;
  return (
    <View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -5 }}>
        <Kpi width={w} icon="people-outline" label="Аккаунты" value={String(d.users.total)} sub={`онлайн за сутки: ${d.users.active24} · +${d.users.new24} новых`} color={theme.accent} />
        <Kpi width={w} icon="chatbubbles-outline" label="Сообщения / 24 ч" value={String(d.messages.h24)} sub={`за час: ${d.messages.h1} · чатов ${d.chats.total}`} color={theme.accent} />
        <Kpi width={w} icon="call-outline" label="Звонки" value={String(d.calls.active)} sub={`активных · за сутки ${d.calls.d24}`} color={d.calls.active ? theme.success : theme.textSecondary} />
        <Kpi width={w} icon="flag-outline" label="Жалобы" value={String(d.reports.open)} sub={d.reports.open ? 'ждут решения' : 'нет открытых'} color={d.reports.open ? theme.danger : theme.success} />
        <Kpi width={w} icon="wifi-outline" label="Шлюзы kMesh" value={`${d.kmesh.gateways.online}/${d.kmesh.gateways.total}`} sub="в сети / всего" color={d.kmesh.gateways.online ? theme.success : theme.danger} />
        <Kpi width={w} icon="hardware-chip-outline" label="Модули в сети" value={`${d.kmesh.nodes.online}/${d.kmesh.nodes.total}`} sub="за 15 минут" color={theme.accent} />
        <Kpi width={w} icon="ban-outline" label="Блокировки" value={String(d.users.suspended + d.chats.blocked)} sub={`аккаунтов ${d.users.suspended} · чатов ${d.chats.blocked}`} color={theme.textSecondary} />
        <Kpi width={w} icon="server-outline" label="Хранилище" value={formatBytes(d.storage.usedBytes)} sub={`из ${formatBytes(d.storage.quotaBytes)}`} color={theme.accent} />
      </View>

      <View style={{ flexDirection: wide ? 'row' : 'column', gap: wide ? 14 : 0 }}>
        <View style={{ flex: 1 }}>
          <SettingsSection title="Сообщения за 7 дней">
            <GlassCard>
              <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8, height: 120, padding: 12 }}>
                {d.messageSeries.map((x) => (
                  <View key={x.day} style={{ flex: 1, alignItems: 'center', justifyContent: 'flex-end', height: '100%' }}>
                    <Text style={{ color: theme.textSecondary, fontSize: 10, marginBottom: 2 }}>{x.messages}</Text>
                    <View style={{ width: '70%', height: Math.max(3, (x.messages / maxMsg) * 78), borderRadius: 5, backgroundColor: theme.accent }} />
                    <Text style={{ color: theme.textDisabled, fontSize: 10, marginTop: 3 }}>{x.day.slice(8)}</Text>
                  </View>
                ))}
              </View>
              <View style={{ paddingHorizontal: 12, paddingBottom: 12 }}>
                <Text style={{ color: theme.textSecondary, fontSize: 11.5, marginBottom: 4 }}>Квота хранилища: {Math.round(usedPct * 100)}%</Text>
                <ProgressBar pct={usedPct * 100} />
              </View>
            </GlassCard>
          </SettingsSection>
        </View>
        <View style={{ flex: 1 }}>
          <SettingsSection title="Парк прошивок (в сети)" right={<Text onPress={() => onOpen('ota')} style={{ color: theme.accent, fontSize: 12.5, fontWeight: '700' }}>Обновления →</Text>}>
            <GlassCard>
              <View style={{ padding: 12, gap: 8 }}>
                {d.firmware.length === 0 ? <Text style={{ color: theme.textSecondary, fontSize: 13 }}>Модулей в сети нет</Text> : null}
                {d.firmware.map((f) => (
                  <View key={`${f.chip}-${f.build}`}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                      <Text style={{ color: theme.textPrimary, fontSize: 13, fontWeight: '600' }}>{f.chip} · сборка {f.build}</Text>
                      <Text style={{ color: theme.textSecondary, fontSize: 13 }}>{f.n}</Text>
                    </View>
                    <ProgressBar pct={(f.n / maxFw) * 100} />
                  </View>
                ))}
              </View>
            </GlassCard>
          </SettingsSection>
        </View>
      </View>

      <View style={{ flexDirection: wide ? 'row' : 'column', gap: wide ? 14 : 0 }}>
        <View style={{ flex: 1 }}>
          <SettingsSection title="Серверы звонков">
            <GlassCard>
              <View style={{ padding: 12, gap: 10 }}>
                {d.callServers.length === 0 ? <Text style={{ color: theme.textSecondary, fontSize: 13 }}>Серверы не настроены</Text> : null}
                {d.callServers.map((s) => (
                  <View key={s.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: !s.enabled ? theme.textDisabled : s.healthy ? theme.success : theme.danger }} />
                    <View style={{ flex: 1 }}>
                      <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '600' }} numberOfLines={1}>{s.domain}</Text>
                      <Text style={{ color: theme.textDisabled, fontSize: 11.5 }}>{s.region} · звонков {s.active}/{s.capacity}{s.fail_count ? ` · сбоев ${s.fail_count}` : ''}</Text>
                    </View>
                    <Text style={{ color: theme.textSecondary, fontSize: 11.5 }}>{s.last_check_at ? formatRelative(s.last_check_at) : '—'}</Text>
                  </View>
                ))}
              </View>
            </GlassCard>
          </SettingsSection>
        </View>
        <View style={{ flex: 1 }}>
          <SettingsSection title="Последние действия" right={<Text onPress={() => onOpen('audit')} style={{ color: theme.accent, fontSize: 12.5, fontWeight: '700' }}>Журнал →</Text>}>
            <GlassCard>
              <View style={{ padding: 12, gap: 8 }}>
                {d.audit.length === 0 ? <Text style={{ color: theme.textSecondary, fontSize: 13 }}>Журнал пуст</Text> : null}
                {d.audit.map((a) => (
                  <View key={a.id}>
                    <Text style={{ color: theme.textPrimary, fontSize: 12.5 }} numberOfLines={1}>{a.actor ?? 'система'} · {a.action}</Text>
                    <Text style={{ color: theme.textDisabled, fontSize: 11 }} numberOfLines={1}>{a.target} · {formatRelative(a.created_at)}</Text>
                  </View>
                ))}
              </View>
            </GlassCard>
          </SettingsSection>
        </View>
      </View>
    </View>
  );
}
