/**
 * Host-тест async-отправки kMesh: отправка обязана ждать фактической записи
 * кадра в модуль и возвращать отказ (а не «успех») при обрыве канала.
 * Запуск:
 *   npx esbuild scripts/test-mesh-send.ts --bundle --platform=node --format=cjs --outfile=.tmp/mesh-send-test.cjs
 *   node .tmp/mesh-send-test.cjs
 */
import assert from 'node:assert';
import {
  sendKmeshDataPayloadAsync,
  sendKmeshPeerPayloadAsync,
  setActiveKMeshV1,
} from '../src/kmesh/v1/runtime';

async function run(): Promise<void> {
  let writes = 0;
  let release: (() => void) | null = null;
  setActiveKMeshV1({
    sendDataPayload: async () => {
      writes += 1;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return true;
    },
  } as never);

  let resolved: boolean | null = null;
  const pending = sendKmeshDataPayloadAsync(new Uint8Array([1, 2, 3])).then((ok) => {
    resolved = ok;
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.strictEqual(writes, 1, 'кадр должен уйти в запись сразу');
  assert.strictEqual(resolved, null, 'нельзя резолвить успех до завершения BLE-записи');
  release!();
  await pending;
  assert.strictEqual(resolved, true, 'успех после фактической записи');

  setActiveKMeshV1({ sendDataPayload: async () => false } as never);
  assert.strictEqual(await sendKmeshPeerPayloadAsync(new Uint8Array([4])), false, 'отказ записи пробрасывается');

  setActiveKMeshV1(null);
  assert.strictEqual(await sendKmeshDataPayloadAsync(new Uint8Array([5])), false, 'без клиента — отказ');

  console.log('kMesh async send: OK');
}

void run().catch((error) => {
  console.error(error);
  process.exit(1);
});
