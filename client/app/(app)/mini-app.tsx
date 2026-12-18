import React from 'react';
import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { activateMiniApp, deactivateMiniApp } from '../../src/components/mini/MiniAppHost';
import { useTheme } from '../../src/theme/useTheme';

/**
 * Маршрут мини-приложения — только точка навигации: сам кадр (iframe/WebView),
 * согласие, splash и ошибки живут в пуле MiniAppHost (корневой _layout), поэтому
 * уход с этого экрана (router.back) кадр не уничтожает, а прячет в пул (keep-alive).
 * Параметры name/iconUrl (если передал магазин) нужны для splash до ответа Hub.
 */
export default function MiniAppScreen() {
  const params = useLocalSearchParams<{ id: string; name?: string; iconUrl?: string; startParam?: string }>();
  const theme = useTheme();
  const id = String(params.id ?? '');
  const name = params.name;
  const iconUrl = params.iconUrl;
  const startParam = typeof params.startParam === 'string' && params.startParam ? params.startParam : undefined;

  React.useEffect(() => {
    if (!id) return undefined;
    activateMiniApp({ id, ...(name ? { name } : {}), ...(iconUrl ? { iconUrl } : {}), startParam });
    return () => deactivateMiniApp(id);
  }, [id, name, iconUrl, startParam]);

  // Web: экран идёт прозрачной модалкой (см. miniAppOptions в _layout) — непрозрачный
  // фон обязателен, иначе в safe-area полосах вокруг кадра просвечивает чат под ним.
  return <View style={{ flex: 1, backgroundColor: theme.background }} />;
}
