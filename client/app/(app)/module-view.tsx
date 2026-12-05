/** Страница своего модуля: состояние, кто подключён, профиль доступа и настройки. Меняет их только владелец. */
import { currentPlace } from '../../src/geo/geoCollector';
import React from 'react';
import { Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { api, type KmeshModuleAccess } from '../../src/data/api';
import { humanError } from '../../src/data/queries';
import { IconTile, ProfilePicker, toast, useApplyConfig, useKmesh } from '../../src/components/modules/kmeshHome';
import { GlassCard, SettingsPage, SettingsRow, SettingsSection, SettingsToggle } from '../../src/components/settings/SettingsUI';
import { SettingsConfirm, StatusBadge, formatRelative } from '../../src/components/settings/SettingsWidgets';
import { ModuleApiKey, ModuleFirmware, ModuleStats } from '../../src/components/modules/ModulePanels';
import { Btn } from '../../src/components/Btn';
import { useTheme } from '../../src/theme/useTheme';

function Tile({ label, value }: { label: string; value: string }) {
  const theme = useTheme();
  return (
    <View style={{ flexGrow: 1, flexBasis: '45%', padding: 12, borderRadius: 16, backgroundColor: theme.surfacePressed, gap: 3 }}>
      <Text style={{ color: theme.textSecondary, fontSize: 12.5 }}>{label}</Text>
      <Text style={{ color: theme.textPrimary, fontSize: 17, fontWeight: '700' }} numberOfLines={1}>{value}</Text>
    </View>
  );
}

export default function ModuleViewScreen() {
  const theme = useTheme();
  const qc = useQueryClient();
  const params = useLocalSearchParams<{ mac?: string }>();
  const k = useKmesh();
  const apply = useApplyConfig();
  const [saving, setSaving] = React.useState(false);
  const [removing, setRemoving] = React.useState(false);
  const key = String(params.mac ?? '').toLowerCase().replace(/^esp32-/, '').replace(/[^0-9a-f]/g, '');
  const d = k.devices.find((x) => x.mac.replace(/:/g, '') === key);

  if (!d) {
    return (
      <SettingsPage title="Модуль">
        <Text style={{ color: theme.textSecondary, fontSize: 14, textAlign: 'center', marginTop: 40 }}>
          {k.modules.isLoading ? 'Загружаем…' : 'Модуль не найден в вашем аккаунте.'}
        </Text>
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
  /** Место модуля берётся с телефона: владелец стоит рядом с модулем. */
  const placeHere = async (extra: Partial<KmeshModuleAccess> = {}) => {
    setSaving(true);
    try {
      const fix = await currentPlace();
      await api.kmeshModuleAccess(d.mac, { ...extra, place: { lat: fix.lat, lon: fix.lon, acc: Math.round(Math.max(1, fix.acc)) } });
      toast('success', `Место модуля сохранено, точность около ${Math.round(fix.acc)} м`);
    } catch (e) {
      /* Согласие на показ сохраняется и без геопозиции: место может оцениться по измерениям. */
      if (Object.keys(extra).length) await api.kmeshModuleAccess(d.mac, extra).catch(() => undefined);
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
    try {
      await api.kmeshV1DeleteModule(d.mac);
      void qc.invalidateQueries({ queryKey: ['kmesh-home'] });
      router.replace('/modules' as never);
    } catch (e) {
      toast('error', humanError(e));
    }
  };
  const granted = (k.access.data?.incoming ?? []).filter((g) => g.status === 'granted' && g.mod6 === d.mod6);
  const online = d.live?.clientList ?? [];
  const battery = d.live && d.live.battery > 0 ? `${Math.round(d.live.battery)}%` : null;

  return (
    <SettingsPage title={d.gateway ? 'Шлюз' : 'Модуль сети'}>
      <View style={{ alignItems: 'center', gap: 8, marginVertical: 14 }}>
        <IconTile icon={d.gateway ? 'git-network-outline' : 'radio-outline'} size={84} />
        <Text style={{ color: theme.textPrimary, fontSize: 23, fontWeight: '800', textAlign: 'center' }}>{d.name}</Text>
        <View style={{ flexDirection: 'row' }}>
          <StatusBadge text={d.online ? 'В сети' : d.lastSeenAt ? `Был в сети ${formatRelative(d.lastSeenAt)}` : 'Не в сети'} tone={d.online ? 'success' : 'neutral'} />
        </View>
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 16 }}>
        {!d.gateway ? <Tile label="Подключено по Bluetooth" value={d.live?.clients !== undefined ? `${d.live.clients} из ${d.live.maxClients || 6}` : 'Нет данных'} /> : null}
        {!d.gateway ? <Tile label="Ретрансляция" value={a?.relay === false ? 'Выключена' : 'Включена'} /> : null}
        <Tile label="LoRa" value={d.lora ? 'Работает' : 'Нет сигнала'} />
        {battery ? <Tile label="Заряд" value={battery} /> : <Tile label="Прошивка" value={d.firmware || 'Неизвестна'} />}
      </View>

      {!d.gateway && a ? (
        <>
          <SettingsSection title="Профиль доступа">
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

      {!d.gateway ? <ModuleStats device={d} /> : null}
      {!d.gateway ? <ModuleFirmware device={d} /> : null}
      {!d.gateway && a ? <ModuleApiKey device={d} onChange={() => void qc.invalidateQueries({ queryKey: ['kmesh-access'] })} /> : null}

      {a ? (
        <SettingsSection title="Карта покрытия">
          <GlassCard>
            <SettingsToggle icon="map-outline" title="Показывать на карте"
              subtitle={d.gateway ? 'Шлюзы видны всем участникам' : 'Все видят место модуля. Выключите, если носите его с собой и не хотите это показывать.'}
              value={d.gateway || Boolean(a.mapVisible)}
              onValueChange={(mapVisible) => {
                if (d.gateway) return;
                if (mapVisible && !a.place) void placeHere({ mapVisible });
                else void save({ mapVisible });
              }} />
            <SettingsRow icon="locate-outline" title={a.place ? 'Обновить место модуля' : 'Указать место модуля'}
              subtitle={a.place ? `Сохранено, точность около ${Math.round(a.place.acc)} м. Встаньте рядом с модулем.` : 'Не указано: без него модуль может не появиться на карте'}
              onPress={() => { if (!saving) void placeHere(); }} />
            {a.place ? <SettingsRow icon="close-circle-outline" title="Убрать место" onPress={() => void save({ place: null })} /> : null}
          </GlassCard>
        </SettingsSection>
      ) : null}

      <SettingsSection title="Устройство">
        <GlassCard>
          <SettingsRow icon="options-outline" title="Название и железо" subtitle={d.gateway ? 'Имя, Wi-Fi, мощность' : 'Имя, LoRa, батарея, мощность'}
            onPress={() => router.push({ pathname: '/module-manage', params: { mac: d.mac, name: d.name } } as never)} />
          {d.gateway ? <SettingsRow icon="cloud-download-outline" title="Прошивка" subtitle={d.firmware || 'Версия неизвестна'} onPress={() => router.push('/modules-diagnostics' as never)} /> : null}
          <SettingsRow icon="trash-outline" title="Удалить из аккаунта" danger onPress={() => setRemoving(true)} />
        </GlassCard>
      </SettingsSection>
      <SettingsConfirm visible={removing} title="Удалить модуль?" message="Модуль отвяжется от аккаунта, гостевые разрешения перестанут действовать." confirmLabel="Удалить" danger
        onConfirm={() => void remove()} onClose={() => setRemoving(false)} />
    </SettingsPage>
  );
}
