/** Географическая карта модулей (web/PWA): iframe с /geomap.html (MapLibre + OpenFreeMap), данные — postMessage. */
import React from 'react';
import type { GeoNode } from '../../data/api';

export type GeoMapProps = {
  nodes: GeoNode[];
  me?: { lat: number; lon: number } | null;
  focusId?: number | null;
  onSelect: (nodeId: number) => void;
  onTilesError?: () => void;
  height?: number | string;
};

export function GeoMap({ nodes, me, focusId, onSelect, onTilesError, height = '100%' }: GeoMapProps) {
  const ref = React.useRef<HTMLIFrameElement | null>(null);
  const [ready, setReady] = React.useState(false);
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
  React.useEffect(() => { if (ready) send({ type: 'nodes', nodes }); }, [ready, nodes, send]);
  React.useEffect(() => { if (ready && me) send({ type: 'me', lat: me.lat, lon: me.lon }); }, [ready, me, send]);
  React.useEffect(() => { if (ready && focusId) send({ type: 'focus', nodeId: focusId }); }, [ready, focusId, send]);
  return React.createElement('iframe', {
    ref,
    src: '/geomap.html',
    title: 'Карта модулей',
    style: { width: '100%', height, border: 0, background: '#0f1115', display: 'block' },
  });
}
