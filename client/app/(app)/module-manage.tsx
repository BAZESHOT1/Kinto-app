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
import { Btn } from '../../src/components/Btn';
import { ModuleConfigSheet } from '../../src/components/modules/ModuleConfigSheet';
import { GatewayWifiModal } from '../../src/components/modules/GatewayWifiModal';
import { useModuleConnection } from '../../src/modules/ModuleProvider';
import { useModules } from '../../src/data/queries';
import * as api from '../../src/data/api';
import { ConnectionTestPanel } from '../../src/components/modules/ConnectionTestPanel';
import { bestRssi, type RemoteModuleSnapshot } from '../../src/components/modules/connectionTest';
import { fetchRemoteSnapshot } from '../../src/components/modules/useConnectionTest';
import { moduleRoleLabel } from '../../src/components/modules/moduleUi';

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

  const rename = async () => {
    setSaved('');
    try {
      await api.api.kmeshV1RenameModule(mac, name.trim());
      setSaved('Название сохранено');
    } catch (e) {
      setSaved(e instanceof Error ? e.message : 'Не удалось сохранить');
    }
  };

  return (
    <SettingsPage title={name || 'Модуль'} subtitle={`Mac: ${mac || '—'}`}>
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
            subtitle="Пины и значения хранятся в памяти модуля; после применения модуль перезагружается"
            onPress={() => setHwOpen(true)}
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
