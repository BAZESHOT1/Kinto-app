/** ModuleInfo из KMesh_v1 INFO: общий разбор для телефона и браузера. */
import { meshLoads, setMeshLinkState } from '../call/meshLinkState';
import { normalizeInfo, type ModuleHw, type ModuleInfo } from './types';

/** nodeId/hardwareId выводятся из node_id; уровень доступа и список клиентов есть только в этом INFO. */
export function moduleInfoFromV1(payload: Uint8Array, previousBattery?: number): ModuleInfo | null {
  try {
    const raw = JSON.parse(new TextDecoder().decode(payload)) as Record<string, unknown>;
    const nodeId = Number(raw.nodeId ?? 0) >>> 0;
    if (!nodeId) return null;
    // Путь до шлюза для выбора канала звонка: приходит только в v1 INFO (каждые 15 с).
    if (raw.gi != null || Array.isArray(raw.ld)) {
      setMeshLinkState({
        gateway: raw.gateway === true,
        gwIface: Number.isFinite(Number(raw.gi)) ? Number(raw.gi) : 255,
        loraPath: Number(raw.lp) === 1,
        ...meshLoads(raw.ld, raw.kl),
      });
    }
    const roleNum = Number(raw.role ?? 0);
    const role = roleNum === 2 ? 'gateway' : roleNum === 1 ? 'repeater' : 'wearable';
    // Соседи из INFO: nb = [[id, rssi, flags, rssi LoRa, rssi ESP-NOW], ...]. Число хопов
    // прошивка в INFO не шлёт (только gi — первый хоп и lp — LoRa на пути), поэтому
    // hops сюда не подставляем: UI берёт их из presence Hub или честно пишет «Неизвестно».
    const nb = Array.isArray(raw.nb)
      ? (raw.nb as unknown[])
          .filter((entry): entry is unknown[] => Array.isArray(entry) && entry.length >= 2)
          .map((entry) => entry.map((value) => Number(value)))
          .filter((entry) => entry.every((value) => Number.isFinite(value)))
          .slice(0, 16)
      : undefined;
    const neighbors =
      raw.neighbors != null && Number.isFinite(Number(raw.neighbors))
        ? Math.max(0, Math.trunc(Number(raw.neighbors)))
        : nb?.length;
    const hardwareId =
      typeof raw.hardwareId === 'string' && raw.hardwareId
        ? raw.hardwareId
        : `esp32-${nodeId.toString(16).padStart(8, '0')}`;
    return normalizeInfo({
      hardwareId,
      publicId: /^\d{8}$/.test(String(raw.publicId ?? '')) ? String(raw.publicId) : undefined,
      nodeId,
      role,
      firmware: typeof raw.firmware === 'string' ? raw.firmware : '',
      battery: Number(raw.battery ?? previousBattery ?? 0),
      attached: true,
      gateway: raw.gateway === true,
      mobile: raw.mobile === true || Number(raw.mobile) === 1,
      beacons: Number(raw.bcn ?? 0),
      queue: Number(raw.queue ?? 0),
      ownerNetId: Number(raw.ownerNetId ?? 0) >>> 0,
      ownerPrefix: String(raw.ownerPrefix ?? '00000000').toLowerCase(),
      bleMod6: typeof raw.bleMod6 === 'string' ? raw.bleMod6.toLowerCase() : undefined,
      name: typeof raw.name === 'string' ? raw.name : undefined,
      // Канал соты = кластер, в котором сейчас модуль.
      cluster_id: raw.ch != null ? `ch${raw.ch}` : undefined,
      nb,
      neighbors,
      lora: Array.isArray(raw.lo) && raw.lo.length >= 1 ? [Number(raw.lo[0]), Number(raw.lo[1] ?? 0)] : undefined,
      hw: raw.hw && typeof raw.hw === 'object' ? (raw.hw as ModuleHw) : undefined,
      ...(raw.acc != null
        ? {
            access: raw.acc === 2 ? 'owner' as const : raw.acc === 1 ? 'guest' as const : 'none' as const,
            isPublic: raw.ap === 1,
            clients: Number(raw.cn ?? 0),
            maxClients: Number(raw.cx ?? 0),
            guests: raw.ge === 1,
            requests: raw.rq === 1,
            relay: raw.rl === 1,
            clientQueue: Number(raw.cq ?? 0),
            build: Number(raw.build ?? 0),
            chip: Number(raw.ca ?? 0),
            custom: raw.cu === 1,
            stats: Array.isArray(raw.st) ? (raw.st as number[]) : undefined,
            clientList: Array.isArray(raw.cl) ? (raw.cl as number[][]) : undefined,
          }
        : {}),
    });
  } catch {
    return null;
  }
}
