/**
 * Капсула соединения для мобильной стеклянной шапки списка чатов (<900px).
 *
 * Данные — только реальные источники клиента, без выдуманных задержек/процентов:
 *  - useStore: transportOnline / transportGateway / transportDirectPeer /
 *    transportModule (src/state/useStore.ts). transportKnown существует, но
 *    setTransportKnown нигде в src не вызывается (всегда false) — не используем;
 *  - useConnectionPhase() (src/components/ConnectionStatus.tsx) — фаза,
 *    уже вычисленная в chats.tsx (connecting | updating | mesh | null);
 *  - useModuleConnection() (src/modules/ModuleProvider.tsx): connected, busy и
 *    info (ModuleInfo из src/modules/types.ts: name/publicId/hardwareId,
 *    role, gateway, mobile).
 *
 * «Потеря сети» выводится честно: тот же набор офлайн-флагов, но непрерывно
 * дольше 6 с (прецедент — settling в ModuleStatusPill) и без идущего
 * подключения модуля; до этого — «подключение…».
 *
 * Капсула показывается, только когда соединение примечательно:
 * подключение/обновление, потеря сети или mesh-only транспорт.
 * При обычном интернете хук возвращает null — центр шапки занимает поиск.
 */
import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Reanimated, {
  Easing,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useTheme } from '../../theme/useTheme';
import { useMotionScale } from '../../theme/perf';
import { useStore } from '../../state/useStore';
import { useModuleConnection } from '../../modules/ModuleProvider';
import type { ConnectionPhase } from '../ConnectionStatus';
import { Glass, GLASS_FILL_BUTTON } from '../Glass';

export type MobileCapsuleKind = 'connecting' | 'updating' | 'mesh' | 'lost';

export interface MobileCapsuleDetailRow {
  key: string;
  label: string;
  value: string;
}

export interface MobileCapsuleState {
  kind: MobileCapsuleKind;
  /** Короткая подпись состояния: «подключение…», «нет сети», «kMesh»… */
  label: string;
  /** Цвет точки статуса (токены темы: success/warning/accent/danger). */
  dotColor: string;
  /** Строки раскрытых деталей — только известные значения. */
  rows: MobileCapsuleDetailRow[];
}

const ROLE_LABEL: Record<string, string> = {
  wearable: 'носимый',
  gateway: 'шлюз',
  repeater: 'ретранслятор',
};

/** Замер высоты + анимация раскрытия (height/opacity, Reanimated). */
export function useCollapsibleHeight(open: boolean) {
  const motionScale = useMotionScale();
  const [contentHeight, setContentHeight] = useState(0);
  const progress = useSharedValue(open ? 1 : 0);

  useEffect(() => {
    progress.value = withTiming(open ? 1 : 0, {
      duration: motionScale === 0 ? 0 : 240,
      easing: Easing.out(Easing.cubic),
    });
  }, [open, motionScale, progress]);

  const style = useAnimatedStyle(
    () => ({
      height: interpolate(progress.value, [0, 1], [0, contentHeight]),
      opacity: progress.value,
    }),
    [contentHeight],
  );

  const onContentLayout = (e: LayoutChangeEvent) => {
    const h = e.nativeEvent.layout.height;
    if (h > 0 && Math.abs(h - contentHeight) > 0.5) setContentHeight(h);
  };

  return { style, onContentLayout };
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
  const moduleConnection = useModuleConnection();

  const info = moduleConnection.connected ? moduleConnection.info : null;
  const modulePresent = Boolean(transportModule) || moduleConnection.connected;
  const gatewayPath = storeGateway || poolGateway || Boolean(info?.gateway) || Boolean(info?.mobile);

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
  }
  if (!kind) return null;

  const label =
    kind === 'connecting'
      ? 'подключение…'
      : kind === 'updating'
        ? 'обновление…'
        : kind === 'mesh'
          ? 'kMesh'
          : 'нет сети';

  const dotColor =
    kind === 'mesh'
      ? gatewayPath || directPeer
        ? theme.success
        : theme.warning
      : kind === 'lost'
        ? theme.danger
        : kind === 'updating'
          ? theme.accent
          : theme.warning;

  const roleLabel = info?.role ? (ROLE_LABEL[info.role] ?? (typeof info.role === 'string' && info.role ? info.role : '')) : '';
  const modulePart = info?.name || info?.publicId || (info?.hardwareId ? info.hardwareId.slice(-6).toUpperCase() : '');
  const moduleValue = info ? (roleLabel && modulePart ? `${modulePart} · ${roleLabel}` : modulePart || roleLabel) : 'не подключён';

  const rows: MobileCapsuleDetailRow[] = [
    { key: 'server', label: 'Сервер', value: online ? 'в сети' : 'не в сети' },
    ...(moduleValue ? [{ key: 'module', label: 'kMesh-модуль', value: moduleValue }] : []),
    {
      key: 'transport',
      label: 'Транспорт',
      value: online ? 'интернет' : gatewayPath || directPeer ? 'mesh' : 'нет',
    },
  ];

  return { kind, label, dotColor, rows };
}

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
      <Glass radius={999} fill={GLASS_FILL_BUTTON} pointerEvents="none" style={StyleSheet.absoluteFill} />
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

/** Раскрываемые строки деталей соединения (реальные значения, высота анимируется). */
export function ConnectionDetails({
  rows,
  expanded,
}: {
  rows: MobileCapsuleDetailRow[];
  expanded: boolean;
}) {
  const theme = useTheme();
  const collapsible = useCollapsibleHeight(expanded);
  if (!rows.length) return null;
  return (
    <Reanimated.View
      style={[styles.detailsClip, collapsible.style]}
      pointerEvents={expanded ? 'auto' : 'none'}
    >
      <View
        onLayout={collapsible.onContentLayout}
        style={[styles.detailsInner, { borderColor: theme.line }]}
      >
        {rows.map((row) => (
          <View key={row.key} style={styles.detailRow}>
            <Text numberOfLines={1} style={[styles.detailLabel, { color: theme.textSecondary }]}>
              {row.label}
            </Text>
            <View style={styles.detailValueWrap}>
              <Text numberOfLines={1} style={[styles.detailValue, { color: theme.textPrimary }]}>
                {row.value}
              </Text>
            </View>
          </View>
        ))}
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
  detailsInner: { borderTopWidth: StyleSheet.hairlineWidth, marginTop: 10, paddingTop: 8 },
  detailRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 4,
    paddingVertical: 5,
    minWidth: 0,
  },
  detailLabel: { fontSize: 12.5, flexShrink: 0 },
  detailValueWrap: { flex: 1, minWidth: 0, alignItems: 'flex-end' },
  detailValue: { fontSize: 12.5, fontWeight: '600', flexShrink: 1, minWidth: 0 },
});
