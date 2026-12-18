/**
 * Web-транспорты модуля: USB (Web Serial) и Bluetooth (Web Bluetooth).
 *
 * Файл не импортирует нативный BLE — веб-бандл остаётся чистым.
 * На iOS Safari Web Bluetooth/Web Serial отсутствуют; это честно
 * сообщается через supported=false и понятную ошибку.
 */
import {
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
import { ClientFrameDecoder, ClientFrameType } from '../kmesh/v1/protocol';
import { AccessSession } from './accessSession';
import { recordTrafficBytes } from './trafficReport';
import { moduleInfoFromV1 } from './v1info';
import {
  ModuleTransportError,
  normalizeInfo,
  type ConnectionKind,
  type ModuleConnection,
  type ModuleEnvelope,
  type ModuleInfo,
  type ModuleWifiConfig,
} from './types';

/* ------------------------------------------------------- общие события --- */

const USB_INFO_TIMEOUT_MS = 8000;
const USB_HELLO_RETRY_MS = 1000;
const BLE_INFO_TIMEOUT_MS = 5000;
const HELLO_ATTEMPTS = 3;
const HELLO_RETRY_DELAY_MS = 700;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

abstract class BaseModuleConnection implements ModuleConnection {
  abstract readonly kind: ConnectionKind;
  abstract readonly supported: boolean;
  protected abstract get openState(): boolean;

  info: ModuleInfo | null = null;
  protected readonly envelopeHandlers = new Set<(message: ModuleEnvelope) => void>();
  protected readonly infoHandlers = new Set<(info: ModuleInfo) => void>();
  protected readonly disconnectHandlers = new Set<() => void>();
  protected disconnected = false;

  get isOpen(): boolean {
    return this.openState;
  }

  abstract open(): Promise<ModuleInfo>;
  abstract sendEnvelope(chatId: string, envelope: unknown): Promise<void>;
  abstract close(): Promise<void>;

  /** По умолчанию транспорт не умеет менять Wi-Fi роутера. */
  async sendConfig(_config: ModuleWifiConfig): Promise<void> {
    throw new ModuleTransportError('Этот транспорт не поддерживает настройку Wi-Fi шлюза.', 'unsupported');
  }

  onEnvelope(callback: (message: ModuleEnvelope) => void): () => void {
    this.envelopeHandlers.add(callback);
    return () => this.envelopeHandlers.delete(callback);
  }

  onInfo(callback: (info: ModuleInfo) => void): () => void {
    this.infoHandlers.add(callback);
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

  /** Обновить info и уведомить подписчиков (шапка чатов, транспорт). */
  protected emitInfo(info: ModuleInfo): void {
    this.info = info;
    for (const handler of this.infoHandlers) {
      try {
        handler(info);
      } catch {
        /* ignore */
      }
    }
  }

  protected emitEnvelope(message: ModuleEnvelope): void {
    for (const handler of this.envelopeHandlers) {
      try {
        handler(message);
      } catch {
        /* подписчик не должен ломать чтение порта */
      }
    }
  }

  /** Вызывается один раз: транспорт потерял связь. */
  protected emitDisconnect(): void {
    if (this.disconnected) return;
    this.disconnected = true;
    this.info = null;
    for (const handler of this.disconnectHandlers) {
      try {
        handler();
      } catch {
        /* ignore */
      }
    }
  }
}

/* --------------------------------------------------------- Web Serial ---- */

interface SerialPortLike {
  readable?: { getReader(): { read(): Promise<{ value?: Uint8Array; done: boolean }>; cancel(reason?: unknown): Promise<void>; releaseLock?(): void } } | null;
  writable?: { getWriter(): { write(data: Uint8Array): Promise<void>; releaseLock?(): void; close?(): Promise<void> } } | null;
  open(options: { baudRate: number; bufferSize?: number }): Promise<void>;
  close(): Promise<void>;
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
  getInfo?(): { usbVendorId?: number; usbProductId?: number };
  setSignals?(signals: { dataTerminalReady?: boolean; requestToSend?: boolean; break?: boolean }): Promise<void>;
  forget?(): Promise<void>;
}

interface SerialLike {
  getPorts(): Promise<SerialPortLike[]>;
  requestPort(options?: { filters?: Array<Record<string, unknown>> }): Promise<SerialPortLike>;
  addEventListener?(type: string, listener: () => void): void;
}

function serialApi(): SerialLike | null {
  if (typeof navigator === 'undefined') return null;
  const api = (navigator as unknown as { serial?: SerialLike }).serial;
  return api && typeof api.getPorts === 'function' ? api : null;
}

export function webSerialSupported(): boolean {
  return serialApi() !== null;
}

/** USB-транспорт поверх Web Serial (Chromium, HTTPS/localhost). */
export class WebSerialModuleTransport extends BaseModuleConnection {
  readonly kind: ConnectionKind = 'usb';
  private port: SerialPortLike | null = null;
  private reader: ReturnType<NonNullable<SerialPortLike['readable']>['getReader']> | null = null;
  private writer: ReturnType<NonNullable<SerialPortLike['writable']>['getWriter']> | null = null;
  private decoder = new FrameDecoder();
  private closing = false;
  private writeChain: Promise<void> = Promise.resolve();
  private helloTimer: ReturnType<typeof setInterval> | null = null;
  private lastHelloError: Error | null = null;
  private infoWaiter: {
    resolve: (info: ModuleInfo) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
  private readonly expectedHardwareId?: string;

  constructor(expectedHardwareId?: string) {
    super();
    this.expectedHardwareId = expectedHardwareId;
  }

  get supported(): boolean {
    return webSerialSupported();
  }

  protected get openState(): boolean {
    return Boolean(this.port && this.writer && !this.closing);
  }

  /** Ранее разрешённые браузером порты (без системного окна выбора). */
  async listKnownPorts(): Promise<SerialPortLike[]> {
    const api = serialApi();
    if (!api) return [];
    try {
      return await api.getPorts();
    } catch {
      return [];
    }
  }

  /** Запрашивает порт у пользователя (жест пользователя обязателен). */
  async requestPort(): Promise<SerialPortLike> {
    const api = serialApi();
    if (!api) {
      throw new ModuleTransportError(
        'Web Serial недоступен: откройте сайт в Chrome/Edge на компьютере по HTTPS или localhost.',
        'unsupported',
      );
    }
    return api.requestPort();
  }

  /** Открыть порт с запросом у пользователя. */
  async open(): Promise<ModuleInfo> {
    const port = await this.requestPort();
    return this.openPort(port);
  }

  /**
   * Автовосстановление без окна выбора порта: перебирает уже разрешённые
   * порты и ищет совпадение по hardwareId. Ничего не запрашивает.
   */
  async openKnown(hardwareId?: string, timeoutMs = 3000): Promise<ModuleInfo | null> {
    if (!this.supported) return null;
    const ports = await this.listKnownPorts();
    if (!ports.length) return null;
    const expected = (hardwareId ?? this.expectedHardwareId ?? '').toLowerCase();
    let first: ModuleInfo | null = null;
    for (const port of ports) {
      try {
        const info = await this.openPort(port, timeoutMs);
        if (!expected) return info;
        if (info.hardwareId.toLowerCase() === expected) return info;
        first = first ?? info;
        await this.close();
      } catch {
        await this.close().catch(() => undefined);
      }
    }
    // Сохранённый модуль не найден — не подключаемся к чужому порту.
    if (expected) return null;
    return first;
  }

  private async openPort(port: SerialPortLike, timeoutMs = USB_INFO_TIMEOUT_MS): Promise<ModuleInfo> {
    if (this.openState) await this.close();
    this.closing = false;
    this.disconnected = false;
    this.decoder = new FrameDecoder();
    this.info = null;
    this.lastHelloError = null;

    try {
      await port.open({ baudRate: 115200, bufferSize: 4096 });
    } catch (error) {
      throw new ModuleTransportError(
        `Не удалось открыть USB-порт: ${errorMessage(error)}. ` +
          'Закройте Arduino IDE/PlatformIO и проверьте кабель.',
        'io',
      );
    }

    this.port = port;
    const writable = port.writable;
    if (!writable) {
      await this.close();
      throw new ModuleTransportError('USB-порт открыт, но запись недоступна.', 'io');
    }
    this.writer = writable.getWriter();
    this.startReadLoop(port);

    // Открытие порта может перезагрузить ESP32 — даём ему подняться.
    await delay(300);
    if (this.closing) throw new ModuleTransportError('USB-порт закрыт во время подключения.', 'closed');
    try {
      await port.setSignals?.({ dataTerminalReady: false, requestToSend: false });
    } catch {
      /* setSignals поддерживается не везде — не критично */
    }

    try {
      await this.sendFrame(FrameType.HELLO, encodeJson(helloPayload('web', this.expectedHardwareId)));
    } catch (error) {
      await this.close().catch(() => undefined);
      throw new ModuleTransportError(`Не удалось отправить HELLO по USB: ${errorMessage(error)}`, 'io');
    }

    // Первый HELLO мог прийти до готовности модуля — повторяем до INFO.
    this.startHelloRetry();
    try {
      const info = await this.waitInfo(Math.max(timeoutMs, USB_INFO_TIMEOUT_MS));
      this.emitInfo(info);
      return info;
    } catch (error) {
      await this.close().catch(() => undefined);
      throw error;
    } finally {
      this.stopHelloRetry();
    }
  }

  /** Повтор HELLO каждую секунду, пока не пришёл INFO (максимум 8 с). */
  private startHelloRetry(): void {
    this.stopHelloRetry();
    const startedAt = Date.now();
    this.helloTimer = setInterval(() => {
      if (this.closing || this.info || Date.now() - startedAt >= USB_INFO_TIMEOUT_MS) {
        this.stopHelloRetry();
        return;
      }
      void this.sendFrame(
        FrameType.HELLO,
        encodeJson(helloPayload('web', this.expectedHardwareId)),
      )
        .then(() => {
          this.lastHelloError = null;
        })
        .catch((error: unknown) => {
          this.lastHelloError = error instanceof Error ? error : new Error(String(error));
        });
    }, USB_HELLO_RETRY_MS);
  }

  private stopHelloRetry(): void {
    if (!this.helloTimer) return;
    clearInterval(this.helloTimer);
    this.helloTimer = null;
  }

  private startReadLoop(port: SerialPortLike): void {
    const readable = port.readable;
    if (!readable) {
      void this.close();
      return;
    }
    const reader = readable.getReader();
    this.reader = reader;
    void (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value?.length) this.handleChunk(value);
        }
      } catch {
        /* порт выдернули — ниже сообщим о разрыве */
      } finally {
        if (!this.closing) this.emitDisconnect();
      }
    })();
  }

  private handleChunk(chunk: Uint8Array): void {
    const frames = this.decoder.push(chunk);
    for (const frame of frames) this.handleFrame(frame);
  }

  private handleFrame(frame: DecodedFrame): void {
    switch (frame.type) {
      case FrameType.INFO: {
        const parsed = parseModuleInfo(frame.payload);
        if (parsed) {
          const info = normalizeInfo(parsed);
          this.emitInfo(info);
          this.stopHelloRetry();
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
        if (message) this.emitEnvelope(message);
        break;
      }
      case FrameType.STATUS: {
        this.mergeStatus(frame.payload);
        break;
      }
      case FrameType.PING: {
        void this.sendFrame(FrameType.PONG, encodeJson({ v: 1, kind: 'status' })).catch(() => undefined);
        break;
      }
      default:
        break;
    }
  }

  private mergeStatus(payload: Uint8Array): void {
    if (!this.info) return;
    const raw = (() => {
      try {
        return JSON.parse(new TextDecoder().decode(payload)) as Record<string, unknown>;
      } catch {
        return null;
      }
    })();
    if (!raw || typeof raw !== 'object') return;
    this.emitInfo({
      ...this.info,
      attached: raw.attached === true || Number(raw.attached) === 1 ? true : this.info.attached,
      queue: Number.isFinite(Number(raw.queue)) ? Number(raw.queue) : this.info.queue,
      rssi: Number.isFinite(Number(raw.rssi)) ? Number(raw.rssi) : this.info.rssi,
      battery: Number.isFinite(Number(raw.battery)) ? Number(raw.battery) : this.info.battery,
      meshRole: typeof raw.meshRole === 'string' ? raw.meshRole : this.info.meshRole,
      firmware: typeof raw.firmware === 'string' ? raw.firmware : this.info.firmware,
      gateway: raw.gateway === true || Number(raw.gateway) === 1 ? true : this.info.gateway,
      neighbors: raw.neighbors != null && Number.isFinite(Number(raw.neighbors))
        ? Math.max(0, Math.trunc(Number(raw.neighbors)))
        : this.info.neighbors,
      border: raw.border === true || Number(raw.border) === 1 ? true : this.info.border,
    });
  }

  private waitInfo(timeoutMs: number, cause?: Error): Promise<ModuleInfo> {
    if (this.info) return Promise.resolve(this.info);
    return new Promise<ModuleInfo>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.infoWaiter = null;
        const reason = cause ?? this.lastHelloError ?? undefined;
        reject(
          new ModuleTransportError(
            `Модуль не ответил на HELLO за ${Math.round(timeoutMs / 1000)} с. ` +
              'Проверьте питание, кабель и что прошивка поддерживает USB-протокол.' +
              (reason ? ` Причина: ${reason.message}` : ''),
            'timeout',
          ),
        );
      }, timeoutMs);
      this.infoWaiter = { resolve, reject, timer };
    });
  }

  private async sendFrame(type: number, payload: Uint8Array): Promise<void> {
    const writer = this.writer;
    if (!writer || !this.port) {
      throw new ModuleTransportError('USB-порт не открыт.', 'closed');
    }
    const frame = encodeFrame(type, payload);
    // Последовательная очередь: Web Serial не любит параллельные write.
    this.writeChain = this.writeChain
      .catch(() => undefined)
      .then(() => writer.write(frame));
    await this.writeChain;
  }

  async sendEnvelope(chatId: string, envelope: unknown): Promise<void> {
    if (!this.isOpen) throw new ModuleTransportError('USB-порт не открыт.', 'closed');
    await this.sendFrame(
      FrameType.DATA_UP,
      encodeJson({ v: 1, kind: 'envelope', direction: 'up', chatId, envelope }),
    );
  }

  /** SET_CONFIG: SSID/пароль роутера уходят шлюзу, в логи не пишутся. */
  async sendConfig(config: ModuleWifiConfig): Promise<void> {
    if (!this.isOpen) throw new ModuleTransportError('USB-порт не открыт.', 'closed');
    await this.sendFrame(
      FrameType.SET_CONFIG,
      encodeJson(configPayload(config.wifiSsid, config.wifiPassword)),
    );
  }

  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    this.stopHelloRetry();
    if (this.infoWaiter) {
      clearTimeout(this.infoWaiter.timer);
      this.infoWaiter.reject(new ModuleTransportError('Подключение закрыто.', 'closed'));
      this.infoWaiter = null;
    }
    this.decoder.dispose();
    this.info = null;

    try {
      await this.reader?.cancel();
    } catch {
      /* already released */
    }
    this.reader = null;

    try {
      this.writer?.releaseLock?.();
    } catch {
      /* ignore */
    }
    this.writer = null;

    const port = this.port;
    this.port = null;
    if (port) {
      try {
        await port.close();
      } catch {
        /* порт мог быть уже закрыт системой */
      }
    }
  }
}

