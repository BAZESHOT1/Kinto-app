/**
 * Шаг «Подключение»: Wi-Fi для выхода шлюза в интернет и OTA.
 * Адрес Hub, ключи и данные сети модулей подставляются сами; модуль привязывается к аккаунту автоматически по MAC после прошивки.
 */
import React from 'react';
import { Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../theme/useTheme';
import { SettingsInput } from '../settings/SettingsWidgets';
import { SettingsToggle } from '../settings/SettingsUI';
import { StepCard } from './FirmwareUI';
import { type FirmwareConfig } from './types';

export function HubStep({
  config,
  onChange,
}: {
  config: FirmwareConfig;
  onChange: (patch: Partial<FirmwareConfig>) => void;
  firmwareVersion?: string;
}) {
  const theme = useTheme();
  const wifi = config.wifi ?? { ssid: '', password: '' };
  const updateWifi = (patch: Partial<{ ssid: string; password: string }>) => onChange({ wifi: { ...wifi, ...patch } });

  return (
    <View>
      <SettingsInput
        label="SSID Wi-Fi"
        value={wifi.ssid}
        onChangeText={(ssid) => updateWifi({ ssid })}
        placeholder="например, HomeMesh"
        autoCapitalize="none"
        autoCorrect={false}
        maxLength={64}
        accessibilityLabel="SSID Wi-Fi сети"
      />
      <SettingsInput
        label="Пароль Wi-Fi"
        value={wifi.password}
        onChangeText={(password) => updateWifi({ password })}
        placeholder="оставьте пустым для открытой сети"
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        maxLength={128}
        accessibilityLabel="Пароль Wi-Fi"
      />
      <Text style={{ color: theme.textDisabled, fontSize: 11.5, marginTop: -4, marginBottom: 14, paddingHorizontal: 2 }}>
        Нужен, чтобы модуль-шлюз выходил в интернет и получал обновления.
      </Text>

      <StepCard>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 }}>
          <Ionicons name="link-outline" size={17} color={theme.accent} />
          <Text style={{ color: theme.textPrimary, fontSize: 14, fontWeight: '700', flex: 1 }}>Автоматическая привязка</Text>
        </View>
        <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17.5 }}>
          После записи прошивки приложение прочитает MAC-адрес платы и привяжет модуль к вашему аккаунту само. Адрес Hub,
          ключи модуля и параметры сети подставляются в прошивку автоматически — вводить их не нужно.
        </Text>
      </StepCard>

      <View style={{ height: 12 }} />
      <StepCard>
        <SettingsToggle
          icon="cloud-download-outline"
          title="OTA-обновления"
          subtitle="модуль сможет обновляться по воздуху после первой прошивки"
          value={config.ota ?? true}
          onValueChange={(ota) => onChange({ ota })}
        />
      </StepCard>
    </View>
  );
}
