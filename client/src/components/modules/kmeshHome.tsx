/** Общие данные и блоки страниц kMesh: состояние сети, карточка запроса доступа, выбор профиля. */
import React from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { api, type KmeshAccessItem, type KmeshModuleAccess, type KmeshSignedConfig } from '../../data/api';
import { humanError, MODULES_KEY } from '../../data/queries';
import { useModuleConnection } from '../../modules/ModuleProvider';
import { useMeshPool } from '../../modules/meshPool';
import type { ModuleInfo } from '../../modules/types';
import { useStore } from '../../state/useStore';
import { useTheme } from '../../theme/useTheme';
import { Btn } from '../Btn';
import { GlassCard } from '../settings/SettingsUI';
import { StatusBadge } from '../settings/SettingsWidgets';

export type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'accent';
type IconName = keyof typeof Ionicons.glyphMap;

export interface KmeshDevice {
  mac: string; mod6: string; name: string; gateway: boolean; online: boolean; lastSeenAt?: string;
  firmware: string; lora: boolean; access?: KmeshModuleAccess & { apiKey?: { scopes: string[]; lastUsedAt: string | null } | null };
  /** Данные напрямую с модуля, если телефон к нему подключён. */
  live?: ModuleInfo; active?: boolean;
}

const mod6Of = (info: ModuleInfo): string => String(info.bleMod6 ?? info.hardwareId.slice(-6)).toLowerCase();

export function useKmesh() {
  const connection = useModuleConnection();
  const pool = useMeshPool();
  const userId = useStore((s) => s.session?.userId);
  const modules = useQuery({ queryKey: ['kmesh-home', userId], queryFn: () => api.kmeshV1Modules(), refetchInterval: 15_000, enabled: Boolean(userId) });
  const access = useQuery({ queryKey: ['kmesh-access', userId], queryFn: () => api.kmeshAccess(), refetchInterval: 20_000, enabled: Boolean(userId) });
  const primary = connection.connected ? connection.info : null;
  const live = new Map<string, ModuleInfo>(pool.links.map((l) => [l.mod6, l.info]));
  if (primary) live.set(mod6Of(primary), primary);
  const devices: KmeshDevice[] = (modules.data?.modules ?? []).map((m) => {
    const info = live.get(m.mod6);
    const extra = m as { roleName?: string; fwVersion?: string; radioCaps?: number; lastSeenAt?: string };
    const gateway = extra.roleName === 'gateway' || info?.role === 'gateway';
    return {
      mac: m.moduleMac, mod6: m.mod6, name: m.customName || (gateway ? 'Шлюз' : `Модуль ${m.mod6.toUpperCase()}`), gateway,
      online: Boolean(info) || m.online === true, lastSeenAt: extra.lastSeenAt, firmware: info?.firmware || extra.fwVersion || '',
      lora: ((extra.radioCaps ?? 0) & 1) !== 0 || (info?.lora?.[0] ?? 0) === 1,
      access: access.data?.modules.find((a) => a.mod6 === m.mod6), live: info, active: Boolean(primary && mod6Of(primary) === m.mod6),
    };
  });
  const linked = live.size;
  const viaGateway = [...live.values()].some((i) => i.gateway);
  const state: { text: string; tone: Tone; hint: string } = connection.busy || connection.autoModule?.phase === 'connecting'
    ? { text: 'Подключение', tone: 'warning', hint: 'Подключаемся к модулю рядом.' }
    : linked && viaGateway ? { text: 'Подключена', tone: 'success', hint: 'Kinto может работать без интернета.' }
    : linked ? { text: 'Частично доступна', tone: 'warning', hint: 'Модуль подключён, но шлюза рядом нет: сообщения уйдут позже.' }
    : connection.error ? { text: 'Ошибка', tone: 'danger', hint: connection.error }
    : Platform.OS === 'web' ? { text: 'Нет соединения', tone: 'neutral', hint: 'В браузере модуль подключается вручную по USB или Bluetooth.' }
    : pool.settings.mode === 'manual' ? { text: 'Нет соединения', tone: 'neutral', hint: 'Автоматическое подключение выключено.' }
    : { text: 'Поиск модулей', tone: 'neutral', hint: 'Подключимся, когда модуль окажется рядом.' };
  const reload = () => { void modules.refetch(); void access.refetch(); };
  return { connection, pool, modules, access, devices, linked, state, reload, primary };
}

