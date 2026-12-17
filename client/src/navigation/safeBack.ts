import { playExit } from '../components/transitions/transitionState';
/**
 * «Назад» с запасным маршрутом: после обновления страницы (web) или открытия по прямой ссылке
 * в истории навигации нет предыдущего экрана, и router.back() молча ничего не делает.
 */
import type { Router } from 'expo-router';

/**
 * Окно, в котором повторный back игнорируется. Двойной тап по кнопке «назад»
 * (или тап во время анимации выхода) вызывал goBack дважды и снимал два экрана
 * подряд — это выглядело как рывок через страницу. 300 мс покрывает и
 * 180 мс выхода ScreenTransition, и нативный pop.
 */
const BACK_DEBOUNCE_MS = 300;
let lastBackAt = 0;

export function safeBack(router: Router, fallback: string = '/chats'): void {
  const now = Date.now();
  if (now - lastBackAt < BACK_DEBOUNCE_MS) return;
  lastBackAt = now;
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
