/**
 * Страница своего модуля: идентичность, живое состояние, сеть, доступ,
 * трафик и действия. Всё, что показывается, приходит с модуля по Bluetooth
 * (INFO), из Hub (presence/телеметрия) или из ответа доступа — без догадок:
 * неизвестное значение так и подписано «нет данных».
 */
import React from 'react';
import { Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { api, formatKoin, type KmeshModuleAccess } from '../../src/data/api';
import { humanError } from '../../src/data/queries';
import { espnowTruth, forgetModuleFromCaches, IconTile, ProfilePicker, toast, useApplyConfig, useKmesh } from '../../src/components/modules/kmeshHome';
import { GlassCard, SettingsPage, SettingsRow, SettingsSection, SettingsToggle } from '../../src/components/settings/SettingsUI';
import { SettingsConfirm, StatusBadge, formatRelative } from '../../src/components/settings/SettingsWidgets';
import { ModuleApiKey, ModuleFirmware, ModuleStats } from '../../src/components/modules/ModulePanels';
import { KMeshTrafficCard } from '../../src/components/modules/KMeshTrafficCard';
import { nodeIdFromMac } from '../../src/components/modules/ClusterMap';
import { firmwareLabel, firmwareUpdateAvailable, gatewayHops, gatewayHopsText, moduleRoleLabel } from '../../src/components/modules/moduleUi';
import { useModuleConnection } from '../../src/modules/ModuleProvider';
import { getMeshLinkState } from '../../src/call/meshLinkState';
import { Btn } from '../../src/components/Btn';
import { LottieLoader } from '../../src/components/lottie/LottieLoader';
import { useTheme } from '../../src/theme/useTheme';
import type { Tone } from '../../src/components/modules/kmeshHome';

function toneColor(theme: ReturnType<typeof useTheme>, tone: Tone): string {
  return { success: theme.success, warning: theme.warning, danger: theme.danger, neutral: theme.textSecondary, accent: theme.accent }[tone];
}

function InfoTile({ label, value, icon, tone = 'neutral' }: { label: string; value: string; icon: keyof typeof Ionicons.glyphMap; tone?: Tone }) {
  const theme = useTheme();
  const color = toneColor(theme, tone);
  return (
    <View style={{ flexGrow: 1, flexBasis: '45%', minWidth: 130, padding: 12, borderRadius: 16, backgroundColor: theme.surfacePressed, gap: 4 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
        <Ionicons name={icon} size={13} color={color} />
        <Text style={{ color: theme.textSecondary, fontSize: 11.5, fontWeight: '600' }} numberOfLines={1}>{label}</Text>
      </View>
      <Text style={{ color: tone === 'neutral' ? theme.textPrimary : color, fontSize: 16, fontWeight: '700' }} numberOfLines={1}>{value}</Text>
    </View>
  );
}

function Meta({ icon, text, tone = 'neutral' }: { icon: keyof typeof Ionicons.glyphMap; text: string; tone?: Tone }) {
  const theme = useTheme();
  const color = toneColor(theme, tone);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999, backgroundColor: theme.surfacePressed }}>
      <Ionicons name={icon} size={12} color={color} />
      <Text style={{ color, fontSize: 11, fontWeight: '600' }} numberOfLines={1}>{text}</Text>
    </View>
  );
}

