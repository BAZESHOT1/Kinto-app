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

export default function FirmwareScreen() {
  const [custom, setCustom] = React.useState(false);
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
        {custom ? <FlashStep build={null} onDownload={() => undefined} onDone={() => undefined} /> : null}
        <FirmwareWizard />
      </View>
    </SettingsPage>
  );
}
