/**
 * Запасной жест «назад» для iOS: узкая полоса у левого края. Нативный жест экрана в диалогах не срабатывал
 * (тянущиеся слои чата перехватывали касание), поэтому свайп вправо от края вызывает router.back() сам.
 */
import React from 'react';
import { PanResponder, Platform, View } from 'react-native';
import { useRouter } from 'expo-router';

export function EdgeSwipeBack({ width = 22 }: { width?: number }) {
  const router = useRouter();
  const routerRef = React.useRef(router);
  routerRef.current = router;
  const responder = React.useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: (_e, g) => g.dx > 8 && Math.abs(g.dx) > Math.abs(g.dy) * 1.2,
        onPanResponderTerminationRequest: () => false,
        onPanResponderRelease: (_e, g) => {
          if ((g.dx > 56 || (g.dx > 28 && g.vx > 0.5)) && Math.abs(g.dy) < 90) {
            try {
              if (routerRef.current.canGoBack()) routerRef.current.back();
              else routerRef.current.replace('/chats' as never);
            } catch {
              /* навигация ещё не готова */
            }
          }
        },
      }),
    [],
  );
  if (Platform.OS !== 'ios') return null;
  return <View {...responder.panHandlers} style={{ position: 'absolute', left: 0, top: 80, bottom: 80, width, zIndex: 60 }} />;
}
