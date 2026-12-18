/**
 * Нативный BLE-транспорт (Android/iOS) поверх react-native-ble-plx.
 *
 * Этот файл попадает только в native-бандл: web-сборка использует ble.web.ts,
 * поэтому react-native-ble-plx никогда не тянется в браузер.
 */
import { setMeshLinkState } from '../call/meshLinkState';
import { BleManager, ScanMode, State, type BleRestoredState, type Device, type Subscription } from 'react-native-ble-plx';
import { AppState, PermissionsAndroid, Platform } from 'react-native';
import {
  BLE_SHORT_UUIDS,
  BLE_UUIDS,
  FrameDecoder,
  FrameType,
  configPayload,
  encodeFrame,
  encodeJson,
  helloPayload,
  parseEnvelope,
  parseModuleInfo,
  type DecodedFrame,
} from './protocol';
import {
  ModuleTransportError,
  normalizeInfo,
  type ConnectionKind,
  type ModuleConnection,
  type ModuleEnvelope,
  type ModuleHw,
  type ModuleInfo,
  type ModuleWifiConfig,
} from './types';
import { updateClusterFromModule } from '../mesh/ClusterAwarenessService';
import { parseModuleBleName } from './identity';
import { AccessSession } from './accessSession';
import { recordTrafficBytes } from './trafficReport';
import { moduleInfoFromV1 } from './v1info';
import { ClientFrameDecoder, ClientFrameType, RpcOp, encodeClientFrame } from '../kmesh/v1/protocol';

let sharedManager: BleManager | null = null;

/**
 * iOS отдаёт состояние центрального устройства после того, как система
 * перезапустила приложение ради BLE-события в фоне. Идентификатор один и
 * тот же на все запуски — по нему CoreBluetooth восстанавливает сессию.
 */
const RESTORE_STATE_IDENTIFIER = 'klinto-ble-central';

/** Восстановленные периферийные устройства (для сверки состояния на active). */
let restoredPeripherals: Device[] = [];
const restoreListeners = new Set<(state: BleRestoredState | null) => void>();

/** Устройства, которые iOS восстановила после фонового запуска. */
export function getRestoredBlePeripherals(): Device[] {
  return restoredPeripherals;
}

/** Подписка на восстановление состояния BLE (только iOS, может не сработать). */
export function onBleRestoreState(listener: (state: BleRestoredState | null) => void): () => void {
  restoreListeners.add(listener);
  return () => restoreListeners.delete(listener);
}

/**
 * Единственный BleManager на всё приложение. restoreStateIdentifier/Function
 * включают background BLE: система может разбудить приложение и отдать уже
 * подключённые периферийные устройства без повторного сканирования.
 */
function manager(): BleManager {
  if (!sharedManager) {
    sharedManager = new BleManager({
      restoreStateIdentifier: RESTORE_STATE_IDENTIFIER,
      restoreStateFunction: (state) => {
        restoredPeripherals = state?.connectedPeripherals ? [...state.connectedPeripherals] : [];
        for (const listener of restoreListeners) {
          try {
            listener(state);
          } catch {
            /* ignore */
          }
        }
      },
    });
  }
  return sharedManager;
}

const BLE_READY_TIMEOUT_MS = 8000;
const HELLO_ATTEMPTS = 4;
const HELLO_RETRY_DELAY_MS = 700;
const INFO_TIMEOUT_MS = 2500;
/** Сколько ждём INFO после каждого HELLO, прежде чем повторить. */
const HELLO_WAIT_MS = 1600;
/** Общий предел на запись кадра: дольше — GATT завис. */
const FRAME_WRITE_LIMIT_MS = 20_000;
/**
 * Максимальный ATT MTU (BLE 4.2+): 517, полезная нагрузка записи — MTU-3 = 514.
 * Прошивка klinto_core настраивает NimBLE на 247 (payload 244), поэтому реально
 * договоримся до 247; если прошивку поднимут выше, клиент сам начнёт писать крупнее.
 */
const BLE_MAX_MTU = 517;
/** Проверенный размер для отката, если телефон не принял большой MTU. */
const BLE_FALLBACK_MTU = 185;
/** ATT не отдаёт в одной записи больше MTU-3; выше 517 MTU не бывает. */
const BLE_MAX_WRITE_PAYLOAD = 512;
/** Фоновая запись, заждавшаяся столько, обгоняет свежие приоритетные (иначе статусы голодают). */
const WRITE_AGING_MS = 4000;
/** Ранняя остановка скана: минимум времени и ожидание имени из scan response. */
const SCAN_EARLY_MIN_MS = 1000;
const SCAN_EARLY_NAMELESS_MS = 2200;

/**
 * Заранее запрашивает разрешения Bluetooth и создаёт BleManager.
 * На iOS создание менеджера/чтение state поднимает системный диалог
 * NSBluetoothAlways; на Android 12+ — BLUETOOTH_SCAN/CONNECT,
 * на старых версиях — геолокацию. Никогда не бросает исключение.
 */
export async function prepareBle(): Promise<boolean> {
  if (Platform.OS === 'android') {
    try {
      const version = Number(Platform.Version);
      if (version >= 31) {
        const result = await PermissionsAndroid.requestMultiple([
          PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
          PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
        ]);
        return Object.values(result).every((value) => value === PermissionsAndroid.RESULTS.GRANTED);
      }
      const granted = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION);
      return granted === PermissionsAndroid.RESULTS.GRANTED;
    } catch {
      return false;
    }
  }
  try {
    const state = await manager().state();
    return state === State.PoweredOn;
  } catch {
    return false;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Диагностика BLE: короткие строки уходят в logcat (`ReactNativeJS`) и в
 * подписчиков (страница модулей), чтобы живую отладку можно было снимать
 * без отладочной сборки.
 */
export type BleDebugEntry = { at: number; text: string };
const debugListeners = new Set<(entry: BleDebugEntry) => void>();

export function onBleDebug(listener: (entry: BleDebugEntry) => void): () => void {
  debugListeners.add(listener);
  return () => debugListeners.delete(listener);
}

function dbg(text: string): void {
  const entry: BleDebugEntry = { at: Date.now(), text };
  try {
    // console.log в release-сборке RN виден в logcat как ReactNativeJS.
    console.log('[ble]', text);
  } catch {
    /* ignore */
  }
  for (const listener of debugListeners) {
    try {
      listener(entry);
    } catch {
      /* ignore */
    }
  }
}

/** Сервис a5c0 в рекламе устройства (Android/iOS отдают UUID в разном виде). */
function hasModuleService(device: Device): boolean {
  const uuids = device.serviceUUIDs ?? [];
  return uuids.some((uuid) => {
    const value = uuid.toLowerCase().replace(/-/g, '');
    return value === BLE_SHORT_UUIDS.service || value.startsWith('0000a5c0') || value.startsWith('a5c0');
  });
}

/** Резервное сопоставление без фильтра: имя SG-* или сервис a5c0 в рекламе. */
function looksLikeModule(device: Device): boolean {
  return looksLikeModuleNamed(device);
}

function looksLikeModuleNamed(device: Device, knownName?: string): boolean {
  const name = knownName || device.localName || device.name || '';
  return /^KL-/i.test(name) || /^SG-/i.test(name) || hasModuleService(device);
}

/* ------------------------------------------------------------ base64 ----- */

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triple = (a << 16) | (b << 8) | c;
    out += B64_ALPHABET[(triple >> 18) & 63];
    out += B64_ALPHABET[(triple >> 12) & 63];
    out += i + 1 < bytes.length ? B64_ALPHABET[(triple >> 6) & 63] : '=';
    out += i + 2 < bytes.length ? B64_ALPHABET[triple & 63] : '=';
  }
  return out;
}

