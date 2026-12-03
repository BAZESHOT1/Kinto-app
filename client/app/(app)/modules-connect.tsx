/** Автоматическое подключение телефона к модулям сети. */
import React from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { api } from '../../src/data/api';
import { humanError } from '../../src/data/queries';
import { toast, useKmesh } from '../../src/components/modules/kmeshHome';
import { parseModuleBleName } from '../../src/modules/identity';
import { disconnectLink, setPoolSettings, type NearbyModule, type PoolMode } from '../../src/modules/meshPool';
import { GlassCard, SettingsPage, SettingsRow, SettingsSection, SettingsToggle } from '../../src/components/settings/SettingsUI';
import { StatusBadge } from '../../src/components/settings/SettingsWidgets';
import { Btn } from '../../src/components/Btn';
import { useTheme } from '../../src/theme/useTheme';

const MODES: Array<[PoolMode, string, string]> = [
  ['auto', 'Автоматически', 'Свои модули, затем с разрешением владельца, затем публичные'],
  ['selected', 'Выбранные устройства', 'Только отмеченные ниже'],
  ['manual', 'Вручную', 'Телефон сам ни к чему не подключается'],
];
const LIMITS: Array<[number, string]> = [[2, '2'], [3, '3'], [5, '5'], [0, 'Максимум']];
const GROUPS: Array<[string, (d: NearbyModule) => boolean]> = [
  ['Мои устройства', (d) => d.kind === 'own'],
  ['С разрешением владельца', (d) => d.kind === 'granted'],
  ['Публичные', (d) => d.kind === 'public'],
  ['Личные модули рядом', (d) => d.kind === 'private'],
];

export default function ModulesConnectScreen() {
  const theme = useTheme();
  const k = useKmesh();
  const { settings, nearby, links } = k.pool;
  const [asked, setAsked] = React.useState<string[]>([]);
  // Свои модули видны в списке, даже когда их нет рядом: выбрать их можно заранее.
  const list: NearbyModule[] = [
    ...k.devices.filter((d) => !d.gateway).map((d) => ({ id: d.mac, name: d.name, rssi: 0, mod6: d.mod6, kind: 'own' as const })),
    ...nearby.filter((n) => !k.devices.some((d) => d.mod6 === n.mod6)),
  ];
  const toggle = (mod6: string) =>
    setPoolSettings({ selected: settings.selected.includes(mod6) ? settings.selected.filter((x) => x !== mod6) : [...settings.selected, mod6] });
  const ask = async (d: NearbyModule) => {
    const owner = parseModuleBleName(d.name)?.ownerPrefix;
    if (!owner) return;
    try {
      await api.kmeshAccessRequest(owner, d.mod6);
      setAsked((v) => [...v, d.mod6]);
      toast('success', 'Запрос отправлен владельцу');
    } catch (e) {
      toast('error', humanError(e));
    }
  };

  if (Platform.OS === 'web') {
    return (
      <SettingsPage title="Подключение к модулям">
        <Text style={{ color: theme.textSecondary, fontSize: 14, lineHeight: 20, marginTop: 20 }}>
          Автоматическое подключение к нескольким модулям работает в приложении для телефона. В браузере модуль подключается вручную.
        </Text>
      </SettingsPage>
    );
  }

  return (
    <SettingsPage title="Подключение к модулям">
      <SettingsSection title="Режим">
        <GlassCard>
          {MODES.map(([mode, title, text]) => (
            <SettingsRow key={mode} title={title} subtitle={text} onPress={() => setPoolSettings({ mode })}
              accessibilityLabel={`${title}${settings.mode === mode ? ', выбрано' : ''}`}
              right={<Ionicons name={settings.mode === mode ? 'radio-button-on' : 'radio-button-off'} size={22} color={settings.mode === mode ? theme.accent : theme.textDisabled} />} />
          ))}
        </GlassCard>
      </SettingsSection>

      {settings.mode !== 'manual' ? (
        <SettingsSection title="Одновременных подключений">
          <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', gap: 8 }}>
            {LIMITS.map(([limit, label]) => {
              const on = settings.limit === limit;
              return (
                <Pressable key={limit} onPress={() => setPoolSettings({ limit })} accessibilityRole="radio" accessibilityState={{ checked: on }}
                  style={{ flexGrow: 1, minHeight: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center', borderWidth: 1.5, borderColor: on ? theme.accent : theme.line }}>
                  <Text style={{ color: on ? theme.accent : theme.textPrimary, fontSize: 15, fontWeight: '600' }}>{label}</Text>
                </Pressable>
              );
            })}
          </View>
          <Text style={{ color: theme.textSecondary, fontSize: 13, lineHeight: 18, marginTop: 8 }}>
            Данные идут через один модуль, остальные готовы его заменить. Чем больше подключений, тем быстрее садится батарея.
          </Text>
          <GlassCard style={{ marginTop: 10 }}>
            <SettingsToggle icon="refresh-outline" title="Переподключаться" subtitle="Если связь с модулем пропала" value={settings.reconnect} onValueChange={(reconnect) => setPoolSettings({ reconnect })} />
          </GlassCard>
        </SettingsSection>
      ) : null}

      {GROUPS.map(([title, match]) => {
        const items = list.filter(match);
        if (!items.length) return null;
        return (
          <SettingsSection key={title} title={title}>
            <GlassCard>
              {items.map((d) => {
                const link = links.find((l) => l.mod6 === d.mod6);
                const active = k.primary?.bleMod6 === d.mod6;
                const name = d.kind === 'own' ? d.name : `Модуль ${d.mod6.toUpperCase()}`;
                const status = active ? 'В работе' : link ? 'Запасной' : null;
                if (d.kind === 'private') {
                  return (
                    <SettingsRow key={d.mod6} icon="lock-closed-outline" title={name} subtitle={d.adv?.requests === false ? 'Владелец не принимает запросы' : 'Нужно разрешение владельца'}
                      right={d.adv?.requests === false ? undefined : <Btn title={asked.includes(d.mod6) ? 'Отправлено' : 'Запросить'} size="s" variant="ghost" disabled={asked.includes(d.mod6)} onPress={() => void ask(d)} />} />
                  );
                }
                if (settings.mode === 'selected') {
                  return <SettingsToggle key={d.mod6} icon="radio-outline" title={name} subtitle={status ?? 'Не подключён'} value={settings.selected.includes(d.mod6)} onValueChange={() => toggle(d.mod6)} />;
                }
                return (
                  <SettingsRow key={d.mod6} icon="radio-outline" title={name} subtitle={status ? undefined : 'Не подключён'}
                    right={link ? <Btn title="Отключить" size="s" variant="ghost" onPress={() => void disconnectLink(d.mod6)} /> : status ? <StatusBadge text={status} tone="success" /> : undefined} />
                );
              })}
            </GlassCard>
          </SettingsSection>
        );
      })}
      <Btn title={k.connection.busy ? 'Ищем…' : 'Подключить модуль рядом'} variant="ghost" disabled={Boolean(k.connection.busy)}
        onPress={() => void k.connection.connectBle().then((i) => { if (!i) toast('info', k.connection.getLastError() ?? 'Модуль не найден'); })} />
    </SettingsPage>
  );
}
