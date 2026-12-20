/**
 * Карта покрытия kMesh: шлюзы и модули сети, примерные зоны слышимости ESP-NOW/LoRa. Подложка — OpenFreeMap (MapLibre),
 * данные — измерения участников по согласию (Hub). Фильтры, легенда и карточка устройства рисуются здесь, сама карта —
 * в public/geomap.html.
 *
 * Честность данных:
 *  - модуль показывается, если heartbeat (presence.last_seen_at) не старше 24 часов;
 *  - «в сети» — heartbeat до 5 минут, «был в сети» — до суток (см. heartbeatView);
 *  - LoRa показывается только по реальным возможностям радио (radio_caps/hw/loraState),
 *    без догадки «раз нет сигнала, значит радио есть»;
 *  - маршрут до шлюза: точный путь прошивка наружу не отдаёт. Если Hub знает
 *    наблюдённые связи (topology), строим путь по ним и красим каждый хоп по радио;
 *    иначе рисуем прямую и честно подписываем её приблизительной.
 */
import React from 'react';
import { Alert, Pressable, ScrollView, Text, useWindowDimensions, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { useTheme } from '../../theme/useTheme';
import { Btn } from '../Btn';
import { LottieLoader } from '../lottie/LottieLoader';
import { StatusBadge } from '../settings/SettingsWidgets';
import { CONTENT_BOTTOM_PAD } from '../../theme/layout';
import * as api from '../../data/api';
import type { GeoNode } from '../../data/api';
import { currentPlace, isGeoEnabled } from '../../geo/geoCollector';
import { GeoMap } from './GeoMap';
import { nodeIdFromMac } from './ClusterMap';
import { heartbeatView, loraTruth, useKmesh } from './kmeshHome';
import { kv } from '../../crypto/storage';
import { useStore } from '../../state/useStore';
import type { ModuleInfo } from '../../modules/types';
import { qualityFromRssi, type MapPathKind, type MapPathSegment } from './moduleUi';
import { getMeshLinkState } from '../../call/meshLinkState';

type Kind = 'gateway' | 'public' | 'personal';
type Filter = 'all' | 'gateway' | 'module' | 'mine';
type Radio = 'all' | 'espnow' | 'lora';

/** Цвета совпадают со значками в geomap.html. */
const KINDS: Record<Kind, { title: string; color: string; icon: keyof typeof Ionicons.glyphMap }> = {
  gateway: { title: 'Шлюз', color: '#3B82F6', icon: 'git-network-outline' },
  public: { title: 'Модуль сети', color: '#22C55E', icon: 'radio-outline' },
  personal: { title: 'Личный модуль', color: '#8B5CF6', icon: 'lock-closed-outline' },
};
/** Роли меток на карте: тот же набор и цвета, что рисует geomap.html. */
const ROLES: Array<{ title: string; color: string; icon: keyof typeof Ionicons.glyphMap }> = [
  { title: 'Шлюз', color: '#3B82F6', icon: 'git-network-outline' },
  { title: 'Ретранслятор', color: '#22C55E', icon: 'radio-outline' },
  { title: 'Носимый модуль', color: '#8B5CF6', icon: 'watch-outline' },
];
const LEVELS: Array<[string, string]> = [['#43A047', 'сильный'], ['#FDD835', 'средний'], ['#E53935', 'слабый'], ['#8B5A2B', 'на пределе']];
const FILTERS: Array<[Filter, string]> = [['all', 'Все'], ['gateway', 'Шлюзы'], ['module', 'Модули'], ['mine', 'Мои']];
const RADIOS: Array<[Radio, string]> = [['all', 'Всё радио'], ['espnow', 'ESP-NOW'], ['lora', 'LoRa']];
const CACHE_KEY = 'sg:geo-map-nodes';
/** Маршрут пересчитывается, пока карта открыта; Hub отдаёт связи за 10 минут. */
const PATH_POLL_MS = 8_000;

type SaleInfo = { priceMilli: number; sellerUsername: string | null; mac: string | null };
type TopoLink = { a: number; b: number; rssi: number; flags: number; loraRssi?: number; espnowRssi?: number };

/** Продажа модуля за KOIN из полей geo-ответа Hub (имя поля может отличаться — читаем все варианты). */
function saleOf(n: GeoNode, fallbackMac: string | null): SaleInfo | null {
  const price = n.salePriceMilli ?? n.sale_price_milli ?? n.priceMilli ?? null;
  if (price == null || !(price > 0)) return null;
  return { priceMilli: price, sellerUsername: n.sellerUsername ?? null, mac: n.moduleMac ?? n.mac ?? fallbackMac };
}

export function kindOf(n: GeoNode): Kind {
  if (n.kind === 'gateway' || n.type === 'шлюз') return 'gateway';
  return n.profile === 'public' || (!n.profile && !n.mine) ? 'public' : 'personal';
}

function ago(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 90) return 'только что';
  if (s < 5400) return `${Math.round(s / 60)} мин назад`;
  if (s < 129600) return `${Math.round(s / 3600)} ч назад`;
  return `${Math.round(s / 86400)} дн назад`;
}