/* ------------------------------------------------------ Web Bluetooth ---- */

interface BluetoothCharacteristicLike {
  value?: DataView | null;
  writeValue(value: BufferSource): Promise<void>;
  writeValueWithoutResponse?(value: BufferSource): Promise<void>;
  startNotifications(): Promise<BluetoothCharacteristicLike>;
  stopNotifications?(): Promise<BluetoothCharacteristicLike>;
  addEventListener(type: string, listener: (event: { target?: { value?: DataView | null } }) => void): void;
  removeEventListener?(type: string, listener: (event: unknown) => void): void;
}

interface BluetoothServiceLike {
  getCharacteristic(uuid: string): Promise<BluetoothCharacteristicLike>;
}

interface BluetoothServerLike {
  connected: boolean;
  connect(): Promise<BluetoothServerLike>;
  disconnect(): void;
  getPrimaryService(uuid: string): Promise<BluetoothServiceLike>;
}

export interface WebBluetoothDeviceLike {
  id?: string;
  name?: string | null;
  gatt?: BluetoothServerLike;
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
}

interface BluetoothLike {
  requestDevice(options: {
    filters?: Array<Record<string, unknown>>;
    optionalServices?: string[];
    acceptAllDevices?: boolean;
  }): Promise<WebBluetoothDeviceLike>;
  getDevices?(): Promise<WebBluetoothDeviceLike[]>;
}

