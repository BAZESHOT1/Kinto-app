/**
 * Уведомления о связи с модулями kMesh: только когда появился первый модуль или пропал последний.
 * Подключение и потеря запасных, замена рабочего модуля запасным пользователя не беспокоят.
 */
import { Platform } from 'react-native';
import { showMeshLocalNotification } from '../push/local';
import { useStore } from '../state/useStore';
import { getPool, subscribePool } from './meshPool';

/** Замена модуля занимает несколько секунд: объявляем только устоявшееся состояние. */
const SETTLE_MS = 8000;

export function watchModuleLinks(): () => void {
  if (Platform.OS === 'web') return () => undefined;
  const connected = () => Boolean(useStore.getState().transportModule) || getPool().links.length > 0;
  let announced = connected();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const check = () => {
    if (connected() === announced) {
      if (timer) clearTimeout(timer);
      timer = null;
      return;
    }
    timer ??= setTimeout(() => {
      timer = null;
      const now = connected();
      if (now === announced) return;
      announced = now;
      if (!useStore.getState().session || useStore.getState().moduleNotify !== 'all') return;
      void showMeshLocalNotification({
        chatId: '',
        kind: 'module',
        messageId: 'module-link',
        title: now ? 'Модуль kMesh подключён' : 'Модуль kMesh отключён',
        body: now ? 'Связь через kMesh доступна.' : 'Подключённых модулей не осталось. Ищу замену.',
      }).catch(() => undefined);
    }, SETTLE_MS);
  };
  const offStore = useStore.subscribe(check);
  const offPool = subscribePool(check);
  return () => {
    if (timer) clearTimeout(timer);
    offStore();
    offPool();
  };
}
