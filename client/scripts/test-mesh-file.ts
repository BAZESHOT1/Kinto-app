/**
 * Node-smoke чистого ядра mesh-файла (meshFileCore): окно, ACK-битокна,
 * selective repeat при потерях, resume после «перезапуска» отправителя.
 * Транспорт — фейковый Hub в памяти с той же семантикой bitmap, что
 * meshFileWindowBitmap в services/hub/src/routes/kmeshV1.ts.
 * Запуск: npx esbuild scripts/test-mesh-file.ts --bundle --platform=node
 *   --format=cjs --outfile=.tmp/mesh-file-test.cjs && node .tmp/mesh-file-test.cjs
 */
import {
  MeshFileWindowSender, bitGet, bitsApplyAck, bitsCreate, meshFileChunkLength,
  meshFileProfileFromLink, meshFileResumeMatches, meshFileTotalChunks,
} from '../src/modules/meshFileCore';

let failures = 0;
function check(cond: boolean, label: string): void {
  if (!cond) {
    failures += 1;
    console.error(`FAIL ${label}`);
  }
}

/* Профили по транспорту. */
check(meshFileProfileFromLink({ gwIface: 0, loraPath: false }).transport === 'espnow', 'espnow path');
check(meshFileProfileFromLink({ gwIface: 0, loraPath: true }).transport === 'lora', 'lora path via lp');
check(meshFileProfileFromLink({ gwIface: 1 }).transport === 'lora', 'lora first hop');
check(meshFileProfileFromLink({ gwIface: 254 }).transport === 'espnow', 'module is gateway');
check(meshFileProfileFromLink(null).transport === 'lora', 'unknown = conservative lora');
check(meshFileProfileFromLink({ gwIface: 0, loraPath: false }, 'lora').transport === 'lora', 'override wins');

/* Нарезка. */
check(meshFileTotalChunks(100_000, 3072) === 33, 'total chunks espnow');
check(meshFileChunkLength(100_000, 3072, 33, 0) === 3072, 'first chunk full');
check(meshFileChunkLength(100_000, 3072, 33, 32) === 100_000 - 32 * 3072, 'last chunk remainder');
check(meshFileTotalChunks(256 * 1024, 192) === 1366, 'total chunks lora cap');

/* Фейковый Hub: хранит принятые seq, отвечает биткартой окна 256. */
class FakeHub {
  have = new Set<number>();
  droppedOnce = new Set<number>();
  sends = 0;
  resendsOfAcked = 0;

  windowBitmap(total: number): { windowStart: number; bitmapHex: string } {
    let windowStart = 0;
    while (windowStart < total && this.have.has(windowStart)) windowStart += 1;
    const bm = Buffer.alloc(32);
    for (let i = 0; i < 256 && windowStart + i < total; i += 1) {
      if (this.have.has(windowStart + i)) bm[i >> 3] |= 1 << (i & 7);
    }
    return { windowStart, bitmapHex: bm.toString('hex') };
  }

  /** Доставка чанка: каждый seq с номером %5==3 теряется ровно один раз (таймаут у отправителя). */
  deliver(seq: number, total: number): { ok: boolean; windowStart: number; bitmapHex: string } {
    this.sends += 1;
    if (this.have.has(seq)) this.resendsOfAcked += 1;
    if (seq % 5 === 3 && !this.droppedOnce.has(seq)) {
      this.droppedOnce.add(seq);
      const b = this.windowBitmap(total);
      return { ok: false, ...b };
    }
    this.have.add(seq);
    return { ok: true, ...this.windowBitmap(total) };
  }
}

async function runSender(total: number, window: number, hub: FakeHub, resumeAt?: number): Promise<MeshFileWindowSender> {
  let sender = new MeshFileWindowSender(total, window);
  let now = 1000;
  let rounds = 0;
  for (;;) {
    if (sender.done) return sender;
    if (resumeAt !== undefined && rounds === resumeAt) {
      const saved = sender.serialize();
      const restored = MeshFileWindowSender.restore(saved);
      check(restored !== null, 'resume restore');
      if (restored) sender = restored;
    }
    sender.expire(now, 90_000);
    const batch = sender.takeBatch(now);
    check(batch.length <= window, 'batch within window');
    if (!batch.length) {
      now += 91_000; // дождаться expire
      continue;
    }
    let anyTimeout = false;
    for (const seq of batch) {
      const r = hub.deliver(seq, total);
      if (r.ok) sender.ackSeq(seq);
      else { sender.fail(seq); anyTimeout = true; }
      sender.ackWindow(r.windowStart, r.bitmapHex);
    }
    if (anyTimeout) {
      // Как meshFile.ts: сверка биткартой вместо повторной отправки всего.
      const b = hub.windowBitmap(total);
      sender.ackWindow(b.windowStart, b.bitmapHex);
    }
    now += 100;
    rounds += 1;
    if (rounds > 500) throw new Error('sender did not converge');
  }
}

async function main(): Promise<void> {
  // ESP-NOW профиль: 33 чанка, окно 8, потери + resume на 3-м раунде.
  const hub = new FakeHub();
  const sender = await runSender(33, 8, hub, 3);
  check(sender.done && sender.received() === 33, 'espnow sender done');
  check(hub.have.size === 33, 'hub has all chunks');
  check(hub.resendsOfAcked === 0, `no resends of acked chunks (got ${hub.resendsOfAcked})`);
  check(hub.sends <= 33 + hub.droppedOnce.size, `selective only: sends=${hub.sends} drops=${hub.droppedOnce.size}`);

  // LoRa профиль: окно 2, много мелких чанков.
  const hub2 = new FakeHub();
  const sender2 = await runSender(50, 2, hub2);
  check(sender2.done && hub2.have.size === 50, 'lora sender done with window 2');

  // ACK-окно Hub за пределами base не ломает отправителя; биты применяются избирательно.
  const bits = bitsCreate(10);
  bitsApplyAck(bits, 10, 5, '0b0000000000000000'.padEnd(2, '0') === '0b' ? '02' : '02');
  check(bitGet(bits, 6) && !bitGet(bits, 5), 'bitsApplyAck window offset');

  // Resume-соответствие: другой sha/размер не подхватывается.
  const a = { transferId: 't1', chatId: 'c1', sha256: 'aa', sizeBytes: 10, chunkSize: 3072, totalChunks: 1, ackedHex: '00' };
  check(meshFileResumeMatches({ ...a, updatedAt: 1 }, a), 'resume matches same identity');
  check(!meshFileResumeMatches({ ...a, sha256: 'bb', updatedAt: 1 }, a), 'resume rejects different sha');

  if (failures) {
    console.error(`mesh-file core smoke: ${failures} failures`);
    process.exit(1);
  }
  console.log('mesh-file core smoke: OK');
}

void main();