/** Радио отдельной связи: флаги прошивки (1 шлюз, 2 LoRa, 4 ESP-NOW) + измеренные RSSI. */
function linkKinds(l: TopoLink): MapPathKind[] {
  const lora = (l.flags & 2) !== 0 || (l.loraRssi ?? 0) !== 0;
  const espnow = (l.flags & 4) !== 0 || (l.espnowRssi ?? 0) !== 0;
  if (lora && espnow) return ['espnow', 'lora'];
  if (lora) return ['lora'];
  if (espnow) return ['espnow'];
  return ['unknown'];
}

/* @path-start */
/**
 * Стоимость связи: число хопов важнее RSSI, но среди путей одной длины
 * выбирается тот, где связи сильнее. Штраф ≤0.45, поэтому лишний хоп
 * никогда не «покупается» за счёт сигнала.
 */
function linkCost(l: TopoLink): number {
  const rssi = Number(l.espnowRssi || l.loraRssi || l.rssi || 0);
  const quality = rssi < 0 ? Math.max(0, Math.min(1, (rssi + 100) / 55)) : 0.5;
  return 1 + (1 - quality) * 0.45;
}

/**
 * Путь по наблюдённым связям (Дейкстра с весом «хоп + слабый RSSI»).
 * Это правдоподобный маршрут по данным Hub, а не точный выбор прошивки.
 */
function shortestPath(links: TopoLink[], from: number, to: number): { path: number[]; links: TopoLink[] } | null {
  if (from === to) return null;
  const adj = new Map<number, Array<{ to: number; link: TopoLink }>>();
  const push = (a: number, b: number, link: TopoLink) => {
    const list = adj.get(a) ?? [];
    list.push({ to: b, link });
    adj.set(a, list);
  };
  for (const l of links) {
    if (!Number.isInteger(l.a) || !Number.isInteger(l.b) || l.a <= 1 || l.b <= 1 || l.a === l.b) continue;
    push(l.a, l.b, l);
    push(l.b, l.a, l);
  }
  const dist = new Map<number, number>([[from, 0]]);
  const prev = new Map<number, { from: number; link: TopoLink }>();
  const done = new Set<number>();
  for (;;) {
    let cur: number | null = null;
    let best = Infinity;
    for (const [id, d] of dist) {
      if (done.has(id) || d >= best) continue;
      best = d;
      cur = id;
    }
    if (cur === null || cur === to) break;
    done.add(cur);
    for (const edge of adj.get(cur) ?? []) {
      if (done.has(edge.to)) continue;
      const next = best + linkCost(edge.link);
      if (next < (dist.get(edge.to) ?? Infinity)) {
        dist.set(edge.to, next);
        prev.set(edge.to, { from: cur, link: edge.link });
      }
    }
  }
  if (!prev.has(to)) return null;
  const path = [to];
  const used: TopoLink[] = [];
  let cur = to;
  while (cur !== from) {
    const step = prev.get(cur);
    if (!step) return null;
    used.push(step.link);
    cur = step.from;
    path.push(cur);
  }
  path.reverse();
  used.reverse();
  return { path, links: used };
}
/* @path-end */

