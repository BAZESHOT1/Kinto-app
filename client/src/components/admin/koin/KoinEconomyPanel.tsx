/**
 * Koin → экономика: все ключи bots_meta (тариф трафика, комиссии, бонусы,
 * кредит) с живым превью эффекта. Значения денег вводятся в KOIN, комиссия —
 * в процентах; Hub хранит базисные пункты (200 = 2%).
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, formatKoin, parseKoinToMilli } from '../../../data/api';
import type { AdminKoinConfigView } from '../../../data/api';
import { humanError } from '../../../data/queries';
import { useStore } from '../../../state/useStore';
import { useTheme } from '../../../theme/useTheme';
import { Btn } from '../../Btn';
import { SettingsRowsSkeleton } from '../../skeletons/PageSkeletons';
import { GlassCard, SettingsSection } from '../../settings/SettingsUI';
import { SettingsInput, StatusBadge } from '../../settings/SettingsWidgets';

type FieldKey = keyof AdminKoinConfigView;
interface Field {
  key: FieldKey;
  label: string;
  hint: string;
  unit: 'koin' | 'koinPerMb' | 'percent';
}

const GROUPS: { title: string; icon: keyof typeof Ionicons.glyphMap; fields: Field[] }[] = [
  {
    title: 'Трафик и кредит',
    icon: 'flash-outline',
    fields: [
      { key: 'pricePerMbMilli', label: 'Цена 1 МБ трафика', hint: 'Сколько платит пользователь за 1 МБ через чужой модуль', unit: 'koinPerMb' },
      { key: 'creditLimitMilli', label: 'Кредитный лимит', hint: 'Максимальный минус баланса только под трафик', unit: 'koin' },
      { key: 'phoneRelayRewardPerMbMilli', label: 'Награда за ретрансляцию телефона', hint: 'Выплата владельцу за 1 МБ, отданный телефоном', unit: 'koinPerMb' },
    ],
  },
  {
    title: 'Комиссии Kinto',
    icon: 'calculator-outline',
    fields: [
      { key: 'serviceFeePercent', label: 'Сервисная комиссия', hint: 'С перевода KOIN и выручки продажи модуля; сжигается', unit: 'percent' },
    ],
  },
  {
    title: 'Бонусы и награды',
    icon: 'gift-outline',
    fields: [
      { key: 'welcomeBonusMilli', label: 'Приветственный бонус', hint: 'Один раз при регистрации', unit: 'koin' },
      { key: 'installBonusMilli', label: 'Бонус установки', hint: 'За первый шлюз/публичный модуль на MAC', unit: 'koin' },
      { key: 'uptimeMonthlyMilli', label: 'Аптайм за месяц', hint: 'За модуль, продержавшийся ≥80% дней месяца', unit: 'koin' },
      { key: 'moduleCreationRewardMilli', label: 'Награда за создание модуля', hint: 'Политика для потока привязки модуля', unit: 'koin' },
      { key: 'gatewayCreationRewardMilli', label: 'Награда за создание шлюза', hint: 'Политика для потока привязки шлюза', unit: 'koin' },
    ],
  },
];

const ALL_FIELDS = GROUPS.flatMap((g) => g.fields);

function koinInput(milli: number): string {
  if (!Number.isFinite(milli)) return '0';
  return (milli / 1000).toFixed(3).replace(/\.?0+$/, '') || '0';
}

function inputFor(key: FieldKey, cfg: AdminKoinConfigView): string {
  if (key === 'serviceFeePercent') return (cfg.serviceFeePercent / 100).toFixed(2).replace(/\.?0+$/, '') || '0';
  return koinInput(Number(cfg[key]));
}

function formFromConfig(cfg: AdminKoinConfigView): Record<string, string> {
  const next: Record<string, string> = {};
  for (const f of ALL_FIELDS) next[f.key] = inputFor(f.key, cfg);
  return next;
}

function parseField(key: FieldKey, text: string, unit: Field['unit']): number | null {
  if (unit === 'percent') {
    const t = text.trim().replace(',', '.');
    if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
    const bps = Math.round(Number(t) * 100);
    return Number.isFinite(bps) && bps >= 0 && bps <= 10_000 ? bps : null;
  }
  return parseKoinToMilli(text);
}

export function KoinEconomyPanel() {
  const theme = useTheme();
  const qc = useQueryClient();
  const toast = (kind: 'success' | 'error', message: string) => useStore.getState().pushToast({ kind, message });
  const cfgQ = useQuery({ queryKey: ['admin-koin-config'], queryFn: () => api.adminKoinConfig() });
  const stats = useQuery({ queryKey: ['admin-koin-stats'], queryFn: () => api.adminKoinStats() });
  const [form, setForm] = useState<Record<string, string>>({});
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const cfg = cfgQ.data?.config;

  useEffect(() => {
    if (!cfg || Object.keys(form).length) return;
    setForm(formFromConfig(cfg));
  }, [cfg, form]);

  const patch = useMemo(() => {
    if (!cfg) return {} as Partial<Record<FieldKey, number>>;
    const out: Partial<Record<FieldKey, number>> = {};
    for (const f of ALL_FIELDS) {
      const raw = form[f.key];
      if (raw === undefined) continue;
      const parsed = parseField(f.key, raw, f.unit);
      if (parsed === null) continue;
      if (parsed !== Number(cfg[f.key])) out[f.key] = parsed;
    }
    return out;
  }, [cfg, form]);

  const changed = Object.keys(patch).length > 0;
  const invalid = ALL_FIELDS.filter((f) => form[f.key] !== undefined && parseField(f.key, form[f.key]!, f.unit) === null);

  // Превью считаем из введённых значений (а не из сохранённого конфига).
  const preview = useMemo(() => {
    const val = (key: FieldKey): number => {
      const f = ALL_FIELDS.find((x) => x.key === key)!;
      const parsed = parseField(key, form[key] ?? '', f.unit);
      return parsed ?? Number(cfg?.[key] ?? 0);
    };
    const bps = val('serviceFeePercent');
    const feeOf = (koinMilli: number) => Math.floor((koinMilli * bps) / 10_000);
    const priceMb = val('pricePerMbMilli');
    return {
      feeBps: bps,
      transferFee: feeOf(1_000_000),
      saleFee: feeOf(1_000_000),
      traffic1Gb: priceMb * 1024,
      relay1Gb: val('phoneRelayRewardPerMbMilli') * 1024,
      welcome: val('welcomeBonusMilli'),
      install: val('installBonusMilli'),
      uptime: val('uptimeMonthlyMilli'),
      credit: val('creditLimitMilli'),
    };
  }, [cfg, form]);

  const save = async () => {
    if (!changed || invalid.length) return;
    setBusy(true);
    try {
      const saved = await api.adminKoinSetConfig(patch as Partial<Record<FieldKey, number>>);
      toast('success', 'Экономический конфиг сохранён');
      setConfirming(false);
      setForm(formFromConfig(saved.config));
      void qc.invalidateQueries({ queryKey: ['admin-koin-config'] });
      void qc.invalidateQueries({ queryKey: ['admin-koin-stats'] });
    } catch (e) {
      toast('error', humanError(e));
    } finally {
      setBusy(false);
    }
  };

  if (cfgQ.isLoading) {
    return (
      <GlassCard>
        <View style={{ padding: 14 }}>
          <SettingsRowsSkeleton rows={5} />
        </View>
      </GlassCard>
    );
  }
  if (cfgQ.error || !cfg) {
    return (
      <GlassCard>
        <View style={{ padding: 12 }}>
          <Text style={{ color: theme.danger, fontSize: 12.5 }}>{cfgQ.error ? humanError(cfgQ.error) : 'Конфиг недоступен'}</Text>
        </View>
      </GlassCard>
    );
  }

  return (
    <View>
      <GlassCard>
        <View style={{ padding: 12, gap: 8 }}>
          <Text style={{ color: theme.textPrimary, fontSize: 14, fontWeight: '800' }}>Как это работает</Text>
          <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 18 }}>
            Комиссия применяется к переводу KOIN и выручке продажи модуля, сжигается (не уходит системному аккаунту).
            Koin-чеки и расчёт трафика комиссией не облагаются; пополнений пока нет. Все суммы Hub хранит в
            целых милли-KOIN (bigint), процент комиссии — в базисных пунктах.
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            <StatusBadge text={`базисные пункты ${preview.feeBps} = ${(preview.feeBps / 100).toFixed(2)}%`} tone="accent" />
            <StatusBadge text={`денежная масса ${formatKoin(stats.data?.totalSupplyMilli ?? 0)}`} tone="neutral" />
            <StatusBadge text="комиссия сжигается" tone="warning" />
          </View>
        </View>
      </GlassCard>

      {GROUPS.map((group) => (
        <SettingsSection key={group.title} title={group.title}>
          <GlassCard>
            <View style={{ padding: 12, gap: 10 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                <Ionicons name={group.icon} size={16} color={theme.accent} />
                <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '700' }}>{group.title}</Text>
              </View>
              {group.fields.map((f) => {
                const bad = form[f.key] !== undefined && parseField(f.key, form[f.key]!, f.unit) === null;
                return (
                  <View key={f.key} style={{ gap: 4 }}>
                    <Text style={{ color: theme.textPrimary, fontSize: 12.5, fontWeight: '600' }}>
                      {f.label}
                      {f.unit === 'percent' ? ' (%)' : f.unit === 'koinPerMb' ? ' (KOIN/МБ)' : ' (KOIN)'}
                    </Text>
                    <SettingsInput
                      value={form[f.key] ?? ''}
                      onChangeText={(v) => setForm((prev) => ({ ...prev, [f.key]: v }))}
                      accessibilityLabel={f.label}
                      keyboardType="decimal-pad"
                      placeholder={f.unit === 'percent' ? '2' : '0'}
                    />
                    <Text style={{ color: bad ? theme.danger : theme.textDisabled, fontSize: 11 }}>
                      {bad ? 'Некорректное значение' : f.hint}
                    </Text>
                  </View>
                );
              })}
            </View>
          </GlassCard>
        </SettingsSection>
      ))}

      <SettingsSection title="Превью эффекта">
        <GlassCard>
          <View style={{ padding: 12, gap: 7 }}>
            {[
              { icon: 'swap-horizontal-outline', text: `Перевод 1 000 KOIN → комиссия ${formatKoin(preview.transferFee)}, получатель получает 1 000 KOIN` },
              { icon: 'pricetag-outline', text: `Продажа модуля за 1 000 KOIN → продавцу ${formatKoin(1_000_000 - preview.saleFee)} (комиссия сожжена)` },
              { icon: 'cloud-download-outline', text: `1 ГБ трафика (1024 МБ) → ${formatKoin(preview.traffic1Gb)}` },
              { icon: 'phone-portrait-outline', text: `Ретрансляция телефона 1 ГБ → ${formatKoin(preview.relay1Gb)} владельцу` },
              { icon: 'gift-outline', text: `Новый пользователь: welcome ${formatKoin(preview.welcome)} + установка ${formatKoin(preview.install)}` },
              { icon: 'pulse-outline', text: `Аптайм за месяц: ${formatKoin(preview.uptime)} за модуль` },
              { icon: 'card-outline', text: `Максимальный минус под трафик: ${formatKoin(preview.credit)}` },
            ].map((row) => (
              <View key={row.text} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 7 }}>
                <Ionicons name={row.icon as never} size={15} color={theme.accent} style={{ marginTop: 1 }} />
                <Text style={{ flex: 1, color: theme.textSecondary, fontSize: 12, lineHeight: 17 }}>{row.text}</Text>
              </View>
            ))}
          </View>
        </GlassCard>
      </SettingsSection>

      {confirming ? (
        <GlassCard>
          <View style={{ padding: 12, gap: 8 }}>
            <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '700' }}>Сохранить изменения?</Text>
            {Object.entries(patch).map(([key, value]) => (
              <Text key={key} style={{ color: theme.textSecondary, fontSize: 12 }}>
                {ALL_FIELDS.find((f) => f.key === key)?.label ?? key}: {key === 'serviceFeePercent' ? `${(Number(value) / 100).toFixed(2)}%` : formatKoin(Number(value))}
              </Text>
            ))}
            <Text style={{ color: theme.warning, fontSize: 11.5, lineHeight: 16 }}>
              Новые цены применяются к следующим операциям: уже созданные переводы и эскроу не пересчитываются.
            </Text>
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
              <Btn title="Отмена" size="s" variant="ghost" onPress={() => setConfirming(false)} />
              <Btn title="Сохранить" size="s" variant="primary" loading={busy} onPress={() => void save()} />
            </View>
          </View>
        </GlassCard>
      ) : (
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <Text style={{ flex: 1, color: invalid.length ? theme.danger : theme.textDisabled, fontSize: 11.5 }}>
            {invalid.length ? `Проверьте поля: ${invalid.map((f) => f.label).join(', ')}` : changed ? `Изменено полей: ${Object.keys(patch).length}` : 'Нет изменений'}
          </Text>
          <Btn
            title="Сохранить конфиг"
            size="s"
            variant="primary"
            disabled={!changed || invalid.length > 0}
            onPress={() => setConfirming(true)}
          />
        </View>
      )}
    </View>
  );
}
