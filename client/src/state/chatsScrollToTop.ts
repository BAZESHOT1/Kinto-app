/**
 * «Прокрутить список чатов наверх»: повторный тап по активной вкладке «Чаты»
 * в навбаре (Telegram-поведение). Навбар и экран чатов не связаны пропами
 * (док живёт в layout), поэтому сигнал идёт через этот маленький шину-модуль:
 * подписчик один — ChatsList, который держит ref на FlashList.
 */
const listeners = new Set<() => void>();

/** Подписка на ре-тап вкладки. Возвращает функцию отписки. */
export function onChatsScrollToTop(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Ре-тап по вкладке «Чаты»: просим список прокрутиться к началу. */
export function requestChatsScrollToTop(): void {
  for (const fn of Array.from(listeners)) {
    try {
      fn();
    } catch {
      /* один подписчик не должен ломать остальные */
    }
  }
}
