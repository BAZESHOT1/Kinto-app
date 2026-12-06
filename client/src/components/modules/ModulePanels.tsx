/** Разделы страницы модуля: статистика, прошивка и API-ключ самого модуля. */
import React from 'react';
import { DocButton } from '../DocView';
import { KMESH_API_DOC } from '../../docs/kmeshApi';
import { Text, View } from 'react-native';
import { api } from '../../data/api';
import { humanError } from '../../data/queries';
import { kv } from '../../crypto/storage';
import { useModuleConnection } from '../../modules/ModuleProvider';
import { updateModule, type OtaProgress } from '../../modules/moduleOta';
import { useTheme } from '../../theme/useTheme';
import { Btn } from '../Btn';
import { GlassCard, SettingsSection, SettingsToggle } from '../settings/SettingsUI';
import { ProgressBar, formatRelative } from '../settings/SettingsWidgets';
import { toast, useApplyConfig, type KmeshDevice } from './kmeshHome';

function Note({ children }: { children: React.ReactNode }) {
  const theme = useTheme();
  return <Text style={{ color: theme.textSecondary, fontSize: 13.5, lineHeight: 19 }}>{children}</Text>;
}

function duration(seconds: number): string {
  const d = Math.floor(seconds / 86400), h = Math.floor((seconds % 86400) / 3600), m = Math.floor((seconds % 3600) / 60);
  return d ? `${d} д ${h} ч` : h ? `${h} ч ${m} мин` : `${m} мин`;
}

/** Счётчики приходят с модуля по Bluetooth; последние запоминаем, чтобы показать и без подключения. */
export function ModuleStats({ device }: { device: KmeshDevice }) {
  const theme = useTheme();
  const key = `kl:mod-stats:${device.mod6}`;
  const live = device.live?.stats;
  const [saved, setSaved] = React.useState<{ at: string; st: number[] } | null>(null);
  React.useEffect(() => {
    if (live) void kv.set(key, JSON.stringify({ at: new Date().toISOString(), st: live }));
    else void kv.get(key).then((v) => setSaved(v ? JSON.parse(v) : null)).catch(() => undefined);
  }, [key, live]);
  const st = live ?? saved?.st;
  const n = (v: number) => v.toLocaleString('ru-RU');
  const rows: Array<[string, string]> = st
    ? [
        ['Работает без перезапуска', duration(st[0])],
        ['Принято пакетов', n(st[1])],
        ['Отправлено пакетов', n(st[2])],
        ['Ретранслировано для сети', n(st[3])],
        ['От ваших телефонов', n(st[6])],
        ['От гостей', n(st[7])],
        ['Передано телефонам', n(st[8])],
        ['Повторных отправок', n(st[4])],
        ['Не доставлено', n(st[5])],
      ]
    : [];
  return (
    <SettingsSection title="Статистика">
      <GlassCard>
        <View style={{ padding: 14, gap: 9 }}>
          {rows.map(([label, value]) => (
            <View key={label} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12 }}>
              <Text style={{ color: theme.textSecondary, fontSize: 14 }}>{label}</Text>
              <Text style={{ color: theme.textPrimary, fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{value}</Text>
            </View>
          ))}
          {!st ? <Note>Статистика появится, когда телефон подключится к модулю по Bluetooth.</Note> : null}
          {!live && saved ? <Note>Данные на момент последнего подключения: {formatRelative(saved.at)}.</Note> : null}
        </View>
      </GlassCard>
    </SettingsSection>
  );
}

export function ModuleFirmware({ device }: { device: KmeshDevice }) {
  const theme = useTheme();
  const connection = useModuleConnection();
  const [progress, setProgress] = React.useState<OtaProgress | null>(null);
  const run = async () => {
    const link = connection.linkFor(device.mod6);
    if (!link?.info) return;
    setProgress({ percent: 0, text: 'Проверяем обновления' });
    try {
      toast('success', await updateModule(link, device.mac, link.info, setProgress));
    } catch (e) {
      toast('error', humanError(e));
    } finally {
      setProgress(null);
    }
  };
  const ready = device.live?.access === 'owner' && Boolean(device.live.chip);
  return (
    <SettingsSection title="Прошивка">
      <GlassCard>
        <View style={{ padding: 14, gap: 10 }}>
          <Text style={{ color: theme.textPrimary, fontSize: 15, fontWeight: '600' }}>{device.firmware ? `Версия ${device.firmware}` : 'Версия неизвестна'}</Text>
          {progress ? (
            <View accessibilityLiveRegion="polite" style={{ gap: 6 }}>
              <ProgressBar pct={progress.percent} tone="accent" />
              <Note>{progress.text} · {progress.percent}%. Держите телефон рядом с модулем и не закрывайте приложение.</Note>
            </View>
          ) : device.live?.custom ? (
            <Note>На модуле своя прошивка. Обновления Kinto её не заменяют.</Note>
          ) : ready ? (
            <Btn title="Обновить по Bluetooth" onPress={() => void run()} />
          ) : (
            <Note>Чтобы обновить модуль, подойдите к нему: телефон должен подключиться по Bluetooth.</Note>
          )}
        </View>
      </GlassCard>
    </SettingsSection>
  );
}

const READ = ['chats.read', 'messages.read', 'profile.read'];

/** Ключ для пейджеров и табло: остаётся на модуле, гости его не получают. */
export function ModuleApiKey({ device, onChange }: { device: KmeshDevice; onChange: () => void }) {
  const apply = useApplyConfig();
  const current = device.access?.apiKey;
  const [send, setSend] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const act = async (fn: () => Promise<string>) => {
    setBusy(true);
    try {
      toast('success', await fn());
    } catch (e) {
      const text = humanError(e);
      toast('error', /module_not_reachable|module_has_no_key/.test(text) ? 'Модуль не на связи со шлюзом. Ключ передаётся только через него.' : text);
    } finally {
      setBusy(false);
      onChange();
    }
  };
  return (
    <SettingsSection title="API-ключ модуля">
      <GlassCard>
        <View style={{ padding: 14, gap: 10 }}>
          <Note>
            Для своих прошивок: пейджера, табло, датчика. Ключ хранится на модуле и работает только с него. Подключённые к модулю люди его не получают, даже если модуль публичный.
          </Note>
          {current ? (
            <>
              <Note>
                Выдан: {current.scopes.includes('messages.send') ? 'чтение и отправка сообщений' : 'только чтение'}.{' '}
                {current.lastUsedAt ? `Использовался ${formatRelative(current.lastUsedAt)}.` : 'Ещё не использовался.'}
              </Note>
              <Btn title="Отозвать ключ" variant="ghost" disabled={busy} onPress={() => void act(async () => {
                const res = await api.kmeshModuleApiKeyDelete(device.mac);
                await apply(device.mod6, res.config);
                return 'Ключ отозван';
              })} />
            </>
          ) : null}
        </View>
        {!current ? <SettingsToggle icon="send-outline" title="Отправка сообщений" subtitle="Без неё модуль только читает" value={send} onValueChange={setSend} /> : null}
        {!current ? (
          <View style={{ padding: 14 }}>
            <Btn title="Выдать ключ модулю" disabled={busy} onPress={() => void act(async () => {
              await api.kmeshModuleApiKey(device.mac, send ? [...READ, 'messages.send'] : READ);
              return 'Ключ отправлен модулю';
            })} />
          </View>
        ) : null}
        <View style={{ padding: 14, paddingTop: 0 }}>
          <DocButton title="Документация по API kMesh" source={KMESH_API_DOC} />
        </View>
      </GlassCard>
    </SettingsSection>
  );
}
