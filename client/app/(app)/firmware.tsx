/**
 * Маршрут /firmware: визард сборки и прошивки ESP32-модуля.
 * Сборка идёт на Hub, запись — через Web Serial в Chromium-браузере.
 * Отдельный блок позволяет прошить свой готовый .bin без сборки.
 */
import React from 'react';
import { View } from 'react-native';
import { SettingsPage } from '../../src/components/settings/SettingsUI';
import { FirmwareWizard } from '../../src/components/firmware/FirmwareWizard';
import { FlashStep } from '../../src/components/firmware/FlashStep';
import { Btn } from '../../src/components/Btn';
import { Text } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import * as api from '../../src/data/api';
import { useTheme } from '../../src/theme/useTheme';

export default function FirmwareScreen() {
  const theme = useTheme();
  const [custom, setCustom] = React.useState(false);
  const [cfgNote, setCfgNote] = React.useState('');
  const copyLocalConfig = async () => {
    setCfgNote('');
    try {
      const c = await api.api.kmeshBuildConfig();
      const text = `#pragma once
#define KL_BOOT_NODE_KEY "${c.bootKey}"  // личный ключ одной прошивки, не публикуйте
#define KL_HUB_URL "${c.hubUrl}"
// #define KL_WIFI_SSID "..."   // только для шлюза
// #define KL_WIFI_PASS "..."
`;
      await Clipboard.setStringAsync(text);
      setCfgNote('Скопировано. Вставьте в firmware/klinto_core/pio/local.h (в git не попадает). В нём личный ключ для одного модуля (первое включение — в течение 14 дней); для следующего модуля скопируйте заново.');
    } catch (e) {
      setCfgNote(e instanceof Error ? e.message : 'Не удалось получить параметры сети');
    }
  };
  return (
    <SettingsPage
      title="Прошивка модуля"
      subtitle="Выберите плату и роль, соберите прошивку на Hub и запишите её по USB — или прошейте свой .bin"
    >
      <View style={{ gap: 12 }}>
        <Btn
          title={custom ? 'Скрыть прошивку своего .bin' : 'Прошить свой .bin файл'}
          variant="ghost"
          size="s"
          onPress={() => setCustom((v) => !v)}
        />
        <Btn title="Своя сборка из исходников: параметры pio/local.h" variant="ghost" size="s" onPress={() => void copyLocalConfig()} />
        {cfgNote ? <Text style={{ color: theme.textSecondary, fontSize: 12.5 }}>{cfgNote}</Text> : null}
        {custom ? <FlashStep build={null} onDownload={() => undefined} onDone={() => undefined} /> : null}
        <FirmwareWizard />
      </View>
    </SettingsPage>
  );
}
