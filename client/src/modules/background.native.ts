/**
 * Фоновое сопровождение BLE-модуля (iOS/Android).
 *
 * Android: пока модуль подключён, держим foreground service через notifee
 * (`asForegroundService`). Это не отдельный native-модуль — используется уже
 * установленный @notifee/react-native, поэтому новых зависимостей и нативного
 * кода не требуется. Канал `klinto-mesh` намеренно LOW importance: постоянное
 * уведомление не должно звучать и висеть поверх чата.
 *
 * iOS: полноценный background BLE даёт UIBackgroundModes: bluetooth-central
 * (см. app.json) + restoreStateIdentifier в ble.native.ts. Сервисное
 * уведомление здесь не показываем — iOS не требует foreground service.
 *
 * TODO(Live Activity / Dynamic Island): статус mesh в Live Activity требует
 * отдельного ActivityKit-расширения (Widget Extension) и native-модуля.
 * Без расширения мы НЕ имитируем Dynamic Island: максимум, что доступно
 * сейчас, — фоновый BLE, локальные уведомления и background fetch. Когда
 * появится extension, здесь нужно будет стартовать/обновлять Activity с
 * состоянием подключённого модуля (queue/neighbors/battery).
 */
import notifee, {
  AndroidForegroundServiceType,
  AndroidImportance,
} from '@notifee/react-native';
import { Platform } from 'react-native';

export const MESH_CHANNEL_ID = 'klinto-mesh';
const SERVICE_NOTIFICATION_ID = 'klinto-mesh-service';

export interface MeshServiceInfo {
  publicId?: string;
  role?: string;
  /** Модуль потерян, идёт поиск: служба остаётся, чтобы подключиться в фоне. */
  searching?: boolean;
}

const CALL_CHANNEL_ID = 'klinto-call';

/*
 * Служба переднего плана и её уведомление в приложении одни — для модуля kMesh и для звонка. Второе уведомление
 * службы или остановка и тут же новый запуск роняли приложение в начале звонка («startForegroundService() did not
 * then call startForeground()»), поэтому здесь только меняется содержимое одного уведомления.
 */
let meshInfo: MeshServiceInfo | null = null;
let callTitle: string | null = null;
let shown = '';
let shownAt = 0;
let queue: Promise<void> = Promise.resolve();

let channelPromise: Promise<void> | null = null;
let serviceRegistered = false;

function warn(message: string, error?: unknown): void {
  if (error === undefined) console.warn(`[mesh-background] ${message}`);
  else console.warn(`[mesh-background] ${message}`, error);
}

/** Канал LOW importance: без звука, вибрации и heads-up. */
async function ensureMeshChannel(): Promise<void> {
  if (Platform.OS !== 'android') return;
  if (!channelPromise) {
    channelPromise = notifee
      .createChannel({
        id: MESH_CHANNEL_ID,
        name: 'Mesh-соединение',
        description: 'Постоянное уведомление, пока модуль подключён',
        importance: AndroidImportance.LOW,
        vibration: false,
        sound: undefined,
        badge: false,
      })
      .then(() => undefined)
      .catch((error) => {
        channelPromise = null;
        warn('Не удалось создать канал klinto-mesh', error);
      });
  }
  return channelPromise;
}

/**
 * Notifee требует ровно один зарегистрированный обработчик foreground service.
 * Промис не резолвим: сервис живёт, пока висит уведомление / приложение.
 */
function ensureServiceHandler(): void {
  if (serviceRegistered) return;
  try {
    notifee.registerForegroundService(
      () =>
        new Promise<void>(() => {
          /* сервис живёт до stopMeshForegroundService() */
        }),
    );
    serviceRegistered = true;
  } catch (error) {
    warn('Не удалось зарегистрировать foreground service', error);
  }
}

async function show(): Promise<void> {
  if (callTitle === null && !meshInfo) {
    if (!shown) return;
    // Службе нужно успеть выйти на передний план: остановка сразу после запуска роняет приложение.
    const early = 3000 - (Date.now() - shownAt);
    if (early > 0) await new Promise((resolve) => setTimeout(resolve, early));
    if (callTitle !== null || meshInfo) return;
    shown = '';
    try {
      await notifee.stopForegroundService();
    } catch (error) {
      warn('Не удалось остановить foreground service', error);
    }
    try {
      await notifee.cancelNotification(SERVICE_NOTIFICATION_ID);
    } catch {
      /* уведомления могло уже не быть */
    }
    return;
  }
  const call = callTitle !== null;
  const suffix = meshInfo?.publicId ? ` · ${meshInfo.publicId}` : meshInfo?.role ? ` · ${meshInfo.role}` : '';
  const title = call ? 'Идёт звонок' : 'Kinto';
  const body = call ? callTitle || 'Kinto' : meshInfo?.searching ? 'Ищу модуль kMesh…' : `Mesh-соединение активно${suffix}`;
  const key = `${title}|${body}`;
  if (shown === key) return;
  try {
    await ensureMeshChannel();
    if (call) await notifee.createChannel({ id: CALL_CHANNEL_ID, name: 'Звонок', importance: AndroidImportance.LOW, vibration: false });
    ensureServiceHandler();
    await notifee.displayNotification({
      id: SERVICE_NOTIFICATION_ID,
      title,
      body,
      android: {
        channelId: call ? CALL_CHANNEL_ID : MESH_CHANNEL_ID,
        asForegroundService: true,
        foregroundServiceTypes: call
          ? [
              AndroidForegroundServiceType.FOREGROUND_SERVICE_TYPE_MICROPHONE,
              AndroidForegroundServiceType.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE,
            ]
          : [
              AndroidForegroundServiceType.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE,
              AndroidForegroundServiceType.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
            ],
        ongoing: true,
        onlyAlertOnce: true,
        importance: AndroidImportance.LOW,
        smallIcon: 'ic_launcher',
        pressAction: { id: 'default', launchActivity: 'default' },
      },
    });
    shown = key;
    shownAt = Date.now();
  } catch (error) {
    warn('Не удалось запустить foreground service', error);
  }
}

/** Изменения применяются строго по очереди. Ошибки не пробрасываются: приложение работает и без службы. */
function apply(): Promise<void> {
  if (Platform.OS !== 'android') return Promise.resolve();
  queue = queue.then(show).catch(() => undefined);
  return queue;
}

/** Запускает (или обновляет) службу модуля. Вызывается при успешном подключении модуля. */
export function startMeshForegroundService(info?: MeshServiceInfo): Promise<void> {
  meshInfo = info ?? {};
  return apply();
}

/** Модуль отключён: служба останавливается, если не идёт звонок. */
export function stopMeshForegroundService(): Promise<void> {
  meshInfo = null;
  return apply();
}

/** Звонок: та же служба с типом «микрофон». */
export function startCallForeground(title: string): Promise<void> {
  callTitle = title;
  return apply();
}

export function stopCallForeground(): Promise<void> {
  callTitle = null;
  return apply();
}
