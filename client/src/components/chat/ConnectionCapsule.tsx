/**
 * Капсула соединения для стеклянной шапки списка чатов.
 *
 * Данные — только реальные источники клиента, без выдуманных задержек/процентов:
 *  - useStore: transportOnline / transportGateway / transportDirectPeer /
 *    transportModule (src/state/useStore.ts). transportKnown существует, но
 *    setTransportKnown нигде в src не вызывается (всегда false) — не используем;
 *  - useConnectionPhase() (src/components/ConnectionStatus.tsx) — фаза,
 *    уже вычисленная в chats.tsx (connecting | updating | mesh | null);
 *  - useModuleConnection() (src/modules/ModuleProvider.tsx): connected, busy и
 *    info (ModuleInfo из src/modules/types.ts: name/publicId/hardwareId,
 *    role, gateway, mobile, rssi, lora, clusterId, neighbors, access, ownerPrefix);
 *  - ownership: info.access (прошивка 1.6+) с запасным сравнением ownerPrefix
 *    с blePrefix аккаунта из оффлайн-кэша kmesh/v1/identity;
 *  - владелец чужого модуля по имени — GET /v1/kmesh/v1/access (outgoing), когда
 *    есть интернет; без него показываем «чужой модуль» без имени;
 *  - баланс и цена 1 МБ — GET /v1/koin/me. Hub пока НЕ отдаёт цену за МБ в этом
 *    ответе (она живёт только в админском конфиге), поэтому при её отсутствии
 *    честно пишем «тарифицируется владельцем модуля», а не выдумываем число.
 *
 * «Потеря сети» выводится честно: тот же набор офлайн-флагов, но непрерывно
 * дольше 6 с (прецедент — settling в ModuleStatusPill) и без идущего
 * подключения модуля; до этого — «подключение…».
 *
 * Капсула показывается, когда соединение примечательно: подключение/обновление,
 * потеря сети, mesh-only транспорт или обычный интернет ПРИ подключённом модуле
 * (тогда телефон работает мобильным шлюзом кластера, а поиск остаётся лупой).
 * Без модуля и при обычном интернете хук возвращает null — центр шапки занимает поиск.
 */