/** Радио первой связи до шлюза, когда точного пути нет: gi/lp из INFO, сосед-шлюз, отсутствие LoRa. */
function directKinds(info: ModuleInfo): MapPathKind[] {
  const link = getMeshLinkState();
  if (link) {
    if (link.gwIface === 0 || link.gwIface === 254) {
      // lp: на пути есть LoRa-хоп дальше первого ESP-NOW участка — рисуем оба радио.
      return link.loraPath && link.gwIface === 0 ? ['espnow', 'lora'] : ['espnow'];
    }
    if (link.gwIface === 1) return ['lora'];
    if (link.gwIface === 255 && !link.gateway) return ['unknown'];
  }
  const nb = (info.nb ?? []).find((n) => ((n[2] ?? 0) & 1) !== 0);
  if (nb) {
    const flags = nb[2] ?? 0;
    const lora = (flags & 2) !== 0;
    const espnow = (flags & 4) !== 0;
    if (lora && espnow) return ['espnow', 'lora'];
    if (lora) return ['lora'];
    if (espnow) return ['espnow'];
  }
  const truth = loraTruth({ hw: info.hw, lora: info.lora });
  if (truth.present === false) return ['espnow'];
  return ['unknown'];
}

export interface MapPathModel {
  segments: MapPathSegment[];
  /** Сколько связей в самом длинном построенном пути. */
  hops: number;
  kinds: MapPathKind[];
  /** Путь построен по наблюдённым связям, а не прямой. */
  multiHop: boolean;
  /** Краткое честное описание для карточки/легенды. */
  label: string;
}

/** Ключ участка без направления: два модуля не рисуют одну и ту же связь дважды. */
function segmentKey(a: [number, number], b: [number, number], kind: MapPathKind): string {
  const ka = `${a[0].toFixed(5)},${a[1].toFixed(5)}`;
  const kb = `${b[0].toFixed(5)},${b[1].toFixed(5)}`;
  return `${ka < kb ? `${ka}>${kb}` : `${kb}>${ka}`}:${kind}`;
}

/** Строит визуальный маршрут от подключённых модулей до их шлюзов. */
export function buildMapPath(args: {
  modules: Array<{ info: ModuleInfo; gatewayId?: number }>;
  nodes: GeoNode[];
  links?: TopoLink[] | null;
  /** Узлы топологии Hub: ими добираем шлюз, если presence его ещё не сообщил. */
  topologyNodes?: Array<{ nodeId: number; gatewayId: number }>;
}): MapPathModel {
  const pos = new Map<number, [number, number]>();
  for (const n of args.nodes) pos.set(n.nodeId, [n.lon, n.lat]);
  const topo = new Map((args.topologyNodes ?? []).map((n) => [n.nodeId, n]));
  const segments: MapPathSegment[] = [];
  const seen = new Set<string>();
  const kinds = new Set<MapPathKind>();
  const add = (from: [number, number], to: [number, number], kind: MapPathKind) => {
    const key = segmentKey(from, to, kind);
    if (seen.has(key)) return;
    seen.add(key);
    segments.push({ from, to, kind });
    kinds.add(kind);
  };
  let hops = 0;
  let multiHop = false;
  for (const m of args.modules) {
    const from = Number(m.info.nodeId ?? 0);
    const to = Number(m.gatewayId ?? topo.get(from)?.gatewayId ?? 0);
    if (!from || !to || from === to) continue;
    const a = pos.get(from);
    const b = pos.get(to);
    if (!a || !b) continue;
    const route = args.links ? shortestPath(args.links, from, to) : null;
    const full = route && route.path.every((id) => pos.has(id));
    if (route && full) {
      multiHop = true;
      hops = Math.max(hops, route.path.length - 1);
      // Идём по route.path (модуль → шлюз): у связи a/b могут быть записаны в любом порядке,
      // а бегущая точка должна двигаться к шлюзу, не наоборот.
      for (let i = 1; i < route.path.length; i += 1) {
        const p1 = pos.get(route.path[i - 1])!;
        const p2 = pos.get(route.path[i])!;
        const l = route.links[i - 1];
        if (!l) continue;
        for (const kind of linkKinds(l)) add(p1, p2, kind);
      }
      continue;
    }
    // Точного пути нет: прямая до шлюза, типы — по первому хопу/возможностям радио.
    for (const kind of directKinds(m.info)) add(a, b, kind);
    hops = Math.max(hops, 1);
  }
  const list = [...kinds];
  const hopWord = (n: number) => (n === 1 ? 'хоп' : n < 5 ? 'хопа' : 'хопов');
  const label = !segments.length
    ? ''
    : multiHop
      ? `${hops} ${hopWord(hops)} по наблюдённым связям${list.includes('lora') ? ' · есть LoRa' : ''}`
      : `Прямая до шлюза${list.includes('lora') ? ' · LoRa' : list.includes('espnow') ? ' · ESP-NOW' : ' · радио неизвестно'}`;
  return { segments, hops, kinds: list, multiHop, label };
}

