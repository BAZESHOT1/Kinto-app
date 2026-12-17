/** Главная страница kMesh: состояние сети, запросы доступа, свои устройства. Технические данные — в «Диагностике». */
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { GeoMapPanel } from '../../src/components/modules/GeoMapPanel';
import { FirmwareStore } from '../../src/components/modules/FirmwareStore';
import { NetworkLoadCard } from '../../src/components/modules/NetworkLoadCard';
import { KMeshTrafficCard, type TrafficModuleRef } from '../../src/components/modules/KMeshTrafficCard';
import { AccessRequestCard, IconTile, useKmesh, type KmeshDevice, type Tone } from '../../src/components/modules/kmeshHome';
import { GlassCard, SettingsPage, SettingsRow, SettingsSection } from '../../src/components/settings/SettingsUI';
import { StatusBadge, formatRelative } from '../../src/components/settings/SettingsWidgets';
import { Btn } from '../../src/components/Btn';
import { useTheme } from '../../src/theme/useTheme';

const MODE_TEXT = { auto: 'Автоматически', selected: 'Только выбранные модули', manual: 'Только вручную' } as const;

function deviceStatus(d: KmeshDevice): { text: string; tone: Tone } {
  if (d.active) return { text: 'В работе', tone: 'success' };
  if (d.live) return { text: 'Запасной', tone: 'success' };
  return d.online ? { text: 'В сети', tone: 'success' } : { text: 'Не в сети', tone: 'neutral' };
}

function Count({ value, label }: { value: number; label: string }) {
  const theme = useTheme();
  return (
    <View style={{ flex: 1 }}>
      <Text style={{ color: theme.textPrimary, fontSize: 22, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{value}</Text>
      <Text style={{ color: theme.textSecondary, fontSize: 12.5 }}>{label}</Text>
    </View>
  );
}

type Tab = 'modules' | 'map' | 'store';

function TabSwitch({ value, onChange }: { value: Tab; onChange: (tab: Tab) => void }) {
  const theme = useTheme();
  return (
    <View accessibilityRole="tablist" style={{ flexDirection: 'row', backgroundColor: theme.surfacePressed, borderRadius: 14, padding: 3, gap: 2 }}>
      {([['modules', 'Модули'], ['map', 'Карта'], ['store', 'Магазин прошивок']] as const).map(([id, label]) => (
        <Pressable key={id} onPress={() => onChange(id)} accessibilityRole="tab" accessibilityState={{ selected: value === id }} hitSlop={4}
          style={{ minHeight: 36, justifyContent: 'center', paddingHorizontal: 13, borderRadius: 11, backgroundColor: value === id ? theme.accent : 'transparent' }}>
          <Text style={{ color: value === id ? theme.onAccent : theme.textSecondary, fontSize: 14, fontWeight: '700' }}>{label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export default function KmeshHomeScreen() {
  const params = useLocalSearchParams<{ tab?: string }>();
  const [tab, setTab] = React.useState<Tab>(params.tab === 'map' ? 'map' : params.tab === 'store' ? 'store' : 'modules');
  const theme = useTheme();
  const k = useKmesh();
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

  return (
    <SettingsPage title="kMesh" fullBleed={tab === 'map'} right={<TabSwitch value={tab} onChange={setTab} />}>
      {tab === 'map' ? <GeoMapPanel /> : tab === 'store' ? <FirmwareStore /> : (
      <>
      <GlassCard style={{ marginBottom: 14 }}>
        <View style={{ padding: 16, gap: 12 }}>
          <View accessibilityLiveRegion="polite" style={{ gap: 3 }}>
            <Text style={{ color: theme.textSecondary, fontSize: 13.5 }}>Состояние сети</Text>
            <Text style={{ color, fontSize: 28, fontWeight: '800' }}>{k.state.text}</Text>
            <Text style={{ color: theme.textSecondary, fontSize: 13.5, lineHeight: 19 }}>{k.state.hint}</Text>
          </View>
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <Count value={k.linked} label="Подключено" />
            <Count value={k.devices.filter((d) => d.gateway).length} label="Моих шлюзов" />
            <Count value={k.devices.filter((d) => !d.gateway).length} label="Моих модулей" />
          </View>
        </View>
      </GlassCard>

      {k.primary ? <NetworkLoadCard info={k.primary} /> : null}

      <KMeshTrafficCard modules={trafficModules} />

      {requests.length ? (
        <SettingsSection title="Запросы доступа">
          {requests.map((r) => <AccessRequestCard key={r.id} item={r} />)}
        </SettingsSection>
      ) : null}

      <SettingsSection title="Мои устройства">
        <GlassCard>
          {k.devices.map((d) => {
            const status = deviceStatus(d);
            const kind = d.gateway ? 'Шлюз' : d.access?.public ? 'Публичный модуль' : 'Личный модуль';
            return (
              <SettingsRow
                key={d.mac}
                icon={d.gateway ? 'git-network-outline' : 'radio-outline'}
                title={d.name}
                subtitle={`${kind}${!d.online && d.lastSeenAt ? ` · был в сети ${formatRelative(d.lastSeenAt)}` : ''}`}
                right={<StatusBadge text={status.text} tone={status.tone} />}
                onPress={() => router.push({ pathname: '/module-view', params: { mac: d.mac } } as never)}
              />
            );
          })}
          {!k.devices.length ? (
            <View style={{ padding: 18, gap: 12, alignItems: 'center' }}>
              <IconTile icon="radio-outline" size={52} />
              <Text style={{ color: theme.textSecondary, fontSize: 14, lineHeight: 20, textAlign: 'center' }}>
                {k.modules.isLoading ? 'Загружаем устройства…' : k.modules.isError ? 'Не удалось загрузить список. Проверьте связь и обновите.' : 'Своих устройств пока нет. Модуль рядом поможет Kinto работать без интернета.'}
              </Text>
            </View>
          ) : null}
        </GlassCard>
        <View style={{ marginTop: 10 }}><Btn title="Добавить устройство" onPress={() => router.push('/modules-add' as never)} /></View>
      </SettingsSection>

      {foreign.length || waiting.length ? (
        <SettingsSection title="Модули других участников">
          <GlassCard>
            {foreign.map((i) => (
              <SettingsRow key={i.hardwareId} icon="people-outline" title={`Модуль ${(i.bleMod6 ?? '').toUpperCase()}`}
                subtitle={i.isPublic ? 'Публичный · только связь' : 'Доступ разрешён владельцем'} right={<StatusBadge text="Подключён" tone="success" />} />
            ))}
            {waiting.map((r) => (
              <SettingsRow key={r.id} icon="time-outline" title={r.moduleName} subtitle={`Ждём ответа @${r.username}`} right={<StatusBadge text="Ожидает" tone="warning" />} />
            ))}
          </GlassCard>
        </SettingsSection>
      ) : null}

      <SettingsSection title="Настройки сети">
        <GlassCard>
          <SettingsRow icon="bluetooth-outline" title="Подключение к модулям" subtitle={MODE_TEXT[k.pool.settings.mode]} onPress={() => router.push('/modules-connect' as never)} />
          <SettingsRow icon="pulse-outline" title="Диагностика" subtitle="Сигналы, прошивки, соседи и журнал" onPress={() => router.push('/modules-diagnostics' as never)} />
        </GlassCard>
      </SettingsSection>
      </>
      )}
    </SettingsPage>
  );
}
