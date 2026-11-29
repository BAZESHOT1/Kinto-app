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
import { isGeoEnabled, setGeoEnabled } from '../../geo/geoCollector';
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
  const [state, setState] = React.useState<'loading' | 'off' | 'ready' | 'error'>('loading');
  const [nodes, setNodes] = React.useState<GeoNode[]>([]);
  const [selected, setSelected] = React.useState<number | null>(null);
  const [focusId, setFocusId] = React.useState<number | null>(null);
  const [tilesError, setTilesError] = React.useState(false);
  const [note, setNote] = React.useState('');
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(async () => {
    try {
      const enabled = await isGeoEnabled();
      const res = await api.api.geoMap();
      if (!enabled || !res.consent) { setState('off'); return; }
      setNodes(res.nodes);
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

  const enable = async () => {
    setBusy(true);
    setNote('');
    const res = await setGeoEnabled(true);
    if (!res.ok) setNote(res.reason ?? 'Не удалось включить');
    await load();
    setBusy(false);
  };

  const sel = nodes.find((n) => n.nodeId === selected) ?? null;
  const muted = { color: theme.textSecondary, fontSize: 12.5, lineHeight: 18 } as const;

  if (state === 'loading') {
    return <View style={{ padding: 24, alignItems: 'center' }}><ActivityIndicator color={theme.accent} /></View>;
  }
  if (state === 'off') {
    return (
      <View style={{ padding: 18, gap: 10, alignItems: 'center' }}>
        <Ionicons name="map-outline" size={28} color={theme.textDisabled} />
        <Text style={{ color: theme.textPrimary, fontWeight: '700', fontSize: 14 }}>Коллективная карта модулей</Text>
        <Text style={[muted, { textAlign: 'center' }]}>
          Карта строится по добровольным измерениям участников: примерная геопозиция телефона (только пока приложение открыто)
          сопоставляется с уровнем сигнала услышанных модулей. Измерения хранятся до 14 дней; положение носимых модулей другим
          пользователям не показывается. Включить или отключить участие можно в «Настройки → Приватность».
        </Text>
        {note ? <Text style={{ color: theme.danger, fontSize: 12.5 }}>{note}</Text> : null}
        <Btn title="Участвовать в карте" loading={busy} onPress={() => void enable()} />
      </View>
    );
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
      {nodes.length === 0 ? (
        <Text style={muted}>Пока нет оценённых положений: они появятся, когда участники пройдут рядом со стационарными узлами.</Text>
      ) : null}
      {sel ? (
        <View style={{ gap: 3, padding: 10, borderRadius: 12, borderWidth: 1, borderColor: theme.line }}>
          <Text style={{ color: theme.textPrimary, fontWeight: '800', fontSize: 14 }}>{sel.name || `Узел ${sel.nodeId.toString(16)}`} · {sel.type}</Text>
          <Text style={muted}>ID {sel.nodeId.toString(16)} · последний сигнал узла {ago(sel.lastHeartbeatAt)}</Text>
          <Text style={muted}>Последнее измерение {ago(sel.lastMeasuredAt)} · {sel.source}</Text>
          <Text style={muted}>
            Положение приблизительное: ±{sel.accuracyM} м · уверенность {Math.round(sel.confidence * 100)}% · измерений {sel.measurements}, независимых измерителей {sel.observers}
          </Text>
          <Text style={muted}>
            {sel.coverage.espnow ? `ESP-NOW: слышимость по ${sel.coverage.espnow.samples} замерам. ` : ''}
            {sel.coverage.lora ? `LoRa: слышимость по ${sel.coverage.lora.samples} замерам.` : ''}
          </Text>
          <Btn title="Показать на карте" size="s" variant="ghost" onPress={() => setFocusId(sel.nodeId)} />
        </View>
      ) : (
        <Text style={muted}>Нажмите на точку, чтобы увидеть сведения об узле. Границы зон — приближённая оценка, а не гарантия покрытия.</Text>
      )}
    </View>
  );
}