export default function ModuleViewScreen() {
  const theme = useTheme();
  const qc = useQueryClient();
  const connection = useModuleConnection();
  const params = useLocalSearchParams<{ mac?: string }>();
  const k = useKmesh();
  const apply = useApplyConfig();
  const [saving, setSaving] = React.useState(false);
  const [removing, setRemoving] = React.useState(false);
  const key = String(params.mac ?? '').toLowerCase().replace(/^esp32-/, '').replace(/[^0-9a-f]/g, '');
  const d = k.devices.find((x) => x.mac.replace(/:/g, '') === key);

  // nodeId выводится из MAC той же FNV-функцией, что в прошивке: presence даёт хопы и шлюз.
  const nodeId = d?.live?.nodeId ?? (d ? nodeIdFromMac(d.mac) : 0);
  const presence = useQuery({
    queryKey: ['kmesh-presence', nodeId],
    queryFn: () => api.kmeshV1Presence(nodeId),
    enabled: nodeId > 1,
    refetchInterval: 20_000,
    staleTime: 10_000,
  });
  const releases = useQuery({ queryKey: ['firmware-releases'], queryFn: () => api.firmwareReleases(), staleTime: 5 * 60_000 });
  // chip_arch из INFO: 1 esp32, 2 c3, 3 s3, 4 c6, 6 c5 (как у Hub).
  const chipBoard: Record<number, string> = { 1: 'esp32', 2: 'esp32c3', 3: 'esp32s3', 4: 'esp32c6', 6: 'esp32c5' };
  const board = d?.live?.chip != null ? chipBoard[d.live.chip] : d?.chip;
  const latestFirmware = board ? releases.data?.find((r) => r.board === board)?.version : undefined;

  if (!d) {
    return (
      <SettingsPage title="Модуль">
        <View style={{ alignItems: 'center', gap: 10, marginTop: 40 }}>
          {k.modules.isLoading ? <LottieLoader size={84} /> : <IconTile icon="radio-outline" size={54} />}
          <Text style={{ color: theme.textSecondary, fontSize: 14, textAlign: 'center' }}>
            {k.modules.isLoading ? 'Загружаем…' : 'Модуль не найден в вашем аккаунте.'}
          </Text>
          {!k.modules.isLoading ? <Btn title="К списку модулей" size="s" variant="ghost" onPress={() => router.replace('/modules' as never)} /> : null}
        </View>
      </SettingsPage>
    );
  }

  const a = d.access;
  const save = async (patch: Partial<KmeshModuleAccess>) => {
    setSaving(true);
    try {
      const res = await api.kmeshModuleAccess(d.mac, patch);
      toast('success', await apply(d.mod6, res.config));
    } catch (e) {
      toast('error', humanError(e));
    } finally {
      setSaving(false);
      void qc.invalidateQueries({ queryKey: ['kmesh-access'] });
    }
  };
  const revoke = async (id: string) => {
    try {
      const res = await api.kmeshAccessRevoke(id);
      toast('success', res.config ? `Доступ отозван. ${await apply(d.mod6, res.config)}` : 'Доступ отозван');
    } catch (e) {
      toast('error', humanError(e));
    }
    void qc.invalidateQueries({ queryKey: ['kmesh-access'] });
  };
  const remove = async () => {
    setRemoving(false);
    const mac = d.mac;
    // Оптимистично: карточка исчезает сразу, не дожидаясь ответа Hub.
    forgetModuleFromCaches(qc, mac);
    try {
      await api.kmeshV1DeleteModule(mac);
      // Отключаемся, чтобы автоподключение не привязало модуль обратно сразу после удаления.
      await connection.disconnect().catch(() => undefined);
      toast('success', 'Модуль удалён из аккаунта. Серверные данные удалятся через 3 дня.');
      router.replace('/modules' as never);
    } catch (e) {
      toast('error', humanError(e));
      // Откат: перезапрос вернёт строку, если сервер её не удалил.
      forgetModuleFromCaches(qc, mac);
    }
  };
  const granted = (k.access.data?.incoming ?? []).filter((g) => g.status === 'granted' && g.mod6 === d.mod6);
  const online = d.live?.clientList ?? [];
  const battery = d.live && d.live.battery > 0 ? `${Math.round(d.live.battery)}%` : null;
  const signal = d.rssi;
  const neighbors = d.neighbors;
  // Первый хоп и признак LoRa на пути знает только INFO подключённого модуля.
  const link = getMeshLinkState();
  // Hub presence точнее всего, но 0 для не-шлюза ничего не доказывает — не показываем его как ноль.
  // Если presence молчит, из INFO достаём только «сам шлюз» (gi 254) или «шлюз — прямой сосед».
  const hops = gatewayHops({
    gateway: d.gateway || link?.gwIface === 254,
    presenceHops: presence.data?.hops,
    nb: d.live?.nb,
  });
  const gatewayId = presence.data?.gatewayId;
  const channel = d.live?.clusterId?.replace(/^ch/, '') ?? null;
  const espnow = espnowTruth({ hw: d.live?.hw, radioCaps: d.radioCaps });
  const updateAvailable = firmwareUpdateAvailable(latestFirmware, d.firmware);
  /** Нагрузка эфира с Hub (из присутствия узла): процент самого занятого радио. */
  const airLoad = (k.modules.data?.modules.find((m) => m.moduleMac === d.mac) as { load?: { pct: number } | null } | undefined)?.load?.pct;
  const role = moduleRoleLabel(d.gateway ? 'gateway' : d.live?.role ?? 'repeater');
  const profile = a ? (a.public ? 'Публичный' : 'Личный') : null;
  const pathText = !link
    ? 'нет данных'
    : link.gwIface === 254
      ? 'модуль сам шлюз'
      : link.gwIface === 0
        ? `ESP-NOW${link.loraPath ? ' · дальше есть LoRa' : ''}`
        : link.gwIface === 1
          ? 'LoRa'
          : link.gateway ? 'шлюз виден' : 'шлюз не виден';

  return (
    <SettingsPage title={d.gateway ? 'Шлюз' : 'Модуль'} subtitle={`MAC ${d.mac.toUpperCase()} · ${d.mod6.toUpperCase()}`}>
      {/* Идентичность и живой статус */}
      <GlassCard style={{ marginBottom: 14 }}>
        <View style={{ padding: 16, gap: 12 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 13 }}>
            <IconTile icon={d.gateway ? 'git-network-outline' : 'radio-outline'} size={62} />
            <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
              <Text style={{ color: theme.textPrimary, fontSize: 22, fontWeight: '800' }} numberOfLines={1}>{d.name}</Text>
              <Text style={{ color: theme.textSecondary, fontSize: 12.5, fontVariant: ['tabular-nums'] }} numberOfLines={1}>
                {role}{profile ? ` · ${profile}` : ''} · mod6 {d.mod6.toUpperCase()}
              </Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5 }}>
                <StatusBadge text={d.heartbeat.short} tone={d.heartbeat.tone} />
                <StatusBadge text="Ваш модуль" tone="neutral" />
                {d.active ? <StatusBadge text="В работе" tone="accent" /> : null}
                {d.gateway ? <StatusBadge text="Шлюз" tone="warning" /> : null}
              </View>
            </View>
          </View>
          <Text style={{ color: theme.textSecondary, fontSize: 13, lineHeight: 18 }}>{d.heartbeat.text}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {signal != null && signal !== 0 ? <Meta icon="wifi-outline" text={`${signal} dBm`} /> : <Meta icon="wifi-outline" text="сигнал —" />}
            {battery ? <Meta icon="battery-half-outline" text={`заряд ${battery}`} /> : <Meta icon="battery-half-outline" text="заряд —" />}
            {neighbors != null ? <Meta icon="git-branch-outline" text={`${neighbors} соседей`} /> : <Meta icon="git-branch-outline" text="соседи —" />}
            <Meta icon="git-commit-outline" text={hops ? gatewayHopsText(hops) : 'хопы: Неизвестно'} />
          </View>
        </View>
      </GlassCard>

      {/* Плитки: только реальные значения */}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 16 }}>
        <InfoTile label="LoRa" value={d.lora.label} icon="radio-outline" tone={d.lora.tone} />
        <InfoTile label="ESP-NOW" value={espnow.label} icon="wifi-outline" tone={espnow.tone} />
        <InfoTile label={updateAvailable ? 'Прошивка · есть новая' : 'Прошивка'} value={firmwareLabel(d.firmware)} icon="hardware-chip-outline" tone={updateAvailable ? 'accent' : 'neutral'} />
        <InfoTile label="Сборка" value={d.firmwareBuild ? `build ${d.firmwareBuild}` : 'нет данных'} icon="construct-outline" />
        {!d.gateway ? <InfoTile label="Bluetooth-клиенты" value={d.live?.clients !== undefined ? `${d.live.clients} из ${d.live.maxClients || 6}` : 'нет данных'} icon="bluetooth-outline" /> : null}
        <InfoTile label="Заряд" value={battery ?? 'нет данных'} icon="battery-half-outline" tone={battery ? 'success' : 'neutral'} />
      </View>

      {updateAvailable ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12, marginBottom: 16, borderRadius: 14, backgroundColor: theme.accentSoft }}>
          <Ionicons name="arrow-up-circle-outline" size={18} color={theme.accent} />
          <Text style={{ flex: 1, color: theme.textPrimary, fontSize: 13, lineHeight: 18 }}>Доступна прошивка {firmwareLabel(latestFirmware)} — обновите модуль, когда он будет рядом.</Text>
        </View>
      ) : null}

      {/* Сеть */}
      <SettingsSection title="Сеть">
        <GlassCard>
          <SettingsRow icon="globe-outline" title="Шлюз" subtitle={d.gateway ? 'Этот модуль сам выводит сеть в интернет' : gatewayId ? `#${gatewayId}` : 'Hub пока не сообщил'} />
          <SettingsRow icon="git-network-outline" title="Кластер" subtitle={d.clusterName || (gatewayId ? `шлюз ${gatewayId}` : 'шлюз пока не сообщён')} />
          <SettingsRow icon="git-commit-outline" title="Хопы до шлюза" subtitle={hops ? gatewayHopsText(hops) : 'Неизвестно: Hub не сообщил'} />
          <SettingsRow icon="swap-horizontal-outline" title="Первый хоп пути" subtitle={`${pathText} · точный маршрут прошивка не отдаёт`} />
          <SettingsRow icon="radio-outline" title="Канал" subtitle={channel ? `${channel}` : d.live?.clusterId ?? 'нет данных'} />
          <SettingsRow icon="hardware-chip-outline" title="LoRa" subtitle={`${d.lora.label}${d.lora.detail ? ` · ${d.lora.detail}` : ''}`}
            right={<StatusBadge text={d.lora.label} tone={d.lora.tone} />} />
          <SettingsRow icon="wifi-outline" title="ESP-NOW" subtitle={`${espnow.label} · ${espnow.detail}`} />
          {airLoad != null ? <SettingsRow icon="speedometer-outline" title="Нагрузка эфира" subtitle={`${airLoad}% самого занятого радио`} /> : null}
          {d.live?.mobile ? <SettingsRow icon="phone-portrait-outline" title="Мобильный шлюз" subtitle="Телефон раздаёт интернет кластеру" /> : null}
        </GlassCard>
      </SettingsSection>

      {/* Доступ */}
      {!d.gateway && a ? (
        <>
          <SettingsSection title="Доступ">
            <ProfilePicker value={a.public} disabled={saving} onChange={(isPublic) => void save({ public: isPublic })} />
          </SettingsSection>

          <SettingsSection title="Кто пользуется модулем">
            <GlassCard>
              {granted.map((g) => {
                const here = online.some((c) => c[0] === g.netId);
                return (
                  <SettingsRow key={g.id} icon="person-outline" title={g.displayName}
                    subtitle={`${here ? 'Подключён сейчас' : 'Не подключён'} · ${g.expiresAt ? `до ${new Date(g.expiresAt).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}` : 'без срока'}`}
                    right={<Btn title="Отозвать" size="s" variant="ghost" onPress={() => void revoke(g.id)} />} />
                );
              })}
              {online.filter((c) => c[1] !== 2 && !granted.some((g) => g.netId === c[0])).map((c, i) => (
                <SettingsRow key={`guest-${i}`} icon="person-outline" title="Участник kMesh" subtitle={c[1] === 1 ? 'Гость · только связь' : 'Ожидает доступа'} />
              ))}
              {!granted.length && !online.some((c) => c[1] !== 2) ? (
                <Text style={{ color: theme.textSecondary, fontSize: 13.5, padding: 16 }}>Гостей нет.</Text>
              ) : null}
            </GlassCard>
          </SettingsSection>

          <SettingsSection title="Настройки доступа">
            <GlassCard>
              <SettingsToggle icon="people-outline" title="Гостевой доступ" subtitle="Другие участники могут работать через модуль" value={a.guests} onValueChange={(v) => void save({ guests: v })} />
              {!a.public ? (
                <SettingsToggle icon="notifications-outline" title="Запросы доступа" subtitle="Другие могут попросить разрешение" value={a.requests} onValueChange={(v) => void save({ requests: v })} />
              ) : null}
              <SettingsToggle icon="repeat-outline" title="Ретрансляция" subtitle="Модуль передаёт пакеты сети дальше" value={a.relay} onValueChange={(v) => void save({ relay: v })} />
              <SettingsRow icon="phone-portrait-outline" title="Подключений одновременно" subtitle="Ваши пакеты всегда идут первыми"
                right={<Text style={{ color: theme.accent, fontSize: 16, fontWeight: '700' }}>{a.maxClients}</Text>}
                onPress={() => void save({ maxClients: (a.maxClients % 6) + 1 })} />
            </GlassCard>
          </SettingsSection>
        </>
      ) : null}

      {/* Трафик */}
      <KMeshTrafficCard modules={[{ mac: d.mac, mod6: d.mod6, name: d.name, own: true }]} mod6={d.mod6} />

      {/* Данные модуля */}
      <ModuleStats device={d} />
      <ModuleFirmware device={d} />
      {!d.gateway && a ? <ModuleApiKey device={d} onChange={() => void qc.invalidateQueries({ queryKey: ['kmesh-access'] })} /> : null}

      {a ? (
        <SettingsSection title="Карта покрытия">
          <GlassCard>
            <SettingsToggle icon="map-outline" title="Показывать на карте"
              subtitle={d.gateway ? 'Шлюзы видны всем участникам' : 'Место определяется автоматически по измерениям телефонов. Выключите, если носите модуль с собой и не хотите это показывать.'}
              value={d.gateway || Boolean(a.mapVisible)}
              onValueChange={(mapVisible) => {
                if (d.gateway) return;
                void save({ mapVisible });
              }} />
          </GlassCard>
        </SettingsSection>
      ) : null}

      {/* Действия */}
      <SettingsSection title="Действия">
        <GlassCard>
          <SettingsRow icon="create-outline" title="Название и железо" subtitle="Имя, LoRa, батарея, мощность ESP-NOW"
            onPress={() => router.push({ pathname: '/module-manage', params: { mac: d.mac, name: d.name } } as never)} />
          <SettingsRow icon="pricetag-outline" title="Продажа модуля" subtitle={d.salePriceMilli && d.salePriceMilli > 0 ? `Выставлен за ${formatKoin(d.salePriceMilli)}` : 'Выставить цену в KOIN'}
            onPress={() => router.push({ pathname: '/module-manage', params: { mac: d.mac, name: d.name } } as never)} />
          <SettingsRow icon="trash-outline" title="Удалить из аккаунта" danger onPress={() => setRemoving(true)} />
        </GlassCard>
      </SettingsSection>
      <SettingsConfirm visible={removing} title="Удалить модуль?" message="Модуль отвяжется от аккаунта, гостевые разрешения перестанут действовать. Данные на сервере хранятся 3 дня и затем удаляются; привязать плату снова можно в любой момент. Пока идёт продажа или передача, удаление недоступно." confirmLabel="Удалить" danger
        onConfirm={() => void remove()} onClose={() => setRemoving(false)} />
      <Text style={{ color: theme.textDisabled, fontSize: 11.5, lineHeight: 16, marginBottom: 8 }}>
        Последняя связь: {d.lastSeenAt ? formatRelative(d.lastSeenAt) : 'ещё не отмечалась'}. Состояние обновляется по heartbeat от Hub, данные радио — по Bluetooth.
      </Text>
    </SettingsPage>
  );
}
