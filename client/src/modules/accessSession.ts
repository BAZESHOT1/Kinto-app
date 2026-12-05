/**
 * Вход на модуль по пропуску Hub: общий для телефона (react-native-ble-plx) и браузера (Web Bluetooth).
 * Транспорт отдаёт сюда кадры AUTH_CHALLENGE и AUTH_RESULT и даёт функцию записи.
 *
 * Без входа личный модуль отключает клиента через 25 секунд, поэтому каждый BLE-транспорт обязан пройти этот обмен.
 */
import { ClientFrameType, encodeClientFrame } from '../kmesh/v1/protocol';
import { authAnswer, authBegin, parseAuthResult, type AccessResult } from './access';

export type AccessOutcome = 'done' | 'unsupported' | 'no-pass' | 'no-answer';

const CHALLENGE_MS = 5000;
const RESULT_MS = 15_000;

export class AccessSession {
  /** Последнее решение модуля об уровне доступа. */
  result: AccessResult | null = null;
  private challenge: ((payload: Uint8Array) => void) | null = null;
  private answered: ((result: AccessResult) => void) | null = null;
  private seq = 0x4000;

  /** Кадр от модуля. Возвращает новое решение о доступе, если это оно. */
  handle(type: number, payload: Uint8Array): AccessResult | null {
    if (type === ClientFrameType.AUTH_CHALLENGE) this.challenge?.(payload);
    if (type !== ClientFrameType.AUTH_RESULT) return null;
    const result = parseAuthResult(payload);
    if (!result) return null;
    this.result = result;
    // «Нужен вход» модуль присылает и сам, пока наш ответ ещё в пути: на слабой связи это не отказ, ждём решения дальше.
    if (!(result.level === 'none' && result.reason === 1)) this.answered?.(result);
    return result;
  }

  reset(): void {
    this.result = null;
    this.challenge = null;
    this.answered = null;
  }

  async run(
    info: { firmware: string; bleMod6?: string; hardwareId: string },
    write: (frame: Uint8Array) => Promise<unknown>,
  ): Promise<AccessOutcome> {
    const [major, minor] = info.firmware.split('.').map(Number);
    /* Прошивки до 1.6 о входе не знают — с ними всё как раньше. */
    if (!(major > 1 || (major === 1 && minor >= 6))) return 'unsupported';
    const mod6 = (info.bleMod6 ?? info.hardwareId.slice(-6)).toLowerCase();
    const begin = await authBegin();
    if (!begin) return 'no-pass';
    const send = (type: number, payload: Uint8Array) => write(encodeClientFrame(type, payload, this.seq++ & 0xffff));

    let challenge: Uint8Array | null = null;
    /* Первый кадр может потеряться сразу после подписки на уведомления: пробуем дважды. */
    for (let attempt = 0; attempt < 2 && !challenge; attempt += 1) {
      const waiting = this.wait<Uint8Array>((fn) => {
        this.challenge = fn;
      }, CHALLENGE_MS);
      await send(ClientFrameType.AUTH_BEGIN, begin.payload);
      challenge = await waiting;
    }
    if (!challenge || challenge.length < 18) return 'no-answer';
    const answer = await authAnswer(mod6, challenge.slice(2, 18), begin.nonce);
    if (!answer) return 'no-pass';
    const waiting = this.wait<AccessResult>((fn) => {
      this.answered = fn;
    }, RESULT_MS);
    await send(ClientFrameType.AUTH, answer);
    return (await waiting) ? 'done' : 'no-answer';
  }

  private wait<T>(set: (fn: ((value: T) => void) | null) => void, ms: number): Promise<T | null> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        set(null);
        resolve(null);
      }, ms);
      set((value) => {
        clearTimeout(timer);
        set(null);
        resolve(value);
      });
    });
  }
}
