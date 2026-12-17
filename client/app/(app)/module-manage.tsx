/**
 * Управление модулем: название, параметры железа (батарея, LED, LoRa, мощность ESP-NOW, тип узла), Wi-Fi шлюза.
 * Настройки подписываются Hub (только владелец) и уходят в модуль по BLE/USB, либо через подключённый модуль по kMesh —
 * хранятся в памяти модуля, перепрошивка не нужна.
 */
import React from 'react';
import { Text, TextInput, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useTheme } from '../../src/theme/useTheme';
import { GlassCard, SettingsPage, SettingsRow, SettingsSection } from '../../src/components/settings/SettingsUI';
import { StatusBadge } from '../../src/components/settings/SettingsWidgets';
import { Btn } from '../../src/components/Btn';
import { ModuleConfigSheet } from '../../src/components/modules/ModuleConfigSheet';
import { GatewayWifiModal } from '../../src/components/modules/GatewayWifiModal';
import { useModuleConnection } from '../../src/modules/ModuleProvider';
import { useModules } from '../../src/data/queries';
import * as api from '../../src/data/api';
import { ConnectionTestPanel } from '../../src/components/modules/ConnectionTestPanel';
import { bestRssi, type RemoteModuleSnapshot } from '../../src/components/modules/connectionTest';
import { fetchRemoteSnapshot } from '../../src/components/modules/useConnectionTest';
import { espnowEnabled, heartbeatView, IconTile, loraTruth } from '../../src/components/modules/kmeshHome';
import { firmwareLabel, moduleRoleLabel } from '../../src/components/modules/moduleUi';

