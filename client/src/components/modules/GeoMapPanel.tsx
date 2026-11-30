/**
 * Карта модулей: подложка OpenFreeMap (MapLibre), оценённые положения стационарных узлов и своих
 * модулей, области слышимости ESP-NOW/LoRa. Данные — коллективные измерения по согласию пользователей (Hub).
 */
import React from 'react';
import { ActivityIndicator, Pressable, Text, useWindowDimensions, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../theme/useTheme';
import { Btn } from '../Btn';
import * as api from '../../data/api';
import type { GeoNode } from '../../data/api';
import { isGeoEnabled } from '../../geo/geoCollector';
import { GeoMap } from './GeoMap';
import { kv } from '../../crypto/storage';

function ago(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 90) return 'только что';
  if (s < 5400) return `${Math.round(s / 60)} мин назад`;
  if (s < 129600) return `${Math.round(s / 3600)} ч назад`;
  return `${Math.round(s / 86400)} дн назад`;
}

const CACHE_KEY = 'sg:geo-map-nodes';

export function GeoMapPanel() {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const [state, setState] = React.useState<'loading' | 'ready' | 'error'>('loading');
  const [nodes, setNodes] = React.useState<GeoNode[]>([]);
  const [selected, setSelected] = React.useState<number | null>(null);
  const [focusId] = React.useState<number | null>(null);
  const [tilesError, setTilesError] = React.useState(false);
  const [sharing, setSharing] = React.useState(true);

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
        setState((s) => (s === 'ready' ? s : 'ready'));
      } catch { /* повреждённый кэш не критичен */ }
    }).catch(() => undefined);
    void load();
    const t = setInterval(() => void load(), 60_000); // обновление раз в минуту, без постоянной нагрузки
    return () => clearInterval(t);
  }, [load]);

  const sel = nodes.find((n) => n.nodeId === selected) ?? null;
  const muted = { color: theme.textSecondary, fontSize: 12.5, lineHeight: 18 } as const;

  if (state === 'loading') {
    return <View style={{ padding: 24, alignItems: 'center' }}><ActivityIndicator color={theme.accent} /></View>;
  }
  if (state === 'error') {
    return (
      <View style={{ padding: 18, gap: 10, alignItems: 'center' }}>
        <Ionicons name="cloud-offline-outline" size={26} color={theme.textDisabled} />
        <Text style={[muted, { textAlign: 'center' }]}>Не удалось загрузить карту: нет связи с сервером.</Text>
        <Btn title="Повторить" size="s" onPress={() => { setState('loading'); void load(); }} />
      </View>
    );
  }
  const wide = width >= 760;
  const cardPos = wide
    ? ({ position: 'absolute', left: 12, top: 12, width: 340 } as const)
    : ({ position: 'absolute', left: 8, right: 8, bottom: 8 } as const);
  const radios = [sel?.hasEspnow ? 'ESP-NOW' : null, sel?.hasLora ? 'LoRa' : null].filter(Boolean).join(' + ') || 'нет данных';
  const hint = tilesError
    ? 'Не удаётся загрузить подложку карты (OpenFreeMap).'
    : nodes.length === 0
      ? 'Пока нет оценённых положений: они появятся, когда участники пройдут рядом со стационарными узлами.'
      : !sharing
        ? 'Геопозиция не разрешена: ваши измерения не отправляются, карта по данным других участников.'
        : '';
  return (
    <View style={{ flex: 1, minHeight: 320, position: 'relative' }}>
      <GeoMap nodes={nodes} focusId={focusId} onSelect={setSelected} onTilesError={() => setTilesError(true)} />
      {hint ? (
        <View pointerEvents="none" style={{ position: 'absolute', top: 8, left: wide ? 364 : 8, right: 56, backgroundColor: theme.surface + 'EE', borderRadius: 10, paddingHorizontal: 10, paddingVertical: 6 }}>
          <Text style={{ color: tilesError ? theme.warning : theme.textSecondary, fontSize: 12 }}>{hint}</Text>
        </View>
      ) : null}
      {sel ? (
        <View style={[cardPos, { gap: 2, padding: 10, borderRadius: 14, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surface, shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 10, elevation: 6 }]}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Text style={{ flex: 1, color: theme.textPrimary, fontWeight: '800', fontSize: 14 }} numberOfLines={1}>
              {sel.name || `Узел ${sel.nodeId.toString(16)}`} · {sel.type}
            </Text>
            <Pressable onPress={() => setSelected(null)} hitSlop={10} accessibilityRole="button" accessibilityLabel="Закрыть карточку">
              <Ionicons name="close" size={20} color={theme.textSecondary} />
            </Pressable>
          </View>
          {sel.official ? (
            <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '700' }}>Это штатный узел покрытия Kinto и принадлежит команде разработчиков.</Text>
          ) : null}
          <Text style={muted}>
            Заряд: {sel.externalPower ? 'внешнее питание' : sel.battery != null ? `${sel.battery}%` : 'нет данных'} · Радио: {radios}
          </Text>
          <Text style={muted}>Измерений: {sel.measurements} (от {sel.observers} участн.) · последнее {new Date(sel.lastMeasuredAt).toLocaleString('ru-RU')}</Text>
          <Text style={muted}>Heartbeat: {ago(sel.lastHeartbeatAt)} · точность ±{sel.accuracyM} м · уверенность {Math.round(sel.confidence * 100)}%</Text>
        </View>
      ) : null}
    </View>
  );
}
