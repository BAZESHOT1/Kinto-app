/** Географическая карта модулей (iOS/Android): WebView с той же страницей /geomap.html (MapLibre + OpenFreeMap). */
import React from 'react';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { View } from 'react-native';
import { useTheme } from '../../theme/useTheme';
import type { GeoNode } from '../../data/api';
import type { MapPathSegment } from './moduleUi';
// HTML карты (~878 КБ строки) грузим лениво при первом монтировании карты:
// жадный импорт держал его в памяти с первого кадра приложения, даже если
// карту никто не откроет.
let geomapHtmlCache: string | null = null;
function geomapHtml(): string {
  if (geomapHtmlCache === null) {
    geomapHtmlCache = (require('./geomapNativeHtml') as { GEOMAP_HTML: string }).GEOMAP_HTML;
  }
  return geomapHtmlCache;
}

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

const MAP_URL = 'https://kintoapp.xyz/geomap.html?native=1';

export function GeoMap({ nodes, radio = 'all', selectedId, me, path, onSelect, onTilesError, height = '100%' }: GeoMapProps) {
  const theme = useTheme();
  const ref = React.useRef<WebView | null>(null);
  const [ready, setReady] = React.useState(false);
  const url = `${MAP_URL}&theme=${theme.dark ? 'dark' : 'light'}&accent=${theme.accent.replace('#', '').slice(0, 6)}`;
  React.useEffect(() => setReady(false), [url]);
  const send = React.useCallback((msg: unknown) => {
    ref.current?.injectJavaScript(`window.postMessage(${JSON.stringify(JSON.stringify(msg))}, '*'); true;`);
  }, []);
  React.useEffect(() => { if (ready) send({ type: 'radio', radio }); }, [ready, radio, send]);
  React.useEffect(() => { if (ready) send({ type: 'select', nodeId: selectedId ?? 0 }); }, [ready, selectedId, send]);
  React.useEffect(() => { if (ready) send({ type: 'nodes', nodes }); }, [ready, nodes, send]);
  React.useEffect(() => { if (ready) send({ type: 'path', segments: path ?? [] }); }, [ready, path, send]);
  React.useEffect(() => { if (ready && me) send({ type: 'me', lat: me.lat, lon: me.lon }); }, [ready, me, send]);
  const onMessage = (e: WebViewMessageEvent) => {
    try {
      const m = JSON.parse(e.nativeEvent.data) as { type?: string; nodeId?: number };
      if (m.type === 'ready') setReady(true);
      else if (m.type === 'select' && typeof m.nodeId === 'number') onSelect(m.nodeId);
      else if (m.type === 'tiles-error') onTilesError?.();
    } catch { /* игнор */ }
  };
  return (
    <View style={{ height: height as never, width: '100%', overflow: 'hidden', backgroundColor: theme.dark ? '#0f1115' : '#e8eaed' }}>
      <WebView key={url} ref={ref} source={{ html: geomapHtml(), baseUrl: url }} onMessage={onMessage} originWhitelist={['https://*']} javaScriptEnabled domStorageEnabled
        // страница и библиотека встроены в приложение (работают без интернета); тайлы — из кэша самой страницы
        cacheEnabled
        setSupportMultipleWindows={false} style={{ backgroundColor: 'transparent' }} />
    </View>
  );
}
