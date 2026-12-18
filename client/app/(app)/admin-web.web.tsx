/**
 * «Админка» на web: WebView в браузере нет, поэтому встраиваем тот же
 * /admin в iframe (nginx для /admin разрешает frame-ancestors 'self').
 * Сессия общая с веб-клиентом (cookie/localStorage), токен в URL не нужен.
 */
import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useTheme } from '../../src/theme/useTheme';
import { adminWebUrl } from '../../src/data/api';

export default function AdminWebScreen() {
  const theme = useTheme();
  return (
    <View style={[styles.fill, { backgroundColor: theme.background }]}>
      {React.createElement('iframe', {
        src: adminWebUrl(),
        title: 'Админка',
        style: { border: 0, width: '100%', height: '100%' },
      })}
    </View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
