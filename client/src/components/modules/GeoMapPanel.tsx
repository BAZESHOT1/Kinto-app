/**
 * Карта покрытия kMesh: шлюзы и модули сети, примерные зоны слышимости ESP-NOW/LoRa. Подложка — OpenFreeMap (MapLibre),
 * данные — измерения участников по согласию (Hub). Фильтры, легенда и карточка устройства рисуются здесь, сама карта —
 * в public/geomap.html.
 */
import React from 'react';
import { ActivityIndicator, Alert, Pressable, Text, useWindowDimensions, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useTheme } from '../../theme/useTheme';
import { Btn } from '../Btn';
import { StatusBadge } from '../settings/SettingsWidgets';
import { CONTENT_BOTTOM_PAD } from '../../theme/layout';
import * as api from '../../data/api';
import type { GeoNode } from '../../data/api';
import { isGeoEnabled } from '../../geo/geoCollector';
import { GeoMap } from './GeoMap';
import { nodeIdFromMac } from './ClusterMap';
import { useKmesh } from './kmeshHome';
import { kv } from '../../crypto/storage';
import { useStore } from '../../state/useStore';

type Kind = 'gateway' | 'public' | 'personal';
type Filter = 'all' | 'gateway' | 'module' | 'mine';
type Radio = 'all' | 'espnow' | 'lora';

/** Цвета совпадают со значками в geomap.html. */
const KINDS: Record<Kind, { title: string; color: string; icon: keyof typeof Ionicons.glyphMap }> = {
  gateway: { title: 'Шлюз', color: '#3B82F6', icon: 'git-network-outline' },
  public: { title: 'Публичный модуль', color: '#22C55E', icon: 'radio-outline' },
  personal: { title: 'Личный модуль', color: '#8B5CF6', icon: 'lock-closed-outline' },
};
const LEVELS: Array<[string, string]> = [['#43A047', 'сильный'], ['#FDD835', 'средний'], ['#E53935', 'слабый'], ['#8B5A2B', 'на пределе']];
const FILTERS: Array<[Filter, string]> = [['all', 'Все'], ['gateway', 'Шлюзы'], ['module', 'Модули'], ['mine', 'Мои']];
const RADIOS: Array<[Radio, string]> = [['all', 'Всё радио'], ['espnow', 'ESP-NOW'], ['lora', 'LoRa']];
const CACHE_KEY = 'sg:geo-map-nodes';
const ONLINE_MS = 30 * 60_000;

type SaleInfo = { priceMilli: number; sellerUsername: string | null; mac: string | null };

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

