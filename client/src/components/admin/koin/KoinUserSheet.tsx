/**
 * Карточка пользователя в Koin-админке: баланс, ledger, эскроу, чеки и
 * админ-коррекция. Денежные действия подтверждаются inline-диалогом и
 * пишутся в audit_log на Hub.
 */
import React, { useEffect, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, formatKoin, parseKoinToMilli } from '../../../data/api';
import type { AdminKoinLedgerEntry } from '../../../data/api';
import { humanError } from '../../../data/queries';
import { useStore } from '../../../state/useStore';
import { useTheme } from '../../../theme/useTheme';
import { Btn } from '../../Btn';
import { GlassCard } from '../../settings/SettingsUI';
import {
  SettingsInput,
  SettingsModal,
  StatusBadge,
  formatDateTime,
  formatRelative,
  toneForStatus,
} from '../../settings/SettingsWidgets';

function parseSignedKoin(text: string): number | null {
  const t = text.trim().replace(/\s/g, '').replace(',', '.');
  if (!/^[+-]?\d+(\.\d{1,3})?$/.test(t)) return null;
  const negative = t.startsWith('-');
  const abs = parseKoinToMilli(t.replace(/^[+-]/, ''));
  if (abs === null || abs === 0) return null;
  return negative ? -abs : abs;
}

function kindLabel(kind: string): string {
  switch (kind) {
    case 'transfer_in': return 'входящий перевод';
    case 'transfer_out': return 'исходящий перевод';
    case 'service_fee': return 'комиссия';
    case 'sale_proceeds': return 'выручка продажи';
    case 'escrow_hold': return 'эскроу';
    case 'escrow_refund': return 'возврат эскроу';
    case 'admin_adjust': return 'коррекция админа';
    case 'traffic_payment': return 'оплата трафика';
    case 'traffic_earning': return 'доход за трафик';
    case 'check_hold': return 'чек создан';
    case 'check_received': return 'чек получен';
    case 'check_refund': return 'возврат чека';
    case 'welcome_bonus': return 'приветственный бонус';
    case 'install_bonus': return 'бонус установки';
    case 'uptime_reward': return 'бонус аптайма';
    default: return kind;
  }
}

