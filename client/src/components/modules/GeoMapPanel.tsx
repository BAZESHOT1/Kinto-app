/**
 * Карта модулей: открытая картографическая подложка (OpenStreetMap), оценённые положения стационарных узлов и своих
 * модулей, области слышимости ESP-NOW/LoRa. Данные — коллективные измерения по согласию пользователей (Hub).
 */
import React from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../theme/useTheme';
import { Btn } from '../Btn';
import * as api from '../../data/api';
import type { GeoNode } from '../../data/api';
import { isGeoEnabled } from '../../geo/geoCollector';
import { GeoMap } from './GeoMap';

function ago(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 90) return 'только что';
  if (s < 5400) return `${Math.round(s / 60)} мин назад`;
  if (s < 129600) return `${Math.round(s / 3600)} ч назад`;
  return `${Math.round(s / 86400)} дн назад`;
}

export function GeoMapPanel() {
  const theme = useTheme();
  const [state, setState] = React.useState<'loading' | 'ready' | 'error'>('loading');
  const [nodes, setNodes] = React.useState<GeoNode[]>([]);
  const [selected, setSelected] = React.useState<number | null>(null);
  const [focusId, setFocusId] = React.useState<number | null>(null);
  const [tilesError, setTilesError] = React.useState(false);
  const [sharing, setSharing] = React.useState(true);

  const load = React.useCallback(async () => {
    try {
      const res = await api.api.geoMap();
      setNodes(res.nodes);
      setSharing(await isGeoEnabled());
      setState('ready');
    } catch {
      setState((s) => (s === 'ready' ? s : 'error'));
    }
  }, []);

  React.useEffect(() => {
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
  return (
    <View style={{ gap: 10, padding: 10 }}>
      {tilesError ? (
        <Text style={{ color: theme.warning, fontSize: 12.5 }}>Не удаётся загрузить подложку карты (OpenStreetMap). Точки ниже доступны списком.</Text>
      ) : null}
      <GeoMap nodes={nodes} focusId={focusId} onSelect={setSelected} onTilesError={() => setTilesError(true)} />
      {!sharing ? (
        <Text style={muted}>Геопозиция не разрешена (или участие выключено): ваши измерения на сервер не отправляются, карта показывается по данным других участников.</Text>
      ) : null}
      {nodes.length === 0 ? (
        <Text style={muted}>Пока нет оценённых положений: они появятся, когда участники пройдут рядом со стационарными узлами.</Text>
      ) : null}
      {sel ? (
        <View style={{ gap: 3, padding: 10, borderRadius: 12, borderWidth: 1, borderColor: theme.line }}>
          <Text style={{ color: theme.textPrimary, fontWeight: '800', fontSize: 14 }}>{sel.name || `Узел ${sel.nodeId.toString(16)}`} · {sel.type}</Text>
          {sel.official ? (
            <Text style={{ color: theme.accent, fontSize: 12.5, fontWeight: '700' }}>Это штатный узел покрытия Kinto и принадлежит команде разработчиков.</Text>
          ) : null}
          <Text style={muted}>ID {sel.nodeId.toString(16)} · heartbeat: {ago(sel.lastHeartbeatAt)}</Text>
          <Text style={muted}>
            Заряд: {sel.externalPower ? 'внешнее питание' : sel.battery != null ? `${sel.battery}%` : 'нет данных'} · радио: {[sel.hasEspnow ? 'ESP-NOW' : null, sel.hasLora ? 'LoRa' : null].filter(Boolean).join(' + ') || 'нет данных'}
          </Text>
          <Text style={muted}>Измерений: {sel.measurements} (независимых измерителей {sel.observers}) · последнее {new Date(sel.lastMeasuredAt).toLocaleString('ru-RU')}</Text>
          <Text style={muted}>Погрешность положения ±{sel.accuracyM} м · уверенность {Math.round(sel.confidence * 100)}%</Text>
          <Btn title="Показать на карте" size="s" variant="ghost" onPress={() => setFocusId(sel.nodeId)} />
        </View>
      ) : (
        <Text style={muted}>Нажмите на точку, чтобы увидеть сведения об узле. Границы зон — приближённая оценка, а не гарантия покрытия.</Text>
      )}
    </View>
  );
}