function base64ToBytes(value: string): Uint8Array {
  const clean = value.replace(/[^A-Za-z0-9+/=]/g, '');
  const out: number[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    const n1 = B64_ALPHABET.indexOf(clean[i]);
    const n2 = B64_ALPHABET.indexOf(clean[i + 1]);
    const n3 = clean[i + 2] === '=' || clean[i + 2] === undefined ? -1 : B64_ALPHABET.indexOf(clean[i + 2]);
    const n4 = clean[i + 3] === '=' || clean[i + 3] === undefined ? -1 : B64_ALPHABET.indexOf(clean[i + 3]);
    if (n1 < 0 || n2 < 0) break;
    const triple = (n1 << 18) | (n2 << 12) | ((n3 < 0 ? 0 : n3) << 6) | (n4 < 0 ? 0 : n4);
    out.push((triple >> 16) & 0xff);
    if (n3 >= 0) out.push((triple >> 8) & 0xff);
    if (n4 >= 0) out.push(triple & 0xff);
  }
  return new Uint8Array(out);
}

/* ---------------------------------------------------------- транспорт ---- */

export interface ScannedModule {
  id: string;
  name: string;
  rssi: number;
  ownerPrefix?: string;
  mod6?: string;
  /** Что модуль сообщает о себе в рекламе (прошивка 1.6+). */
  adv?: { isPublic: boolean; guests: boolean; requests: boolean; free: number };
}

/** Признаки из рекламы: FF FF 'K' <байт>, см. KL_ADV_* в прошивке. */
function parseAdv(device: Device): ScannedModule['adv'] {
  const m = device.manufacturerData ? base64ToBytes(device.manufacturerData) : null;
  if (!m || m.length < 4 || m[0] !== 0xff || m[1] !== 0xff || m[2] !== 0x4b) return undefined;
  return { isPublic: (m[3] & 1) !== 0, guests: (m[3] & 2) !== 0, requests: (m[3] & 4) !== 0, free: m[3] >> 4 };
}

/** Хвост очереди сканирования. */
let scanTail: Promise<unknown> = Promise.resolve();

/** Android 7+ молча не отдаёт результатов, если приложение запускает больше пяти сканов за 30 с. */
const SCAN_WINDOW_MS = 30_000;
const SCAN_STARTS_PER_WINDOW = 4;
const scanStarts: number[] = [];

async function waitForScanSlot(): Promise<void> {
  if (Platform.OS !== 'android') return;
  while (scanStarts.length >= SCAN_STARTS_PER_WINDOW) {
    const wait = scanStarts[0] + SCAN_WINDOW_MS - Date.now();
    if (wait > 0) await delay(wait);
    scanStarts.shift();
  }
  scanStarts.push(Date.now());
}

/** На открытом Android-приложении фильтр по сервису в контроллере у части телефонов ничего не пропускает:
 * сканируем всё и отбираем модули сами. С погашенным экраном Android без фильтра не сканирует. */
function scansUnfiltered(): boolean {
  return Platform.OS === 'android' && AppState.currentState === 'active';
}

/** Уже подключённые телефоном модули: они продолжают рекламироваться, второй раз подключаться к ним нельзя. */
const openDevices = new Set<string>();

/** Есть ли у подключённого модуля характеристика для записи. */
async function hasWriteChar(deviceId: string): Promise<boolean> {
  const chars = await manager().characteristicsForDevice(deviceId, BLE_UUIDS.service).catch(() => []);
  return chars.some((c) => c.uuid.toLowerCase() === BLE_UUIDS.rx);
}

/**
 * Приоритет записи в BLE: 0 — действия пользователя (сообщения, открытие чата,
 * ответы/квитанции модуля), 1 — служебное (вход, HELLO, конфиг), 2 — фон
 * (пинги, статус интернета, телеметрия).
 */
type WritePriority = 0 | 1 | 2;

interface QueuedWrite {
  run: () => Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
  /** Когда кадр встал в очередь: по этому времени работает защита от голодания. */
  at: number;
}

/**
 * Приоритет кадра по его содержимому. Кадры KMesh_v1 (SG v3) разбираем до
 * RPC-заголовка: DATA_PAYLOAD — это и сообщения, и страницы чата через туннель.
 * Внутри DATA_PAYLOAD конверт зашифрован, поэтому presence/typing от сообщения
 * отличить нельзя — они идут тем же приоритетом.
 */
function framePriority(frame: Uint8Array): WritePriority {
  if (frame.length >= 10 && frame[0] === 0x53 && frame[1] === 0x47 && frame[2] === 3) {
    const type = frame[3];
    if (type === ClientFrameType.RPC_UP) {
      // CLIENT_HEADER_SIZE(9) + CLIENT_UP_HEADER(13) = первый байт RPC.
      const rpc = frame.length > 22 ? frame[22] : 0;
      if (
        rpc === RpcOp.DATA_PAYLOAD ||
        rpc === RpcOp.SEND_TEXT ||
        rpc === RpcOp.SEND_ENVELOPE ||
        rpc === RpcOp.MSG_ACK ||
        rpc === RpcOp.MSG_READ ||
        rpc === RpcOp.MSG_RECEIPT
      ) {
        return 0;
      }
      return 1;
    }
    if (
      type === ClientFrameType.STATUS ||
      type === ClientFrameType.SYNC_ACK ||
      type === ClientFrameType.AUTH_BEGIN ||
      type === ClientFrameType.AUTH ||
      type === ClientFrameType.AUTH_RESULT
    ) {
      return 0;
    }
    if (type === ClientFrameType.PING || type === ClientFrameType.PONG || type === ClientFrameType.INET_STATUS) {
      return 2;
    }
    return 1;
  }
  // Старый JSON-протокол: DATA_UP и ACK важнее HELLO/конфига, пинги — последними.
  if (frame.length >= 6 && frame[0] === 0xa5 && frame[1] === 0x5a) {
    const type = frame[3];
    if (type === FrameType.DATA_UP || type === FrameType.ACK) return 0;
    if (type === FrameType.PING || type === FrameType.PONG) return 2;
    return 1;
  }
  return 1;
}

/**
 * BLE-подключение к модулю. Сканирует по сервису a5c0 (при неудаче — без
 * фильтра), подключается, слушает a5c2 и пишет в a5c1 чанками по MTU-3.
 */
export class NativeBleTransport implements ModuleConnection {
  readonly kind: ConnectionKind = 'ble';
  readonly supported = true;
  info: ModuleInfo | null = null;

  /** KMesh_v1 использует тот же GATT, но собственный бинарный протокол. */
  readonly rawLink = {
    send: (bytes: Uint8Array) => this.sendRaw(bytes),
    sendProgress: (bytes: Uint8Array, onProgress: (sent: number, total: number) => void) =>
      this.sendRawProgress(bytes, onProgress),
    onData: (callback: (chunk: Uint8Array) => void) => this.onRaw(callback),
  };