export function KoinUserSheet({
  userId,
  onClose,
  onChanged,
}: {
  userId: string | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const theme = useTheme();
  const qc = useQueryClient();
  const toast = (kind: 'success' | 'error', message: string) => useStore.getState().pushToast({ kind, message });
  const detail = useQuery({
    queryKey: ['admin-koin-user', userId],
    queryFn: () => api.adminKoinUser(userId!),
    enabled: Boolean(userId),
  });
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [freezeReason, setFreezeReason] = useState('');
  const [confirm, setConfirm] = useState<
    null | { kind: 'adjust'; amount: number } | { kind: 'freeze'; frozen: boolean } | { kind: 'escrow'; escrowId: string; action: 'release' | 'refund' }
  >(null);
  const [busy, setBusy] = useState(false);
  const [extraLedger, setExtraLedger] = useState<AdminKoinLedgerEntry[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    setAmount('');
    setNote('');
    setFreezeReason('');
    setConfirm(null);
    setExtraLedger([]);
  }, [userId]);

  const u = detail.data?.user;
  const ledger = [...new Map([...(detail.data?.ledger ?? []), ...extraLedger].map((e) => [e.id, e] as const)).values()];

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['admin-koin-user', userId] });
    void qc.invalidateQueries({ queryKey: ['admin-koin-users'] });
    void qc.invalidateQueries({ queryKey: ['admin-koin-stats'] });
    onChanged();
  };

  const runAdjust = async () => {
    if (!u || confirm?.kind !== 'adjust' || !confirm.amount) return;
    setBusy(true);
    try {
      const r = await api.adminKoinAdjust(u.id, confirm.amount, note.trim());
      toast('success', `Баланс @${u.username}: ${formatKoin(r.balanceMilli)}`);
      setAmount('');
      setNote('');
      setExtraLedger([]);
      setConfirm(null);
      refresh();
    } catch (e) {
      toast('error', humanError(e));
    } finally {
      setBusy(false);
    }
  };

  const runFreeze = async () => {
    if (!u || confirm?.kind !== 'freeze') return;
    setBusy(true);
    try {
      await api.adminUserStatus(u.id, confirm.frozen ? 'suspended' : 'active', freezeReason.trim() || 'Koin admin');
      toast('success', confirm.frozen ? 'Аккаунт заморожен' : 'Аккаунт разморожен');
      setConfirm(null);
      refresh();
    } catch (e) {
      toast('error', humanError(e));
    } finally {
      setBusy(false);
    }
  };

  const runEscrow = async () => {
    if (!u || confirm?.kind !== 'escrow') return;
    setBusy(true);
    try {
      const r = await api.adminKoinEscrowResolve(confirm.escrowId, confirm.action);
      toast('success', confirm.action === 'release' ? `Эскроу выплачено продавцу (${r.status})` : `Эскроу возвращено покупателю (${r.status})`);
      setConfirm(null);
      refresh();
    } catch (e) {
      toast('error', humanError(e));
    } finally {
      setBusy(false);
    }
  };

  const loadMore = async () => {
    if (!userId || !ledger.length) return;
    setLoadingMore(true);
    try {
      const lastId = ledger[ledger.length - 1]?.id;
      const r = await api.adminKoinUserLedger(userId, lastId, 50);
      setExtraLedger((prev) => [...prev, ...r.entries]);
    } catch (e) {
      toast('error', humanError(e));
    } finally {
      setLoadingMore(false);
    }
  };

  const preview = parseSignedKoin(amount);
  const frozen = u ? u.status !== 'active' : false;

  return (
    <SettingsModal
      visible={userId !== null}
      title={u ? `@${u.username}` : 'Пользователь'}
      subtitle={u ? `${u.email} · ${u.role}${u.isBot ? ' · бот' : ''}` : 'Загрузка…'}
      onClose={onClose}
      maxWidth={560}
    >
      <ScrollView style={{ maxHeight: 560 }} contentContainerStyle={{ paddingBottom: 10 }} showsVerticalScrollIndicator={false}>
        {detail.error ? (
          <GlassCard>
            <View style={{ padding: 12 }}>
              <Text style={{ color: theme.danger, fontSize: 12.5 }}>{humanError(detail.error)}</Text>
            </View>
          </GlassCard>
        ) : !u ? (
          <GlassCard>
            <View style={{ padding: 14 }}>
              <Text style={{ color: theme.textSecondary, fontSize: 13 }}>Загрузка карточки…</Text>
            </View>
          </GlassCard>
        ) : (
          <>
            <GlassCard>
              <View style={{ padding: 12, gap: 8 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Text style={{ flex: 1, color: theme.textPrimary, fontSize: 22, fontWeight: '800', fontVariant: ['tabular-nums'] as never }}>
                    {formatKoin(u.balanceMilli)}
                  </Text>
                  <StatusBadge text={frozen ? 'заморожен' : 'активен'} tone={frozen ? 'danger' : 'success'} />
                </View>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  <StatusBadge text={`кредит ${formatKoin(u.creditLimitMilli)}`} tone="neutral" />
                  <StatusBadge text={`эскроу ${formatKoin(detail.data?.held.escrowMilli ?? 0)}`} tone="warning" />
                  <StatusBadge text={`чеки ${formatKoin(detail.data?.held.checkMilli ?? 0)}`} tone="warning" />
                  <StatusBadge text={`с ${formatRelative(u.createdAt)}`} tone="neutral" />
                </View>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <Btn
                    title={frozen ? 'Разморозить аккаунт' : 'Заморозить аккаунт'}
                    size="s"
                    variant={frozen ? 'ghost' : 'danger'}
                    onPress={() => setConfirm({ kind: 'freeze', frozen: !frozen })}
                  />
                  <Btn title="Обновить" size="s" variant="ghost" onPress={refresh} />
                </View>
              </View>
            </GlassCard>

            {confirm?.kind === 'freeze' ? (
              <GlassCard>
                <View style={{ padding: 12, gap: 8 }}>
                  <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '700' }}>
                    {confirm.frozen ? 'Заморозить аккаунт?' : 'Разморозить аккаунт?'}
                  </Text>
                  <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17 }}>
                    {confirm.frozen
                      ? 'Пользователь потеряет доступ к API (сессии останутся, но запросы будут отклоняться). Баланс и история сохранятся.'
                      : 'Пользователь снова сможет пользоваться аккаунтом.'}
                  </Text>
                  {confirm.frozen ? (
                    <SettingsInput
                      value={freezeReason}
                      onChangeText={setFreezeReason}
                      placeholder="Причина (в журнал и в поддержку)"
                      accessibilityLabel="Причина заморозки"
                      maxLength={300}
                    />
                  ) : null}
                  <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
                    <Btn title="Отмена" size="s" variant="ghost" onPress={() => setConfirm(null)} />
                    <Btn
                      title={confirm.frozen ? 'Заморозить' : 'Разморозить'}
                      size="s"
                      variant={confirm.frozen ? 'danger' : 'primary'}
                      loading={busy}
                      onPress={() => void runFreeze()}
                    />
                  </View>
                </View>
              </GlassCard>
            ) : null}

            <GlassCard>
              <View style={{ padding: 12, gap: 8 }}>
                <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '700' }}>Коррекция баланса</Text>
                <SettingsInput
                  value={amount}
                  onChangeText={setAmount}
                  placeholder="Сумма в KOIN: 100 или -50,5"
                  accessibilityLabel="Сумма коррекции баланса"
                  keyboardType="numbers-and-punctuation"
                />
                <SettingsInput
                  value={note}
                  onChangeText={setNote}
                  placeholder="Комментарий для аудита (обязательно по смыслу)"
                  accessibilityLabel="Комментарий коррекции"
                  maxLength={280}
                />
                <Text style={{ color: theme.textDisabled, fontSize: 11.5 }}>
                  {preview === null
                    ? 'Введите ненулевую сумму. Минус списывает, плюс начисляет.'
                    : preview > 0
                      ? `Будет начислено ${formatKoin(preview)}`
                      : `Будет списано ${formatKoin(-preview)}`}
                </Text>
                {confirm?.kind === 'adjust' && confirm.amount ? (
                  <View style={{ gap: 8, padding: 10, borderRadius: 12, borderWidth: 1, borderColor: theme.warning, backgroundColor: theme.warningSoft }}>
                    <Text style={{ color: theme.textPrimary, fontSize: 12.5, fontWeight: '700' }}>
                      Подтвердить коррекцию?
                    </Text>
                    <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17 }}>
                      {confirm.amount > 0 ? 'Начислить' : 'Списать'} {formatKoin(Math.abs(confirm.amount))} пользователю @{u.username}.
                      Операция попадёт в ledger и audit_log без возможности отмены из панели.
                    </Text>
                    <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
                      <Btn title="Отмена" size="s" variant="ghost" onPress={() => setConfirm(null)} />
                      <Btn title="Подтвердить" size="s" variant="danger" loading={busy} onPress={() => void runAdjust()} />
                    </View>
                  </View>
                ) : (
                  <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
                    <Btn
                      title="Проверить и применить"
                      size="s"
                      variant="primary"
                      disabled={preview === null}
                      onPress={() => preview !== null && setConfirm({ kind: 'adjust', amount: preview })}
                    />
                  </View>
                )}
              </View>
            </GlassCard>

            <GlassCard>
              <View style={{ padding: 12, gap: 8 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                  <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '700' }}>История операций</Text>
                  <Text style={{ color: theme.textDisabled, fontSize: 11.5 }}>{ledger.length} записей</Text>
                </View>
                {ledger.length === 0 ? (
                  <Text style={{ color: theme.textSecondary, fontSize: 12.5 }}>Операций пока нет.</Text>
                ) : (
                  ledger.map((entry) => (
                    <View key={entry.id} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
                      <View
                        style={{
                          width: 26, height: 26, borderRadius: 8, alignItems: 'center', justifyContent: 'center',
                          backgroundColor: entry.deltaMilli >= 0 ? theme.successSoft : theme.dangerSoft,
                        }}
                      >
                        <Ionicons
                          name={entry.deltaMilli >= 0 ? 'arrow-down-outline' : 'arrow-up-outline'}
                          size={13}
                          color={entry.deltaMilli >= 0 ? theme.success : theme.danger}
                        />
                      </View>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={{ color: theme.textPrimary, fontSize: 12.5, fontWeight: '600' }} numberOfLines={1}>
                          {kindLabel(entry.kind)} · {entry.deltaMilli >= 0 ? '+' : '−'}
                          {formatKoin(Math.abs(entry.deltaMilli))}
                        </Text>
                        <Text style={{ color: theme.textSecondary, fontSize: 11.5 }} numberOfLines={2}>
                          {entry.note || entry.refType || '—'} · баланс {formatKoin(entry.balanceAfter)}
                        </Text>
                        <Text style={{ color: theme.textDisabled, fontSize: 10.5 }}>
                          {formatDateTime(entry.createdAt)}
                        </Text>
                      </View>
                    </View>
                  ))
                )}
                <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
                  <Btn title="Ещё 50" size="s" variant="ghost" loading={loadingMore} onPress={() => void loadMore()} />
                </View>
              </View>
            </GlassCard>

            <GlassCard>
              <View style={{ padding: 12, gap: 8 }}>
                <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '700' }}>
                  Эскроу и чеки в ожидании
                </Text>
                {(detail.data?.escrows ?? []).length === 0 && (detail.data?.checks ?? []).length === 0 ? (
                  <Text style={{ color: theme.textSecondary, fontSize: 12.5 }}>Нет активных эскроу и чеков.</Text>
                ) : null}
                {(detail.data?.escrows ?? []).map((e) => (
                  <View key={e.id} style={{ gap: 4 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <Ionicons name="lock-closed-outline" size={15} color={theme.warning} />
                      <Text style={{ flex: 1, color: theme.textPrimary, fontSize: 12.5 }} numberOfLines={1}>
                        Эскроу {formatKoin(e.amountMilli)} · {e.status} · {e.mod6 ?? ''}
                      </Text>
                      <StatusBadge text={e.buyerId === u.id ? 'покупатель' : 'продавец'} tone="neutral" />
                    </View>
                    {['held', 'handed_over', 'appealed'].includes(e.status) ? (
                      <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 6 }}>
                        <Btn
                          title="Выплатить продавцу"
                          size="s"
                          variant="ghost"
                          onPress={() => setConfirm({ kind: 'escrow', escrowId: e.id, action: 'release' })}
                        />
                        <Btn
                          title="Вернуть покупателю"
                          size="s"
                          variant="danger"
                          onPress={() => setConfirm({ kind: 'escrow', escrowId: e.id, action: 'refund' })}
                        />
                      </View>
                    ) : null}
                  </View>
                ))}
                {confirm?.kind === 'escrow' ? (
                  <View style={{ gap: 8, padding: 10, borderRadius: 12, borderWidth: 1, borderColor: theme.warning, backgroundColor: theme.warningSoft }}>
                    <Text style={{ color: theme.textPrimary, fontSize: 12.5, fontWeight: '700' }}>Подтвердить решение по эскроу?</Text>
                    <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17 }}>
                      {confirm.action === 'release'
                        ? 'Средства уйдут продавцу (с комиссией Kinto), сделка станет released.'
                        : 'Средства вернутся покупателю полностью, без комиссии; при уже переданном модуле владение будет возвращено продавцу.'}
                    </Text>
                    <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
                      <Btn title="Отмена" size="s" variant="ghost" onPress={() => setConfirm(null)} />
                      <Btn
                        title={confirm.action === 'release' ? 'Выплатить' : 'Вернуть'}
                        size="s"
                        variant={confirm.action === 'release' ? 'primary' : 'danger'}
                        loading={busy}
                        onPress={() => void runEscrow()}
                      />
                    </View>
                  </View>
                ) : null}
                {(detail.data?.checks ?? []).map((c) => (
                  <View key={c.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Ionicons name="ticket-outline" size={15} color={theme.accent} />
                    <Text style={{ flex: 1, color: theme.textPrimary, fontSize: 12.5 }} numberOfLines={1}>
                      Чек {formatKoin(c.amountMilli)} × {c.activations} · осталось {c.remaining}
                    </Text>
                    <StatusBadge
                      text={c.status}
                      tone={c.status === 'active' ? 'accent' : toneForStatus(c.status)}
                    />
                  </View>
                ))}
              </View>
            </GlassCard>

            <GlassCard>
              <View style={{ padding: 12, gap: 6 }}>
                <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '700' }}>Модули</Text>
                {(detail.data?.modules ?? []).length === 0 ? (
                  <Text style={{ color: theme.textSecondary, fontSize: 12.5 }}>Модулей нет.</Text>
                ) : (
                  (detail.data?.modules ?? []).map((m) => (
                    <View key={m.moduleMac} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <Ionicons name="hardware-chip-outline" size={14} color={theme.textSecondary} />
                      <Text style={{ flex: 1, color: theme.textPrimary, fontSize: 12.5 }} numberOfLines={1}>
                        {m.mod6} · {m.customName || m.moduleMac}
                      </Text>
                      {m.salePriceMilli ? <StatusBadge text={`на продаже ${formatKoin(m.salePriceMilli)}`} tone="accent" /> : null}
                    </View>
                  ))
                )}
              </View>
            </GlassCard>
          </>
        )}
      </ScrollView>
    </SettingsModal>
  );
}
