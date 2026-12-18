/**
 * Главная страница kMesh: три вкладки «Модули / Карта / Магазин».
 *
 * Модули: состояние сети, запросы доступа, свои устройства и модули других
 * участников. Связь показывается честно по heartbeat: «в сети» (до 5 минут),
 * «был в сети» (до суток), «нет связи» (больше суток) — см. heartbeatView.
 * Карта: коллективная карта покрытия (GeoMapPanel). Магазин: каталог прошивок.
 */
import React from 'react';
import { Pressable, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { MotiView } from 'moti';
import { GeoMapPanel } from '../../src/components/modules/GeoMapPanel';
import { FirmwareStore } from '../../src/components/modules/FirmwareStore';
import { NetworkLoadCard } from '../../src/components/modules/NetworkLoadCard';
import { KMeshTrafficCard, type TrafficModuleRef } from '../../src/components/modules/KMeshTrafficCard';
import {
  AccessRequestCard,
  IconTile,
  useKmesh,
  type KmeshDevice,
  type Tone,
} from '../../src/components/modules/kmeshHome';
import { firmwareLabel } from '../../src/components/modules/moduleUi';
import { GlassCard, SettingsPage, SettingsRow, SettingsSection } from '../../src/components/settings/SettingsUI';
import { formatRelative, StatusBadge } from '../../src/components/settings/SettingsWidgets';
import { Btn } from '../../src/components/Btn';
import { useTheme } from '../../src/theme/useTheme';
import { motion } from '../../src/theme/motion';
import { useEffectiveReduceMotion } from '../../src/theme/perf';

const MODE_TEXT = { auto: 'Автоматически', selected: 'Только выбранные модули', manual: 'Только вручную' } as const;

type Tab = 'modules' | 'map' | 'store';
type ModuleFilter = 'all' | 'online' | 'gateway' | 'module';

const TABS: ReadonlyArray<readonly [Tab, string]> = [
  ['modules', 'Модули'],
  ['map', 'Карта'],
  ['store', 'Магазин'],
];
const FILTERS: ReadonlyArray<readonly [ModuleFilter, string]> = [
  ['all', 'Все'],
  ['online', 'За сутки'],
  ['gateway', 'Шлюзы'],
  ['module', 'Модули'],
];
const HEARTBEAT_RANK: Record<string, number> = { live: 0, online: 1, recent: 2, unknown: 3, offline: 4 };

function TabBar({ value, onChange }: { value: Tab; onChange: (tab: Tab) => void }) {
  const theme = useTheme();
  return (
    <View
      accessibilityRole="tablist"
      style={{ flexDirection: 'row', backgroundColor: theme.surfacePressed, borderRadius: 16, padding: 4, gap: 4, marginBottom: 14 }}
    >
      {TABS.map(([id, label]) => {
        const on = value === id;
        return (
          <Pressable
            key={id}
            onPress={() => onChange(id)}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            hitSlop={4}
            style={{ flex: 1, minHeight: 38, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: on ? theme.accent : 'transparent' }}
          >
            <Text style={{ color: on ? theme.onAccent : theme.textSecondary, fontSize: 13.5, fontWeight: '700' }}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function Stat({ value, label, tone }: { value: number | string; label: string; tone: Tone }) {
  const theme = useTheme();
  const color = { success: theme.success, warning: theme.warning, danger: theme.danger, neutral: theme.textPrimary, accent: theme.accent }[tone];
  return (
    <View style={{ flex: 1, minWidth: 0, paddingVertical: 9, paddingHorizontal: 10, borderRadius: 14, backgroundColor: theme.surfacePressed, gap: 2 }}>
      <Text style={{ color, fontSize: 20, fontWeight: '800', fontVariant: ['tabular-nums'] }} numberOfLines={1}>{value}</Text>
      <Text style={{ color: theme.textSecondary, fontSize: 11, fontWeight: '600' }} numberOfLines={1}>{label}</Text>
    </View>
  );
}

function Tag({ icon, text, tone = 'neutral' }: { icon: keyof typeof Ionicons.glyphMap; text: string; tone?: Tone }) {
  const theme = useTheme();
  const color = { success: theme.success, warning: theme.warning, danger: theme.danger, neutral: theme.textSecondary, accent: theme.accent }[tone];
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999, backgroundColor: theme.surfacePressed }}>
      <Ionicons name={icon} size={12} color={color} />
      <Text style={{ color, fontSize: 11, fontWeight: '600' }} numberOfLines={1}>{text}</Text>
    </View>
  );
}

function Skeleton({ width = '60%', height = 12 }: { width?: number | `${number}%`; height?: number }) {
  const theme = useTheme();
  return <View style={{ width, height, borderRadius: 7, backgroundColor: theme.surfacePressed }} />;
}

function DeviceSkeleton() {
  return (
    <GlassCard>
      <View style={{ padding: 14, gap: 10 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <View style={{ width: 44, height: 44, borderRadius: 14, backgroundColor: 'rgba(127,127,127,0.14)' }} />
          <View style={{ flex: 1, gap: 6 }}><Skeleton width="55%" height={14} /><Skeleton width="38%" /></View>
          <Skeleton width={64} height={18} />
        </View>
        <View style={{ flexDirection: 'row', gap: 6 }}><Skeleton width={78} /><Skeleton width={64} /><Skeleton width={70} /></View>
      </View>
    </GlassCard>
  );
}

function EmptyState({ icon, title, text, action }: { icon: keyof typeof Ionicons.glyphMap; title: string; text: string; action?: React.ReactNode }) {
  const theme = useTheme();
  return (
    <GlassCard>
      <View style={{ padding: 22, alignItems: 'center', gap: 10 }}>
        <IconTile icon={icon} size={54} />
        <Text style={{ color: theme.textPrimary, fontSize: 16, fontWeight: '700', textAlign: 'center' }}>{title}</Text>
        <Text style={{ color: theme.textSecondary, fontSize: 13.5, lineHeight: 19, textAlign: 'center', maxWidth: 380 }}>{text}</Text>
        {action}
      </View>
    </GlassCard>
  );
}

function SearchField({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 42, paddingHorizontal: 12, borderRadius: 14, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surface }}>
      <Ionicons name="search-outline" size={17} color={theme.textDisabled} />
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={theme.textDisabled}
        accessibilityLabel={placeholder}
        style={{ flex: 1, minWidth: 0, color: theme.textPrimary, fontSize: 14.5, paddingVertical: 8 }}
      />
      {value ? (
        <Pressable onPress={() => onChange('')} hitSlop={10} accessibilityRole="button" accessibilityLabel="Очистить поиск">
          <Ionicons name="close-circle" size={17} color={theme.textDisabled} />
        </Pressable>
      ) : null}
    </View>
  );
}

function FilterChips({ value, onChange }: { value: ModuleFilter; onChange: (f: ModuleFilter) => void }) {
  const theme = useTheme();
  return (
    <View accessibilityRole="tablist" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
      {FILTERS.map(([id, label]) => {
        const on = value === id;
        return (
          <Pressable key={id} onPress={() => onChange(id)} accessibilityRole="tab" accessibilityState={{ selected: on }} hitSlop={3}
            style={{ minHeight: 30, justifyContent: 'center', paddingHorizontal: 11, borderRadius: 999, borderWidth: 1, borderColor: on ? theme.accent : theme.line, backgroundColor: on ? theme.accentSoft : 'transparent' }}>
            <Text style={{ color: on ? theme.accent : theme.textSecondary, fontSize: 12, fontWeight: '700' }}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function DeviceCard({ device, index, reduced, wide }: { device: KmeshDevice; index: number; reduced: boolean; wide: boolean }) {
  const theme = useTheme();
  const d = device;
  const role = d.gateway ? 'Шлюз' : 'Модуль сети';
  const profile = d.access ? (d.access.public ? 'Публичный' : 'Личный') : null;
  const battery = d.live && d.live.battery > 0 ? Math.round(d.live.battery) : null;
  const signal = d.rssi;
  return (
    <MotiView
      from={reduced ? { opacity: 0 } : { opacity: 0, translateY: 10 }}
      animate={{ opacity: 1, translateY: 0 }}
      transition={reduced ? { type: 'timing', duration: 0 } : { ...motion.spring, delay: Math.min(index, 6) * motion.staggerStepMs }}
      style={{ marginBottom: 10, ...(wide ? { flexBasis: '48%', flexGrow: 1 } : null) } as never}
    >
      <Pressable
        onPress={() => router.push({ pathname: '/module-view', params: { mac: d.mac } } as never)}
        accessibilityRole="button"
        accessibilityLabel={`${d.name}. ${d.heartbeat.text}. ${role}${profile ? `, ${profile}` : ''}`}
        style={({ pressed }) => ({ opacity: pressed ? 0.82 : 1 })}
      >
        <GlassCard>
          <View style={{ padding: 14, gap: 10 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <View style={{ width: 44, height: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: d.gateway ? theme.warningSoft : theme.accentSoft }}>
                <Ionicons name={d.gateway ? 'git-network-outline' : 'radio-outline'} size={21} color={d.gateway ? theme.warning : theme.accent} />
              </View>
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text style={{ color: theme.textPrimary, fontSize: 16, fontWeight: '700' }} numberOfLines={1}>{d.name}</Text>
                <Text style={{ color: theme.textSecondary, fontSize: 12, fontVariant: ['tabular-nums'] }} numberOfLines={1}>
                  {role} · {d.mod6.toUpperCase()}{profile ? ` · ${profile}` : ''}{d.active ? ' · в работе' : ''}
                </Text>
              </View>
              <StatusBadge text={d.heartbeat.short} tone={d.heartbeat.tone} />
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              <Tag icon="battery-half-outline" text={battery != null ? `${battery}%` : 'заряд —'} tone={battery != null && battery <= 20 ? 'danger' : 'neutral'} />
              <Tag icon="wifi-outline" text={signal != null && signal !== 0 ? `${signal} dBm` : 'сигнал —'} />
              <Tag icon="git-branch-outline" text={d.neighbors != null ? `${d.neighbors} соседей` : 'соседи —'} />
              <Tag icon="radio-outline" text={`LoRa: ${d.lora.label}`} tone={d.lora.tone} />
              {d.firmware ? <Tag icon="hardware-chip-outline" text={firmwareLabel(d.firmware)} /> : null}
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text style={{ flex: 1, minWidth: 0, color: theme.textDisabled, fontSize: 11.5 }} numberOfLines={1}>
                {d.lastSeenAt ? `Последняя связь: ${formatRelative(d.lastSeenAt)}` : 'Связь ещё не отмечалась'}
              </Text>
              <Ionicons name="chevron-forward" size={15} color={theme.textDisabled} />
            </View>
          </View>
        </GlassCard>
      </Pressable>
    </MotiView>
  );
}

function matchesFilter(d: KmeshDevice, filter: ModuleFilter): boolean {
  if (filter === 'online') return d.online;
  if (filter === 'gateway') return d.gateway;
  if (filter === 'module') return !d.gateway;
  return true;
}

function matchesQuery(d: KmeshDevice, q: string): boolean {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  return `${d.name} ${d.mod6} ${d.mac} ${d.firmware} ${d.clusterName ?? ''}`.toLowerCase().includes(needle);
}

export default function KmeshHomeScreen() {
  const params = useLocalSearchParams<{ tab?: string }>();
  const [tab, setTab] = React.useState<Tab>(params.tab === 'map' ? 'map' : params.tab === 'store' ? 'store' : 'modules');
  const [query, setQuery] = React.useState('');
  const [filter, setFilter] = React.useState<ModuleFilter>('all');
  const theme = useTheme();
  const reduced = useEffectiveReduceMotion();
  const { width } = useWindowDimensions();
  const wide = width >= 640;
  const k = useKmesh();
  React.useEffect(() => {
    if (params.tab === 'map' || params.tab === 'store' || params.tab === 'modules') setTab(params.tab);
  }, [params.tab]);

  const requests = (k.access.data?.incoming ?? []).filter((r) => r.status === 'pending');
  const waiting = (k.access.data?.outgoing ?? []).filter((r) => r.status === 'pending');
  const foreign = [...(k.primary ? [k.primary] : []), ...k.pool.links.map((l) => l.info)]
    .filter((i) => !k.devices.some((d) => d.mod6 === i.bleMod6));
  const color = { success: theme.success, warning: theme.warning, danger: theme.danger, neutral: theme.textPrimary, accent: theme.accent }[k.state.tone];
  // Для сводки трафика: свои модули (бесплатно) и подключённые чужие.
  const mod6OfInfo = (info: { bleMod6?: string; hardwareId: string }) => String(info.bleMod6 ?? info.hardwareId.slice(-6)).toLowerCase();
  const trafficModules: TrafficModuleRef[] = [
    ...k.devices.map((d) => ({ mac: d.mac, mod6: d.mod6, name: d.name, own: true })),
    ...k.pool.links.map((l) => ({ mac: l.info.hardwareId, mod6: l.mod6, name: `Модуль ${l.mod6.toUpperCase()}`, own: false })),
    ...(k.primary
      ? [{ mac: k.primary.hardwareId, mod6: mod6OfInfo(k.primary), name: `Модуль ${mod6OfInfo(k.primary).toUpperCase()}`, own: false }]
      : []),
  ];
  const devices = k.devices
    .filter((d) => matchesFilter(d, filter) && matchesQuery(d, query))
    .sort((a, b) => HEARTBEAT_RANK[a.heartbeat.key] - HEARTBEAT_RANK[b.heartbeat.key] || a.name.localeCompare(b.name, 'ru'));
  const loading = k.modules.isLoading && !k.devices.length;
  const hiddenByFilter = k.devices.length > 0 && devices.length === 0;

  const tabBar = <TabBar value={tab} onChange={(next) => { setTab(next); router.setParams({ tab: next } as never); }} />;

  if (tab === 'map') {
    return (
      <SettingsPage title="kMesh" fullBleed>
        <View style={{ flex: 1, paddingTop: 10 }}>
          <View style={{ paddingHorizontal: 12 }}>{tabBar}</View>
          {/* Карта занимает всю ширину: фильтры и карточки внутри GeoMapPanel уже с отступами. */}
          <View style={{ flex: 1 }}><GeoMapPanel /></View>
        </View>
      </SettingsPage>
    );
  }

  return (
    <SettingsPage
      title="kMesh"
      right={
        tab === 'modules' ? (
          <Pressable onPress={k.reload} hitSlop={10} accessibilityRole="button" accessibilityLabel="Обновить данные kMesh"
            style={({ pressed }) => ({ width: 38, height: 38, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.surfacePressed, opacity: pressed ? 0.65 : 1 })}>
            <Ionicons name="refresh" size={18} color={theme.textSecondary} />
          </Pressable>
        ) : undefined
      }
    >
      {tabBar}
      {tab === 'store' ? <FirmwareStore /> : (
        <>
          <GlassCard style={{ marginBottom: 14 }}>
            <View style={{ padding: 16, gap: 14 }}>
              <View accessibilityLiveRegion="polite" style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                  <Text style={{ color: theme.textSecondary, fontSize: 12.5, fontWeight: '600' }}>СОСТОЯНИЕ СЕТИ</Text>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: color }} />
                    <Text style={{ color, fontSize: width < 380 ? 21 : 26, fontWeight: '800' }} numberOfLines={2}>{k.state.text}</Text>
                  </View>
                  <Text style={{ color: theme.textSecondary, fontSize: 13, lineHeight: 18 }}>{k.state.hint}</Text>
                </View>
                <IconTile icon={k.linked ? 'wifi' : 'search-outline'} size={52} color={color} />
              </View>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Stat value={k.linked} label="Подключено" tone={k.linked ? 'success' : 'neutral'} />
                <Stat value={k.devices.filter((d) => d.gateway).length} label="Шлюзы" tone="accent" />
                <Stat value={k.devices.filter((d) => !d.gateway).length} label="Модули" tone="neutral" />
              </View>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <View style={{ flex: 1 }}><Btn title="Добавить" size="s" onPress={() => router.push('/modules-add' as never)} /></View>
                <View style={{ flex: 1 }}><Btn title="Подключение" size="s" variant="ghost" onPress={() => router.push('/modules-connect' as never)} /></View>
              </View>
            </View>
          </GlassCard>

          {requests.length ? (
            <SettingsSection title={`Запросы доступа · ${requests.length}`}>
              {requests.map((r) => <AccessRequestCard key={r.id} item={r} />)}
            </SettingsSection>
          ) : null}

          <SettingsSection title="Мои модули">
            <View style={{ gap: 8, marginBottom: 10 }}>
              <SearchField value={query} onChange={setQuery} placeholder="Поиск по имени, MAC или прошивке" />
              <FilterChips value={filter} onChange={setFilter} />
            </View>
            {loading ? (
              <View style={{ gap: 2 }}><DeviceSkeleton /><DeviceSkeleton /><DeviceSkeleton /></View>
            ) : k.modules.isError && !k.devices.length ? (
              <EmptyState icon="cloud-offline-outline" title="Не удалось загрузить модули"
                text="Проверьте связь с Hub и попробуйте ещё раз."
                action={<Btn title="Повторить" size="s" onPress={k.reload} />} />
            ) : !k.devices.length ? (
              <EmptyState icon="radio-outline" title="Своих устройств пока нет"
                text="Подключите модуль рядом: Kinto сможет работать без интернета, передавать пакеты по радио и принимать гостей."
                action={<Btn title="Добавить устройство" size="s" onPress={() => router.push('/modules-add' as never)} />} />
            ) : hiddenByFilter ? (
              <EmptyState icon="funnel-outline" title="Ничего не найдено"
                text="Измените запрос или фильтр — среди ваших модулей нет подходящих."
                action={<Btn title="Сбросить" size="s" variant="ghost" onPress={() => { setQuery(''); setFilter('all'); }} />} />
            ) : (
              <View style={wide ? { flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'stretch' } : undefined}>
                {devices.map((d, index) => <DeviceCard key={d.mac} device={d} index={index} reduced={reduced} wide={wide} />)}
              </View>
            )}
          </SettingsSection>

          {foreign.length || waiting.length ? (
            <SettingsSection title="Модули других участников">
              <GlassCard>
                {foreign.map((i) => {
                  const lora = i.hw ? loraCapsOf(i.hw) : null;
                  return (
                    <SettingsRow key={i.hardwareId} icon="people-outline" title={`Модуль ${(i.bleMod6 ?? '').toUpperCase()}`}
                      subtitle={`${i.isPublic ? 'Публичный · только связь' : 'Доступ разрешён владельцем'}${lora === false ? ' · LoRa: нет' : ''}`}
                      right={<StatusBadge text="Подключён" tone="success" />} />
                  );
                })}
                {waiting.map((r) => (
                  <SettingsRow key={r.id} icon="time-outline" title={r.moduleName} subtitle={`Ждём ответа @${r.username}`} right={<StatusBadge text="Ожидает" tone="warning" />} />
                ))}
              </GlassCard>
            </SettingsSection>
          ) : null}

          {k.primary ? <NetworkLoadCard info={k.primary} /> : null}
          <KMeshTrafficCard modules={trafficModules} />

          <SettingsSection title="Настройки сети">
            <GlassCard>
              <SettingsRow icon="bluetooth-outline" title="Подключение к модулям" subtitle={MODE_TEXT[k.pool.settings.mode]} onPress={() => router.push('/modules-connect' as never)} />
            </GlassCard>
          </SettingsSection>
        </>
      )}
    </SettingsPage>
  );
}

/** Быстрая проверка LoRa по живым полям INFO (hw.i = бит LoRa-транспорта). */
function loraCapsOf(hw: { i?: number; lb?: number }): boolean | null {
  if (hw.i != null && Number.isFinite(Number(hw.i))) return (Number(hw.i) & 2) !== 0;
  if (hw.lb != null && Number.isFinite(Number(hw.lb))) return Number(hw.lb) > 0;
  return null;
}