function Chip({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: on }} hitSlop={4}
      style={{ minHeight: 32, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 999, borderWidth: 1, borderColor: on ? theme.accent : theme.line, backgroundColor: on ? theme.accent : theme.surfaceElevated }}>
      <Text style={{ color: on ? theme.onAccent : theme.textPrimary, fontSize: 12.5, fontWeight: '700' }}>{label}</Text>
    </Pressable>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12 }}>
      <Text style={{ color: theme.textSecondary, fontSize: 13 }}>{label}</Text>
      <Text style={{ flexShrink: 1, color: theme.textPrimary, fontSize: 13, fontWeight: '600', textAlign: 'right' }}>{value}</Text>
    </View>
  );
}

function PathLegend() {
  const theme = useTheme();
  const line = (color: string, dashed: boolean) => (
    <View style={{ width: 26, flexDirection: 'row', alignItems: 'center', gap: 2 }}>
      {(dashed ? [0, 1, 2, 3] : [0]).map((i) => (
        <View key={i} style={{ flex: dashed ? undefined : 1, width: dashed ? 4 : undefined, height: 3, borderRadius: 2, backgroundColor: color }} />
      ))}
    </View>
  );
  const item = (color: string, label: string, dashed: boolean) => (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
      {line(color, dashed)}
      <Text style={{ color: theme.textPrimary, fontSize: 12 }}>{label}</Text>
    </View>
  );
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: theme.textSecondary, fontSize: 12, fontWeight: '700' }}>МАРШРУТ ДО ШЛЮЗА · В РЕАЛЬНОМ ВРЕМЕНИ</Text>
      {item(theme.accent, 'ESP-NOW (прямая радиосвязь)', false)}
      {item('#F97316', 'LoRa (дальний хоп)', true)}
      {item(theme.textDisabled, 'радио неизвестно', true)}
      <Text style={{ color: theme.textSecondary, fontSize: 11.5, lineHeight: 16 }}>
        Точка, бегущая по линии, показывает направление к шлюзу. Путь пересчитывается каждые 8 секунд по наблюдённым связям между узлами.
      </Text>
      <Text style={{ color: theme.textSecondary, fontSize: 11.5, lineHeight: 16 }}>
        Точный маршрут прошивка наружу не отдаёт: известны только первый хоп и признак LoRa где-то на пути. Поэтому линия — правдоподобный путь по данным Hub, а не гарантированный выбор прошивки.
      </Text>
    </View>
  );
}

/** Роль узла: шлюз, ретранслятор или носимый модуль. Неизвестное честно зовём модулем сети. */
function roleLabelOf(node: GeoNode, topoRole?: number | null, liveRole?: string | null): string {
  if (kindOf(node) === 'gateway' || topoRole === 3 || liveRole === 'gateway') return 'Шлюз';
  if (topoRole === 2 || liveRole === 'repeater') return 'Ретранслятор';
  if (liveRole === 'wearable') return 'Носимый модуль';
  return 'Модуль сети';
}

/** Сигнал только из реального RSSI: без данных так и пишем. */
function signalText(rssi: number | null | undefined): string {
  if (rssi == null || !Number.isFinite(Number(rssi)) || Number(rssi) === 0) return 'нет данных';
  const value = Math.round(Number(rssi));
  const q = qualityFromRssi(value);
  const word = q == null ? '' : q >= 70 ? ' · сильный' : q >= 40 ? ' · средний' : ' · слабый';
  return `${value} дБм${word}`;
}

