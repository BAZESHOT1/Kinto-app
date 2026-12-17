/**
 * Host-smoke чистой логики адаптивного kMesh-окна (без RN и устройства):
 *   npx esbuild scripts/test-mesh-adaptive.ts --bundle --platform=node --format=cjs --outfile=.tmp/mesh-adaptive-test.cjs
 *   node .tmp/mesh-adaptive-test.cjs
 * (Node 22+ умеет и напрямую: node scripts/test-mesh-adaptive.ts)
 */
import assert from 'node:assert';
import {
  average,
  backoffDelayMs,
  MESH_PRIORITY,
  MESH_WINDOW_MAX,
  MESH_WINDOW_MIN,
  nextWindow,
  priorityForPath,
  shouldPauseBulk,
  successRate,
} from '../src/modules/meshAdaptive';

// --- окно -----------------------------------------------------------------
assert.equal(nextWindow(2, 1), 3, 'высокая доля успеха растит окно');
assert.equal(nextWindow(4, 1), MESH_WINDOW_MAX, 'окно не выше максимума');
assert.equal(nextWindow(2, 0.2), 1, 'плохая доля успеха режет окно');
assert.equal(nextWindow(1, 0.2), MESH_WINDOW_MIN, 'окно не ниже минимума');
assert.equal(nextWindow(2, 0.8), 2, 'гистерезис: середина окно не двигает');
assert.equal(nextWindow(4, 1, 20_000), 2, 'высокий RTT не даёт окну расти выше 2');
assert.equal(nextWindow(1, 1, 0), 2, 'быстрый канал растёт с 1');

// --- backoff --------------------------------------------------------------
assert.equal(backoffDelayMs(0, MESH_PRIORITY.high), 0);
assert.equal(backoffDelayMs(1, MESH_PRIORITY.high), 0);
const high2 = backoffDelayMs(2, MESH_PRIORITY.high, () => 0.5);
const high4 = backoffDelayMs(4, MESH_PRIORITY.high, () => 0.5);
assert.ok(high4 > high2, 'пауза растёт с серией неудач');
assert.ok(backoffDelayMs(6, MESH_PRIORITY.high, () => 1) <= 3_000, 'потолок HIGH — 3 с');
assert.ok(backoffDelayMs(6, MESH_PRIORITY.low, () => 1) <= 30_000, 'потолок LOW — 30 с');
const jitterLo = backoffDelayMs(5, MESH_PRIORITY.normal, () => 0);
const jitterHi = backoffDelayMs(5, MESH_PRIORITY.normal, () => 1);
assert.ok(jitterHi > jitterLo, 'джиттер разводит одновременные повторы');

// --- приоритеты -----------------------------------------------------------
assert.equal(priorityForPath('/v1/chats/abc/messages'), MESH_PRIORITY.high, 'история чата — HIGH');
assert.equal(priorityForPath('/v1/chats/abc/mesh-envelope', 'POST'), MESH_PRIORITY.high, 'отправка сообщения — HIGH');
assert.equal(priorityForPath('/v1/chats/abc/mesh-file/part?i=1'), MESH_PRIORITY.low, 'кусок файла — LOW');
assert.equal(priorityForPath('/v1/objects/xyz/mesh-part?i=1'), MESH_PRIORITY.low, 'кусок объекта — LOW');
assert.equal(priorityForPath('/v1/chats/abc/messages/m1/mesh-part?i=1'), MESH_PRIORITY.high, 'тело длинного сообщения по открытию — HIGH');
assert.equal(priorityForPath('/v1/presence/abc'), MESH_PRIORITY.lowest, 'presence — LOWEST');
assert.equal(priorityForPath('/v1/chats'), MESH_PRIORITY.lowest, 'список чатов — LOWEST');
assert.equal(priorityForPath('/v1/calls/active'), MESH_PRIORITY.lowest, 'активный звонок — LOWEST');
assert.equal(priorityForPath('/v1/chats/abc/messages/1/receipt', 'POST'), MESH_PRIORITY.lowest, 'квитанция — LOWEST');
assert.equal(priorityForPath('/v1/chats/abc'), MESH_PRIORITY.normal, 'метаданные чата — NORMAL');

// --- слабый сигнал --------------------------------------------------------
assert.equal(shouldPauseBulk(-90, MESH_PRIORITY.low), true, 'файлы ждут при слабом сигнале');
assert.equal(shouldPauseBulk(-90, MESH_PRIORITY.high), false, 'сообщения идут при слабом сигнале');
assert.equal(shouldPauseBulk(-70, MESH_PRIORITY.low), false, 'хороший сигнал не тормозит файлы');
assert.equal(shouldPauseBulk(0, MESH_PRIORITY.low), false, 'неизвестный RSSI не тормозит');

// --- агрегаты -------------------------------------------------------------
assert.equal(successRate([true, true, false, true]), 0.75);
assert.equal(successRate([]), 0);
assert.equal(average([10, 20, 30]), 20);
assert.equal(average([]), 0);

console.log('mesh-adaptive smoke: ok');
