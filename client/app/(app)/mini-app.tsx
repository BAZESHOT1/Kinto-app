import React from 'react';
import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useTheme } from '../../src/theme/useTheme';
import { activateMiniApp, deactivateMiniApp } from '../../src/components/mini/MiniAppHost';

/**
 * Маршрут мини-приложения — только точка навигации: сам кадр (iframe/WebView),
 * согласие, splash и ошибки живут в пуле MiniAppHost (корневой _layout), поэтому
 * уход с этого экрана (router.back) кадр не уничтожает, а прячет в пул (keep-alive).
 * Параметры name/iconUrl (если передал магазин) нужны для splash до ответа Hub.
 */
export default function MiniAppScreen() {
  const theme = useTheme();
  const params = useLocalSearchParams<{ id: string; name?: string; iconUrl?: string; startParam?: string }>();
  const id = String(params.id ?? '');
  const name = params.name;
  const iconUrl = params.iconUrl;
  const startParam = typeof params.startParam === 'string' && params.startParam ? params.startParam : undefined;

  React.useEffect(() => {
    if (!id) return undefined;
    activateMiniApp({ id, ...(name ? { name } : {}), ...(iconUrl ? { iconUrl } : {}), startParam });
    return () => deactivateMiniApp(id);
  }, [id, name, iconUrl, startParam]);

  return <View style={{ flex: 1, backgroundColor: theme.background }} />;
}