  private deviceId: string | null = null;
  /** Договорённый ATT MTU (включая 3 байта заголовка). */
  private mtu = 23;
  /** MTU, который модуль назвал в INFO: больше него не писать, даже если телефон договорился на больше. */
  private moduleMtu = 0;
  private decoder = new FrameDecoder();
  /** Параллельный разбор KMesh_v1: модуль отвечает INFO в новом формате. */
  private v1Decoder = new ClientFrameDecoder();
  private v1HelloSeq = 0;
  private closing = false;
  private disconnected = false;
  /** Вход на модуль: уровень доступа, который он назначил. */
  private readonly access = new AccessSession();
  private rxSub: Subscription | null = null;
  private statusSub: Subscription | null = null;
  private disconnectSub: Subscription | null = null;
  private rearmTimer: ReturnType<typeof setInterval> | null = null;
  /** Время последнего входящего notify — чтобы не дёргать подписку зря. */
  private lastDataMs = 0;
  private readonly envelopeHandlers = new Set<(message: ModuleEnvelope) => void>();
  private readonly rawHandlers = new Set<(chunk: Uint8Array) => void>();
  private readonly infoHandlers = new Set<(info: ModuleInfo) => void>();
  private readonly disconnectHandlers = new Set<() => void>();
  /**
   * Очередь BLE-записей по приоритетам. Несколько API-запросов могут одновременно
   * уйти в mesh; без сериализации их куски перемешиваются, и прошивка собирает
   * битые кадры. Приоритет не даёт сообщению стоять за фоновым опросом.
   */
  private readonly writeQueues: QueuedWrite[][] = [[], [], []];
  private writePumping = false;
  private infoWaiter: {
    resolve: (info: ModuleInfo) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  get isOpen(): boolean {
    return Boolean(this.deviceId && !this.closing);
  }

  /** Сканирование 4 секунды; сначала по сервису a5c0, затем без фильтра. */
  async scan(durationMs = 4000): Promise<ScannedModule[]> {
    await this.waitForPoweredOn();
    const filteredMs = Math.max(2500, Math.min(durationMs, 4000));
    const unfiltered = scansUnfiltered();
    const filtered = await this.scanPhase(
      unfiltered ? null : [BLE_UUIDS.service],
      filteredMs,
      unfiltered ? looksLikeModuleNamed : () => true,
    );
    dbg(`scan filtered: ${filtered.length} (${filtered.map((d) => d.name).join(', ') || '-'})`);
    if (filtered.length) return filtered;
    if (unfiltered) return this.knownDevices();
    // iOS/Edge иногда не отдают сервис в рекламе — повторяем без фильтра.
    const fallbackMs = Math.max(3000, Math.min(durationMs, 4000));
    const fallback = await this.scanPhase(null, fallbackMs, (device, name) =>
      looksLikeModuleNamed(device, name),
    );
    dbg(`scan fallback: ${fallback.length} (${fallback.map((d) => d.name).join(', ') || '-'})`);
    if (fallback.length) return fallback;
    // Модуль может быть уже подключён системой/прошлой сессией — тогда он не
    // рекламируется. Берём известные (bonded) и активные устройства.
    const known = await this.knownDevices();
    dbg(`scan known: ${known.length} (${known.map((d) => d.name).join(', ') || '-'})`);
    return known;
  }

  /** Все модули рядом: полный интервал, без остановки на первом найденном. */
  async scanAll(durationMs = 3000): Promise<ScannedModule[]> {
    await this.waitForPoweredOn();
    const unfiltered = scansUnfiltered();
    const found = await this.scanPhase(
      unfiltered ? null : [BLE_UUIDS.service],
      durationMs,
      unfiltered ? looksLikeModuleNamed : () => true,
      true,
    );
    return found.filter((d) => !openDevices.has(d.id));
  }

  /** Вход на модуль по пропуску Hub. Неудачный первый обмен (подписка ещё не готова, занятое радио) повторяем. */
  private async authenticate(info: ModuleInfo): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const outcome = await this.access.run(info, (frame) => this.writeBytes(frame)).catch(() => 'no-answer' as const);
      const r = this.access.result;
      dbg(`access ${info.bleMod6 ?? info.hardwareId}: ${outcome}${r ? ` ${r.level} reason=${r.reason}` : ''}`);
      this.loginProblem =
        outcome === 'no-pass'
          ? 'Нет пропуска для входа: откройте приложение с интернетом и повторите.'
          : outcome === 'no-answer'
            ? 'Модуль не ответил на запрос входа.'
            : '';
      if (outcome !== 'no-answer' || !this.isOpen) return;
      await delay(600);
    }
  }

  /** Почему вход не состоялся, если модуль не назначил уровень доступа. */
  loginProblem = '';

  /** Войти ещё раз: появилось новое разрешение владельца. */
  async reauthenticate(): Promise<ModuleInfo | null> {
    if (this.info) await this.authenticate(this.info).catch(() => undefined);
    return this.info;
  }

  get accessReason(): number {
    return this.access.result?.reason ?? 0;
  }

  /** Уже подключённые и известные системе устройства с сервисом модуля. */
  private async knownDevices(): Promise<ScannedModule[]> {
    const ble = manager();
    const found = new Map<string, ScannedModule>();
    const add = (device: Device): void => {
      if (!device?.id || found.has(device.id)) return;
      const name = device.localName || device.name || '';
      if (!looksLikeModule(device)) return;
      found.set(device.id, {
        id: device.id,
        name: name || 'KL-модуль',
        rssi: Number(device.rssi ?? 0),
        ...(parseModuleBleName(name) ?? {}),
      });
    };
    try {
      for (const device of await ble.connectedDevices([BLE_UUIDS.service])) add(device);
    } catch {
      /* ignore */
    }
    if (!found.size) {
      // Некоторые Android-прошивки не фильтруют connectedDevices по сервису —
      // пробуем без фильтра и отбираем по имени KL-*/SG-*.
      try {
        for (const device of await ble.connectedDevices([])) add(device);
      } catch {
        /* ignore */
      }
    }
    if (!found.size) {
      try {
        for (const device of await ble.devices([BLE_UUIDS.service])) add(device);
      } catch {
        /* ignore */
      }
    }
    if (!found.size) {
      try {
        for (const device of await ble.devices([])) add(device);
      } catch {
        /* ignore */
      }
    }
    return [...found.values()];
  }

  /**
   * Дожидается PoweredOn. Unknown/Resetting — ждём обновления состояния,
   * PoweredOff/Unauthorized/Unsupported — сразу понятная ошибка.
   */
  private async waitForPoweredOn(timeoutMs = BLE_READY_TIMEOUT_MS): Promise<void> {
    const ble = manager();
    let current: State | null = null;
    try {
      current = await ble.state();
    } catch {
      current = null;
    }
    if (current === State.PoweredOn) return;
    if (current === State.PoweredOff) {
      throw new ModuleTransportError(
        'Bluetooth выключен. Включите Bluetooth в настройках устройства и повторите.',
        'io',
      );
    }
    if (current === State.Unauthorized) {
      throw new ModuleTransportError(
        'Приложению не разрешён доступ к Bluetooth. Разрешите его в настройках и повторите.',
        'io',
      );
    }
    if (current === State.Unsupported) {
      throw new ModuleTransportError('Это устройство не поддерживает Bluetooth LE.', 'unsupported');
    }

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let subscription: Subscription | null = null;
      const cleanup = (): void => {
        if (timer) clearTimeout(timer);
        timer = null;
        try {
          subscription?.remove();
        } catch {
          /* ignore */
        }
        subscription = null;
      };
      const finish = (action: () => void): void => {
        if (settled) return;
        settled = true;
        cleanup();
        action();
      };
      subscription = ble.onStateChange((state) => {
        if (state === State.PoweredOn) {
          finish(resolve);
        } else if (state === State.PoweredOff) {
          finish(() =>
            reject(
              new ModuleTransportError(
                'Bluetooth выключен. Включите Bluetooth в настройках устройства и повторите.',
                'io',
              ),
            ),
          );
        } else if (state === State.Unauthorized) {
          finish(() =>
            reject(
              new ModuleTransportError(
                'Приложению не разрешён доступ к Bluetooth. Разрешите его в настройках и повторите.',
                'io',
              ),
            ),
          );
        } else if (state === State.Unsupported) {
          finish(() => reject(new ModuleTransportError('Это устройство не поддерживает Bluetooth LE.', 'unsupported')));
        }
        // Unknown/Resetting — просто ждём следующего события.
      }, true);
      timer = setTimeout(() => {
        finish(() =>
          reject(
            new ModuleTransportError(
              `Bluetooth не включился за ${Math.round(timeoutMs / 1000)} с. Проверьте, что он включён и доступен приложению.`,
              'timeout',
            ),
          ),
        );
      }, timeoutMs);
      // Если onStateChange успел синхронно вызвать listener до присваивания sub/timer.
      if (settled) cleanup();
    });
  }

  /** Один скан с гарантированным stopDeviceScan в finally. */
  /** Сканы строго по очереди: в приложении их запускают восстановление связи, запасные модули и страница подключения,
   * а второй скан молча обрывал первый — и автоподключение «ничего не находило». */
  private scanPhase(
    serviceUuids: string[] | null,
    durationMs: number,
    accept: (device: Device, name: string) => boolean,
    full = false,
  ): Promise<ScannedModule[]> {
    const run = () => this.scanOnce(serviceUuids, durationMs, accept, full);
    const next = scanTail.then(run, run);
    scanTail = next.catch(() => undefined);
    return next;
  }

  private async scanOnce(
    serviceUuids: string[] | null,
    durationMs: number,
    accept: (device: Device, name: string) => boolean,
    full: boolean,
  ): Promise<ScannedModule[]> {
    const ble = manager();
    const found = new Map<string, { device: Device; name: string; adv?: ScannedModule['adv'] }>();
    // Предыдущий скан не должен оставаться активным: iOS молча игнорирует новый.
    await ble.stopDeviceScan().catch(() => undefined);
    await waitForScanSlot();
    try {
      // allowDuplicates нужен, чтобы поймать scan response с именем KL-*:
      // первый пакет Android часто отдаёт без localName.
      // LowLatency: по умолчанию Android слушает эфир лишь десятую часть времени и за 3–4 с модуль не слышит.
      const options = { allowDuplicates: true, scanMode: ScanMode.LowLatency };
      await ble.startDeviceScan(serviceUuids, options, (error, device) => {
        if (error) dbg(`scan error: ${error.message}`);
        if (error || !device) return;
        const name = device.localName || device.name || '';
        const prev = found.get(device.id);
        if (!prev) {
          found.set(device.id, { device, name, adv: parseAdv(device) });
          return;
        }
        prev.adv = parseAdv(device) ?? prev.adv;
        if (name && !prev.name) prev.name = name;
        prev.device = device;
      });
    } catch (error) {
      await ble.stopDeviceScan().catch(() => undefined);
      throw new ModuleTransportError(
        `Не удалось начать сканирование Bluetooth: ${errorMessage(error)}. Проверьте разрешения Bluetooth.`,
        'io',
      );
    }
    try {
      // Не ждём весь интервал: как только найден модуль (с именем из scan
      // response), останавливаем скан. Раньше фаза всегда занимала 4 с, и
      // общий таймаут подключения истекал до handshake («ble timeout»).
      const startedAt = Date.now();
      while (Date.now() - startedAt < durationMs) {
        await delay(100);
        const elapsed = Date.now() - startedAt;
        if (full || elapsed < SCAN_EARLY_MIN_MS) continue;
        const ready = [...found.values()].some(
          (entry) => accept(entry.device, entry.name) && (entry.name || elapsed >= SCAN_EARLY_NAMELESS_MS),
        );
        if (ready) break;
      }
    } finally {
      await ble.stopDeviceScan().catch(() => undefined);
    }
    return [...found.values()]
      .filter((entry) => accept(entry.device, entry.name))
      .map((entry) => ({
        id: entry.device.id,
        name: entry.name || 'KL-модуль',
        rssi: Number(entry.device.rssi ?? 0),
        adv: entry.adv,
        ...(parseModuleBleName(entry.name) ?? {}),
      }))
      .sort((a, b) => b.rssi - a.rssi);
  }

  async open(): Promise<ModuleInfo> {
    const devices = (await this.scan(4000)).filter((d) => !openDevices.has(d.id));
    if (!devices.length) {
      throw new ModuleTransportError(
        'Модули не найдены по Bluetooth. Убедитесь, что модуль включён и находится рядом.',
        'timeout',
      );
    }
    return this.openDeviceInternal(devices[0].id);
  }

  /**
   * Автовосстановление: сканирует 4 секунды и пытается подключиться
   * к последнему известному hardwareId (имя/MAC содержит его).
   */
  async openKnown(hardwareId?: string, timeoutMs = 4000): Promise<ModuleInfo | null> {
    const devices = await this.scan(timeoutMs);
    if (!devices.length) return null;
    const expected = (hardwareId ?? '').toLowerCase();
    const mac = expected.replace(/^esp32-/, '').replace(/[^0-9a-z]/g, '');
    const score = (device: ScannedModule): number => {
      const id = device.id.toLowerCase().replace(/[^0-9a-z]/g, '');
      const name = device.name.toLowerCase();
      if (!expected) return 0;
      if (name.includes(expected) || id.includes(expected.replace(/[^0-9a-z]/g, ''))) return 2;
      if (mac && id.includes(mac)) return 1;
      return 0;
    };
    const ordered = [...devices].sort((a, b) => score(b) - score(a));
    const expectedHex = expected.replace(/^esp32-/, '');
    const reversedHex = expectedHex.length === 12
      ? expectedHex.match(/.{2}/g)?.reverse().join('') ?? ''
      : '';
    for (const device of ordered.slice(0, expected ? 4 : 1)) {
      try {
        const info = await this.openDeviceInternal(device.id);
        const got = info.hardwareId.toLowerCase();
        const gotMod6 = got.replace(/^esp32-/, '').replace(/[^0-9a-z]/g, '').slice(-6);
        // Имя BLE (KL-<prefix>-<mod6>) — самый надёжный идентификатор: даже если
        // в сохранённой записи старый hardwareId, mod6 совпадает с MAC модуля.
        const nameMod6 = (device.mod6 ?? parseModuleBleName(device.name)?.mod6 ?? '').toLowerCase();
        const matches = !expected
          || got === expected
          || got === `esp32-${reversedHex}`
          || (Boolean(nameMod6) && gotMod6 === nameMod6)
          || (info.bleMod6 != null && info.bleMod6.toLowerCase() === nameMod6);
        dbg(`openKnown ${device.id} got=${got} want=${expected || '-'} match=${matches ? 1 : 0}`);
        if (matches) return info;
        await this.close();
      } catch (e) {
        dbg(`openKnown ${device.id} failed: ${e instanceof Error ? e.message : String(e)}`);
        await this.close().catch(() => undefined);
      }
    }
    return null;
  }

  async openDevice(deviceId: string): Promise<ModuleInfo> {
    return this.openDeviceInternal(deviceId);
  }

  private async openDeviceInternal(deviceId: string): Promise<ModuleInfo> {
    if (this.isOpen) {
      // Уже подключены к этому же модулю — не закрываем GATT и не открываем
      // второй: Android не умеет два GATT-клиента, из-за этого и был timeout.
      if (!this.deviceId || this.deviceId === deviceId) {
        for (let i = 0; i < 25 && !this.info; i += 1) await delay(100);
        if (this.info) return this.info;
      }
      await this.close();
    }
    this.closing = false;
    this.disconnected = false;
    this.decoder = new FrameDecoder();
    this.v1Decoder = new ClientFrameDecoder();
    this.info = null;
    this.mtu = 23;
    this.moduleMtu = 0;
    this.access.reset();
    dbg(`connect ${deviceId}`);

    let device: Device | null = null;
    let lastError: unknown = null;
    // iOS: перед connectToDevice скан обязательно остановлен + пауза 250 мс. Идущему скану даём закончиться.
    await scanTail;
    await manager().stopDeviceScan().catch(() => undefined);
    await delay(250);
    for (let attempt = 0; attempt < 2 && !device; attempt += 1) {
      try {
        // Первая попытка — максимум ATT MTU; вторая — проверенный размер на случай,
        // если конкретный телефон/прошивка отвергает большой запрос.
        const requestMTU = attempt === 0 ? BLE_MAX_MTU : BLE_FALLBACK_MTU;
        device = await manager().connectToDevice(deviceId, { requestMTU, timeout: 15_000 });
      } catch (error) {
        lastError = error;
        await delay(250);
      }
    }
    if (!device) {
      this.deviceId = null;
      throw new ModuleTransportError(
        `Не удалось подключиться к модулю: ${lastError instanceof Error ? lastError.message : String(lastError ?? '')}`,
        'io',
      );
    }
    try {
      this.deviceId = device.id;
      openDevices.add(device.id);
      await device.discoverAllServicesAndCharacteristics();
      // Android после быстрого перезапуска приложения может отдать неполный список: уведомления приходят,
      // а писать некуда. Такое соединение открываем заново.
      if (!(await hasWriteChar(device.id))) {
        dbg('services incomplete, reconnecting');
        await manager().cancelDeviceConnection(device.id).catch(() => undefined);
        await delay(1500);
        device = await manager().connectToDevice(device.id, { requestMTU: BLE_MAX_MTU, timeout: 15_000 });
        await device.discoverAllServicesAndCharacteristics();
        if (!(await hasWriteChar(device.id))) throw new Error('ble_incomplete_services');
      }
      // iOS сам управляет MTU и не отдаёт его в device.mtu: держим проверенный 185 (payload 182).
      this.mtu = Math.max(23, Number(device.mtu || 0) || (Platform.OS === 'ios' ? BLE_FALLBACK_MTU : 23));
      if (Platform.OS === 'android') {
        // Просим максимум; прошивка ответит своим пределом (NimBLE настроен на 247).
        // Если телефон отверг 517, пробуем 247, затем оставляем договорённое при connect.
        for (const wanted of [BLE_MAX_MTU, 247]) {
          try {
            const withMtu = await manager().requestMTUForDevice(device.id, wanted);
            const got = Number(withMtu.mtu || 0);
            if (got >= 23) {
              // Значение стека авторитетно; если модуль поддерживает меньше, INFO это скажет.
              this.mtu = got;
              break;
            }
          } catch {
            /* следующий размер */
          }
        }
      }
      dbg(`mtu ${this.mtu} chunk ${this.chunkSize()}`);
      if (Platform.OS === 'android') {
        // Высокий приоритет: интервал соединения 7.5–15 мс вместо ~50 мс. Модуль делит радио между
        // BLE и ESP-NOW и часть событий соединения пропускает — чем их больше, тем быстрее кадры.
        await manager().requestConnectionPriorityForDevice(device.id, 1).catch(() => undefined);
      }
    } catch (error) {
      const failed = this.deviceId;
      this.deviceId = null;
      if (failed) {
        openDevices.delete(failed);
        await manager().cancelDeviceConnection(failed).catch(() => undefined);
      }
      throw new ModuleTransportError(
        `Не удалось подключиться к модулю: ${error instanceof Error ? error.message : String(error)}`,
        'io',
      );
    }

    this.disconnectSub = device.onDisconnected(() => {
      if (!this.closing) this.emitDisconnect();
    });

    const subscribeTx = (): void => {
      this.rxSub = manager().monitorCharacteristicForDevice(
        device.id,
        BLE_UUIDS.service,
        BLE_UUIDS.tx,
        (error, characteristic) => {
          if (error) {
            // Ошибки подписки (в т.ч. отмена при re-arm) не означают разрыв
            // связи: реальный disconnect придёт через onDisconnected.
            return;
          }
          if (!characteristic?.value) return;
          this.handleChunk(base64ToBytes(characteristic.value));
        },
      );
    };

    const subscribeStatus = (): void => {
      this.statusSub = manager().monitorCharacteristicForDevice(
        device.id,
        BLE_UUIDS.service,
        BLE_UUIDS.status,
        (error, characteristic) => {
          if (error || !characteristic?.value) return;
          this.mergeStatus(base64ToBytes(characteristic.value));
        },
      );
    };

    subscribeTx();
    subscribeStatus();

    /* Соединение с модулем НИКОГДА не рвём сами: ни из-за тишины, ни из-за неудачной записи.
     * Модуль может оказаться единственным источником входящих (шлюз/mesh), поэтому подписка на
     * notify остаётся всегда. Разрыв — только если его объявит система (disconnect) или пользователь.
     * Android (MediaTek/Bluedroid) иногда теряет notify без ошибки: после 25 с тишины создаём
     * новую подписку ДО снятия старой, чтобы подписка не оставалась выключенной. */
    this.lastDataMs = Date.now();
    this.rearmTimer = setInterval(() => {
      if (this.closing || !this.deviceId) return;
      const silentMs = Date.now() - this.lastDataMs;
      if (silentMs < 25_000) return;
      if (Platform.OS !== 'android') return;
      const oldRx = this.rxSub;
      const oldStatus = this.statusSub;
      subscribeTx();
      subscribeStatus();
      try {
        oldRx?.remove();
      } catch {
        /* ignore */
      }
      try {
        oldStatus?.remove();
      } catch {
        /* ignore */
      }
      this.lastDataMs = Date.now() - 10_000;
    }, 10_000);

    // Живой лог показал: модуль отвечает на legacy HELLO сразу, а на первый
    // v1 HELLO — нет. Поэтому 1-я попытка — legacy (его понимает и новая
    // прошивка), со 2-й добавляем v1. Оба сразу не шлём: прошивка отвечает на
    // каждый длинным INFO, и очередь notify забивается. После каждой попытки
    // ждём INFO, а не шлём вслепую.
    await delay(250);
    let helloError: Error | null = null;
    for (let attempt = 0; attempt < HELLO_ATTEMPTS; attempt += 1) {
      if (this.info || this.closing) break;
      try {
        await this.writeFrame(FrameType.HELLO, encodeJson(helloPayload('native-ble')));
        helloError = null;
      } catch (error) {
        helloError = error instanceof Error ? error : new Error(String(error));
        if (this.closing) break;
      }
      if (attempt > 0) {
        try {
          const helloPayloadV1 = new TextEncoder().encode(
            JSON.stringify({ v: 3, kind: 'hello', app: 'klinto', client: 'native-ble' }),
          );
          await this.writeBytes(
            encodeClientFrame(ClientFrameType.HELLO, helloPayloadV1, this.v1HelloSeq++ & 0xffff),
          );
        } catch {
          /* v1-канал опционален */
        }
      }
      dbg(`hello attempt ${attempt + 1}`);
      await this.waitInfoPoll(HELLO_WAIT_MS);
    }
    const info = await this.waitInfo(INFO_TIMEOUT_MS, helloError ?? undefined).catch(async (error: unknown) => {
      await this.close().catch(() => undefined);
      throw error;
    });
    this.info = info;
    await this.authenticate(info).catch((error: unknown) => dbg(`auth failed: ${errorMessage(error)}`));
    return this.info ?? info;
  }

  /** Подсказка атрибуции трафика: текущий INFO этого соединения (до INFO — unknown). */
  private trafficHint(): { hardwareId?: string; bleMod6?: string } {
    return this.info ? { hardwareId: this.info.hardwareId, bleMod6: this.info.bleMod6 } : {};
  }

  private handleChunk(chunk: Uint8Array): void {
    // Koin-счётчик: все байты TX-характеристики до разбора кадров (см. trafficReport.ts).
    if (chunk.length) recordTrafficBytes('down', chunk.length, this.trafficHint());
    if (chunk.length) {
      this.lastDataMs = Date.now();
      dbg(`rx ${chunk.length}b`);
    }
    for (const handler of this.rawHandlers) {
      try {
        handler(chunk);
      } catch {
        /* ignore */
      }
    }
    for (const frame of this.decoder.push(chunk)) this.handleFrame(frame);
    for (const frame of this.v1Decoder.push(chunk)) {
      if (this.access.handle(frame.type, frame.payload) && this.info) this.applyInfo(this.info);
      if (frame.type !== ClientFrameType.INFO) continue;
      const info = moduleInfoFromV1(frame.payload, this.info?.battery);
      if (!info) continue;
      // Права могли измениться после входа (модуль привязали, сменили профиль): верим последнему INFO.
      const granted = this.access.result;
      if (granted && info.access) this.access.result = { ...granted, level: info.access, isPublic: Boolean(info.isPublic) };
      let diag = '';
      try {
        const raw = JSON.parse(new TextDecoder().decode(frame.payload)) as Record<string, unknown>;
        this.noteModuleMtu(raw);
        const g = (key: string): string => (raw[key] == null ? '?' : String(raw[key]));
        diag = `bcn=${g('bcn')} gwAge=${g('gwAge')} mobile=${g('mobile')} ch=${g('ch')}`;
      } catch {
        /* ignore malformed info */
      }
      dbg(`v1 info node=${info.publicId ?? '?'} gateway=${info.gateway ? 1 : 0} ${diag}`);
      this.applyInfo(info);
      if (this.infoWaiter) {
        clearTimeout(this.infoWaiter.timer);
        this.infoWaiter.resolve(info);
        this.infoWaiter = null;
      }
    }
  }

  /** MTU из INFO модуля: больше него в одну запись не писать, даже если телефон договорился на больше. */
  private noteModuleMtu(source: unknown): void {
    if (!source || typeof source !== 'object') return;
    const outer = source as Record<string, unknown>;
    const raw =
      outer.info && typeof outer.info === 'object' && !Array.isArray(outer.info)
        ? (outer.info as Record<string, unknown>)
        : outer;
    const mtu = Number(raw.mtu);
    if (!Number.isFinite(mtu) || mtu < 23) return;
    const next = Math.floor(mtu);
    if (next === this.moduleMtu) return;
    this.moduleMtu = next;
    dbg(`module mtu ${next} (negotiated ${this.mtu}) chunk ${this.chunkSize()}`);
  }

  /** Обновляет info и рассылает его подписчикам (шапка чатов, транспорт). */
  private applyInfo(next: ModuleInfo): void {
    // Старый короткий INFO прав не содержит: сохраняем то, что модуль уже сообщил.
    const info: ModuleInfo = {
      ...next,
      access: this.access.result?.level ?? next.access ?? this.info?.access,
      isPublic: next.isPublic ?? this.access.result?.isPublic ?? this.info?.isPublic,
      clients: next.clients ?? this.info?.clients,
      maxClients: next.maxClients ?? this.info?.maxClients,
      guests: next.guests ?? this.info?.guests,
      requests: next.requests ?? this.info?.requests,
      relay: next.relay ?? this.info?.relay,
      clientList: next.clientList ?? this.info?.clientList,
      build: next.build ?? this.info?.build,
      chip: next.chip ?? this.info?.chip,
      custom: next.custom ?? this.info?.custom,
      stats: next.stats ?? this.info?.stats,
    };
    this.info = info;
    dbg(
      `info ${info.hardwareId} role=${info.role} gw=${info.gateway ? 1 : 0} ` +
        `mobile=${info.mobile ? 1 : 0} bcn=${info.beacons ?? 0} nid=${info.nodeId ?? 0} q=${info.queue}`,
    );
    for (const handler of this.infoHandlers) {
      try {
        handler(info);
      } catch {
        /* один слушатель не должен ломать остальные */
      }
    }
  }

  private handleFrame(frame: DecodedFrame): void {
    switch (frame.type) {
      case FrameType.INFO: {
        const parsed = parseModuleInfo(frame.payload);
        if (parsed) {
          try {
            this.noteModuleMtu(JSON.parse(new TextDecoder().decode(frame.payload)));
          } catch {
            /* INFO без MTU или не JSON */
          }
          const info = normalizeInfo(parsed);
          this.applyInfo(info);
          if (this.infoWaiter) {
            clearTimeout(this.infoWaiter.timer);
            this.infoWaiter.resolve(info);
            this.infoWaiter = null;
          }
        }
        break;
      }
      case FrameType.DATA_DOWN: {
        const message = parseEnvelope(frame.payload);
        if (message) {
          for (const handler of this.envelopeHandlers) {
            try {
              handler(message);
            } catch {
              /* ignore */
            }
          }
        }
        break;
      }
      case FrameType.STATUS:
        this.mergeStatus(frame.payload);
        break;
      case FrameType.PING:
        void this.writeFrame(FrameType.PONG, encodeJson({ v: 1, kind: 'status' })).catch(() => undefined);
        break;
      default:
        break;
    }
  }

  private mergeStatus(payload: Uint8Array): void {
    if (!this.info) return;
    let raw: Record<string, unknown> | null = null;
    try {
      raw = JSON.parse(new TextDecoder().decode(payload)) as Record<string, unknown>;
    } catch {
      raw = null;
    }
    if (!raw) return;
    updateClusterFromModule(raw);
    const bool = (value: unknown, fallback: boolean | undefined): boolean | undefined => {
      if (value === undefined || value === null) return fallback;
      return value === true || value === 1 || value === '1' || value === 'true';
    };
    const next: ModuleInfo = {
      ...this.info,
      attached: raw.attached === true || Number(raw.attached) === 1 ? true : this.info.attached,
      queue: Number.isFinite(Number(raw.queue)) ? Number(raw.queue) : this.info.queue,
      rssi: Number.isFinite(Number(raw.rssi)) ? Number(raw.rssi) : this.info.rssi,
      battery: Number.isFinite(Number(raw.battery)) ? Number(raw.battery) : this.info.battery,
      meshRole: typeof raw.meshRole === 'string' ? raw.meshRole : this.info.meshRole,
      gateway: bool(raw.gateway, this.info.gateway),
      firmware: typeof raw.firmware === 'string' ? raw.firmware : this.info.firmware,
      neighbors: raw.neighbors != null && Number.isFinite(Number(raw.neighbors))
        ? Math.max(0, Math.trunc(Number(raw.neighbors)))
        : this.info.neighbors,
      border: bool(raw.border, this.info.border),
    };
    this.applyInfo(next);
  }

  /** Ждёт INFO до timeoutMs, выходя сразу при его получении или закрытии. */
  private async waitInfoPoll(timeoutMs: number): Promise<void> {
    const until = Date.now() + timeoutMs;
    while (!this.info && !this.closing && Date.now() < until) await delay(50);
  }

  private waitInfo(timeoutMs: number, cause?: Error): Promise<ModuleInfo> {
    if (this.info) return Promise.resolve(this.info);
    return new Promise<ModuleInfo>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.infoWaiter = null;
        dbg(`info timeout ${timeoutMs}ms${cause ? `: ${cause.message}` : ''}`);
        reject(
          new ModuleTransportError(
            `Модуль не ответил на HELLO за ${Math.round(timeoutMs / 1000)} с. ` +
              'Проверьте прошивку и поднесите модуль ближе.' +
              (cause ? ` Причина: ${cause.message}` : ''),
            'timeout',
          ),
        );
      }, timeoutMs);
      this.infoWaiter = { resolve, reject, timer };
    });
  }

  /** Сырая запись байтов в RX-характеристику (без A5 5A-конверта). */
  private writeBytes(
    frame: Uint8Array,
    onProgress?: (sent: number, total: number) => void,
    withoutResponse = true,
  ): Promise<void> {
    const queuedAt = Date.now();
    const run = async (): Promise<void> => {
      const deviceId = this.deviceId;
      if (!deviceId || this.closing) {
        throw new ModuleTransportError('Bluetooth не подключён.', 'closed');
      }
      // Кадр простоял в очереди дольше, чем его ждёт вызывающий: он уже считается неотправленным
      // (и будет повторён), поэтому не пишем его — иначе очередь копила устаревшие кадры и задержка
      // росла до десятков секунд.
      if (Date.now() - queuedAt > 20_000) {
        throw new Error('ble_frame_stale');
      }
      // Прошивка собирает кадр из любых кусков (кольцо приёма 4 КБ), поэтому шлём крупными
      // кусками под MTU. Без подтверждения (Android) несколько кусков уходят за одно соединение.
      const chunkSize = this.chunkSize();
      for (let offset = 0; offset < frame.length; offset += chunkSize) {
        const chunk = frame.slice(offset, offset + chunkSize);
        const payload = bytesToBase64(chunk);
        const writeChunk = async (): Promise<void> => {
          // write-without-response быстрее, но не везде проходит (iOS может
          // отказать, если очередь периферии занята) — тогда пишем с ответом.
          if (withoutResponse && Platform.OS === 'android') {
            try {
              await manager().writeCharacteristicWithoutResponseForDevice(
                deviceId,
                BLE_UUIDS.service,
                BLE_UUIDS.rx,
                payload,
              );
              return;
            } catch (error) {
              if (this.closing) throw error;
              dbg(`write NR failed, retry with response: ${errorMessage(error)}`);
            }
          }
          await manager().writeCharacteristicWithResponseForDevice(
            deviceId,
            BLE_UUIDS.service,
            BLE_UUIDS.rx,
            payload,
          );
        };
        // Зависший GATT-write не должен «отравлять» очередь навсегда.
        let timer: ReturnType<typeof setTimeout> | null = null;
        try {
          await Promise.race([
            writeChunk(),
            new Promise<void>((_, reject) => {
              timer = setTimeout(() => reject(new Error('ble_write_timeout')), 8000);
            }),
          ]);
        } finally {
          if (timer) clearTimeout(timer);
        }
        // Koin-счётчик: только фактически записанные куски GATT (упавшие — не считаем).
        recordTrafficBytes('up', chunk.length, this.trafficHint());
        onProgress?.(Math.min(offset + chunkSize, frame.length), frame.length);
        if (offset + chunkSize < frame.length) await delay(withoutResponse ? 8 : 24);
      }
    };
    return this.enqueueWrite(run, framePriority(frame), queuedAt);
  }

  /** Полезная нагрузка одной GATT-записи: MTU-3, не больше ATT-максимума и MTU модуля. */
  private chunkSize(): number {
    // iOS не отдаёт MTU в device.mtu, а Apple-стек не обещает конкретного
    // значения. Единственный достоверный источник — MTU из INFO модуля
    // (getPeerMTU на его стороне). До INFO пишем консервативные 20 байт:
    // завышенный чанк iOS молча отвергает целиком («invalid length»),
    // и кадр не уходит вообще.
    if (Platform.OS === 'ios') {
      if (!this.moduleMtu) return 20;
      return Math.max(20, Math.min(this.moduleMtu - 3, BLE_MAX_WRITE_PAYLOAD));
    }
    const mtu = this.moduleMtu ? Math.min(this.mtu, this.moduleMtu) : this.mtu;
    if (mtu < 103) return 20;
    return Math.max(20, Math.min(mtu - 3, BLE_MAX_WRITE_PAYLOAD));
  }

  private enqueueWrite(run: () => Promise<void>, priority: WritePriority, queuedAt: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.writeQueues[priority].push({ run, resolve, reject, at: queuedAt });
      void this.pumpWrites();
    });
  }

  /** Пишет очередь строго по одной записи: куски разных кадров не перемешиваются. */
  private async pumpWrites(): Promise<void> {
    if (this.writePumping) return;
    this.writePumping = true;
    try {
      for (;;) {
        const next = this.nextWrite();
        if (!next) break;
        try {
          await next.run();
          next.resolve();
        } catch (error) {
          next.reject(error);
          // Писать некуда — соединение негодно: объявляем разрыв, и модуль подключается заново.
          if (!this.closing && /(characteristic|service) .*not found/i.test(errorMessage(error))) {
            this.emitDisconnect();
          }
        }
      }
    } finally {
      this.writePumping = false;
    }
  }

  /** Самая приоритетная запись; фон, заждавшийся дольше WRITE_AGING_MS, проходит вперёд. */
  private nextWrite(): QueuedWrite | null {
    const now = Date.now();
    let pick: { priority: number; item: QueuedWrite } | null = null;
    for (let priority = 0; priority < this.writeQueues.length; priority += 1) {
      const head = this.writeQueues[priority][0];
      if (!head) continue;
      if (!pick) {
        pick = { priority, item: head };
        continue;
      }
      if (now - head.at >= WRITE_AGING_MS && head.at < pick.item.at) {
        pick = { priority, item: head };
      }
    }
    if (!pick) return null;
    this.writeQueues[pick.priority].shift();
    return pick.item;
  }

  /** KMesh_v1 с прогрессом: отправлено байт из общего размера кадра. */
  async sendRawProgress(
    frame: Uint8Array,
    onProgress: (sent: number, total: number) => void,
  ): Promise<boolean> {
    if (!this.isOpen) return false;
    try {
      await this.withFrameLimit(this.writeBytes(frame, onProgress, true));
      return true;
    } catch (error) {
      // GATT завис (типично для MediaTek после серии reconnect): закрываем и
      // сообщаем о разрыве, чтобы ModuleProvider поднял чистое соединение.
      dbg(`sendRawProgress failed: ${errorMessage(error)}`);
      return false;
    }
  }

  /** Кадр режется по договорённому MTU (см. chunkSize): длинные write на iOS не упираются в лимит. */
  private writeFrame(type: number, payload: Uint8Array): Promise<void> {
    return this.writeBytes(encodeFrame(type, payload));
  }

  /** KMesh_v1: отправить готовый бинарный кадр в тот же GATT. */
  async sendRaw(frame: Uint8Array): Promise<boolean> {
    if (!this.isOpen) return false;
    try {
      // Без подтверждения на Android: запись с ответом ждёт слот радио на каждый кусок
      // (у C3 радио делится между BLE и ESP-NOW) — по секунде и больше на кадр.
      await this.withFrameLimit(this.writeBytes(frame, undefined, true));
      return true;
    } catch (error) {
      dbg(`sendRaw failed: ${errorMessage(error)}`);
      return false;
    }
  }

  /** Ограничивает ожидание записи кадра (включая очередь перед ним). */
  private withFrameLimit(promise: Promise<void>): Promise<void> {
    const startedAt = Date.now();
    let timer: ReturnType<typeof setTimeout> | null = null;
    return Promise.race([
      promise.then(() => {
        const took = Date.now() - startedAt;
        if (took > 1500) dbg(`write slow ${took}ms`);
      }),
      new Promise<void>((_, reject) => {
        timer = setTimeout(() => reject(new Error('ble_frame_timeout')), FRAME_WRITE_LIMIT_MS);
      }),
    ]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  }

  /** KMesh_v1: подписка на сырые чанки до разбора legacy-кадров. */
  onRaw(callback: (chunk: Uint8Array) => void): () => void {
    this.rawHandlers.add(callback);
    return () => this.rawHandlers.delete(callback);
  }

  async sendEnvelope(chatId: string, envelope: unknown): Promise<void> {
    if (!this.isOpen) throw new ModuleTransportError('Bluetooth не подключён.', 'closed');
    await this.writeFrame(
      FrameType.DATA_UP,
      encodeJson({ v: 1, kind: 'envelope', direction: 'up', chatId, envelope }),
    );
  }

  /** SET_CONFIG: SSID/пароль роутера уходят шлюзу, в логи не пишутся. */
  async sendConfig(config: ModuleWifiConfig): Promise<void> {
    if (!this.isOpen) throw new ModuleTransportError('Bluetooth не подключён.', 'closed');
    await this.writeFrame(
      FrameType.SET_CONFIG,
      encodeJson(configPayload(config.wifiSsid, config.wifiPassword)),
    );
  }

  /** SET_OWNER: prefix(8) net(4) epoch(4) sig_len(1) DER-подпись. */
  async setOwner(claim: { prefix: string; netId: number; epoch: number; signature: string }): Promise<void> {
    if (!this.isOpen) throw new ModuleTransportError('Bluetooth не подключён.', 'closed');
    const sig: number[] = [];
    for (let i = 0; i + 1 < claim.signature.length; i += 2) {
      sig.push(parseInt(claim.signature.slice(i, i + 2), 16));
    }
    if (!sig.length || sig.length > 72) {
      throw new ModuleTransportError('Некорректная подпись передачи модуля.', 'io');
    }
    const payload = new Uint8Array(17 + sig.length);
    const prefix = claim.prefix.toLowerCase();
    for (let i = 0; i < 8; i += 1) payload[i] = prefix.charCodeAt(i) & 0xff;
    const view = new DataView(payload.buffer);
    view.setUint32(8, claim.netId >>> 0, true);
    view.setUint32(12, claim.epoch >>> 0, true);
    payload[16] = sig.length;
    payload.set(sig, 17);
    await this.writeFrame(FrameType.SET_OWNER, payload);
  }

  onEnvelope(callback: (message: ModuleEnvelope) => void): () => void {
    this.envelopeHandlers.add(callback);
    return () => this.envelopeHandlers.delete(callback);
  }

  onInfo(callback: (info: ModuleInfo) => void): () => void {
    this.infoHandlers.add(callback);
    // Отдаём текущее состояние сразу, чтобы UI не ждал следующего INFO.
    if (this.info) {
      try {
        callback(this.info);
      } catch {
        /* ignore */
      }
    }
    return () => this.infoHandlers.delete(callback);
  }

  onDisconnect(callback: () => void): () => void {
    this.disconnectHandlers.add(callback);
    return () => this.disconnectHandlers.delete(callback);
  }

  private emitDisconnect(): void {
    if (this.disconnected) return;
    dbg('disconnected');
    this.disconnected = true;
    this.info = null;
    // Освобождаем GATT-соединение: иначе модуль остаётся «занятым» системой,
    // перестаёт рекламироваться, и приложение больше не может его найти.
    const deviceId = this.deviceId;
    if (deviceId) {
      openDevices.delete(deviceId);
      void manager()
        .cancelDeviceConnection(deviceId)
        .catch(() => undefined);
    }
    for (const handler of this.disconnectHandlers) {
      try {
        handler();
      } catch {
        /* ignore */
      }
    }
  }

  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    if (this.infoWaiter) {
      clearTimeout(this.infoWaiter.timer);
      this.infoWaiter.reject(new ModuleTransportError('Подключение закрыто.', 'closed'));
      this.infoWaiter = null;
    }
    this.decoder.dispose();
    this.info = null;
    // Ждущие записи не должны пережить соединение: будим их ошибкой, иначе обещания висят вечно.
    const queued: QueuedWrite[] = [];
    for (const queue of this.writeQueues) {
      queued.push(...queue);
      queue.length = 0;
    }
    for (const item of queued) item.reject(new ModuleTransportError('Подключение закрыто.', 'closed'));
    if (this.rearmTimer) {
      clearInterval(this.rearmTimer);
      this.rearmTimer = null;
    }
    try {
      this.rxSub?.remove();
      this.statusSub?.remove();
      this.disconnectSub?.remove();
    } catch {
      /* ignore */
    }
    this.rxSub = null;
    this.statusSub = null;
    this.disconnectSub = null;
    const deviceId = this.deviceId;
    this.deviceId = null;
    if (deviceId) {
      openDevices.delete(deviceId);
      await manager().cancelDeviceConnection(deviceId).catch(() => undefined);
    }
  }
}

export default NativeBleTransport;
