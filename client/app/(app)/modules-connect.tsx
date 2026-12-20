/** Автоматическое подключение телефона к модулям сети. */
import React from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import { loadCachedIdentity } from '../../src/kmesh/v1/identity';
import { api } from '../../src/data/api';
import { humanError } from '../../src/data/queries';
import { toast, useKmesh } from '../../src/components/modules/kmeshHome';
import { parseModuleBleName } from '../../src/modules/identity';
import { askOwner, connectNearby, disconnectLink, refreshNearby, setDeviceDisabled, setPoolSettings, type NearbyModule, type PoolMode } from '../../src/modules/meshPool';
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
  ['Без владельца', (d) => d.kind === 'free'],
  // Личные показываются, только если владелец допускает гостей.
  ['Личные модули рядом', (d) => d.kind === 'private' && d.adv?.guests !== false],
];

/** mod6 так, как его называет модуль: BLE-поле, иначе хвост MAC. */
const mod6Of = (info: { bleMod6?: string; hardwareId: string }): string =>
  String(info.bleMod6 ?? info.hardwareId.slice(-6)).toLowerCase();

/** Строка списка: скан, аккаунт, запасное соединение и рабочий модуль сведены по mod6. */
interface PoolRow {
  mod6: string;
  name: string;
  kind: NearbyModule['kind'];
  rssi: number;
  adv?: NearbyModule['adv'];
  gateway: boolean;
}

/** Компактный переключатель в строке устройства (как у SettingsToggle). */
function MiniSwitch({ value, onValueChange, label }: { value: boolean; onValueChange: (v: boolean) => void; label: string }) {
  const theme = useTheme();
  return (
    <Pressable accessibilityRole="switch" accessibilityState={{ checked: value }}
      accessibilityLabel={`${label}: ${value ? 'включено' : 'выключено'}`} hitSlop={6}
      onPress={() => onValueChange(!value)}
      style={{ width: 42, height: 24, borderRadius: 999, borderWidth: 1, padding: 2, justifyContent: 'center', backgroundColor: value ? theme.accent : theme.surfacePressed, borderColor: value ? theme.accent : theme.line }}>
      <View style={{ width: 18, height: 18, borderRadius: 999, backgroundColor: value ? theme.onAccent : theme.textSecondary, alignSelf: value ? 'flex-end' : 'flex-start' }} />
    </Pressable>
  );
}

