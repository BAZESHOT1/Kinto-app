import React, { useEffect, useLayoutEffect } from 'react';
import { Platform } from 'react-native';
import { useTheme } from '../theme/useTheme';

/* Layout-эффект на клиенте: фон body/#root и theme-color выставляются ДО
 * первой отрисовки React-кадра, а не в эффекте после неё — иначе при
 * гидратации/смене темы кадр успевал показаться со старым фоном body
 * (CSS-дефолт #000000 из +html или inline-стиль предыдущей темы).
 * На сервере (SSR) остаётся обычный эффект — без предупреждений React. */
const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

/** Синхронизирует фон <body> с темой (иначе под обводкой всех компонентов виден белый). */
export function useBodyBackground(): void {
  const theme = useTheme();
  useIsoLayoutEffect(() => {
    if (Platform.OS !== 'web') return;
    const b = document.body;
    const h = document.documentElement;
    b.style.backgroundColor = theme.background;
    h.style.backgroundColor = theme.background;
    // #root красится напрямую (не через CSS inherit): корень приложения не
    // должен зависеть от цепочки html→body→#root в первом кадре/hydration.
    const root = document.getElementById('root');
    if (root) root.style.backgroundColor = theme.background;
    b.style.color = theme.textPrimary;
    // Safari/Chrome красят системные панели (адресная строка, нижний тулбар) по theme-color и color-scheme.
    h.style.colorScheme = theme.dark ? 'dark' : 'light';
    let meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) {
      meta = document.createElement('meta');
      meta.setAttribute('name', 'theme-color');
      document.head.appendChild(meta);
    }
    meta.setAttribute('content', theme.background);
  }, [theme.background, theme.textPrimary, theme.dark]);
}
