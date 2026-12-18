/** Общие данные и блоки страниц kMesh: состояние сети, карточка запроса доступа, выбор профиля. */
import React from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { api, type KmeshAccessItem, type KmeshModuleAccess, type KmeshSignedConfig } from '../../data/api';
import { humanError, MODULES_KEY } from '../../data/queries';
import { useModuleConnection } from '../../modules/ModuleProvider';
import { useMeshPool } from '../../modules/meshPool';
import type { ModuleHw, ModuleInfo } from '../../modules/types';
import { useStore } from '../../state/useStore';
import { useTheme } from '../../theme/useTheme';
import { Btn } from '../Btn';
import { GlassCard } from '../settings/SettingsUI';
import { formatRelative, StatusBadge } from '../settings/SettingsWidgets';

export type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'accent';
type IconName = keyof typeof Ionicons.glyphMap;

/** Границы состояний связи по heartbeat: «в сети» — 5 минут, «был в сети» — сутки. */
export const HEARTBEAT_FRESH_MS = 5 * 60_000;
export const HEARTBEAT_ONLINE_MS = 24 * 3600_000;

export type HeartbeatKey = 'live' | 'online' | 'recent' | 'offline' | 'unknown';
export interface HeartbeatView {
  key: HeartbeatKey;
  text: string;
  short: string;
  tone: Tone;
  ageMs: number | null;
  /** Модуль считается достижимым: heartbeat не старше 24 часов. */
  withinDay: boolean;
}

/**
 * Честное состояние связи по последнему heartbeat (presence.last_seen_at).
 * live — телефон подключён к модулю прямо сейчас. Ничего не додумываем:
 * без отметки времени состояние «нет данных», а не «в сети».
 */
export function heartbeatView(lastSeenAt: string | null | undefined, live = false): HeartbeatView {
  if (live) return { key: 'live', text: 'Подключён к телефону', short: 'Подключён', tone: 'success', ageMs: 0, withinDay: true };
  const at = lastSeenAt ? new Date(lastSeenAt).getTime() : NaN;
  if (!Number.isFinite(at)) {
    return { key: 'unknown', text: 'Нет данных о связи', short: 'Нет данных', tone: 'neutral', ageMs: null, withinDay: false };
  }
  const ageMs = Math.max(0, Date.now() - at);
  if (ageMs <= HEARTBEAT_FRESH_MS) return { key: 'online', text: 'В сети', short: 'В сети', tone: 'success', ageMs, withinDay: true };
  if (ageMs <= HEARTBEAT_ONLINE_MS) {
    return { key: 'recent', text: `Был в сети ${formatRelative(lastSeenAt)}`, short: formatRelative(lastSeenAt), tone: 'warning', ageMs, withinDay: true };
  }
  return { key: 'offline', text: 'Нет связи больше суток', short: 'Нет связи', tone: 'neutral', ageMs, withinDay: false };
}

/** LoRa: есть ли радио вообще и что с ним сейчас. */
export interface LoraTruth {
  /** true — радио есть (хотя бы в сборке/по возможностям), false — нет, null — неизвестно. */
  present: boolean | null;
  /** 0 — нет, 1 — работает, 2 — ошибка инициализации (как в прошивке). */
  state: number | null;
  label: string;
  detail: string;
  tone: Tone;
}

/**
 * Настоящая возможность LoRa вместо догадки «если не работает, значит есть, но без сигнала».
 * Источники по приоритету: живой INFO (hw.i — бит LoRa-транспорта, hw.lb — LoRa в сборке,
 * lora[0] — состояние), затем данные Hub (loraState, radioCaps из NODE_PRESENCE).
 */
export function loraTruth(input: {
  radioCaps?: number | null;
  loraState?: number | null;
  hw?: ModuleHw | null;
  lora?: readonly number[] | null;
}): LoraTruth {
  const hw = input.hw ?? null;
  // null не должен превращаться в 0 (Number(null) === 0): это «неизвестно», а не «радио нет».
  const caps = input.radioCaps != null && Number.isFinite(Number(input.radioCaps)) ? Number(input.radioCaps) : null;
  const state = input.lora?.[0] != null
    ? Number(input.lora[0])
    : input.loraState != null && Number.isFinite(Number(input.loraState)) ? Number(input.loraState) : null;
  const hwEnabled = hw?.i != null && Number.isFinite(Number(hw.i)) ? (Number(hw.i) & 2) !== 0 : null;
  const hwBuilt = hw?.lb != null && Number.isFinite(Number(hw.lb)) ? Number(hw.lb) > 0 : null;
  let present: boolean | null = null;
  // Живой INFO важнее всего; работающее радио доказывает наличие даже при старых caps.
  if (state === 1) present = true;
  else if (hwEnabled !== null) present = hwEnabled;
  else if (caps !== null) present = (caps & 1) !== 0;
  else if (state === 2) present = true;
  else if (hwBuilt !== null) present = hwBuilt;
  // Отсутствие радио — не ошибка: «Недоступен» нейтрально. «Ошибка» только когда радио есть.
  if (present === false) {
    return { present, state, label: 'Недоступен', detail: 'В этой плате нет активного LoRa-радио', tone: 'neutral' };
  }
  if (state === 1) return { present: true, state, label: 'Работает', detail: 'LoRa инициализирована и передаёт', tone: 'success' };
  if (state === 2) return { present: true, state, label: 'Ошибка', detail: 'Радио есть, но инициализация не удалась', tone: 'danger' };
  if (present === true) return { present, state, label: 'Нет данных', detail: 'Радио есть, состояние пока неизвестно', tone: 'neutral' };
  return { present: null, state, label: 'Нет данных', detail: 'Модуль не сообщил состав радио', tone: 'neutral' };
}