export default function ModulesConnectScreen() {
  const theme = useTheme();
  const k = useKmesh();
  const { settings, nearby, links } = k.pool;
  const disabled = settings.disabled ?? [];
  const primaryMod6 = k.primary ? mod6Of(k.primary) : '';
  const [asked, setAsked] = React.useState<string[]>([]);
  const [connecting, setConnecting] = React.useState('');
  const [disconnecting, setDisconnecting] = React.useState('');
  const [scanNote, setScanNote] = React.useState('');
  const ownedKey = k.devices.map((d) => d.mod6).join(',');
  /* Пока страница открыта, сами осматриваемся: список «рядом» не должен зависеть от фонового автоподключения. */
  useFocusEffect(
    React.useCallback(() => {
      if (Platform.OS === 'web') return undefined;
      let alive = true;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const look = async () => {
        try {
          const identity = await loadCachedIdentity().catch(() => null);
          await refreshNearby(identity?.blePrefix ?? null, new Set(ownedKey.split(',').filter(Boolean)));
          if (alive) setScanNote('');
        } catch (e) {
          console.log('[ble] nearby failed:', e instanceof Error ? `${e.name}: ${e.message}` : String(e));
          if (alive) setScanNote(humanError(e));
        }
        if (alive) timer = setTimeout(() => void look(), 7000);
      };
      void look();
      return () => {
        alive = false;
        if (timer) clearTimeout(timer);
      };
    }, [ownedKey]),
  );
  /* Все устройства сводим по mod6: аккаунт (включая шлюз), скан, запасные соединения и рабочий модуль.
   * Ни одно реально используемое устройство не должно пропасть из списка. */
  const rows: PoolRow[] = [];
  const rowAt = new Map<string, number>();
  const put = (row: PoolRow) => {
    const mod6 = row.mod6.toLowerCase();
    const at = rowAt.get(mod6);
    if (at === undefined) {
      rowAt.set(mod6, rows.length);
      rows.push({ ...row, mod6 });
      return;
    }
    const prev = rows[at];
    // Роль шлюза не теряем, даже если скан о ней не знает, а имя из аккаунта красивее BLE-имени.
    rows[at] = { ...prev, rssi: row.rssi || prev.rssi, adv: row.adv ?? prev.adv, gateway: prev.gateway || row.gateway };
  };
  for (const d of k.devices) put({ mod6: d.mod6, name: d.name, kind: 'own', rssi: 0, gateway: d.gateway });
  // Соединения важнее скана: подключённое устройство не должно спрятаться в «личных».
  for (const l of links) put({ mod6: l.mod6, name: l.info.name || `Модуль ${l.mod6.toUpperCase()}`, kind: l.kind, rssi: l.info.rssi, gateway: l.info.role === 'gateway' || Boolean(l.info.gateway) });
  if (k.primary) {
    const info = k.primary;
    const mod6 = mod6Of(info);
    const own = !info.ownerPrefix || info.ownerPrefix === '00000000' || info.access === 'owner';
    put({ mod6, name: info.name || `Модуль ${mod6.toUpperCase()}`, kind: own ? 'own' : info.isPublic ? 'public' : 'granted', rssi: info.rssi, gateway: info.role === 'gateway' || Boolean(info.gateway) });
  }
  for (const n of nearby) put({ mod6: n.mod6, name: n.name, kind: n.kind, rssi: n.rssi, adv: n.adv, gateway: false });
  const toggle = (mod6: string) => {
    if (settings.selected.includes(mod6)) {
      setPoolSettings({ selected: settings.selected.filter((x) => x !== mod6) });
      return;
    }
    // Явный выбор снимает исключение из автоподключения.
    setDeviceDisabled(mod6, false);
    setPoolSettings({ selected: [...settings.selected, mod6] });
  };
  const ask = async (d: NearbyModule) => {
    if (!parseModuleBleName(d.name)) return;
    try {
      /* Без интернета запрос уходит через сам модуль. */
      await askOwner(d);
      setAsked((v) => [...v, d.mod6]);
      toast('success', 'Запрос получен: ждём решения владельца');
    } catch (e) {
      toast('error', humanError(e));
    }
  };
  const connect = async (d: NearbyModule) => {
    setConnecting(d.mod6);
    try {
      await connectNearby(d);
      toast('success', 'Модуль подключён');
    } catch (e) {
      toast('error', humanError(e));
    } finally {
      setConnecting('');
    }
  };
  /** Отключить устройство и не дать автоподключению вернуть его само. */
  const disconnect = async (d: PoolRow) => {
    setDisconnecting(d.mod6);
    try {
      // В авторежиме - исключение с переключателем, в «выбранных» - снятие выбора.
      if (settings.mode === 'auto') setDeviceDisabled(d.mod6, true);
      else if (settings.mode === 'selected') setPoolSettings({ selected: settings.selected.filter((x) => x !== d.mod6) });
      await disconnectLink(d.mod6);
      if (primaryMod6 === d.mod6) {
        await k.connection.disconnect();
        // В ручном режиме ничего не поднимаем сами. Иначе связь вернётся через другой
        // модуль: исключённый шлюз больше не кандидат.
        if (settings.mode !== 'manual') setTimeout(() => void k.connection.restore(), 800);
      }
      toast('info', settings.mode === 'selected'
        ? 'Устройство отключено и снято с выбора'
        : settings.mode === 'manual'
          ? d.gateway ? 'Шлюз отключён' : 'Устройство отключено'
          : d.gateway ? 'Шлюз отключён и исключён из автоподключения' : 'Устройство отключено и исключено из автоподключения');
    } catch (e) {
      toast('error', humanError(e));
    } finally {
      setDisconnecting('');
    }
  };
  const around = (mod6: string) => nearby.find((n) => n.mod6 === mod6);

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
        const items = rows.filter(match);
        if (!items.length) return null;
        return (
          <SettingsSection key={title} title={title}>
            <GlassCard>
              {items.map((d) => {
                const link = links.find((l) => l.mod6 === d.mod6);
                const active = primaryMod6 === d.mod6;
                const name = d.kind === 'own' ? d.name : `Модуль ${d.mod6.toUpperCase()}`;
                const status = active ? 'В работе' : link ? 'Запасной' : null;
                if (d.kind === 'private') {
                  return (
                    <SettingsRow key={d.mod6} icon="lock-closed-outline" title={name} subtitle={d.adv?.requests === false ? 'Владелец не принимает запросы' : 'Нужно разрешение владельца'}
                      right={d.adv?.requests === false ? undefined : <Btn title={asked.includes(d.mod6) ? 'Отправлено' : 'Запросить'} size="s" variant="ghost" disabled={asked.includes(d.mod6)} onPress={() => void ask(d)} />} />
                  );
                }
                const here = around(d.mod6);
                const excluded = disabled.includes(d.mod6);
                const chosen = settings.selected.includes(d.mod6);
                const base = status ?? (here ? `Рядом, сигнал ${here.rssi} дБм` : 'Не подключён');
                const notes = [
                  settings.mode === 'auto' && excluded ? 'автоподключение выключено' : '',
                  settings.mode === 'selected' ? (chosen ? 'выбран' : 'не выбран') : '',
                ].filter(Boolean);
                return (
                  <SettingsRow key={d.mod6} icon={d.gateway ? 'wifi-outline' : 'radio-outline'} title={name}
                    subtitle={notes.length ? `${base} · ${notes.join(' · ')}` : base}
                    right={
                      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 6, flexWrap: 'wrap', flexShrink: 1 }}>
                        {d.gateway ? <StatusBadge text="Шлюз" tone="accent" /> : null}
                        {active || link ? <Btn title={disconnecting === d.mod6 ? 'Отключаем…' : 'Отключить'} size="s" variant="ghost" disabled={Boolean(disconnecting)} onPress={() => void disconnect(d)} />
                          : here && (settings.mode !== 'selected' || chosen) ? <Btn title={connecting === d.mod6 ? 'Подключаем…' : 'Подключить'} size="s" variant="ghost" disabled={Boolean(connecting)} onPress={() => void connect(here)} />
                          : null}
                        {settings.mode === 'auto' ? <MiniSwitch label="Не подключаться автоматически" value={excluded} onValueChange={(v) => setDeviceDisabled(d.mod6, v)} /> : null}
                        {settings.mode === 'selected' ? <MiniSwitch label="Выбрано для подключения" value={chosen} onValueChange={() => toggle(d.mod6)} /> : null}
                      </View>
                    } />
                );
              })}
            </GlassCard>
          </SettingsSection>
        );
      })}
      {scanNote ? <Text style={{ color: theme.danger, fontSize: 13, marginVertical: 8 }}>{scanNote}</Text> : null}
      <Btn title={k.connection.busy ? 'Ищем…' : 'Подключить модуль рядом'} variant="ghost" disabled={Boolean(k.connection.busy)}
        onPress={() => void k.connection.connectBle().then((i) => { if (!i) toast('info', k.connection.getLastError() ?? 'Модуль не найден'); })} />
    </SettingsPage>
  );
}
