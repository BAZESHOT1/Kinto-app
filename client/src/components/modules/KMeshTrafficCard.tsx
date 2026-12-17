/**
 * Локальная сводка трафика через kMesh по модулям.
 *
 * Читает накопительные BLE-счётчики из trafficReport (те же, что уходят на Hub):
 * за 30 дней, сегодня, мини-бары последних 7 дней и оценка в KOIN по цене из
 * /v1/koin/me. Новых серверных запросов для агрегации нет; свои модули бесплатны.
 */
import React from 'react';
import { Text, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { api, formatKoin, koinPerMbPriceMilli, type KoinMe } from '../../data/api';
import {
  estimateKoinMilli,
  loadTrafficUsage,
  normalizeTrafficMac,
  USAGE_BAR_DAYS,
  USAGE_WINDOW_DAYS,
  type TrafficUsageDay,
} from '../../modules/trafficReport';
import { useStore } from '../../state/useStore';
import { useTheme } from '../../theme/useTheme';
import { GlassCard, SettingsSection } from '../settings/SettingsUI';
import { StatusBadge } from '../settings/SettingsWidgets';

export interface TrafficModuleRef {
  mac: string;
  mod6: string;
  name: string;
  /** Модуль принадлежит этому аккаунту: его трафик бесплатен. */
  own: boolean;
}

type Ownership = 'own' | 'foreign' | 'unknown';

const MB = 1_000_000;

/** Компактный размер для карточки: «812 КБ», «4,2 МБ», «1 234 МБ». */
export function formatTrafficMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 МБ';
  if (bytes < MB) return `${Math.max(1, Math.round(bytes / 1000))} КБ`;
  if (bytes < 10 * MB) return `${(bytes / MB).toFixed(1).replace('.', ',')} МБ`;
  return `${Math.round(bytes / MB).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} МБ`;
}

function MiniBars({ days, color, muted, label }: { days: TrafficUsageDay[]; color: string; muted: string; label: string }) {
  const max = Math.max(1, ...days.map((d) => d.up + d.down));
  return (
    <View accessible accessibilityLabel={label} style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 4, height: 30 }}>
      {days.map((d) => {
        const total = d.up + d.down;
        const height = total ? Math.max(4, Math.round((total / max) * 28)) : 2;
        return <View key={d.day} style={{ flex: 1, height, borderRadius: 3, backgroundColor: total ? color : muted }} />;
      })}
    </View>
  );
}

export function KMeshTrafficCard({ modules, mod6 }: { modules: TrafficModuleRef[]; mod6?: string }) {
  const theme = useTheme();
  const username = useStore((s) => s.session?.username);
  const usage = useQuery({
    queryKey: ['kmesh-traffic-usage'],
    queryFn: () => loadTrafficUsage(),
    refetchInterval: 10_000,
    staleTime: 5_000,
  });

  // Справочник MAC → модуль. Свой модуль важнее одноимённого чужого.
  const refs = new Map<string, TrafficModuleRef>();
  for (const m of modules) {
    const mac = normalizeTrafficMac(m.mac) ?? m.mac.toLowerCase();
    const prev = refs.get(mac);
    if (!prev || (m.own && !prev.own)) refs.set(mac, { ...m, mac });
  }
  const ownKnown = [...refs.values()].some((m) => m.own);
  const ownershipOf = (mac: string): Ownership => {
    const ref = refs.get(mac);
    if (ref) return ref.own ? 'own' : 'foreign';
    // Список своих модулей мог не загрузиться офлайн: не врём ни «свой», ни «чужой».
    return ownKnown ? 'foreign' : 'unknown';
  };

  const rows = (usage.data ?? []).filter((u) => !mod6 || u.mod6 === mod6.toLowerCase());
  const needsPrice = rows.some((u) => ownershipOf(u.mac) === 'foreign');
  const meQ = useQuery<KoinMe>({
    // Тот же ключ, что у кошелька: цена переиспользуется из кэша, когда он открыт.
    queryKey: ['koin', 'me', username],
    queryFn: () => api.koinMe(),
    enabled: Boolean(username) && needsPrice,
    staleTime: 60_000,
    retry: 1,
  });
  const price = koinPerMbPriceMilli(meQ.data);

  return (
    <SettingsSection title="Трафик через kMesh">
      <GlassCard>
        <View style={{ padding: 14, gap: 12 }}>
          {rows.length ? (
            rows.map((u, index) => {
              const ownership = ownershipOf(u.mac);
              const own = ownership === 'own';
              const name = refs.get(u.mac)?.name ?? `Модуль ${u.mod6.toUpperCase()}`;
              const estimate = own ? null : estimateKoinMilli(u.up + u.down, price);
              return (
                <View
                  key={u.mac}
                  style={{
                    gap: 5,
                    paddingTop: index ? 12 : 0,
                    borderTopWidth: index ? 1 : 0,
                    borderTopColor: theme.line,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Text style={{ flex: 1, minWidth: 0, color: theme.textPrimary, fontSize: 15, fontWeight: '700' }} numberOfLines={1}>
                      {name}
                    </Text>
                    <StatusBadge
                      text={own ? 'ваш · бесплатно' : ownership === 'foreign' ? 'чужой · по тарифу' : 'модуль'}
                      tone={own ? 'success' : 'neutral'}
                    />
                  </View>
                  <Text style={{ color: theme.textSecondary, fontSize: 13, fontVariant: ['tabular-nums'] }}>
                    {USAGE_WINDOW_DAYS} дней: ↑ {formatTrafficMb(u.up)} · ↓ {formatTrafficMb(u.down)}
                  </Text>
                  <Text style={{ color: theme.textSecondary, fontSize: 13, fontVariant: ['tabular-nums'] }}>
                    Сегодня: ↑ {formatTrafficMb(u.todayUp)} · ↓ {formatTrafficMb(u.todayDown)}
                  </Text>
                  <MiniBars
                    days={u.days}
                    color={own ? theme.success : theme.accent}
                    muted={theme.line}
                    label={`Трафик за ${USAGE_BAR_DAYS} дней: ${u.days.map((d) => `${d.day} ${formatTrafficMb(d.up + d.down)}`).join(', ')}`}
                  />
                  {own ? (
                    <Text style={{ color: theme.success, fontSize: 13, fontWeight: '600' }}>Бесплатно: ваш модуль</Text>
                  ) : estimate != null ? (
                    <Text style={{ color: theme.textPrimary, fontSize: 13, fontWeight: '600' }}>
                      ≈ {formatKoin(estimate)} за {USAGE_WINDOW_DAYS} дней
                    </Text>
                  ) : ownership === 'foreign' ? (
                    <Text style={{ color: theme.textSecondary, fontSize: 12.5 }}>
                      Тарифицируется владельцем модуля: цена в KOIN пока неизвестна.
                    </Text>
                  ) : null}
                </View>
              );
            })
          ) : (
            <Text style={{ color: theme.textSecondary, fontSize: 13.5, lineHeight: 19 }}>
              {mod6 ? 'Через этот модуль пока не было трафика.' : 'Пока нет данных: трафик появится после подключения к модулю.'}
            </Text>
          )}
          <Text style={{ color: theme.textSecondary, fontSize: 12.5, lineHeight: 17 }}>
            Ваши модули бесплатны. За трафик через чужой модуль Hub берёт цену за 1 МБ с баланса KOIN.
          </Text>
        </View>
      </GlassCard>
    </SettingsSection>
  );
}
