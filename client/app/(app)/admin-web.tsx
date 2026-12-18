/**
 * «Админка» в нативном клиенте: отдельный админ-SPA (admin/) открывается в
 * WebView. Access-token передаётся заголовком Authorization на запрос документа
 * (Hub отдаёт HTML только админу, остальным 404) и во фрагменте URL для самого
 * SPA: фрагмент не уходит на сервер и не попадает в логи. Токен живёт в памяти
 * админки, сессию основного приложения WebView не трогает.
 */
import React from 'react';
import { StyleSheet, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { useTheme } from '../../src/theme/useTheme';
import { useStore } from '../../src/state/useStore';
import { adminWebUrl, ensureAccessToken } from '../../src/data/api';

export default function AdminWebScreen() {
  const theme = useTheme();
  const [token, setToken] = React.useState(() => useStore.getState().session?.accessToken ?? '');

  // Токен мог истечь, пока приложение висело в фоне: HTML админки отдаётся
  // только по валидному токену (иначе 404). ensureAccessToken() обновит его
  // через refresh-сессию основного приложения, если это нужно.
  React.useEffect(() => {
    let alive = true;
    void ensureAccessToken().then((fresh) => {
      if (alive && fresh) setToken(fresh);
    });
    return () => {
      alive = false;
    };
  }, []);

  const url = token ? `${adminWebUrl()}#access_token=${encodeURIComponent(token)}` : adminWebUrl();

  return (
    <View style={[styles.fill, { backgroundColor: theme.background }]}>
      <WebView
        source={{ uri: url, ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}) }}
        originWhitelist={['https://*', 'http://*']}
        javaScriptEnabled
        domStorageEnabled
        sharedCookiesEnabled
        style={styles.fill}
      />
    </View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
