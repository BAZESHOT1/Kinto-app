/**
 * Проверка веб-транспорта Bluetooth на имитации модуля: INFO, вход по пропуску и приём бинарного протокола.
 * Настоящие transport.web.ts, access.ts и кодеки; заменены только сеть, хранилище и Web Bluetooth.
 */
import { build } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, '.tmp', 'web-ble-test.mjs');
mkdirSync(dirname(out), { recursive: true });

const stubs = {
  'data/api': `import { p256 } from '@noble/curves/p256';
    export const getSession = () => ({ userId: 'u1', deviceId: 'device-1' });
    export const api = { kmeshAccessPass: async (pub) => ({ ok: true, grants: [],
      pass: { prefix: 'aabbccdd', netId: 7, keyId: 9, pub, iat: 1, exp: 4000000000, sig: '00'.repeat(64) } }) };`,
  'crypto/storage': `const m = new Map(); export const kv = { get: async (k) => m.get(k) ?? null, set: async (k, v) => void m.set(k, v) };`,
  'crypto/random': `import { webcrypto } from 'node:crypto'; export const randomBytes = (n) => webcrypto.getRandomValues(new Uint8Array(n));`,
  'call/meshLinkState': `export const setMeshLinkState = () => {}; export const meshLoads = () => ({});`,
};

await build({
  stdin: {
    resolveDir: root,
    loader: 'ts',
    contents: `
      export { WebBluetoothModuleTransport } from './src/modules/transport.web';
      export { FrameType, encodeFrame, encodeJson } from './src/modules/protocol';
      export { ClientFrameDecoder, ClientFrameType, encodeClientFrame } from './src/kmesh/v1/protocol';
      export { p256 } from '@noble/curves/p256';
      export { sha256 } from '@noble/hashes/sha2';`,
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: out,
  logLevel: 'error',
  plugins: [
    {
      name: 'stubs',
      setup(b) {
        b.onResolve({ filter: /(data\/api|crypto\/storage|crypto\/random|call\/meshLinkState)$/ }, (a) => ({
          path: Object.keys(stubs).find((k) => a.path.endsWith(k)),
          namespace: 'stub',
        }));
        b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({
          contents: stubs[a.path],
          loader: 'js',
          resolveDir: root,
        }));
      },
    },
  ],
});

const m = await import(pathToFileURL(out).href);
let failed = 0;
const ok = (cond, text) => {
  console.log(cond ? 'ok  ' : 'FAIL', text);
  if (!cond) failed += 1;
};

/* Имитация модуля: отвечает на старый HELLO и проверяет вход так же, как прошивка. */
const decoder = new m.ClientFrameDecoder();
const moduleNonce = new Uint8Array(16).fill(5);
let peerNonce = null;
let verdict = null;
let notify = null;
let writes = 0;
let busy = false;
let overlapped = false;
const emit = (bytes) => setTimeout(() => notify({ target: { value: new DataView(bytes.slice().buffer) } }), 5);
const v3 = (type, payload) => emit(m.encodeClientFrame(type, payload, 1));
const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const rx = {
  async writeValue(chunk) {
    if (busy) overlapped = true;
    busy = true;
    await new Promise((r) => setTimeout(r, 1));
    busy = false;
    writes += 1;
    const bytes = new Uint8Array(chunk);
    if (bytes[0] === 0xa5 && bytes[1] === 0x5a && bytes[3] === m.FrameType.HELLO) {
      emit(
        m.encodeFrame(
          m.FrameType.INFO,
          m.encodeJson({
            v: 1,
            kind: 'info',
            hardwareId: 'esp32-50787d8fd5c0',
            nodeId: 11,
            role: 'wearable',
            firmware: '1.8.1',
            bleMod6: '8fd5c0',
            attached: true,
          }),
        ),
      );
    }
    for (const frame of decoder.push(bytes)) {
      if (frame.type === m.ClientFrameType.AUTH_BEGIN) {
        peerNonce = frame.payload.slice(5, 21);
        const challenge = new Uint8Array(18);
        challenge[0] = 1;
        challenge.set(moduleNonce, 2);
        v3(m.ClientFrameType.AUTH_CHALLENGE, challenge);
      }
      if (frame.type === m.ClientFrameType.AUTH) {
        const p = frame.payload;
        const pub = p.slice(1 + 24, 1 + 24 + 33);
        const sigLen = p[1 + 57];
        const proof = p.slice(1 + 58 + sigLen, 1 + 58 + sigLen + 64);
        const digest = m.sha256(
          new Uint8Array([...ascii('KLINTO-AUTH1'), ...ascii('8fd5c0'), ...moduleNonce, ...peerNonce]),
        );
        verdict = m.p256.verify(proof, digest, pub);
        v3(m.ClientFrameType.AUTH_RESULT, Uint8Array.of(1, verdict ? 2 : 0, verdict ? 0 : 5, 0, 1, 6));
      }
    }
  },
};
const characteristic = {
  async startNotifications() {
    return this;
  },
  addEventListener: (_t, listener) => {
    notify = listener;
  },
  removeEventListener: () => {},
};
const status = { ...characteristic, addEventListener: () => {} };
const device = {
  id: 'x',
  gatt: {
    connected: false,
    async connect() {
      this.connected = true;
      return this;
    },
    disconnect() {
      this.connected = false;
    },
    async getPrimaryService() {
      let n = 0;
      return { getCharacteristic: async () => [characteristic, rx, status][n++] };
    },
  },
};
Object.defineProperty(globalThis, 'navigator', {
  value: { bluetooth: { requestDevice: async () => device } },
  configurable: true,
});

const transport = new m.WebBluetoothModuleTransport();
const info = await transport.open();
ok(verdict === true, 'модуль принял подпись браузера');
ok(info.access === 'owner', `после входа доступ владельца (получено: ${info.access})`);
let raw = 0;
transport.rawLink.onData(() => (raw += 1));
ok(
  await transport.rawLink.send(m.encodeClientFrame(m.ClientFrameType.PING, new Uint8Array(400), 2)),
  'бинарный кадр уходит в модуль',
);
const info2 = m.encodeJson({
  nodeId: 11,
  role: 0,
  firmware: '1.8.1',
  bleMod6: '8fd5c0',
  acc: 2,
  ap: 0,
  cn: 1,
  cx: 6,
  gateway: true,
});
v3(m.ClientFrameType.INFO, info2);
await new Promise((r) => setTimeout(r, 30));
ok(raw > 0, 'приём бинарного протокола доходит до kMesh');
ok(
  transport.info.gateway === true && transport.info.maxClients === 6 && transport.info.access === 'owner',
  'INFO с правами применён',
);
await Promise.all(
  [1, 2, 3].map((i) =>
    transport.rawLink.send(m.encodeClientFrame(m.ClientFrameType.PING, new Uint8Array(500), 10 + i)),
  ),
);
ok(!overlapped && writes > 8, 'записи в характеристику не накладываются');
await transport.close();
process.exit(failed ? 1 : 0);
