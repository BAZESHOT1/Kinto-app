import { playExit } from '../components/transitions/transitionState';
/**
 * «Назад» с запасным маршрутом: после обновления страницы (web) или открытия по прямой ссылке
 * в истории навигации нет предыдущего экрана, и router.back() молча ничего не делает.
 */
import type { Router } from 'expo-router';

export function safeBack(router: Router, fallback: string = '/chats'): void {
  // Сначала проигрываем анимацию выхода экрана (если она есть), затем уходим назад.
  if (playExit(() => goBack(router, fallback))) return;
  goBack(router, fallback);
}

function goBack(router: Router, fallback: string): void {
  try {
    if (router.canGoBack()) {
      router.back();
      return;
    }
  } catch {
    /* падаем на запасной маршрут */
  }
  router.replace(fallback as never);
}
