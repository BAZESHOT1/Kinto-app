/**
 * Koin → пользователи: поиск, пагинация, сортировка по балансу и карточка
 * аккаунта с ledger, эскроу, чеками и админ-коррекцией баланса.
 */
import React, { useEffect, useState } from 'react';
import { Pressable, Text, useWindowDimensions, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, formatKoin } from '../../../data/api';
import { humanError } from '../../../data/queries';
import { useTheme } from '../../../theme/useTheme';
import { Btn } from '../../Btn';
import { CardsSkeleton } from '../../skeletons/PageSkeletons';
import { GlassCard, SettingsSection } from '../../settings/SettingsUI';
import { SettingsInput, StatusBadge, SummaryGrid, SummaryTile, formatRelative } from '../../settings/SettingsWidgets';
import { KoinUserSheet } from './KoinUserSheet';

const PAGE = 30;
const SORTS: { id: string; label: string }[] = [
  { id: 'balance_desc', label: 'Баланс ↓' },
  { id: 'balance_asc', label: 'Баланс ↑' },
  { id: 'username', label: 'Имя' },
  { id: 'created', label: 'Новые' },
];

export function KoinUsersPanel() {
  const theme = useTheme();
  const qc = useQueryClient();
  const { width } = useWindowDimensions();
  const cardW = width >= 1500 ? '33.33%' : width >= 900 ? '50%' : '100%';
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [sort, setSort] = useState('balance_desc');
  const [status, setStatus] = useState('');
  const [offset, setOffset] = useState(0);
  const [active, setActive] = useState<string | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebounced(search.trim());
      setOffset(0);
    }, 350);
    return () => clearTimeout(timer);
  }, [search]);

  const stats = useQuery({ queryKey: ['admin-koin-stats'], queryFn: () => api.adminKoinStats() });
  const list = useQuery({
    queryKey: ['admin-koin-users', debounced, sort, status, offset],
    queryFn: () => api.adminUserBalances({ q: debounced, sort, status, limit: PAGE, offset }),
    placeholderData: (prev) => prev,
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['admin-koin-users'] });
    void qc.invalidateQueries({ queryKey: ['admin-koin-stats'] });
  };
  const users = list.data?.users ?? [];
  const total = list.data?.total ?? 0;
  const s = stats.data;

  return (
    <View>
      <SummaryGrid>
        <SummaryTile
          icon="cash-outline"
          label="Денежная масса"
          value={s ? formatKoin(s.totalSupplyMilli) : '…'}
          sub="счета + эскроу + чеки"
        />
        <SummaryTile
          icon="wallet-outline"
          label="На счетах"
          value={s ? formatKoin(s.balancesMilli) : '…'}
          sub={s ? `${s.accountsCount} счетов` : undefined}
          tone="success"
        />
        <SummaryTile
          icon="lock-closed-outline"
          label="В эскроу и чеках"
          value={s ? formatKoin(s.escrowHeldMilli + s.checkEscrowMilli) : '…'}
          sub={s ? `эскроу ${formatKoin(s.escrowHeldMilli)} · чеки ${formatKoin(s.checkEscrowMilli)}` : undefined}
          tone="warning"
        />
        <SummaryTile
          icon="flash-outline"
          label="Трафик за сегодня"
          value={s ? formatKoin(s.trafficChargedTodayMilli) : '…'}
          sub={s ? `продаж модулей: ${s.salesCount}` : undefined}
          tone="accent"
        />
      </SummaryGrid>

      <SettingsSection
        title="Балансы пользователей"
        right={
          <Text style={{ color: theme.textDisabled, fontSize: 11.5, fontWeight: '600' }}>
            {list.isLoading ? 'загрузка…' : `${total} аккаунтов`}
          </Text>
        }
      >
        <SettingsInput
          value={search}
          onChangeText={setSearch}
          placeholder="Поиск по username, email или имени"
          accessibilityLabel="Поиск пользователей по балансу"
          autoCapitalize="none"
          maxLength={64}
        />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
          {SORTS.map((item) => {
            const activeSort = sort === item.id;
            return (
              <Pressable
                key={item.id}
                onPress={() => setSort(item.id)}
                accessibilityRole="button"
                accessibilityState={{ selected: activeSort }}
                style={({ pressed }) => ({
                  paddingHorizontal: 11,
                  paddingVertical: 7,
                  borderRadius: 999,
                  borderWidth: 1,
                  borderColor: activeSort ? theme.accent : theme.line,
                  backgroundColor: activeSort ? theme.accentSoft : pressed ? theme.surfacePressed : 'transparent',
                })}
              >
                <Text style={{ color: activeSort ? theme.accent : theme.textSecondary, fontSize: 12, fontWeight: '600' }}>
                  {item.label}
                </Text>
              </Pressable>
            );
          })}
          {[
            { id: '', label: 'Все' },
            { id: 'active', label: 'Активные' },
            { id: 'suspended', label: 'Замороженные' },
          ].map((item) => {
            const activeStatus = status === item.id;
            return (
              <Pressable
                key={item.id || 'all'}
                onPress={() => {
                  setStatus(item.id);
                  setOffset(0);
                }}
                accessibilityRole="button"
                accessibilityState={{ selected: activeStatus }}
                style={({ pressed }) => ({
                  paddingHorizontal: 11,
                  paddingVertical: 7,
                  borderRadius: 999,
                  borderWidth: 1,
                  borderColor: activeStatus ? theme.warning : theme.line,
                  backgroundColor: activeStatus ? theme.warningSoft : pressed ? theme.surfacePressed : 'transparent',
                })}
              >
                <Text style={{ color: activeStatus ? theme.warning : theme.textSecondary, fontSize: 12, fontWeight: '600' }}>
                  {item.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {list.error ? (
          <GlassCard>
            <View style={{ padding: 12 }}>
              <Text style={{ color: theme.danger, fontSize: 12.5 }}>{humanError(list.error)}</Text>
            </View>
          </GlassCard>
        ) : list.isLoading ? (
          <CardsSkeleton count={4} />
        ) : users.length === 0 ? (
          <GlassCard>
            <View style={{ padding: 14 }}>
              <Text style={{ color: theme.textSecondary, fontSize: 13 }}>Пользователи не найдены.</Text>
            </View>
          </GlassCard>
        ) : (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -4 }}>
            {users.map((u) => {
              const blocked = u.status !== 'active';
              return (
                <View key={u.id} style={{ width: cardW as never, padding: 4 }}>
                  <GlassCard style={{ marginBottom: 0, flex: 1 }}>
                    <Pressable
                      onPress={() => setActive(u.id)}
                      accessibilityRole="button"
                      accessibilityLabel={`Открыть ${u.username}`}
                      style={({ pressed }) => ({ padding: 12, gap: 8, opacity: pressed ? 0.85 : 1 })}
                    >
                      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 9 }}>
                        <View
                          style={{
                            width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center',
                            backgroundColor: blocked ? theme.dangerSoft : theme.successSoft,
                          }}
                        >
                          <Ionicons name="person-outline" size={17} color={blocked ? theme.danger : theme.success} />
                        </View>
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text style={{ color: theme.textPrimary, fontSize: 14.5, fontWeight: '700' }} numberOfLines={1}>
                            @{u.username}
                          </Text>
                          <Text style={{ color: theme.textSecondary, fontSize: 12, marginTop: 2 }} numberOfLines={1}>
                            {u.email}
                          </Text>
                        </View>
                        <StatusBadge text={blocked ? 'заморожен' : 'активен'} tone={blocked ? 'danger' : 'success'} />
                      </View>

                      <Text style={{ color: theme.textPrimary, fontSize: 20, fontWeight: '800', fontVariant: ['tabular-nums'] as never }}>
                        {formatKoin(u.balanceMilli)}
                      </Text>

                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        <StatusBadge text={`эскроу ${formatKoin(u.escrowHeldMilli)}`} tone={u.escrowHeldMilli ? 'warning' : 'neutral'} />
                        <StatusBadge text={`чеки ${formatKoin(u.checkHeldMilli)}`} tone={u.checkHeldMilli ? 'warning' : 'neutral'} />
                        <StatusBadge text={`модулей ${u.modulesCount}`} tone={u.modulesCount ? 'accent' : 'neutral'} />
                        <StatusBadge text={u.role} tone={u.role === 'admin' ? 'accent' : 'neutral'} />
                      </View>

                      <Text style={{ color: theme.textDisabled, fontSize: 11.5 }}>
                        Был(а) {formatRelative(u.lastSeenAt)}
                      </Text>
                    </Pressable>
                  </GlassCard>
                </View>
              );
            })}
          </View>
        )}

        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 8 }}>
          <Btn
            title="Назад"
            size="s"
            variant="ghost"
            onPress={() => setOffset(Math.max(0, offset - PAGE))}
            disabled={offset === 0 || list.isFetching}
          />
          <Text style={{ color: theme.textSecondary, fontSize: 12, fontVariant: ['tabular-nums'] as never }}>
            {offset + 1}–{Math.min(offset + PAGE, total)} из {total}
          </Text>
          <Btn
            title="Дальше"
            size="s"
            variant="ghost"
            onPress={() => setOffset(offset + PAGE)}
            disabled={offset + PAGE >= total || list.isFetching}
          />
        </View>
      </SettingsSection>

      <KoinUserSheet userId={active} onClose={() => setActive(null)} onChanged={refresh} />
    </View>
  );
}