function Chip({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: on }} hitSlop={4}
      style={{ minHeight: 34, justifyContent: 'center', paddingHorizontal: 13, borderRadius: 999, borderWidth: 1, borderColor: on ? theme.accent : theme.line, backgroundColor: on ? theme.accent : theme.surfaceElevated }}>
      <Text style={{ color: on ? theme.onAccent : theme.textPrimary, fontSize: 13, fontWeight: '700' }}>{label}</Text>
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

  const shown = React.useMemo(
    () => nodes.filter((n) => filter === 'all' || (filter === 'mine' ? n.mine : (kindOf(n) === 'gateway') === (filter === 'gateway'))),
    [nodes, filter],
  );
  const select = React.useCallback((id: number) => {
    setSelected(id || null);
    setDetails(false);
    if (id) setLegend(false);
  }, []);

  if (state === 'loading') {
    return <View style={{ padding: 24, alignItems: 'center' }}><ActivityIndicator color={theme.accent} /></View>;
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
    position: 'absolute', left: 10, bottom, ...(wide ? { width: 360 } : { right: 10 }), padding: 14, gap: 10, borderRadius: 18,
    borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surfaceElevated, shadowColor: '#000', shadowOpacity: 0.22, shadowRadius: 16, elevation: 8,
  } as const;
  const gateways = shown.filter((n) => kindOf(n) === 'gateway').length;
  const hint = tilesError
    ? 'Не удаётся загрузить подложку карты.'
    : !sharing ? 'Геопозиция выключена: вы видите данные других участников.' : '';
  const mine = sel ? k.devices.find((d) => nodeIdFromMac(d.mac) === sel.nodeId) : undefined;
  const sale = sel ? saleOf(sel, mine?.mac ?? null) : null;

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
      <GeoMap nodes={shown} radio={radio} selectedId={selected} onSelect={select} onTilesError={() => setTilesError(true)} />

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
              <Text style={{ color: theme.textSecondary, fontSize: 13 }} numberOfLines={1}>{KINDS[kindOf(sel)].title}{sel.mine ? ' · ваш' : ''}</Text>
            </View>
            <Pressable onPress={() => setSelected(null)} hitSlop={12} accessibilityRole="button" accessibilityLabel="Закрыть карточку">
              <Ionicons name="close" size={22} color={theme.textSecondary} />
            </Pressable>
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {Date.now() - new Date(sel.lastHeartbeatAt).getTime() < ONLINE_MS
              ? <StatusBadge text="В сети" tone="success" />
              : <StatusBadge text={`Был в сети ${ago(sel.lastHeartbeatAt)}`} tone="neutral" />}
            {sel.official ? <StatusBadge text="Узел Kinto" tone="accent" /> : null}
            {sale ? <StatusBadge text={`Продаётся · ${api.formatKoin(sale.priceMilli)}`} tone="accent" /> : null}
            {sel.hasLora ? <StatusBadge text="LoRa" tone="neutral" /> : null}
          </View>
          {sale?.sellerUsername ? <Row label="Продавец" value={`@${sale.sellerUsername}`} /> : null}
          {sale ? <Row label="Цена" value={api.formatKoin(sale.priceMilli)} /> : null}
          <Row label="Питание" value={sel.externalPower ? 'от сети' : sel.battery != null ? `батарея ${sel.battery}%` : 'нет данных'} />
          <Row label="Место на карте" value={`${sel.placed ? 'указано владельцем' : 'примерное'}, ±${sel.accuracyM} м`} />
          {sel.coverage?.espnow?.length || sel.coverage?.lora?.length ? null : <Row label="Зона покрытия" value="мало замеров: нужно 3 разных места" />}
          {sel.coverageRadiusM?.espnow != null ? <Row label="Радиус ESP-NOW" value={`≈ ${sel.coverageRadiusM.espnow} м`} /> : null}
          {sel.coverageRadiusM?.lora != null ? <Row label="Радиус LoRa" value={`≈ ${sel.coverageRadiusM.lora} м`} /> : null}
          {details ? (
            <>
              <Row label="Радио" value={[sel.hasEspnow ? 'ESP-NOW' : null, sel.hasLora ? 'LoRa' : null].filter(Boolean).join(' и ') || 'нет данных'} />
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
        <View style={card}>
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <Text style={{ flex: 1, color: theme.textPrimary, fontSize: 15, fontWeight: '800' }}>Обозначения</Text>
            <Pressable onPress={() => setLegend(false)} hitSlop={12} accessibilityRole="button" accessibilityLabel="Закрыть обозначения">
              <Ionicons name="close" size={22} color={theme.textSecondary} />
            </Pressable>
          </View>
          {(Object.keys(KINDS) as Kind[]).map((id) => (
            <View key={id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <View style={{ width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: KINDS[id].color }}>
                <Ionicons name={KINDS[id].icon} size={13} color="#fff" />
              </View>
              <Text style={{ color: theme.textPrimary, fontSize: 13.5 }}>{KINDS[id].title}</Text>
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
        </View>
      ) : (
        <Pressable onPress={() => setLegend(true)} accessibilityRole="button" accessibilityLabel="Показать обозначения"
          style={{ position: 'absolute', alignSelf: 'center', bottom, flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40, paddingHorizontal: 16, borderRadius: 999, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surfaceElevated }}>
          <Ionicons name="information-circle-outline" size={18} color={theme.accent} />
          <Text style={{ color: theme.textPrimary, fontSize: 13, fontWeight: '700' }}>Шлюзов: {gateways} · Модулей: {shown.length - gateways}</Text>
        </Pressable>
      )}
    </View>
  );
}
