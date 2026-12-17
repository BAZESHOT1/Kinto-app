/** Географическая карта модулей (web/PWA): iframe с /geomap.html (MapLibre + OpenFreeMap), данные — postMessage. */
import React from 'react';
import { useTheme } from '../../theme/useTheme';
import type { GeoNode } from '../../data/api';
import type { MapPathSegment } from './moduleUi';

export type GeoMapProps = {
  nodes: GeoNode[];
  radio?: 'all' | 'espnow' | 'lora';
  selectedId?: number | null;
  me?: { lat: number; lon: number } | null;
  /** Маршрут до шлюза: участки в [lon, lat], тип радио у каждого. */
  path?: MapPathSegment[];
  /** 0 — выбор снят. */
  onSelect: (nodeId: number) => void;
  onTilesError?: () => void;
  height?: number | string;
};

export function GeoMap({ nodes, radio = 'all', selectedId, me, path, onSelect, onTilesError, height = '100%' }: GeoMapProps) {
  const theme = useTheme();
  const ref = React.useRef<HTMLIFrameElement | null>(null);
  const [ready, setReady] = React.useState(false);
  const src = `/geomap.html?theme=${theme.dark ? 'dark' : 'light'}&accent=${theme.accent.replace('#', '').slice(0, 6)}`;
  React.useEffect(() => setReady(false), [src]);
  React.useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.source !== ref.current?.contentWindow || typeof e.data !== 'string') return;
      try {
        const m = JSON.parse(e.data) as { type?: string; nodeId?: number };
        if (m.type === 'ready') setReady(true);
        else if (m.type === 'select' && typeof m.nodeId === 'number') onSelect(m.nodeId);
        else if (m.type === 'tiles-error') onTilesError?.();
      } catch { /* чужое сообщение */ }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [onSelect, onTilesError]);
  const send = React.useCallback((msg: unknown) => ref.current?.contentWindow?.postMessage(JSON.stringify(msg), '*'), []);
  React.useEffect(() => { if (ready) send({ type: 'radio', radio }); }, [ready, radio, send]);
  React.useEffect(() => { if (ready) send({ type: 'select', nodeId: selectedId ?? 0 }); }, [ready, selectedId, send]);
  React.useEffect(() => { if (ready) send({ type: 'nodes', nodes }); }, [ready, nodes, send]);
  React.useEffect(() => { if (ready) send({ type: 'path', segments: path ?? [] }); }, [ready, path, send]);
  React.useEffect(() => { if (ready && me) send({ type: 'me', lat: me.lat, lon: me.lon }); }, [ready, me, send]);
  return React.createElement('iframe', {
    ref,
    key: src,
    src,
    title: 'Карта покрытия kMesh',
    style: { width: '100%', height, border: 0, background: theme.dark ? '#0f1115' : '#e8eaed', display: 'block' },
  });
}
