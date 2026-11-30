/** Географическая карта модулей (iOS/Android): WebView с той же страницей /geomap.html (MapLibre + OpenFreeMap). */
import React from 'react';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { View } from 'react-native';
import type { GeoNode } from '../../data/api';
import { useStore } from '../../state/useStore';

export type GeoMapProps = {
  nodes: GeoNode[];
  me?: { lat: number; lon: number } | null;
  focusId?: number | null;
  onSelect: (nodeId: number) => void;
  onTilesError?: () => void;
  height?: number | string;
};

const MAP_URL = 'https://kintoapp.xyz/geomap.html?native=1';

export function GeoMap({ nodes, me, focusId, onSelect, onTilesError, height = '100%' }: GeoMapProps) {
  const ref = React.useRef<WebView | null>(null);
  const [ready, setReady] = React.useState(false);
  const online = useStore((s) => s.transportOnline);
  const send = React.useCallback((msg: unknown) => {
    ref.current?.injectJavaScript(`window.postMessage(${JSON.stringify(JSON.stringify(msg))}, '*'); true;`);
  }, []);
  React.useEffect(() => { if (ready) send({ type: 'nodes', nodes }); }, [ready, nodes, send]);
  React.useEffect(() => { if (ready && me) send({ type: 'me', lat: me.lat, lon: me.lon }); }, [ready, me, send]);
  React.useEffect(() => { if (ready && focusId) send({ type: 'focus', nodeId: focusId }); }, [ready, focusId, send]);
  const onMessage = (e: WebViewMessageEvent) => {
    try {
      const m = JSON.parse(e.nativeEvent.data) as { type?: string; nodeId?: number };
      if (m.type === 'ready') setReady(true);
      else if (m.type === 'select' && typeof m.nodeId === 'number') onSelect(m.nodeId);
      else if (m.type === 'tiles-error') onTilesError?.();
    } catch { /* игнор */ }
  };
  return (
    <View style={{ height: height as never, width: '100%', overflow: 'hidden', backgroundColor: '#0f1115' }}>
      <WebView ref={ref} source={{ uri: MAP_URL }} onMessage={onMessage} originWhitelist={['https://*']} javaScriptEnabled domStorageEnabled
        // без интернета страница карты и библиотека берутся из кэша WebView, тайлы — из кэша самой страницы
        cacheEnabled cacheMode={online ? 'LOAD_DEFAULT' : 'LOAD_CACHE_ELSE_NETWORK'}
        setSupportMultipleWindows={false} style={{ backgroundColor: '#0f1115' }} />
    </View>
  );
}
