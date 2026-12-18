/**
 * Контекст «статичного кадра» для уходящего слоя AuthStepContainer.
 *
 * Когда шаг меняется, старый контент ещё ~150 мс растворяется поверх нового.
 * Если отрисовать его обычным деревом, дочерние AuthReveal/AuthNote заново
 * проиграют анимацию появления из прозрачности — и вместо кроссфейда получится
 * мигание. Поэтому уходящий слой рендерится под этим контекстом: все входные
 * анимации сразу ставятся в конечное состояние.
 */
import React from 'react';

export const AuthStaticContext = React.createContext(false);

export function useAuthStatic(): boolean {
  return React.useContext(AuthStaticContext);
}