/** ESP-NOW включён по живому INFO (hw.i, бит 0); null — неизвестно. */
export function espnowEnabled(hw?: ModuleHw | null): boolean | null {
  if (hw?.i == null || !Number.isFinite(Number(hw.i))) return null;
  return (Number(hw.i) & 1) !== 0;
}

/** ESP-NOW: есть ли канал и включён ли он. */
export interface EspnowTruth {
  /** true — канал есть, false — нет, null — неизвестно. */
  present: boolean | null;
  enabled: boolean | null;
  label: 'Недоступен' | 'Работает' | 'Выключен' | 'Нет данных';
  detail: string;
  tone: Tone;
}

/**
 * ESP-NOW без ложной ошибки: hw.i бит 0 (включён), иначе radioCaps бит 0x10
 * (KL_RADIO_WIFI_MESH из NODE_PRESENCE). Нет канала → «Недоступен», а не «выкл» красным.
 */
export function espnowTruth(input: { radioCaps?: number | null; hw?: ModuleHw | null }): EspnowTruth {
  const enabled = espnowEnabled(input.hw);
  const caps = input.radioCaps != null && Number.isFinite(Number(input.radioCaps)) ? Number(input.radioCaps) : null;
  const capsPresent = caps === null ? null : (caps & 0x10) !== 0;
  if (enabled === true) {
    return { present: true, enabled, label: 'Работает', detail: 'ESP-NOW включён', tone: 'success' };
  }
  // Hub точно знает, что канала нет: это «Недоступен», а не красная ошибка.
  if (capsPresent === false) {
    return { present: false, enabled, label: 'Недоступен', detail: 'В этой плате нет ESP-NOW', tone: 'neutral' };
  }
  // Канал может быть и есть, но выключен: не выдаём это за отсутствие радио.
  if (enabled === false) {
    return { present: capsPresent, enabled, label: 'Выключен', detail: 'ESP-NOW выключен в настройках модуля', tone: 'neutral' };
  }
  if (capsPresent === true) {
    return { present: true, enabled, label: 'Нет данных', detail: 'Радио есть, состояние пока неизвестно', tone: 'neutral' };
  }
  return { present: null, enabled: null, label: 'Нет данных', detail: 'Модуль не сообщил состав радио', tone: 'neutral' };
}

export interface KmeshDevice {
  mac: string; mod6: string; name: string; gateway: boolean;
  /** Достижим по heartbeat: подключён или был слышен за последние 24 часа. */
  online: boolean;
  /** Свежая связь: подключён или heartbeat младше 5 минут. */
  fresh: boolean;
  lastSeenAt?: string;
  heartbeat: HeartbeatView;
  firmware: string;
  firmwareBuild?: number;
  lora: LoraTruth;
  access?: KmeshModuleAccess & { apiKey?: { scopes: string[]; lastUsedAt: string | null } | null };
  /** Данные напрямую с модуля, если телефон к нему подключён. */
  live?: ModuleInfo; active?: boolean;
  rssi?: number | null;
  neighbors?: number | null;
  radioCaps?: number;
  loraState?: number;
  /** Шлюз, через который модуль слышен (presence), и его кластер. */
  gatewayId?: number;
  clusterName?: string;
  salePriceMilli?: number | null;
  /** Чип из телеметрии Hub (esp32c3, esp32s3…), если он известен без подключения. */
  chip?: string;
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
    const extra = m as {
      roleName?: string; fwVersion?: string; fwBuild?: number; radioCaps?: number; loraState?: number;
      lastSeenAt?: string; clusterName?: string; salePriceMilli?: number | null; rssi?: number | null; chip?: string;
    };
    const gateway = extra.roleName === 'gateway' || info?.role === 'gateway';
    // Сервер считает online по presence < 30 минут, но карточки и карта живут
    // правилом 24 часов: «в сети» / «был в сети» / «нет связи» различает heartbeat.
    const heartbeat = heartbeatView(extra.lastSeenAt, Boolean(info));
    return {
      mac: m.moduleMac, mod6: m.mod6, name: m.customName || (gateway ? 'Шлюз' : `Модуль ${m.mod6.toUpperCase()}`), gateway,
      online: heartbeat.withinDay, fresh: heartbeat.key === 'live' || heartbeat.key === 'online',
      lastSeenAt: extra.lastSeenAt, heartbeat,
      firmware: info?.firmware || extra.fwVersion || '', firmwareBuild: info?.build ?? extra.fwBuild,
      lora: loraTruth({ radioCaps: extra.radioCaps, loraState: extra.loraState, hw: info?.hw, lora: info?.lora }),
      access: access.data?.modules.find((a) => a.mod6 === m.mod6), live: info, active: Boolean(primary && mod6Of(primary) === m.mod6),
      rssi: info?.rssi ?? extra.rssi ?? null,
      // Список соседей из INFO авторитетнее счётчика; 0 — честное «ничего не слышит».
      neighbors: info?.nb?.length ?? info?.neighbors ?? null,
      radioCaps: extra.radioCaps, loraState: extra.loraState,
      gatewayId: (m as { gatewayId?: number }).gatewayId,
      clusterName: extra.clusterName, salePriceMilli: extra.salePriceMilli, chip: extra.chip,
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