export function GeoMapPanel() {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const k = useKmesh();
  const [state, setState] = React.useState<'loading' | 'ready' | 'error'>('loading');
  const [nodes, setNodes] = React.useState<GeoNode[]>([]);
  const [selected, setSelected] = React.useState<number | null>(null);
  const [filter, setFilter] = React.useState<Filter>('all');
  const [radio, setRadio] = React.useState<Radio>('all');
  const [legend, setLegend] = React.useState(false);
  const [details, setDetails] = React.useState(false);
  const [tilesError, setTilesError] = React.useState(false);
  const [sharing, setSharing] = React.useState(true);
  const [buying, setBuying] = React.useState(false);
  const [me, setMe] = React.useState<{ lat: number; lon: number } | null>(null);

  const load = React.useCallback(async () => {
    try {
      const res = await api.api.geoMap();
      setNodes(res.nodes);
      // Последний удачный ответ кэшируем: без связи карта открывается сразу из памяти устройства.
      void kv.set(CACHE_KEY, JSON.stringify(res.nodes)).catch(() => undefined);
      setSharing(await isGeoEnabled());
      setState('ready');
    } catch {
      setState((s) => (s === 'ready' ? s : 'error'));
    }
  }, []);

  React.useEffect(() => {
    void kv.get(CACHE_KEY).then((raw) => {
      if (!raw) return;
      try {
        const cached = JSON.parse(raw) as GeoNode[];
        setNodes((cur) => (cur.length ? cur : cached));
        setState('ready');
      } catch { /* повреждённый кэш не критичен */ }
    }).catch(() => undefined);
    void load();
    const t = setInterval(() => void load(), 60_000); // обновление раз в минуту, без постоянной нагрузки
    return () => clearInterval(t);
  }, [load]);

  // Своя точка на карте: только если участие в карте уже включено (без нового запроса разрешения).
  React.useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        if (!(await isGeoEnabled())) return;
        const fix = await currentPlace();
        if (alive) setMe({ lat: fix.lat, lon: fix.lon });
      } catch { /* без разрешения просто не показываем метку */ }
    })();
    return () => { alive = false; };
  }, []);

  // Топология нужна только когда телефон действительно подключён к модулю.
  const primaryNodeId = Number(k.primary?.nodeId ?? 0);
  const topology = useQuery({
    queryKey: ['kmesh-topology', primaryNodeId],
    queryFn: () => api.api.kmeshV1Topology(primaryNodeId),
    enabled: primaryNodeId > 1,
    // Пока карта открыта, путь обновляется каждые 8 секунд: Hub отдаёт связи за 10 минут.
    refetchInterval: PATH_POLL_MS,
    staleTime: 4_000,
  });
  // Presence даёт шлюз и хопы для основного подключённого модуля (в т.ч. чужого).
  const presence = useQuery({
    queryKey: ['kmesh-presence', primaryNodeId],
    queryFn: () => api.api.kmeshV1Presence(primaryNodeId),
    enabled: primaryNodeId > 1,
    refetchInterval: 15_000,
    staleTime: 7_500,
  });

  /** Все узлы со связью за сутки: карта и маршрут используют одно правило 24 часов. */
  const inDay = React.useMemo(() => nodes.filter((n) => heartbeatView(n.lastHeartbeatAt).withinDay), [nodes]);
  const shown = React.useMemo(
    () => inDay.filter((n) => filter === 'all' || (filter === 'mine' ? n.mine : (kindOf(n) === 'gateway') === (filter === 'gateway'))),
    [inDay, filter],
  );

  const connected = React.useMemo(() => {
    const out: Array<{ info: ModuleInfo; gatewayId?: number }> = [];
    const seen = new Set<string>();
    const add = (info: ModuleInfo) => {
      if (seen.has(info.hardwareId)) return;
      seen.add(info.hardwareId);
      const mod6 = String(info.bleMod6 ?? info.hardwareId.slice(-6)).toLowerCase();
      const known = k.devices.find((d) => d.mod6 === mod6)?.gatewayId;
      // Для основного модуля шлюз знает и presence (работает и для чужого модуля).
      const fromPresence = Number(info.nodeId) === primaryNodeId ? presence.data?.gatewayId : undefined;
      out.push({ info, gatewayId: known ?? fromPresence });
    };
    if (k.primary) add(k.primary);
    for (const l of k.pool.links) add(l.info);
    return out;
  }, [k.primary, k.pool.links, k.devices, primaryNodeId, presence.data?.gatewayId]);

  // Путь строим по всем узлам за сутки, а не по отфильтрованным: фильтр не должен
  // «ломать» промежуточный хоп и превращать маршрут в прямую.
  const path = React.useMemo(
    () => buildMapPath({
      modules: connected,
      nodes: inDay,
      links: (topology.data?.links ?? null) as TopoLink[] | null,
      topologyNodes: topology.data?.nodes,
    }),
    [connected, inDay, topology.data],
  );

  const select = React.useCallback((id: number) => {
    setSelected(id || null);
    setDetails(false);
    if (id) setLegend(false);
  }, []);

  if (state === 'loading') {
    return <View style={{ padding: 24, alignItems: 'center' }}><LottieLoader size={56} /></View>;
  }
  if (state === 'error') {
    return (
      <View style={{ padding: 18, gap: 10, alignItems: 'center' }}>
        <Ionicons name="cloud-offline-outline" size={26} color={theme.textDisabled} />
        <Text style={{ color: theme.textSecondary, fontSize: 13, textAlign: 'center' }}>Не удалось загрузить карту: нет связи с сервером.</Text>
        <Btn title="Повторить" size="s" onPress={() => { setState('loading'); void load(); }} />
      </View>
    );
  }

  const wide = width >= 760;
  const bottom = wide ? 12 : CONTENT_BOTTOM_PAD;
  const sel = shown.find((n) => n.nodeId === selected) ?? null;
  const card = {
    position: 'absolute', left: 10, bottom, ...(wide ? { width: 380 } : { right: 10 }), padding: 14, gap: 10, borderRadius: 18,
    borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surfaceElevated, shadowColor: '#000', shadowOpacity: 0.22, shadowRadius: 16, elevation: 8,
  } as const;
  const gateways = shown.filter((n) => kindOf(n) === 'gateway').length;
  const hint = tilesError
    ? 'Не удаётся загрузить подложку карты.'
    : !sharing ? 'Геопозиция выключена: вы видите данные других участников.' : '';
  const mine = sel ? k.devices.find((d) => nodeIdFromMac(d.mac) === sel.nodeId) : undefined;
  const topoNode = sel ? topology.data?.nodes.find((n) => n.nodeId === sel.nodeId) ?? null : null;
  const roleLabel = sel ? roleLabelOf(sel, topoNode?.role, mine?.live?.role) : '';
  const sale = sel ? saleOf(sel, mine?.mac ?? null) : null;
  const hb = sel ? heartbeatView(sel.lastHeartbeatAt) : null;
  const lora = sel
    ? loraTruth({
        radioCaps: sel.hasLora ? (sel.radioCaps ?? 1) : 0,
        // Состояние LoRa учитываем только если сервер подтвердил наличие радио.
        loraState: sel.hasLora ? sel.loraState : null,
      })
    : null;

  async function buySaleModule(s: SaleInfo) {
    if (!s.mac || buying) return;
    setBuying(true);
    try {
      const res = await api.api.koinBuyModule(s.mac);
      useStore.getState().pushToast({ kind: 'success', message: 'Сделка создана: KOIN в эскроу на 48 часов' });
      const chatId = res.chatId ?? res.dealChatId ?? res.escrow?.chatId ?? res.escrow?.dealChatId ?? null;
      const seller = s.sellerUsername ?? res.sellerUsername ?? res.escrow?.sellerUsername ?? null;
      if (chatId) {
        router.push(`/chat/${chatId}` as never);
      } else if (seller) {
        const created = await api.api.createChat({ type: 'direct', username: seller });
        router.push(`/chat/${created.id}` as never);
      }
    } catch (e) {
      useStore.getState().pushToast({ kind: 'error', message: api.koinErrorText(e) });
    } finally {
      setBuying(false);
    }
  }

  function confirmBuy(s: SaleInfo) {
    Alert.alert(
      'Купить модуль',
      `Цена: ${api.formatKoin(s.priceMilli)}.${s.sellerUsername ? `\nПродавец: @${s.sellerUsername}` : ''}\nДеньги уйдут в эскроу: продавец получит их после подтверждения передачи или автоматически через 48 часов.`,
      [
        { text: 'Отмена', style: 'cancel' },
        { text: 'Купить', onPress: () => void buySaleModule(s) },
      ],
    );
  }

  return (
    <View style={{ flex: 1, minHeight: 320, position: 'relative' }}>
      <GeoMap nodes={shown} radio={radio} selectedId={selected} me={me} path={path.segments} onSelect={select} onTilesError={() => setTilesError(true)} />

      <View pointerEvents="box-none" style={{ position: 'absolute', top: 8, left: 0, right: 0, gap: 6 }}>
        {[FILTERS.map(([id, label]) => <Chip key={id} label={label} on={filter === id} onPress={() => { setFilter(id); setSelected(null); }} />),
          RADIOS.map(([id, label]) => <Chip key={id} label={label} on={radio === id} onPress={() => setRadio(id)} />)].map((row, index) => (
          <View key={index} pointerEvents="box-none" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingHorizontal: 10 }}>{row}</View>
        ))}
        {hint ? (
          <View pointerEvents="none" style={{ alignSelf: 'flex-start', marginHorizontal: 10, marginRight: 56, backgroundColor: theme.surfaceElevated, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 6 }}>
            <Text style={{ color: tilesError ? theme.warning : theme.textSecondary, fontSize: 12 }}>{hint}</Text>
          </View>
        ) : null}
      </View>

      {sel ? (
        <View style={card}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <View style={{ width: 44, height: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: KINDS[kindOf(sel)].color }}>
              <Ionicons name={KINDS[kindOf(sel)].icon} size={22} color="#fff" />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ color: theme.textPrimary, fontWeight: '800', fontSize: 16 }} numberOfLines={1}>{sel.name || mine?.name || KINDS[kindOf(sel)].title}</Text>
              <Text style={{ color: theme.textSecondary, fontSize: 13 }} numberOfLines={1}>{roleLabel}{sel.mine ? ' · ваш' : ''}</Text>
            </View>
            <Pressable onPress={() => setSelected(null)} hitSlop={12} accessibilityRole="button" accessibilityLabel="Закрыть карточку">
              <Ionicons name="close" size={22} color={theme.textSecondary} />
            </Pressable>
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {hb ? <StatusBadge text={hb.text} tone={hb.tone} /> : null}
            {lora ? <StatusBadge text={`LoRa: ${lora.label}`} tone={lora.tone} /> : null}
            {sel.hasEspnow ? <StatusBadge text="ESP-NOW" tone="neutral" /> : null}
            {sel.official ? <StatusBadge text="Узел Kinto" tone="accent" /> : null}
            {sale ? <StatusBadge text={`Продаётся · ${api.formatKoin(sale.priceMilli)}`} tone="accent" /> : null}
          </View>
          {sale?.sellerUsername ? <Row label="Продавец" value={`@${sale.sellerUsername}`} /> : null}
          {sale ? <Row label="Цена" value={api.formatKoin(sale.priceMilli)} /> : null}
          <Row label="Роль" value={roleLabel} />
          <Row label="Сигнал" value={signalText(topoNode?.rssi)} />
          <Row label="Питание" value={sel.externalPower ? 'от сети' : sel.battery != null ? `батарея ${sel.battery}%` : 'нет данных'} />
          <Row label="Последняя связь" value={hb ? hb.text : 'нет данных'} />
          <Row label="Шлюз" value={sel.gatewayId ? `#${sel.gatewayId}` : 'не сообщён'} />
          <Row label="Хопы до шлюза" value={sel.hops != null ? `${sel.hops}` : 'нет данных'} />
          <Row label="Место на карте" value={`${sel.placed ? 'указано владельцем' : 'примерное'}, ±${sel.accuracyM} м`} />
          {sel.coverage?.espnow?.length || sel.coverage?.lora?.length ? null : <Row label="Зона покрытия" value="мало замеров: нужно 3 разных места" />}
          {sel.coverageRadiusM?.espnow != null ? <Row label="Радиус ESP-NOW" value={`≈ ${sel.coverageRadiusM.espnow} м`} /> : null}
          {sel.coverageRadiusM?.lora != null ? <Row label="Радиус LoRa" value={`≈ ${sel.coverageRadiusM.lora} м`} /> : null}
          {details ? (
            <>
              <Row label="Радио" value={[sel.hasEspnow ? 'ESP-NOW' : null, lora?.present === true ? `LoRa (${lora.label})` : lora?.present === false ? `LoRa: ${lora.label}` : 'LoRa: нет данных'].filter(Boolean).join(' · ')} />
              <Row label="Путь до шлюза" value={path.label || 'нет данных'} />
              <Row label="Измерений" value={`${sel.measurements} от ${sel.observers} участников`} />
              <Row label="Последнее измерение" value={ago(sel.lastMeasuredAt)} />
              <Row label="Уверенность" value={`${Math.round(sel.confidence * 100)}%`} />
            </>
          ) : null}
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1 }}><Btn title={details ? 'Скрыть' : 'Подробнее'} variant="ghost" size="s" onPress={() => setDetails((v) => !v)} /></View>
            {mine ? <View style={{ flex: 1 }}><Btn title="Открыть" size="s" onPress={() => router.push({ pathname: '/module-view', params: { mac: mine.mac } } as never)} /></View> : null}
          </View>
          {sale && !sel.mine && sale.mac ? (
            <Btn title={`Купить за ${api.formatKoin(sale.priceMilli)}`} size="s" loading={buying} disabled={buying} onPress={() => confirmBuy(sale)} />
          ) : null}
        </View>
      ) : legend ? (
        <View style={{ ...card, maxHeight: '88%' }}>
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <Text style={{ flex: 1, color: theme.textPrimary, fontSize: 15, fontWeight: '800' }}>Обозначения</Text>
            <Pressable onPress={() => setLegend(false)} hitSlop={12} accessibilityRole="button" accessibilityLabel="Закрыть обозначения">
              <Ionicons name="close" size={22} color={theme.textSecondary} />
            </Pressable>
          </View>
          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 10 }}>
          {ROLES.map((role) => (
            <View key={role.title} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <View style={{ width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: role.color }}>
                <Ionicons name={role.icon} size={13} color="#fff" />
              </View>
              <Text style={{ color: theme.textPrimary, fontSize: 13.5 }}>{role.title}</Text>
            </View>
          ))}
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <View style={{ width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: '#F5A623' }}>
              <Ionicons name="cash-outline" size={13} color="#1A1206" />
            </View>
            <Text style={{ color: theme.textPrimary, fontSize: 13.5 }}>Продаётся за KOIN (метка с ценой)</Text>
          </View>
          <Text style={{ color: theme.textSecondary, fontSize: 13 }}>Обводка цвета приложения — ваше устройство.</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
            {LEVELS.map(([color, label]) => (
              <View key={label} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <View style={{ width: 12, height: 12, borderRadius: 3, backgroundColor: color }} />
                <Text style={{ color: theme.textPrimary, fontSize: 13 }}>{label}</Text>
              </View>
            ))}
          </View>
          <Text style={{ color: theme.textSecondary, fontSize: 12.5, lineHeight: 18 }}>
            Цвет зоны — уровень сигнала. Сплошная заливка — ESP-NOW, сетка — LoRa. Зона строится только по замерам минимум из трёх разных мест; пока замеров меньше, зоны нет.
          </Text>
          <Text style={{ color: theme.textSecondary, fontSize: 12.5, lineHeight: 18 }}>
            На карте — модули со связью за последние 24 часа. «В сети» — heartbeat до 5 минут, «был в сети» — до суток.
          </Text>
          <Text style={{ color: theme.textSecondary, fontSize: 12.5, lineHeight: 18 }}>
            На малом зуме близкие метки собираются в круг со счётчиком: нажмите на него, чтобы приблизиться. На большом зуме метки разводятся по кругу с «ножками» к исходной точке. Красная пульсирующая точка — вы.
          </Text>
          <PathLegend />
          </ScrollView>
        </View>
      ) : (
        <Pressable onPress={() => setLegend(true)} accessibilityRole="button" accessibilityLabel="Показать обозначения"
          style={{ position: 'absolute', alignSelf: 'center', bottom, flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40, paddingHorizontal: 16, borderRadius: 999, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surfaceElevated }}>
          <Ionicons name="information-circle-outline" size={18} color={theme.accent} />
          <Text style={{ color: theme.textPrimary, fontSize: 13, fontWeight: '700' }}>
            Шлюзов: {gateways} · Модулей: {shown.length - gateways}{path.segments.length ? ` · маршрут: ${path.hops} хоп${path.hops === 1 ? '' : 'а'}` : ''}
          </Text>
        </Pressable>
      )}
    </View>
  );
}