type KmeshModulesData = Awaited<ReturnType<typeof api.kmeshV1Modules>>;
type KmeshAccessData = Awaited<ReturnType<typeof api.kmeshAccess>>;

/**
 * Мгновенно убирает модуль из кэшей kMesh (список устройств и доступы), затем
 * перезапрашивает их с Hub. Нужен и для оптимистичного удаления, и для отката:
 * при ошибке invalidate вернёт строку из сервера.
 */
export function forgetModuleFromCaches(qc: QueryClient, mac: string): void {
  const needle = mac.toLowerCase();
  qc.setQueriesData<KmeshModulesData>({ queryKey: ['kmesh-home'] }, (prev) =>
    prev ? { ...prev, modules: prev.modules.filter((m) => m.moduleMac.toLowerCase() !== needle) } : prev,
  );
  qc.setQueriesData<KmeshAccessData>({ queryKey: ['kmesh-access'] }, (prev) =>
    prev ? { ...prev, modules: prev.modules.filter((m) => m.moduleMac.toLowerCase() !== needle) } : prev,
  );
  void qc.invalidateQueries({ queryKey: ['kmesh-home'] });
  void qc.invalidateQueries({ queryKey: ['kmesh-access'] });
  void qc.invalidateQueries({ queryKey: [MODULES_KEY] });
}

/** Донести подписанную команду до модуля: через шлюз она уже ушла, а если телефон подключён — передаём и напрямую. */
export function useApplyConfig() {
  const connection = useModuleConnection();
  return async (mod6: string, config: KmeshSignedConfig | null): Promise<string> => {
    if (!config) return 'Готово';
    if (connection.linkFor(mod6)?.isOpen && (await connection.sendSigned(config, mod6))) return 'Применено на модуле';
    return config.queued ? 'Отправлено модулю через шлюз' : 'Сохранено. Модуль получит настройки, когда вы к нему подключитесь';
  };
}

export function toast(kind: 'success' | 'error' | 'info', message: string): void {
  useStore.getState().pushToast({ kind, message });
}

export function IconTile({ icon, color, size = 44 }: { icon: IconName; color?: string; size?: number }) {
  const theme = useTheme();
  return (
    <View style={{ width: size, height: size, borderRadius: size * 0.3, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.surfacePressed }}>
      <Ionicons name={icon} size={size * 0.46} color={color ?? theme.textPrimary} />
    </View>
  );
}

const DURATIONS: Array<[number, string]> = [[10, '10 минут'], [30, '30 минут'], [120, '2 часа'], [0, 'До отключения вручную']];