function bluetoothApi(): BluetoothLike | null {
  if (typeof navigator === 'undefined') return null;
  const api = (navigator as unknown as { bluetooth?: BluetoothLike }).bluetooth;
  return api && typeof api.requestDevice === 'function' ? api : null;
}

export function webBluetoothSupported(): boolean {
  return bluetoothApi() !== null;
}

/** Запрос BLE-устройства с фильтром по сервису a5c0 (жест пользователя). */
export async function scanWebBluetooth(): Promise<WebBluetoothDeviceLike> {
  const api = bluetoothApi();
  if (!api) {
    throw new ModuleTransportError(
      'Web Bluetooth недоступен. На iOS Safari его нет — используйте нативное приложение; ' +
        'на Android откройте Chrome по HTTPS.',
      'unsupported',
    );
  }
  return api.requestDevice({
    filters: [{ services: [BLE_UUIDS.service] }],
    optionalServices: [BLE_UUIDS.service],
  });
}

/** BLE-транспорт поверх Web Bluetooth (Chrome/Edge, Android Chrome). */
export class WebBluetoothModuleTransport extends BaseModuleConnection {
  readonly kind: ConnectionKind = 'ble';
  private device: WebBluetoothDeviceLike | null = null;
  private server: BluetoothServerLike | null = null;
  private tx: BluetoothCharacteristicLike | null = null;
  private rx: BluetoothCharacteristicLike | null = null;
  private statusChar: BluetoothCharacteristicLike | null = null;
  private decoder = new FrameDecoder();
  /** KMesh_v1 идёт по тому же GATT: INFO с правами, вход на модуль и весь обмен с сетью. */
  private v1Decoder = new ClientFrameDecoder();
  private readonly access = new AccessSession();
  private readonly rawHandlers = new Set<(chunk: Uint8Array) => void>();
  private writeChain: Promise<unknown> = Promise.resolve();
  private chunkSize = 180;
  private closing = false;
  private infoWaiter: {
    resolve: (info: ModuleInfo) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  readonly rawLink = {
    send: (bytes: Uint8Array) =>
      this.writeBytes(bytes).then(
        () => true,
        () => false,
      ),
    onData: (callback: (chunk: Uint8Array) => void) => {
      this.rawHandlers.add(callback);
      return () => {
        this.rawHandlers.delete(callback);
      };
    },
  };

  get accessReason(): number {
    return this.access.result?.reason ?? 0;
  }

  /** Войти ещё раз: появилось новое разрешение владельца. */
  async reauthenticate(): Promise<ModuleInfo | null> {
    if (this.info) await this.authenticate(this.info);
    return this.info;
  }

  private async authenticate(info: ModuleInfo): Promise<void> {
    const outcome = await this.access.run(info, (frame) => this.writeBytes(frame)).catch(() => 'no-answer' as const);
    if (outcome !== 'done' && outcome !== 'unsupported') console.warn('[kmesh]', 'module login', outcome);
  }

  private readonly onGattDisconnected = () => {
    if (!this.closing) this.emitDisconnect();
  };

  get supported(): boolean {
    return webBluetoothSupported();
  }

  protected get openState(): boolean {
    return Boolean(this.server?.connected && this.tx && !this.closing);
  }

  async open(): Promise<ModuleInfo> {
    const device = await scanWebBluetooth();
    return this.openDeviceInternal(device);
  }

  /** Автовосстановление: Chrome умеет отдавать ранее разрешённые устройства. */
  async openKnown(hardwareId?: string, timeoutMs = 3000): Promise<ModuleInfo | null> {
    const api = bluetoothApi();
    if (!api?.getDevices) return null;
    try {
      const devices = await api.getDevices();
      if (!devices.length) return null;
      const expected = (hardwareId ?? '').toLowerCase();
      const sorted = expected
        ? [...devices].sort((a, b) => Number((b.id ?? '').includes(expected)) - Number((a.id ?? '').includes(expected)))
        : devices;
      for (const device of sorted.slice(0, 4)) {
        try {
          const info = await this.openDeviceInternal(device, timeoutMs);
          if (!expected || info.hardwareId.toLowerCase() === expected) return info;
          await this.close();
        } catch {
          await this.close().catch(() => undefined);
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  private async openDeviceInternal(device: WebBluetoothDeviceLike, timeoutMs = BLE_INFO_TIMEOUT_MS): Promise<ModuleInfo> {
    if (this.openState) await this.close();
    this.closing = false;
    this.disconnected = false;
    this.decoder = new FrameDecoder();
    this.v1Decoder = new ClientFrameDecoder();
    this.access.reset();
    this.writeChain = Promise.resolve();
    this.chunkSize = 180;
    this.info = null;
    this.device = device;

    if (!device.gatt) {
      throw new ModuleTransportError('Устройство не поддерживает GATT.', 'unsupported');
    }
    try {
      this.server = await device.gatt.connect();
      const service = await this.server.getPrimaryService(BLE_UUIDS.service);
      this.tx = await service.getCharacteristic(BLE_UUIDS.tx);
      this.rx = await service.getCharacteristic(BLE_UUIDS.rx);
      this.statusChar = await service.getCharacteristic(BLE_UUIDS.status).catch(() => null);

      await this.tx.startNotifications();
      this.tx.addEventListener('characteristicvaluechanged', this.onRxValue);
      if (this.statusChar) {
        await this.statusChar.startNotifications().catch(() => undefined);
        this.statusChar.addEventListener('characteristicvaluechanged', this.onStatusValue);
      }
      device.addEventListener?.('gattserverdisconnected', this.onGattDisconnected);
    } catch (error) {
      await this.close().catch(() => undefined);
      throw new ModuleTransportError(
        `Не удалось подключиться по Bluetooth: ${error instanceof Error ? error.message : String(error)}`,
        'io',
      );
    }

    // iOS/Edge могут потерять первый HELLO после включения notifications.
    let helloError: Error | null = null;
    for (let attempt = 0; attempt < HELLO_ATTEMPTS; attempt += 1) {
      if (this.info || this.closing) break;
      if (attempt > 0) await delay(HELLO_RETRY_DELAY_MS);
      if (this.info || this.closing) break;
      try {
        await this.writeFrame(FrameType.HELLO, encodeJson(helloPayload('web-ble')));
        helloError = null;
      } catch (error) {
        helloError = error instanceof Error ? error : new Error(String(error));
        if (this.closing) break;
      }
    }
    const info = await this.waitInfo(Math.max(timeoutMs, BLE_INFO_TIMEOUT_MS), helloError ?? undefined).catch(
      async (error: unknown) => {
        await this.close().catch(() => undefined);
        throw error;
      },
    );
    this.publishInfo(info);
    await this.authenticate(info);
    return this.info ?? info;
  }

  /** Старый короткий INFO прав не содержит: сохраняем то, что модуль уже сообщил. */
  private publishInfo(next: ModuleInfo): void {
    const result = this.access.result;
    this.emitInfo({
      ...next,
      access: result?.level ?? next.access ?? this.info?.access,
      isPublic: next.isPublic ?? result?.isPublic ?? this.info?.isPublic,
      clients: next.clients ?? this.info?.clients,
      maxClients: next.maxClients ?? this.info?.maxClients,
      guests: next.guests ?? this.info?.guests,
      requests: next.requests ?? this.info?.requests,
      relay: next.relay ?? this.info?.relay,
      build: next.build ?? this.info?.build,
      chip: next.chip ?? this.info?.chip,
    });
  }

  private trafficHint(): { hardwareId?: string; bleMod6?: string } {
    return this.info ? { hardwareId: this.info.hardwareId, bleMod6: this.info.bleMod6 } : {};
  }

  private readonly onRxValue = (event: { target?: { value?: DataView | null } }) => {
    const view = event.target?.value;
    if (!view) return;
    const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    // Koin-счётчик: байты TX до разбора кадров (см. trafficReport.ts).
    if (bytes.byteLength) recordTrafficBytes('down', bytes.byteLength, this.trafficHint());
    for (const handler of this.rawHandlers) {
      try {
        handler(bytes.slice());
      } catch {
        /* подписчик не должен ломать приём */
      }
    }
    for (const frame of this.decoder.push(bytes)) this.handleFrame(frame);
    for (const frame of this.v1Decoder.push(bytes)) {
      if (this.access.handle(frame.type, frame.payload) && this.info) this.publishInfo(this.info);
      if (frame.type !== ClientFrameType.INFO) continue;
      const info = moduleInfoFromV1(frame.payload, this.info?.battery);
      if (!info) continue;
      const granted = this.access.result;
      if (granted && info.access) this.access.result = { ...granted, level: info.access, isPublic: Boolean(info.isPublic) };
      this.publishInfo(info);
      this.resolveInfo(info);
    }
  };

  private resolveInfo(info: ModuleInfo): void {
    if (!this.infoWaiter) return;
    clearTimeout(this.infoWaiter.timer);
    this.infoWaiter.resolve(info);
    this.infoWaiter = null;
  }

  private readonly onStatusValue = (event: { target?: { value?: DataView | null } }) => {
    const view = event.target?.value;
    if (!view) return;
    const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    this.mergeStatus(bytes);
  };

  private handleFrame(frame: DecodedFrame): void {
    switch (frame.type) {
      case FrameType.INFO: {
        const parsed = parseModuleInfo(frame.payload);
        if (parsed) {
          const info = normalizeInfo(parsed);
          this.publishInfo(info);
          this.resolveInfo(info);
        }
        break;
      }
      case FrameType.DATA_DOWN: {
        const message = parseEnvelope(frame.payload);
        if (message) this.emitEnvelope(message);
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
    this.emitInfo({
      ...this.info,
      attached: raw.attached === true || Number(raw.attached) === 1 ? true : this.info.attached,
      queue: Number.isFinite(Number(raw.queue)) ? Number(raw.queue) : this.info.queue,
      rssi: Number.isFinite(Number(raw.rssi)) ? Number(raw.rssi) : this.info.rssi,
      battery: Number.isFinite(Number(raw.battery)) ? Number(raw.battery) : this.info.battery,
      gateway: raw.gateway === true || Number(raw.gateway) === 1 ? true : this.info.gateway,
      neighbors: raw.neighbors != null && Number.isFinite(Number(raw.neighbors))
        ? Math.max(0, Math.trunc(Number(raw.neighbors)))
        : this.info.neighbors,
      border: raw.border === true || Number(raw.border) === 1 ? true : this.info.border,
    });
  }

  private waitInfo(timeoutMs: number, cause?: Error): Promise<ModuleInfo> {
    if (this.info) return Promise.resolve(this.info);
    return new Promise<ModuleInfo>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.infoWaiter = null;
        reject(
          new ModuleTransportError(
            `Модуль не ответил по Bluetooth за ${Math.round(timeoutMs / 1000)} с. ` +
              'Поднесите его ближе и переподключитесь.' +
              (cause ? ` Причина: ${cause.message}` : ''),
            'timeout',
          ),
        );
      }, timeoutMs);
      this.infoWaiter = { resolve, reject, timer };
    });
  }

  private writeFrame(type: number, payload: Uint8Array): Promise<void> {
    return this.writeBytes(encodeFrame(type, payload));
  }

  /** Записи строго по очереди: Web Bluetooth не терпит параллельных GATT-операций, а куски кадров нельзя мешать. */
  private writeBytes(frame: Uint8Array): Promise<void> {
    const run = async (): Promise<void> => {
      const target = this.rx;
      if (!target) throw new ModuleTransportError('Bluetooth-характеристика записи недоступна.', 'closed');
      for (let offset = 0; offset < frame.length; ) {
        const chunk = frame.slice(offset, offset + this.chunkSize);
        try {
          await target.writeValue(chunk);
          // Koin-счётчик: только фактически записанные куски GATT.
          recordTrafficBytes('up', chunk.length, this.trafficHint());
          offset += chunk.length;
        } catch (error) {
          /* Длинную запись принимают не все стеки: дальше шлём по 20 байт. */
          if (this.chunkSize <= 20) throw error;
          this.chunkSize = 20;
        }
      }
    };
    const next = this.writeChain.then(run, run);
    this.writeChain = next.catch(() => undefined);
    return next;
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

  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    if (this.infoWaiter) {
      clearTimeout(this.infoWaiter.timer);
      this.infoWaiter.reject(new ModuleTransportError('Подключение закрыто.', 'closed'));
      this.infoWaiter = null;
    }
    this.decoder.dispose();
    this.v1Decoder.reset();
    this.access.reset();
    this.info = null;
    this.device?.removeEventListener?.('gattserverdisconnected', this.onGattDisconnected);
    try {
      this.tx?.removeEventListener?.('characteristicvaluechanged', this.onRxValue as unknown as (event: unknown) => void);
      this.statusChar?.removeEventListener?.('characteristicvaluechanged', this.onStatusValue as unknown as (event: unknown) => void);
    } catch {
      /* ignore */
    }
    try {
      await this.rx?.stopNotifications?.();
      await this.statusChar?.stopNotifications?.();
    } catch {
      /* ignore */
    }
    try {
      this.server?.disconnect();
    } catch {
      /* ignore */
    }
    this.server = null;
    this.tx = null;
    this.rx = null;
    this.statusChar = null;
    this.device = null;
  }
}

/* ---------------------------------------------------------- фабрика ----- */

/**
 * Выбирает транспорт под платформу. В web-бандле доступны USB и BLE;
 * на нативе этот файл не используется (см. transport.native.ts).
 */
export function getModuleTransport(kind: ConnectionKind = 'usb'): ModuleConnection {
  if (kind === 'ble') return new WebBluetoothModuleTransport();
  return new WebSerialModuleTransport();
}

/** Несколько модулей одновременно держит только приложение для телефона: браузер показывает выбор устройства на каждое. */
export interface ScannedModuleInfo {
  id: string;
  name: string;
  rssi: number;
  adv?: { isPublic: boolean; guests: boolean; requests: boolean; free: number };
}
export function createBleTransport(): (ModuleConnection & { scanAll?(ms?: number): Promise<ScannedModuleInfo[]>; reauthenticate?(): Promise<ModuleInfo | null> }) | null {
  return null;
}
export function releaseBleTransport(_transport: ModuleConnection): void {
  /* в браузере одно подключение */
}