import React, { useEffect, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Reanimated, {
  Easing,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useQuery } from '@tanstack/react-query';
import { useTheme } from '../../theme/useTheme';
import { useMotionScale } from '../../theme/perf';
import { useIsWide } from '../../theme/useIsWide';
import { useStore } from '../../state/useStore';
import { useModuleConnection } from '../../modules/ModuleProvider';
import { loadCachedIdentity } from '../../kmesh/v1/identity';
import { api, formatKoin, koinMacParts, koinPerMbPriceMilli } from '../../data/api';
import {
  getPhoneGatewayStats,
  onPhoneGatewayStats,
  refreshPhoneGatewayStats,
  type PhoneGatewayStats,
} from '../../modules/trafficReport';
import type { ModuleInfo } from '../../modules/types';
import type { ConnectionPhase } from '../ConnectionStatus';
import { Glass, GLASS_FILL_BUTTON, GLASS_FILL_DOCK } from '../Glass';

export type MobileCapsuleKind = 'connecting' | 'updating' | 'mesh' | 'lost';

export interface MobileCapsuleDetailRow {
  key: string;
  label: string;
  value: string;
}

export type ModuleOwnership = 'own' | 'foreign' | 'unknown';
export type LoraTone = 'ok' | 'off' | 'error' | 'unknown';

export interface MobileCapsuleModule {
  key: string;
  /** Имя или публичный id модуля. */
  title: string;
  /** Последние 6 hex MAC (верхний регистр), если известны. */
  mod6: string | null;
  publicId?: string;
  ownership: ModuleOwnership;
  /** Имя владельца (без @), если удалось узнать из /v1/kmesh/v1/access. */
  ownerUsername: string | null;
  /** RSSI в dBm; null — нет данных. */
  rssi: number | null;
  /** 0..4 полоски сигнала. */
  rssiBars: number;
  loraTone: LoraTone;
  loraLabel: string;
  /** Кластер/канал: «SG-MESH · ch11» или реальный clusterId. */
  clusterLabel: string;
  channelLabel: string;
  roleLabel: string;
  gateway: boolean;
  relay: boolean;
  /** Сколько соседей видит модуль (из INFO), не хопы. */
  neighbors: number | null;
  battery: number | null;
}

export interface MobileCapsuleState {
  kind: MobileCapsuleKind;
  /** Короткая подпись состояния: «подключение…», «нет сети», «kMesh»… */
  label: string;
  /** Цвет точки статуса (токены темы: success/warning/accent/danger). */
  dotColor: string;
  /** Подключённые модули (сейчас активный; массив — на будущее несколько). */
  modules: MobileCapsuleModule[];
  /** Строки раскрытых деталей для нет-mesh состояний — только известные значения. */
  rows: MobileCapsuleDetailRow[];
  /** Цена 1 МБ через чужой модуль (милии KOIN) из /v1/koin/me, если Hub её отдал. */
  pricePerMbMilli: number | null;
}

const ROLE_LABEL: Record<string, string> = {
  wearable: 'носимый',
  gateway: 'шлюз',
  repeater: 'ретранслятор',
};

/** Канал общей сети SG-MESH (прошивка: KL_MESH_CHANNEL 11). */
const MESH_CHANNEL = 11;

/**
 * Замер высоты + пружинная анимация раскрытия (height/opacity, Reanimated).
 *
 * Высоту задаёт вызывающий через setContentHeight: раньше она снималась
 * onLayout с содержимого ВНУТРИ анимированного контейнера, и пока панель была
 * закрыта (height 0), лэйаут отдавал высоту обрезанного вьюпорта, а не
 * контента. Панель раскрывалась в одну строку. Теперь высота приходит из
 * contentSize вложенного ScrollView (он не зависит от вьюпорта).
 */
export function useCollapsibleHeight(open: boolean) {
  const motionScale = useMotionScale();
  const [contentHeight, setContentHeight] = useState(0);
  const progress = useSharedValue(open ? 1 : 0);

  useEffect(() => {
    if (motionScale === 0) {
      progress.value = open ? 1 : 0;
      return;
    }
    // Раскрытие — пружиной (жидкость), закрытие — коротким timing: не задерживает шапку.
    progress.value = open
      ? withSpring(1, { damping: 18, stiffness: 220, mass: 0.8 })
      : withTiming(0, { duration: 180, easing: Easing.out(Easing.cubic) });
  }, [open, motionScale, progress]);

  const style = useAnimatedStyle(
    () => ({
      height: interpolate(progress.value, [0, 1], [0, contentHeight]),
      opacity: progress.value,
    }),
    [contentHeight],
  );

  const onContentHeight = React.useCallback((height: number) => {
    const h = Math.max(0, Math.round(height));
    setContentHeight((prev) => (h > 0 && Math.abs(prev - h) > 0.5 ? h : prev));
  }, []);

  return { style, setContentHeight: onContentHeight };
}

/* --------------------------------------------------------- данные модуля -- */

/** RSSI dBm → 0..4 полоски (0 и положительные значения = нет данных). */
export function rssiBars(rssi: number | null | undefined): number {
  const v = Number(rssi);
  if (!Number.isFinite(v) || v >= 0) return 0;
  if (v >= -55) return 4;
  if (v >= -70) return 3;
  if (v >= -85) return 2;
  if (v >= -100) return 1;
  return 0;
}

export function loraView(lora: [number, number] | undefined, hasLoraHw: boolean): { tone: LoraTone; label: string } {
  if (!Array.isArray(lora) || lora.length < 1) {
    return hasLoraHw ? { tone: 'unknown', label: 'есть (нет данных)' } : { tone: 'off', label: 'нет' };
  }
  const [state, code] = lora;
  if (state === 1) return { tone: 'ok', label: 'есть' };
  if (state === 2) return { tone: 'error', label: code ? `ошибка (${code})` : 'ошибка' };
  return { tone: 'off', label: 'нет' };
}

/** Владение модулем: access прошивки, затем сравнение префикса владельца с моим. */
export function moduleOwnership(
  info: ModuleInfo | null | undefined,
  myPrefix: string | null,
): ModuleOwnership {
  if (!info) return 'unknown';
  if (info.access === 'owner') return 'own';
  const bound = Boolean(info.ownerPrefix && info.ownerPrefix !== '00000000');
  if (info.access === 'guest' || info.access === 'none') return bound ? 'foreign' : 'unknown';
  if (!bound) return 'unknown';
  if (myPrefix && info.ownerPrefix?.toLowerCase() === myPrefix.toLowerCase()) return 'own';
  return myPrefix ? 'foreign' : 'unknown';
}

function moduleMod6(info: ModuleInfo | null): string | null {
  if (!info) return null;
  const ble = info.bleMod6?.replace(/[^0-9a-f]/gi, '').slice(-6);
  if (ble && ble.length === 6) return ble.toUpperCase();
  return koinMacParts(info.hardwareId)?.mod6 ?? null;
}

function buildModuleView(
  info: ModuleInfo,
  ownership: ModuleOwnership,
  ownerUsername: string | null,
): MobileCapsuleModule {
  const mod6 = moduleMod6(info);
  const rssi = Number.isFinite(Number(info.rssi)) && Number(info.rssi) !== 0 ? Number(info.rssi) : null;
  const lora = loraView(info.lora, Boolean(info.hw?.lb));
  const cluster = info.clusterId && info.clusterId !== '0' ? info.clusterId : 'SG-MESH';
  const roleLabel = info.role ? (ROLE_LABEL[info.role] ?? String(info.role)) : 'модуль';
  return {
    key: `${info.hardwareId}:${mod6 ?? ''}`,
    title: info.name || info.publicId || mod6 || 'модуль',
    mod6,
    publicId: info.publicId,
    ownership,
    ownerUsername,
    rssi,
    rssiBars: rssiBars(rssi),
    loraTone: lora.tone,
    loraLabel: lora.label,
    clusterLabel: cluster,
    channelLabel: `ch${MESH_CHANNEL}`,
    roleLabel,
    gateway: Boolean(info.gateway || info.mobile),
    relay: Boolean(info.relay || info.role === 'repeater'),
    neighbors: Number.isFinite(Number(info.neighbors)) ? Number(info.neighbors) : null,
    battery: Number.isFinite(Number(info.battery)) ? Number(info.battery) : null,
  };
}

/** Префикс BLE аккаунта из оффлайн-кэша: нужен только как запасной признак владения. */
function useMyBlePrefix(): string | null {
  const [prefix, setPrefix] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void loadCachedIdentity()
      .then((identity) => {
        if (alive) setPrefix(identity?.blePrefix?.toLowerCase() ?? null);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  return prefix;
}

/* Уведомление о чужом модуле показываем один раз на модуль за запуск приложения. */
const paidNoticeShown = new Set<string>();

/** Ранг «связности» для антидребезга: чем больше, тем лучше канал. */
const CAPSULE_RANK: Record<MobileCapsuleKind, number> = { lost: 0, connecting: 1, mesh: 2, updating: 2 };

/**
 * Антидребезг капсулы: presence и модуль дёргаются при реконнекте, и капсула
 * мигала «kMesh → подключение… → kMesh». Ухудшение применяется, только если
 * продержалось 1.5 c; улучшение и уже подтверждённая «потеря сети» — сразу.
 */
function useStableCapsuleKind(kind: MobileCapsuleKind | null): MobileCapsuleKind | null {
  const [shown, setShown] = useState(kind);
  useEffect(() => {
    if (kind === shown) return undefined;
    const rank = (k: MobileCapsuleKind | null) => (k === null ? 3 : CAPSULE_RANK[k]);
    if (kind === 'lost' || rank(kind) >= rank(shown)) {
      setShown(kind);
      return undefined;
    }
    const timer = setTimeout(() => setShown(kind), 1500);
    return () => clearTimeout(timer);
  }, [kind, shown]);
  return shown;
}

/**
 * Состояние капсулы из реальных источников. null — обычная сеть (интернет),
 * центр шапки тогда занят поисковой пилюлей.
 */
const LOST_AFTER_MS = 6000;

export function useMobileConnectionCapsule(phase: ConnectionPhase): MobileCapsuleState | null {
  const theme = useTheme();
  const online = useStore((s) => s.transportOnline);
  const storeGateway = useStore((s) => s.transportGateway);
  const directPeer = useStore((s) => s.transportDirectPeer);
  const transportModule = useStore((s) => s.transportModule);
  const poolGateway = useStore((s) => s.meshGateway);
  const userId = useStore((s) => s.session?.userId ?? '');
  const moduleConnection = useModuleConnection();
  const myPrefix = useMyBlePrefix();

  const info = moduleConnection.connected ? moduleConnection.info : null;
  const modulePresent = Boolean(transportModule) || moduleConnection.connected;
  const gatewayPath = storeGateway || poolGateway || Boolean(info?.gateway) || Boolean(info?.mobile);
  const ownership = moduleOwnership(info, myPrefix);
  const mod6 = moduleMod6(info);

  // Имя владельца чужого модуля: только когда есть интернет и мы действительно гость.
  const accessQuery = useQuery({
    queryKey: ['kmesh-access', userId],
    queryFn: () => api.kmeshAccess(),
    enabled: Boolean(userId) && ownership === 'foreign' && online,
    staleTime: 60_000,
    retry: false,
  });
  const ownerUsername =
    (ownership === 'foreign'
      ? accessQuery.data?.outgoing?.find((item) => {
          const itemMod6 = item.mod6?.replace(/[^0-9a-f]/gi, '').slice(-6).toUpperCase();
          const macMod6 = item.moduleMac?.replace(/[^0-9a-f]/gi, '').slice(-6).toUpperCase();
          return Boolean(mod6) && (itemMod6 === mod6 || macMod6 === mod6);
        })?.username
      : null) ?? null;

  // Цена за МБ/баланс нужны для честного уведомления и панели. Hub пока не
  // отдаёт цену в /v1/koin/me — тогда число не показываем (см. шапку файла).
  const koinQuery = useQuery({
    queryKey: ['koin', 'me', userId],
    queryFn: () => api.koinMe(),
    enabled: Boolean(userId) && ownership === 'foreign',
    staleTime: 60_000,
    retry: false,
  });
  const pricePerMbMilli = koinPerMbPriceMilli(koinQuery.data);

  const ownerSettled = !online || !userId || accessQuery.isFetched;
  const priceSettled = !online || !userId || koinQuery.isFetched;
  useEffect(() => {
    if (ownership !== 'foreign' || !ownerSettled || !priceSettled) return;
    const key = `${info?.ownerPrefix ?? ''}:${mod6 ?? ''}`;
    if (!key || paidNoticeShown.has(key)) return;
    paidNoticeShown.add(key);
    const owner = ownerUsername ? ` @${ownerUsername}` : '';
    const price = pricePerMbMilli;
    useStore.getState().pushToast({
      kind: 'info',
      message:
        price != null
          ? `Вы подключены к модулю${owner}: ${formatKoin(price)} за 1 МБ трафика`
          : `Вы подключены к модулю${owner}. Трафик тарифицируется владельцем модуля.`,
    });
  }, [ownership, ownerSettled, priceSettled, ownerUsername, pricePerMbMilli, info?.ownerPrefix, mod6]);

  // Кандидат в «потерю сети»: офлайн без модуля/шлюза/пира и без идущего
  // подключения модуля. transportKnown для этого непригоден (никогда не выставляется).
  const lostCandidate = !online && !modulePresent && !gatewayPath && !directPeer && !moduleConnection.busy;
  const [offlineSince, setOfflineSince] = useState<number | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    if (!lostCandidate) {
      setOfflineSince(null);
      return undefined;
    }
    setOfflineSince((v) => v ?? Date.now());
    const timer = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [lostCandidate]);
  const lostKnown = lostCandidate && offlineSince != null && nowTick - offlineSince > LOST_AFTER_MS;

  let kind: MobileCapsuleKind | null = null;
  if (phase === 'updating') {
    kind = 'updating';
  } else if (!online) {
    if (phase === 'mesh' || gatewayPath || directPeer) {
      kind = 'mesh';
    } else if (lostKnown) {
      kind = 'lost';
    } else {
      kind = 'connecting';
    }
  } else if (modulePresent) {
    // Интернет есть, но телефон подключён к модулю: капсула живёт рядом с
    // поиском (лупа остаётся отдельной кнопкой), а не прячется до офлайна.
    kind = 'mesh';
  }
  // Короткие обрывы presence/модуля не переключают капсулу туда-обратно.
  const stableKind = useStableCapsuleKind(kind);
  if (!stableKind) return null;

  const label =
    stableKind === 'connecting'
      ? 'подключение…'
      : stableKind === 'updating'
        ? 'обновление…'
        : stableKind === 'mesh'
          ? 'kMesh'
          : 'нет сети';

  const dotColor =
    stableKind === 'mesh'
      ? online || gatewayPath || directPeer
        ? theme.success
        : theme.warning
      : stableKind === 'lost'
        ? theme.danger
        : stableKind === 'updating'
          ? theme.accent
          : theme.warning;

  const rows: MobileCapsuleDetailRow[] = [
    { key: 'server', label: 'Сервер', value: online ? 'в сети' : 'не в сети' },
    {
      key: 'transport',
      label: 'Транспорт',
      value: online ? 'интернет' : gatewayPath || directPeer ? 'mesh' : 'нет',
    },
  ];

  const modules = info ? [buildModuleView(info, ownership, ownerUsername)] : [];

  return { kind: stableKind, label, dotColor, modules, rows, pricePerMbMilli };
}

/* ------------------------------------------------------------- компоненты -- */

/** Центральная пилюля «Kinto · состояние»: тап раскрывает детали под шапкой. */
export function ConnectionCapsule({
  label,
  dotColor,
  expanded,
  onToggle,
}: {
  label: string;
  dotColor: string;
  expanded: boolean;
  onToggle: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={onToggle}
      accessibilityRole="button"
      accessibilityLabel={`Kinto, ${label}`}
      accessibilityHint={expanded ? 'Свернуть сведения о соединении' : 'Показать сведения о соединении'}
      accessibilityState={{ expanded }}
      style={({ pressed }) => [
        styles.pill,
        {
          opacity: pressed ? 0.85 : 1,
        },
      ]}
    >
      <Glass radius={999} fill={GLASS_FILL_BUTTON} priority="high" pointerEvents="none" style={StyleSheet.absoluteFill} />
      <View style={[styles.dot, { backgroundColor: dotColor }]} />
      <Text numberOfLines={1} style={[styles.brand, { color: theme.textPrimary }]}>
        Kinto
      </Text>
      <Text numberOfLines={1} style={[styles.stateLabel, { color: theme.textSecondary }]}>
        {label}
      </Text>
      <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={14} color={theme.textDisabled} />
    </Pressable>
  );
}

/** Полоски сигнала 0..4 + подпись dBm. */
function SignalMeter({ bars, dbm, color }: { bars: number; dbm: number | null; color: string }) {
  const theme = useTheme();
  return (
    <View style={styles.signal} accessibilityLabel={dbm == null ? 'Сигнал: нет данных' : `Сигнал ${dbm} dBm, ${bars} из 4`}>
      <View style={styles.signalBars}>
        {[0, 1, 2, 3].map((i) => (
          <View
            key={i}
            style={[
              styles.signalBar,
              { height: 4 + i * 3, backgroundColor: i < bars ? color : theme.line },
            ]}
          />
        ))}
      </View>
      <Text style={[styles.metricValue, { color: theme.textPrimary }]}>
        {dbm == null ? 'нет данных' : `${Math.round(dbm)} dBm`}
      </Text>
    </View>
  );
}

function toneColor(tone: LoraTone, theme: ReturnType<typeof useTheme>): string {
  return tone === 'ok' ? theme.success : tone === 'error' ? theme.danger : tone === 'off' ? theme.textSecondary : theme.textDisabled;
}

/** Цвет полосок по силе сигнала: сильный — success, средний — warning, слабый — danger. */
function rssiColor(bars: number, theme: ReturnType<typeof useTheme>): string {
  if (bars >= 3) return theme.success;
  if (bars === 2) return theme.warning;
  if (bars === 1) return theme.danger;
  return theme.textDisabled;
}

/** Одна строка модуля в раскрытой панели: имя, метрики, владение. */
function ModuleDetailsRow({ module: m }: { module: MobileCapsuleModule }) {
  const theme = useTheme();
  const own = m.ownership === 'own';
  const foreign = m.ownership === 'foreign';
  const ownerText = foreign
    ? m.ownerUsername
      ? `Чужой модуль · @${m.ownerUsername}`
      : 'Чужой модуль'
    : own
      ? 'Ваш модуль'
      : 'Владение не определено';

  const metric = (label: string, value: React.ReactNode) => (
    <View style={styles.metric} key={label}>
      <Text style={[styles.metricLabel, { color: theme.textSecondary }]}>{label}</Text>
      {typeof value === 'string' || typeof value === 'number' ? (
        <Text numberOfLines={1} style={[styles.metricValue, { color: theme.textPrimary }]}>{value}</Text>
      ) : (
        value
      )}
    </View>
  );

  return (
    <View style={styles.moduleRow}>
      <View style={styles.moduleHead}>
        <View style={[styles.moduleIcon, { backgroundColor: theme.accentSoft }]}>
          <Ionicons name="hardware-chip-outline" size={15} color={theme.accent} />
        </View>
        <Text numberOfLines={1} style={[styles.moduleTitle, { color: theme.textPrimary }]}>
          {m.title}
        </Text>
        {m.mod6 ? (
          <View style={[styles.mod6Chip, { borderColor: theme.line }]}>
            <Text style={[styles.mod6Text, { color: theme.textSecondary }]}>{m.mod6}</Text>
          </View>
        ) : null}
        <View style={[styles.roleBadge, { backgroundColor: theme.accentSoft }]}>
          <Text style={[styles.roleBadgeText, { color: theme.accent }]}>{m.roleLabel}</Text>
        </View>
      </View>

      <View style={[styles.moduleDivider, { backgroundColor: theme.line }]} />

      <View style={styles.metricsGrid}>
        {metric('Сигнал', <SignalMeter bars={m.rssiBars} dbm={m.rssi} color={rssiColor(m.rssiBars, theme)} />)}
        {metric('LoRa', <Text numberOfLines={1} style={[styles.metricValue, { color: toneColor(m.loraTone, theme) }]}>{m.loraLabel}</Text>)}
        {metric('Кластер', `${m.clusterLabel} · ${m.channelLabel}`)}
        {metric('Роль', m.gateway ? 'шлюз' : m.relay ? 'ретранслятор' : m.roleLabel)}
        {m.neighbors != null ? metric('Соседи', String(m.neighbors)) : null}
        {m.battery != null && m.battery > 0 ? metric('Батарея', `${Math.round(m.battery)}%`) : null}
      </View>

      <View style={styles.ownerLine}>
        <Ionicons
          name={foreign ? 'alert-circle-outline' : own ? 'shield-checkmark-outline' : 'help-circle-outline'}
          size={13}
          color={foreign ? theme.warning : own ? theme.success : theme.textSecondary}
        />
        <Text style={[styles.ownerText, { color: foreign ? theme.warning : own ? theme.success : theme.textSecondary }]}>
          {ownerText}
        </Text>
      </View>
    </View>
  );
}

/** Байты раздачи → короткая подпись капсулы: Б / КБ / МБ. */
function formatMeshBytes(bytes: number): string {
  const n = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (n < 1000) return `${Math.floor(n)} Б`;
  if (n < 1_000_000) return `${(n / 1000).toFixed(1).replace('.', ',')} КБ`;
  return `${(n / 1_000_000).toFixed(1).replace('.', ',')} МБ`;
}

/** Живые счётчики раздачи интернета телефоном; daily подтягивается при раскрытии. */
function usePhoneGatewayStats(active: boolean): PhoneGatewayStats {
  const [stats, setStats] = useState<PhoneGatewayStats>(getPhoneGatewayStats);
  useEffect(() => onPhoneGatewayStats(setStats), []);
  useEffect(() => {
    if (!active) return;
    void refreshPhoneGatewayStats().catch(() => undefined);
  }, [active]);
  return stats;
}

/** Строка «Через телефон: X МБ ↑ / Y МБ ↓» с иконкой телефона. */
function PhoneRelayBlock({ stats }: { stats: PhoneGatewayStats }) {
  const theme = useTheme();
  return (
    <View style={styles.phoneBlock}>
      <View style={styles.phoneHead}>
        <Ionicons name="phone-portrait-outline" size={13} color={theme.accent} />
        <Text style={[styles.phoneTitle, { color: theme.textSecondary }]}>ЧЕРЕЗ ТЕЛЕФОН</Text>
      </View>
      <Text style={[styles.phoneValue, { color: theme.textPrimary }]}>
        {formatMeshBytes(stats.sessionUp)} ↑ / {formatMeshBytes(stats.sessionDown)} ↓
      </Text>
      {stats.todayUp > stats.sessionUp || stats.todayDown > stats.sessionDown ? (
        <Text style={[styles.phoneHint, { color: theme.textSecondary }]}>
          Сегодня всего: {formatMeshBytes(stats.todayUp)} ↑ / {formatMeshBytes(stats.todayDown)} ↓
        </Text>
      ) : null}
      <Text style={[styles.phoneHint, { color: theme.textSecondary }]}>
        Вы раздаёте интернет кластеру: награда KOIN начисляется вам как владельцу телефона.
      </Text>
    </View>
  );
}

/**
 * Раскрываемая панель под шапкой: Glass-карточка на всю ширину шапки,
 * высота анимируется, содержимое обновляется живьём вместе с INFO модуля.
 */
export function ConnectionDetails({
  state,
  expanded,
}: {
  state: MobileCapsuleState;
  expanded: boolean;
}) {
  const theme = useTheme();
  const wide = useIsWide();
  const { height: windowHeight } = useWindowDimensions();
  // На низком экране панель не должна занимать пол-чата: скролл внутри карточки.
  const scrollMax = Math.max(180, Math.min(340, Math.round(windowHeight * 0.42)));
  // Внешняя рамка карточки: paddingTop 8 у detailsMeasure + paddingVertical 12
  // у Glass. Высота анимируемой панели = контент (не больше scrollMax) + это.
  const CARD_CHROME = 8 + 12 * 2;
  const collapsible = useCollapsibleHeight(expanded);
  const userId = useStore((s) => s.session?.userId ?? '');
  const online = useStore((s) => s.transportOnline);
  const phone = usePhoneGatewayStats(expanded && state.modules.length > 0);
  const koinQuery = useQuery({
    queryKey: ['koin', 'me', userId],
    queryFn: () => api.koinMe(),
    enabled: expanded && Boolean(userId) && state.modules.length > 0,
    staleTime: 60_000,
    retry: false,
  });
  const price = koinPerMbPriceMilli(koinQuery.data) ?? state.pricePerMbMilli;
  const foreign = state.modules.some((m) => m.ownership === 'foreign');
  const own = state.modules.length > 0 && state.modules.every((m) => m.ownership === 'own');
  const balanceMilli = koinQuery.data?.balanceMilli;
  const balanceText =
    balanceMilli != null
      ? formatKoin(balanceMilli)
      : koinQuery.isError
        ? 'нет связи'
        : koinQuery.isFetching
          ? '…'
          : '—';

  const tariffText = own
    ? 'бесплатно · ваш модуль'
    : foreign
      ? price != null
        ? `${formatKoin(price)} за 1 МБ`
        : 'тарифицируется владельцем модуля'
      : 'не определена';

  const phoneRelayed = phone.sessionUp + phone.sessionDown > 0;
  // Гостю раздавать интернет кластеру нельзя (модуль принимает шлюз только от владельца).
  const canRelay = state.modules.some((m) => m.ownership !== 'foreign');
  const showPhone = state.modules.length > 0 && canRelay && (online || phoneRelayed);
  const hasSide = showPhone || state.modules.length > 0;

  const detailIcon: Record<string, keyof typeof Ionicons.glyphMap> = {
    server: 'cloud-outline',
    transport: 'git-network-outline',
  };

  return (
    <Reanimated.View
      style={[styles.detailsClip, collapsible.style]}
      pointerEvents={expanded ? 'auto' : 'none'}
      accessibilityElementsHidden={!expanded}
      importantForAccessibility={expanded ? 'auto' : 'no-hide-descendants'}
    >
      <View style={styles.detailsMeasure}>
        <Glass radius={18} fill={GLASS_FILL_DOCK} priority="high" style={styles.detailsCard}>
          <ScrollView
            style={[styles.detailsScroll, { maxHeight: scrollMax }]}
            contentContainerStyle={[styles.detailsBody, wide && styles.detailsBodyWide]}
            showsVerticalScrollIndicator={false}
            nestedScrollEnabled
            bounces={false}
            onContentSizeChange={(_width, height) =>
              collapsible.setContentHeight(Math.min(height, scrollMax) + CARD_CHROME)
            }
          >
            <View style={styles.detailsMain}>
              {state.modules.map((m) => (
                <ModuleDetailsRow key={m.key} module={m} />
              ))}
              {state.modules.length === 0
                ? state.rows.map((row, index) => (
                    <View
                      key={row.key}
                      style={[
                        styles.detailRow,
                        index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.line },
                      ]}
                    >
                      <Ionicons
                        name={detailIcon[row.key] ?? 'information-circle-outline'}
                        size={15}
                        color={theme.textSecondary}
                      />
                      <Text numberOfLines={1} style={[styles.detailLabel, { color: theme.textSecondary }]}>
                        {row.label}
                      </Text>
                      <View style={styles.detailValueWrap}>
                        <Text numberOfLines={1} style={[styles.detailValue, { color: theme.textPrimary }]}>
                          {row.value}
                        </Text>
                      </View>
                    </View>
                  ))
                : null}
            </View>

            {hasSide ? (
              <View style={[styles.sideBlock, { borderColor: theme.line }, wide && styles.sideBlockWide]}>
                {showPhone ? <PhoneRelayBlock stats={phone} /> : null}
                {showPhone && state.modules.length > 0 ? (
                  <View style={[styles.sideDivider, { backgroundColor: theme.line }]} />
                ) : null}
                {state.modules.length > 0 ? (
                  <View style={styles.tariffBlock}>
                    <Text style={[styles.tariffLabel, { color: theme.textSecondary }]}>ТАРИФИКАЦИЯ</Text>
                    <Text style={[styles.tariffValue, { color: foreign ? theme.warning : theme.textPrimary }]}>{tariffText}</Text>
                    <View style={styles.balanceRow}>
                      <Ionicons name="wallet-outline" size={14} color={theme.textSecondary} />
                      <Text style={[styles.balanceLabel, { color: theme.textSecondary }]}>Баланс</Text>
                      <Text style={[styles.balanceValue, { color: theme.textPrimary }]}>{balanceText}</Text>
                    </View>
                    <Text style={[styles.freeHint, { color: theme.textSecondary }]}>Ваши модули бесплатны.</Text>
                  </View>
                ) : null}
              </View>
            ) : null}
          </ScrollView>
        </Glass>
      </View>
    </Reanimated.View>
  );
}

const styles = StyleSheet.create({
  pill: {
    width: '100%',
    height: 42,
    borderRadius: 21,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    overflow: 'hidden',
  },
  dot: { width: 8, height: 8, borderRadius: 4, flexShrink: 0 },
  brand: { fontSize: 13.5, fontWeight: '800', flexShrink: 0 },
  stateLabel: { fontSize: 12.5, fontWeight: '600', flexShrink: 1, minWidth: 0 },
  detailsClip: { overflow: 'hidden' },
  detailsMeasure: { paddingTop: 8 },
  detailsCard: { width: '100%', paddingHorizontal: 14, paddingVertical: 12 },
  // Высота панели считается по окну в ConnectionDetails (maxHeight), см. scrollMax.
  detailsScroll: {},
  detailsBody: { gap: 12 },
  detailsBodyWide: { flexDirection: 'row', alignItems: 'flex-start', gap: 18 },
  detailsMain: { flex: 1, minWidth: 0, gap: 14 },
  moduleRow: { gap: 8 },
  moduleHead: { flexDirection: 'row', alignItems: 'center', gap: 7, minWidth: 0 },
  moduleIcon: { width: 26, height: 26, borderRadius: 8, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  moduleTitle: { fontSize: 14.5, fontWeight: '700', flexShrink: 1, minWidth: 0 },
  mod6Chip: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 6, paddingHorizontal: 5, paddingVertical: 1, flexShrink: 0 },
  mod6Text: { fontSize: 10.5, fontWeight: '700', letterSpacing: 0.4 },
  roleBadge: { borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2, flexShrink: 0 },
  roleBadgeText: { fontSize: 10.5, fontWeight: '700' },
  moduleDivider: { height: StyleSheet.hairlineWidth, width: '100%' },
  metricsGrid: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 9 },
  metric: { minWidth: 86, flexBasis: '28%', flexGrow: 1, gap: 2 },
  metricLabel: { fontSize: 10.5, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.3 },
  metricValue: { fontSize: 12.5, fontWeight: '600' },
  signal: { flexDirection: 'row', alignItems: 'flex-end', gap: 6 },
  signalBars: { flexDirection: 'row', alignItems: 'flex-end', gap: 2, height: 14 },
  signalBar: { width: 3, borderRadius: 1.5 },
  ownerLine: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  ownerText: { fontSize: 11.5, fontWeight: '600', flexShrink: 1 },
  sideBlock: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 11, gap: 10 },
  sideBlockWide: { width: 236, borderTopWidth: 0, borderLeftWidth: StyleSheet.hairlineWidth, paddingTop: 0, paddingLeft: 16 },
  sideDivider: { height: StyleSheet.hairlineWidth, width: '100%' },
  phoneBlock: { gap: 4 },
  phoneHead: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  phoneTitle: { fontSize: 10.5, fontWeight: '700', letterSpacing: 0.5 },
  phoneValue: { fontSize: 15, fontWeight: '800', fontVariant: ['tabular-nums'] },
  phoneHint: { fontSize: 11, lineHeight: 15 },
  tariffBlock: { gap: 5 },
  tariffLabel: { fontSize: 10.5, fontWeight: '700', letterSpacing: 0.5 },
  tariffValue: { fontSize: 13.5, fontWeight: '700' },
  balanceRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  balanceLabel: { fontSize: 12, fontWeight: '600' },
  balanceValue: { fontSize: 12.5, fontWeight: '700', marginLeft: 'auto' },
  freeHint: { fontSize: 11.5, lineHeight: 15 },
  detailRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 2,
    paddingVertical: 8,
    minWidth: 0,
  },
  detailLabel: { fontSize: 12.5, flexShrink: 0 },
  detailValueWrap: { flex: 1, minWidth: 0, alignItems: 'flex-end' },
  detailValue: { fontSize: 12.5, fontWeight: '600', flexShrink: 1, minWidth: 0 },
});