/** Запрос чужого пользователя на личный модуль. */
export function AccessRequestCard({ item }: { item: KmeshAccessItem }) {
  const theme = useTheme();
  const qc = useQueryClient();
  const [minutes, setMinutes] = React.useState(30);
  const [busy, setBusy] = React.useState(false);
  const resolve = async (allow: boolean) => {
    setBusy(true);
    try {
      await api.kmeshAccessResolve(item.id, allow, minutes);
      toast('success', allow ? `Доступ для ${item.displayName} открыт` : 'Запрос отклонён');
    } catch (e) {
      toast('error', humanError(e));
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: ['kmesh-access'] });
    }
  };
  return (
    <GlassCard style={{ marginBottom: 10 }}>
      <View style={{ padding: 14, gap: 12 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <IconTile icon="person-outline" />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ color: theme.textPrimary, fontSize: 16, fontWeight: '700' }} numberOfLines={1}>{item.displayName}</Text>
            <Text style={{ color: theme.textSecondary, fontSize: 13 }} numberOfLines={2}>@{item.username} просит доступ к «{item.moduleName}»</Text>
          </View>
          <StatusBadge text="Новый" tone="accent" />
        </View>
        <Text style={{ color: theme.textSecondary, fontSize: 13, lineHeight: 18 }}>
          Цель: передача пакетов через kMesh. Доступ не даёт управлять модулем и видеть ваш аккаунт.
        </Text>
        <View accessibilityRole="radiogroup" style={{ gap: 2 }}>
          {DURATIONS.map(([value, label]) => (
            <Pressable key={value} onPress={() => setMinutes(value)} accessibilityRole="radio" accessibilityState={{ checked: minutes === value }}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}>
              <Ionicons name={minutes === value ? 'radio-button-on' : 'radio-button-off'} size={22} color={minutes === value ? theme.accent : theme.textDisabled} />
              <Text style={{ color: theme.textPrimary, fontSize: 15 }}>{label}</Text>
            </Pressable>
          ))}
        </View>
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <View style={{ flex: 1 }}><Btn title="Отклонить" variant="ghost" disabled={busy} onPress={() => void resolve(false)} /></View>
          <View style={{ flex: 1 }}><Btn title="Разрешить" disabled={busy} onPress={() => void resolve(true)} /></View>
        </View>
      </View>
    </GlassCard>
  );
}

const PROFILES = [
  { value: true, icon: 'globe-outline' as IconName, title: 'Публичный', text: 'Модуль автоматически помогает всем участникам kMesh.',
    points: ['Гости подключаются по Bluetooth без разрешения', 'Ретранслирует пакеты сети', 'Настройки и ваш аккаунт гостям недоступны'] },
  { value: false, icon: 'lock-closed-outline' as IconName, title: 'Личный', text: 'Подключаются только вы и те, кому вы разрешили.',
    points: ['Другие просят доступ, вы решаете', 'Ретранслирует пакеты сети', 'Управляете модулем только вы'] },
];

export function ProfilePicker({ value, onChange, disabled }: { value: boolean; onChange: (isPublic: boolean) => void; disabled?: boolean }) {
  const theme = useTheme();
  return (
    <View accessibilityRole="radiogroup" style={{ gap: 10 }}>
      {PROFILES.map((p) => {
        const on = p.value === value;
        return (
          <Pressable key={p.title} disabled={disabled} onPress={() => { if (!on) onChange(p.value); }} accessibilityRole="radio" accessibilityState={{ checked: on, disabled }}
            accessibilityLabel={`${p.title}. ${p.text}`}
            style={({ pressed }) => ({ borderRadius: 18, borderWidth: 1.5, borderColor: on ? theme.accent : theme.line, padding: 14, gap: 8, opacity: disabled || pressed ? 0.7 : 1 })}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <Ionicons name={p.icon} size={21} color={on ? theme.accent : theme.textPrimary} />
              <Text style={{ flex: 1, color: theme.textPrimary, fontSize: 16, fontWeight: '700' }}>{p.title}</Text>
              {on ? <StatusBadge text="Выбран" tone="success" /> : null}
            </View>
            <Text style={{ color: theme.textSecondary, fontSize: 13.5, lineHeight: 19 }}>{p.text}</Text>
            {p.points.map((t) => (
              <View key={t} style={{ flexDirection: 'row', gap: 8 }}>
                <Ionicons name="checkmark-circle-outline" size={17} color={theme.success} style={{ marginTop: 1 }} />
                <Text style={{ flex: 1, color: theme.textPrimary, fontSize: 13.5, lineHeight: 19 }}>{t}</Text>
              </View>
            ))}
          </Pressable>
        );
      })}
    </View>
  );
}
