/**
 * Платформенная заглушка фонового режима модулей.
 *
 * Web-сборка никогда не запускает Android foreground service и не тянет
 * notifee: Metro подставляет background.native.ts на iOS/Android.
 * Сигнатуры должны совпадать с нативной реализацией.
 */

export const MESH_CHANNEL_ID = 'klinto-mesh';

export interface MeshServiceInfo {
  publicId?: string;
  role?: string;
  searching?: boolean;
}

export async function startMeshForegroundService(_info?: MeshServiceInfo): Promise<void> {
  /* на web фонового BLE-сервиса нет */
}

export async function stopMeshForegroundService(): Promise<void> {
  /* на web фонового BLE-сервиса нет */
}

export async function startCallForeground(_title: string): Promise<void> {
  /* на web не нужен */
}

export async function stopCallForeground(): Promise<void> {
  /* на web не нужен */
}

export default { startMeshForegroundService, stopMeshForegroundService };
