/** Добавление устройства: тип → подключить готовое или прошить → профиль доступа (на странице модуля). */
import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { SettingsPage } from '../../src/components/settings/SettingsUI';
import { StatusBadge } from '../../src/components/settings/SettingsWidgets';
import { ConnectModuleFlow } from '../../src/components/modules/ConnectModuleFlow';
import { useModuleConnection } from '../../src/modules/ModuleProvider';
import { useTheme } from '../../src/theme/useTheme';

type Kind = 'gateway' | 'module';

function Choice({ icon, title, text, badge, highlight, onPress }: {
  icon: keyof typeof Ionicons.glyphMap; title: string; text: string; badge?: string; highlight?: boolean; onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`${title}. ${text}`}
      style={({ pressed }) => ({ marginTop: 12, padding: 16, gap: 8, borderRadius: 18, borderWidth: 1.5, borderColor: highlight ? theme.accent : theme.line, opacity: pressed ? 0.7 : 1 })}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <Ionicons name={icon} size={25} color={highlight ? theme.accent : theme.textPrimary} />
        <Text style={{ flex: 1, color: theme.textPrimary, fontSize: 17, fontWeight: '700' }}>{title}</Text>
        {badge ? <StatusBadge text={badge} tone="success" /> : null}
      </View>
      <Text style={{ color: theme.textSecondary, fontSize: 14, lineHeight: 20 }}>{text}</Text>
    </Pressable>
  );
}

export default function ModulesAddScreen() {
  const theme = useTheme();
  const qc = useQueryClient();
  const connection = useModuleConnection();
  const [kind, setKind] = useState<Kind | null>(null);
  const [mode, setMode] = useState<'module' | 'claim' | 'flash' | null>(null);

  return (
    <SettingsPage title="Добавление устройства" subtitle={`Шаг ${kind ? 2 : 1} из 3`}>
      <Text style={{ color: theme.textPrimary, fontSize: 23, fontWeight: '800', marginTop: 14 }}>
        {!kind ? 'Что подключаем?' : kind === 'gateway' ? 'Шлюз уже прошит?' : 'Модуль уже прошит?'}
      </Text>
      {!kind ? (
        <>
          <Choice icon="git-network-outline" title="Шлюз" onPress={() => setKind('gateway')}
            text="Связывает радиосеть kMesh с серверами Kinto. Нужен Wi-Fi с интернетом." />
          <Choice icon="radio-outline" title="Модуль сети" badge="Рекомендуется" highlight onPress={() => setKind('module')}
            text="Расширяет покрытие и подключает телефоны к сети по Bluetooth. Подойдёт и для дома, и для рюкзака." />
        </>
      ) : (
        <>
          <Choice icon="checkmark-done-outline" title="Да, подключить" onPress={() => setMode(kind === 'gateway' ? 'claim' : 'module')}
            text={kind === 'gateway' ? 'Найдём включённый шлюз по его 8-значному номеру.' : 'Найдём модуль по Bluetooth или USB и привяжем к вашему аккаунту.'} />
          <Choice icon="hardware-chip-outline" title="Нет, прошить" onPress={() => setMode('flash')}
            text="Соберём прошивку для вашей платы и запишем её по USB с компьютера." />
          <Choice icon="arrow-back" title="Другое устройство" text="Вернуться к выбору типа." onPress={() => setKind(null)} />
        </>
      )}
      <ConnectModuleFlow
        visible={mode !== null}
        initialMode={mode ?? undefined}
        flashRole={kind === 'gateway' ? 'gateway' : 'wearable'}
        onClose={() => setMode(null)}
        onComplete={() => {
          setMode(null);
          void qc.invalidateQueries({ queryKey: ['kmesh-home'] });
          void qc.invalidateQueries({ queryKey: ['kmesh-access'] });
          // Третий шаг — профиль доступа — на странице подключённого модуля.
          const mac = connection.info?.role !== 'gateway' ? connection.info?.hardwareId : undefined;
          router.replace((mac && kind === 'module' ? { pathname: '/module-view', params: { mac } } : '/modules') as never);
        }}
      />
    </SettingsPage>
  );
}
