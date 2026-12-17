/**
 * Host-smoke счётчиков роли 'phone-gateway' (без RN и устройства):
 *   npx esbuild scripts/test-phone-relay.ts --bundle --platform=node --format=cjs --outfile=.tmp/phone-relay-test.cjs --external:react-native --external:expo-* --external:@react-native/*
 *   node .tmp/phone-relay-test.cjs
 * Проверяем: дневные бакеты копятся, flush уносит их на Hub и вычитает,
 * сеансные счётчики живут отдельно, старое состояние без новых полей читается,
 * дни вне окна Hub не отправляются, перезапуск не теряет накопленное.
 */
import assert from 'node:assert';
import {
  buildPhoneRelayReports,
  getTrafficReporter,
  sanitizeTrafficState,
  subtractPhoneRelayReports,
  TrafficReporter,
  type PhoneRelayReportInput,
} from '../src/modules/trafficReport';

async function main(): Promise<void> {
  const DAY = Date.parse('2026-05-10T12:00:00Z');
  let now = DAY;
  const memory = new Map<string, string>();
  const posted: PhoneRelayReportInput[][] = [];

  function makeReporter(): TrafficReporter {
    return new TrafficReporter({
      storage: {
        get: async (key) => memory.get(key) ?? null,
        set: async (key, value) => {
          memory.set(key, value);
        },
      },
      post: async () => {
        throw new Error('module traffic must not be posted in this smoke');
      },
      postPhone: async (reports) => {
        posted.push(reports);
      },
      now: () => now,
    });
  }

  // --- дневные бакеты и flush -----------------------------------------------
  const reporter = makeReporter();
  await reporter.recordPhoneRelayAsync('up', 1_500_000);
  await reporter.recordPhoneRelayAsync('down', 500_000);
  let stats = reporter.getPhoneStats();
  assert.equal(stats.sessionUp, 1_500_000, 'сеанс: вверх');
  assert.equal(stats.sessionDown, 500_000, 'сеанс: вниз');
  assert.equal(stats.todayUp, 1_500_000, 'сегодня: вверх');
  assert.equal(stats.todayDown, 500_000, 'сегодня: вниз');
  assert.equal(reporter.pendingBytes(), 2_000_000, 'pending включает раздачу');

  const flushed = await reporter.flush();
  assert.equal(flushed.phoneSent, 1, 'flush отправил один дневной отчёт');
  assert.deepEqual(posted[0], [{ day: '2026-05-10', bytesUp: 1_500_000, bytesDown: 500_000 }]);
  assert.equal(reporter.pendingBytes(), 0, 'после ack pending пуст');
  assert.equal(reporter.getPhoneStats().todayUp, 1_500_000, 'usage не вычитается');

  // --- перезапуск приложения: сеанс с нуля, день из хранилища ---------------
  now = DAY + 60_000;
  const restarted = makeReporter();
  await restarted.load();
  stats = restarted.getPhoneStats();
  assert.equal(stats.sessionUp, 0, 'новый сеанс начинается с нуля');
  assert.equal(stats.todayUp, 1_500_000, 'дневной итог пережил перезапуск');
  await restarted.recordPhoneRelayAsync('down', 100);
  await restarted.flush();
  assert.deepEqual(posted[1], [{ day: '2026-05-10', bytesUp: 0, bytesDown: 100 }]);

  // --- старое состояние без полей роли читается ----------------------------
  const legacy = sanitizeTrafficState({ v: 1, buckets: {}, usage: {}, mod6Mac: {}, unknownUp: 0, unknownDown: 0 });
  assert.deepEqual(legacy.phoneRelay, {}, 'легаси: pending пуст');
  assert.deepEqual(legacy.phoneRelayUsage, {}, 'легаси: usage пуст');

  // --- окно дней и вычитание -----------------------------------------------
  const reports = buildPhoneRelayReports(
    { '2026-05-10': { up: 10, down: 5 }, '2020-01-01': { up: 1, down: 1 } },
    '2026-05-10',
  );
  assert.deepEqual(reports, [{ day: '2026-05-10', bytesUp: 10, bytesDown: 5 }], 'дни вне окна Hub не отправляются');
  const left = subtractPhoneRelayReports({ '2026-05-10': { up: 12, down: 5 } }, reports);
  assert.deepEqual(left, { '2026-05-10': { up: 2, down: 0 } }, 'вычитается ровно отправленное');

  // --- синглтон доступен, но не создаётся в smoke --------------------------
  assert.equal(typeof getTrafficReporter, 'function');

  console.log('phone-relay smoke: ok');
}

void main();