export default function ModuleManageScreen() {
  const theme = useTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ mac?: string; name?: string }>();
  const mac = String(params.mac ?? '');
  const connection = useModuleConnection();
  const modules = useModules();
  const [name, setName] = React.useState(String(params.name ?? ''));
  const [saved, setSaved] = React.useState('');
  const [hwOpen, setHwOpen] = React.useState(false);
  const [wifiOpen, setWifiOpen] = React.useState(false);
  const [saleText, setSaleText] = React.useState('');
  const [saleTouched, setSaleTouched] = React.useState(false);
  const [saleBusy, setSaleBusy] = React.useState(false);
  const [saleOverride, setSaleOverride] = React.useState<number | null>(null);
  const [saleMsg, setSaleMsg] = React.useState('');

  const key = (v: string) => v.toLowerCase().replace(/^esp32-/, '').replace(/[^0-9a-f]/g, '');
  const row = (modules.data ?? []).find((m) => key(m.hardwareId ?? m.boardUuid ?? m.board_uuid ?? '') === key(mac)) ?? null;
  const info = connection.connected ? connection.info : null;
  const live = info && key(info.hardwareId) === key(mac) ? info : null;
  const isGateway = (live?.role ?? row?.role) === 'gateway';
  /** Запасной серверный снимок из уже загруженного списка модулей (режим B без свежего запроса). */
  const fallbackSnapshot: RemoteModuleSnapshot = {
    lastSeenAt: row?.lastSeenAt ?? row?.last_seen_at ?? null,
    online: row?.online ?? null,
    rssiDbm: bestRssi(row?.rssi, live?.rssi),
    batteryPct: live && live.battery > 0 ? live.battery : row && row.battery > 0 ? row.battery : null,
    firmware: live?.firmware || row?.firmware || null,
    hops: null,
    roleLabel: moduleRoleLabel(live?.role ?? row?.role),
  };

  /** Текущая цена продажи из списка модулей (milli KOIN); >0 — выставлен. */
  const salePriceMilli = saleOverride ?? row?.salePriceMilli ?? null;
  // Подхватываем цену с сервера один раз, пока пользователь поле не трогал.
  React.useEffect(() => {
    if (!saleTouched && salePriceMilli != null && salePriceMilli > 0) {
      setSaleText(api.formatKoin(salePriceMilli).replace(/ ?KOIN$/, '').replace(/\s/g, '').replace(',', '.'));
    }
  }, [salePriceMilli, saleTouched]);

  const setSale = async (milli: number) => {
    if (!mac || saleBusy) return;
    setSaleBusy(true);
    setSaleMsg('');
    try {
      await api.api.koinSetModuleSale(mac, milli);
      setSaleMsg(milli > 0 ? 'Модуль выставлен на продажу' : 'Модуль снят с продажи');
      setSaleOverride(milli);
      setSaleTouched(false);
    } catch (e) {
      setSaleMsg(api.koinErrorText(e));
    } finally {
      setSaleBusy(false);
    }
  };

  const applySalePrice = () => {
    const milli = api.parseKoinToMilli(saleText);
    if (milli == null || milli <= 0) {
      setSaleMsg('Укажите цену в KOIN, например 12.5');
      return;
    }
    void setSale(milli);
  };

  const rename = async () => {
    setSaved('');
    try {
      await api.api.kmeshV1RenameModule(mac, name.trim());
      setSaved('Название сохранено');
    } catch (e) {
      setSaved(e instanceof Error ? e.message : 'Не удалось сохранить');
    }
  };

  const lora = loraTruth({ hw: live?.hw, lora: live?.lora });
  const espnow = espnowEnabled(live?.hw);
  const heartbeat = heartbeatView(row?.lastSeenAt ?? row?.last_seen_at ?? null, Boolean(live));
  const mod6 = mac.replace(/[^0-9a-f]/gi, '').slice(-6).toUpperCase() || '—';

  return (
    <SettingsPage title={name || 'Модуль'} subtitle={`Mac: ${mac || '—'}`}>
      <GlassCard style={{ marginBottom: 14 }}>
        <View style={{ padding: 14, gap: 9 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <IconTile icon={isGateway ? 'git-network-outline' : 'radio-outline'} size={50} />
            <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
              <Text style={{ color: theme.textPrimary, fontSize: 18, fontWeight: '800' }} numberOfLines={1}>{name || 'Модуль'}</Text>
              <Text style={{ color: theme.textSecondary, fontSize: 12.5 }} numberOfLines={1}>
                {moduleRoleLabel(live?.role ?? row?.role)} · mod6 {mod6} · ваш модуль
              </Text>
            </View>
            <StatusBadge text={heartbeat.short} tone={heartbeat.tone} />
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            <StatusBadge text={`LoRa: ${lora.label}`} tone={lora.tone} />
            <StatusBadge text={`ESP-NOW: ${espnow == null ? 'нет данных' : espnow ? 'вкл' : 'выкл'}`} tone="neutral" />
            <StatusBadge text={`прошивка ${firmwareLabel(live?.firmware ?? row?.firmware)}`} tone="neutral" />
          </View>
          {live ? <Text style={{ color: theme.textSecondary, fontSize: 12.5, lineHeight: 17 }}>{lora.detail}. Заряд {live.battery > 0 ? `${Math.round(live.battery)}%` : 'не сообщён'}.</Text> : null}
        </View>
      </GlassCard>
      <SettingsSection title="Название" delay={0}>
        <GlassCard>
          <View style={{ padding: 12, gap: 8 }}>
            <TextInput
              value={name}
              onChangeText={setName}
              placeholder="Название модуля"
              placeholderTextColor={theme.textDisabled}
              maxLength={31}
              style={{ color: theme.textPrimary, fontSize: 15, height: 40, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: theme.line }}
            />
            <Btn title="Сохранить название" size="s" onPress={() => void rename()} />
            {saved ? <Text style={{ color: theme.textSecondary, fontSize: 12.5 }}>{saved}</Text> : null}
          </View>
        </GlassCard>
      </SettingsSection>

      <SettingsSection title="Продажа модуля" delay={30}>
        <GlassCard>
          <View style={{ padding: 12, gap: 8 }}>
            <Text style={{ color: theme.textSecondary, fontSize: 12.5, lineHeight: 18 }}>
              {salePriceMilli != null && salePriceMilli > 0
                ? `Сейчас выставлен за ${api.formatKoin(salePriceMilli)}. Покупатель оплатит KOIN в эскроу, деньги придут после подтверждения передачи.`
                : 'Выставьте цену в KOIN — модуль появится на карте и в кошельке «Рынок». Покупатель платит в эскроу (48 часов).'}
            </Text>
            <TextInput
              value={saleText}
              onChangeText={(v) => { setSaleText(v); setSaleTouched(true); }}
              placeholder="Цена, KOIN (например 12.5)"
              placeholderTextColor={theme.textDisabled}
              keyboardType="decimal-pad"
              style={{ color: theme.textPrimary, fontSize: 15, height: 40, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: theme.line }}
            />
            <Btn title={salePriceMilli != null && salePriceMilli > 0 ? 'Обновить цену' : 'Выставить на продажу'} size="s" loading={saleBusy} disabled={saleBusy || !mac} onPress={applySalePrice} />
            {salePriceMilli != null && salePriceMilli > 0 ? (
              <Btn title="Снять с продажи" variant="danger" size="s" loading={saleBusy} disabled={saleBusy} onPress={() => void setSale(0)} />
            ) : null}
            {saleMsg ? <Text style={{ color: theme.textSecondary, fontSize: 12.5 }}>{saleMsg}</Text> : null}
          </View>
        </GlassCard>
      </SettingsSection>

      <SettingsSection title="Связь с модулем" delay={40}>
        <GlassCard>
          <View style={{ padding: 12, gap: 6 }}>
            <Text style={{ color: theme.textSecondary, fontSize: 12.5, lineHeight: 18 }}>
              {live
                ? 'Модуль подключён по Bluetooth/USB: настройки применяются сразу.'
                : 'Модуль не подключён напрямую: настройки уйдут через подключённый модуль по kMesh и применятся, когда он услышит команду.'}
            </Text>
          </View>
        </GlassCard>
      </SettingsSection>

      <SettingsSection title="Тест связи" delay={60}>
        <ConnectionTestPanel
          moduleName={name || undefined}
          liveRawLink={live ? (connection.connection?.rawLink ?? null) : null}
          liveUnavailableNote={live && !connection.connection?.rawLink
            ? 'Прямой PING по этому подключению недоступен: у транспорта нет raw-канала (USB в браузере). Показан серверный снимок.'
            : null}
          remoteSnapshot={fallbackSnapshot}
          refreshRemote={() => fetchRemoteSnapshot({
            mac,
            nodeId: live?.nodeId ?? null,
            topoRootNodeId: connection.info?.nodeId ?? null,
          })}
        />
      </SettingsSection>

      <SettingsSection title="Параметры железа" delay={80}>
        <GlassCard>
          <SettingsRow
            icon="options-outline"
            title="Тип узла, батарея, LED, LoRa, мощность ESP-NOW"
            subtitle={`LoRa: ${lora.label}. Пины и значения хранятся в памяти модуля; после применения модуль перезагружается`}
            onPress={() => setHwOpen(true)}
          />
          <SettingsRow
            icon="hardware-chip-outline"
            title="Прошивка"
            subtitle={`${firmwareLabel(live?.firmware ?? row?.firmware)}${live?.build ? ` · build ${live.build}` : ''}`}
            right={<StatusBadge text={live?.custom ? 'своя' : 'Kinto'} tone="neutral" />}
          />
          {isGateway ? (
            <SettingsRow
              icon="wifi-outline"
              title="Wi-Fi шлюза"
              subtitle="Сеть и пароль роутера; требуется прямое подключение к шлюзу"
              onPress={() => setWifiOpen(true)}
            />
          ) : null}
        </GlassCard>
      </SettingsSection>

      <ModuleConfigSheet target={hwOpen ? { name, mac } : null} onClose={() => setHwOpen(false)} />
      <GatewayWifiModal
        visible={wifiOpen}
        module={row}
        connected={Boolean(live)}
        saving={connection.configuring}
        onClose={() => setWifiOpen(false)}
        onSave={(ssid, password) => connection.configureGateway(ssid, password)}
      />
    </SettingsPage>
  );
}
