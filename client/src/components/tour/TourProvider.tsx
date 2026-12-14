/**
 * Провайдер тура (монтируется один раз в AppShell).
 *
 * Триггер автозапуска: AppShell существует только внутри авторизованной
 * (app)-группы (см. app/(app)/_layout.tsx: без сессии — пустой экран),
 * поэтому здесь дополнительно проверяем сессию в store, маршрут списка
 * чатов (`/chats`, на ПК ≥900px — также `/chat/*`, где список живёт левой
 * панелью), загруженность запроса чатов и наличие замеренного якоря
 * поиска. Когда всё сошлось — ждём 800 мс и стартуем, если флаг
 * `sg:tour-seen-v1` ещё не выставлен.
 *
 * Повтор из настроек: replayTour() выставляет pendingReplay; провайдер
 * уводит на /chats (если якоря ещё не смонтированы) и стартует тур там.
 */
import React from 'react';
import { router, usePathname } from 'expo-router';
import { useChats } from '../../data/queries';
import { useStore } from '../../state/useStore';
import { useIsWide } from '../../theme/useIsWide';
import { hasSeenTour, useTourStore } from './tourStore';
import { TourOverlay } from './TourOverlay';

/** Пауза после готовности списка чатов перед первым показом. */
const AUTO_START_DELAY_MS = 800;

export function TourProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? '';
  const wide = useIsWide();
  const session = useStore((s) => s.session);
  const chatsQuery = useChats();

  const active = useTourStore((s) => s.active);
  const pendingReplay = useTourStore((s) => s.pendingReplay);
  const replayNonce = useTourStore((s) => s.replayNonce);
  const searchPresent = useTourStore((s) => Boolean(s.rects.search));

  // Список чатов живёт на /chats; на широком экране он же — левая панель
  // открытого диалога, поэтому там маршрут может быть /chat/<id>.
  const onChatsRoute = pathname === '/chats' || (wide && pathname.startsWith('/chat/'));
  // data может прийти из кэша (initialData) раньше сети — это и есть «загружен».
  // Ошибку запроса готовой загрузкой не считаем: тур подождёт следующих данных.
  const chatsReady = chatsQuery.data !== undefined;

  /* Автозапуск один раз: после авторизации, на списке чатов, с задержкой. */
  React.useEffect(() => {
    if (active || pendingReplay) return undefined;
    if (!session || !onChatsRoute || !chatsReady || !searchPresent) return undefined;
    if (hasSeenTour()) return undefined;
    const timer = setTimeout(() => {
      const state = useTourStore.getState();
      if (!state.active && !state.pendingReplay && !hasSeenTour()) state.startTour();
    }, AUTO_START_DELAY_MS);
    return () => clearTimeout(timer);
  }, [active, pendingReplay, session, onChatsRoute, chatsReady, searchPresent]);

  /* Повтор из настроек: ведём на /chats и стартуем, когда якоря готовы. */
  const navigatedForNonce = React.useRef(0);
  React.useEffect(() => {
    if (!pendingReplay || active || !session) return;
    if (!onChatsRoute) {
      if (navigatedForNonce.current !== replayNonce) {
        navigatedForNonce.current = replayNonce;
        try {
          router.navigate('/chats' as never);
        } catch {
          /* навигация повторится при следующем изменении маршрута */
        }
      }
      return;
    }
    if (chatsReady && searchPresent) {
      useTourStore.getState().startTour();
    }
    // Иначе ждём загрузки чатов/замера якоря поиска — эффект перезапустится.
  }, [pendingReplay, active, session, onChatsRoute, chatsReady, searchPresent, replayNonce]);

  return (
    <>
      {children}
      <TourOverlay />
    </>
  );
}
