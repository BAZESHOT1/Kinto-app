/**
 * Host-смок для батчинга/приоритизации realtime-событий.
 * Запуск без новых зависимостей:
 *   npx esbuild scripts/test-realtime-queue.ts --bundle --platform=node --format=cjs --outfile=.tmp/realtime-queue-test.cjs
 *   node .tmp/realtime-queue-test.cjs
 */
import assert from 'node:assert';
import {
  PriorityQueue,
  RealtimeBatcher,
  RealtimeSender,
  mergeKeyOf,
  priorityOfType,
  type QueryFilterLike,
  type RealtimeEvent,
  type RealtimeScheduler,
} from '../src/transport/realtimeQueue';

function event(type: string, data: Record<string, any> = {}): RealtimeEvent {
  return { type, ...data };
}

/** Детерминированный планировщик: кадры и idle запускаются тестом вручную. */
function manualScheduler() {
  const frames = new Map<number, () => void>();
  const idles = new Map<number, () => void>();
  let nextId = 1;
  const scheduler: RealtimeScheduler = {
    frame(cb) {
      const id = nextId++;
      frames.set(id, cb);
      return id;
    },
    cancelFrame(handle) {
      frames.delete(handle as number);
    },
    idle(cb) {
      const id = nextId++;
      idles.set(id, cb);
      return id;
    },
    cancelIdle(handle) {
      idles.delete(handle as number);
    },
  };
  const run = (map: Map<number, () => void>) => {
    const callbacks = [...map.values()];
    map.clear();
    for (const cb of callbacks) cb();
  };
  return {
    scheduler,
    frames,
    idles,
    runFrame: () => run(frames),
    runIdle: () => run(idles),
  };
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

async function main(): Promise<void> {
  /* 1. Статусы схлопываются: delivered по (chat,message), read по max seq. */
  {
    const { scheduler, runFrame, runIdle } = manualScheduler();
    const seen: RealtimeEvent[] = [];
    const b = new RealtimeBatcher({ dispatch: (e) => void seen.push(e), scheduler });
    b.push(event('message_delivered', { chatId: 'c1', messageId: 'm1' }));
    b.push(event('message_read', { chatId: 'c1', seq: 3 }));
    b.push(event('message_delivered', { chatId: 'c1', messageId: 'm1' }));
    b.push(event('message_read', { chatId: 'c1', seq: 9 }));
    b.push(event('message_read', { chatId: 'c1', seq: 5 }));
    assert.deepStrictEqual(b.pending(), { critical: 1, normal: 1, low: 0 });
    runFrame();
    // critical (read) уходит раньше фонового delivered.
    assert.deepStrictEqual(seen.map((e) => e.type), ['message_read']);
    assert.strictEqual(seen[0].seq, 9, 'read должен схлопнуться в максимальный seq');
    runIdle();
    assert.deepStrictEqual(seen.map((e) => e.type), ['message_read', 'message_delivered']);
    b.dispose();
  }

  /* 2. message не схлопывается и сохраняет порядок прихода. */
  {
    const { scheduler, runFrame } = manualScheduler();
    const seen: RealtimeEvent[] = [];
    const b = new RealtimeBatcher({ dispatch: (e) => void seen.push(e), scheduler });
    b.push(event('message', { message: { id: 'm2' } }));
    b.push(event('message', { message: { id: 'm1' } }));
    b.push(event('message', { message: { id: 'm3' } }));
    runFrame();
    assert.deepStrictEqual(seen.map((e) => e.message.id), ['m2', 'm1', 'm3']);
    b.dispose();
  }

  /* 3. message_read переносится в конец (после сообщений) с максимальным seq. */
  {
    const { scheduler, runFrame } = manualScheduler();
    const seen: RealtimeEvent[] = [];
    const b = new RealtimeBatcher({ dispatch: (e) => void seen.push(e), scheduler });
    b.push(event('message', { message: { id: 'm1' } }));
    b.push(event('message_read', { chatId: 'c1', seq: 3 }));
    b.push(event('message', { message: { id: 'm2' } }));
    b.push(event('message_read', { chatId: 'c1', seq: 9 }));
    runFrame();
    assert.deepStrictEqual(seen.map((e) => e.type), ['message', 'message', 'message_read']);
    assert.strictEqual(seen[2].seq, 9);
    b.dispose();
  }

  /* 4. typing схлопывается по (chat,user), последний приход в конец. */
  {
    const { scheduler, runIdle } = manualScheduler();
    const seen: RealtimeEvent[] = [];
    const b = new RealtimeBatcher({ dispatch: (e) => void seen.push(e), scheduler });
    b.push(event('typing', { chatId: 'c1', username: 'a' }));
    b.push(event('typing', { chatId: 'c1', username: 'b' }));
    b.push(event('typing', { chatId: 'c1', username: 'a' }));
    runIdle();
    assert.deepStrictEqual(seen.map((e) => e.username), ['b', 'a']);
    b.dispose();
  }

  /* 5. presence схлопывается по пользователю до последнего состояния. */
  {
    const { scheduler, runIdle } = manualScheduler();
    const seen: RealtimeEvent[] = [];
    const b = new RealtimeBatcher({ dispatch: (e) => void seen.push(e), scheduler });
    b.push(event('presence', { userId: 'u1', online: true }));
    b.push(event('presence', { userId: 'u1', online: false }));
    b.push(event('presence', { userId: 'u2', online: true }));
    runIdle();
    assert.deepStrictEqual(
      seen.map((e) => [e.userId, e.online]),
      [
        ['u1', false],
        ['u2', true],
      ],
    );
    b.dispose();
  }

  /* 6. Смешанный фрейм: critical обрабатывается в кадре, фон ждёт idle. */
  {
    const { scheduler, runFrame, runIdle } = manualScheduler();
    const seen: RealtimeEvent[] = [];
    const b = new RealtimeBatcher({ dispatch: (e) => void seen.push(e), scheduler });
    b.push(event('presence', { userId: 'u1', online: true }));
    b.push(event('message', { message: { id: 'm1' } }));
    assert.strictEqual(runFrame(), undefined);
    assert.deepStrictEqual(seen.map((e) => e.type), ['message']);
    runIdle();
    assert.deepStrictEqual(seen.map((e) => e.type), ['message', 'presence']);
    b.dispose();
  }

  /* 7. Один кадр на пачку: повторный push не плодит rAF-колбэки. */
  {
    const { scheduler, frames, runFrame } = manualScheduler();
    const b = new RealtimeBatcher({ dispatch: () => {}, scheduler });
    b.push(event('message', { message: { id: 'm1' } }));
    b.push(event('message', { message: { id: 'm2' } }));
    b.push(event('message_read', { chatId: 'c1', seq: 1 }));
    assert.strictEqual(frames.size, 1);
    runFrame();
    assert.strictEqual(frames.size, 0);
    b.dispose();
  }

  /* 8. Ошибка разбора одного события не теряет следующие. */
  {
    const { scheduler, runFrame } = manualScheduler();
    const seen: string[] = [];
    const errors: string[] = [];
    const b = new RealtimeBatcher({
      dispatch: (e) => {
        if (e.message?.id === 'bad') throw new Error('boom');
        seen.push(e.message.id);
      },
      onError: (error) => errors.push(String((error as Error).message)),
      scheduler,
    });
    b.push(event('message', { message: { id: 'bad' } }));
    b.push(event('message', { message: { id: 'good' } }));
    runFrame();
    assert.deepStrictEqual(seen, ['good']);
    assert.deepStrictEqual(errors, ['boom']);
    b.dispose();
  }

  /* 9. Рейект асинхронного dispatch ловится и не ломает батч. */
  {
    const { scheduler, runFrame } = manualScheduler();
    const errors: string[] = [];
    const b = new RealtimeBatcher({
      dispatch: () => Promise.reject(new Error('nope')),
      onError: (error) => errors.push(String((error as Error).message)),
      scheduler,
    });
    b.push(event('message', { message: { id: 'm1' } }));
    runFrame();
    await tick();
    assert.deepStrictEqual(errors, ['nope']);
    b.dispose();
  }

  /* 10. Инвалидации дедуплицируются в пределах прохода. */
  {
    const { scheduler, runFrame } = manualScheduler();
    const invalidated: QueryFilterLike[] = [];
    const b = new RealtimeBatcher({
      dispatch: (_e, ctx) => {
        ctx.invalidate({ queryKey: ['chats'] });
        ctx.invalidate({ queryKey: ['messages', 'c1'], type: 'active' });
        ctx.invalidate({ queryKey: ['chats'] });
      },
      invalidate: (filter) => void invalidated.push(filter),
      scheduler,
    });
    b.push(event('message', { message: { id: 'm1' } }));
    b.push(event('message', { message: { id: 'm2' } }));
    runFrame();
    assert.deepStrictEqual(
      invalidated.map((f) => f.queryKey),
      [['chats'], ['messages', 'c1']],
    );
    b.dispose();
  }

  /* 11. invalidate после завершения прохода уходит сразу, не теряется. */
  {
    const { scheduler, runFrame } = manualScheduler();
    const invalidated: QueryFilterLike[] = [];
    const b = new RealtimeBatcher({
      dispatch: (_e, ctx) => {
        setTimeout(() => ctx.invalidate({ queryKey: ['late'] }), 0);
      },
      invalidate: (filter) => void invalidated.push(filter),
      scheduler,
    });
    b.push(event('message', { message: { id: 'm1' } }));
    runFrame();
    await tick();
    assert.deepStrictEqual(invalidated.map((f) => f.queryKey), [['late']]);
    b.dispose();
  }

  /* 12. flushNow не ждёт кадр. */
  {
    const { scheduler } = manualScheduler();
    const seen: string[] = [];
    const b = new RealtimeBatcher({ dispatch: (e) => void seen.push(e.type ?? ''), scheduler });
    b.push(event('message', { message: { id: 'm1' } }));
    assert.deepStrictEqual(seen, []);
    b.flushNow();
    assert.deepStrictEqual(seen, ['message']);
    b.dispose();
  }

  /* 13. Приоритетная очередь: строгий порядок critical → normal → low, FIFO внутри. */
  {
    const q = new PriorityQueue<string>();
    q.push('l1', 'low');
    q.push('c1', 'critical');
    q.push('n1', 'normal');
    q.push('c2', 'critical');
    assert.deepStrictEqual([q.shift(), q.shift(), q.shift(), q.shift()], ['c1', 'c2', 'n1', 'l1']);
    assert.strictEqual(q.shift(), undefined);
  }

  /* 14. Переполнение: выкидывается low, critical не теряется. */
  {
    const q = new PriorityQueue<string>({ capacity: 2 });
    assert.strictEqual(q.push('c', 'critical'), true);
    assert.strictEqual(q.push('l', 'low'), true);
    assert.strictEqual(q.push('n', 'normal'), true);
    assert.strictEqual(q.size, 2);
    assert.deepStrictEqual([q.shift(), q.shift()], ['c', 'n']);
  }

  /* 15. RealtimeSender: при закрытом сокете ничего не теряется, при открытии уходит по приоритету. */
  {
    let open = false;
    const sent: string[] = [];
    const sender = new RealtimeSender<string>({
      send: (item) => {
        if (!open) return false;
        sent.push(item);
        return true;
      },
    });
    sender.enqueue('presence', 'low');
    sender.enqueue('read', 'critical');
    sender.enqueue('typing', 'normal');
    assert.strictEqual(sender.flush(), 0);
    assert.strictEqual(sender.size, 3);
    open = true;
    assert.strictEqual(sender.flush(), 3);
    assert.deepStrictEqual(sent, ['read', 'typing', 'presence']);
    assert.strictEqual(sender.size, 0);
  }

  /* 16. Общие правила классификации и ключей схлопывания. */
  {
    assert.strictEqual(mergeKeyOf(event('message')), null);
    assert.strictEqual(mergeKeyOf(event('message_read', { chatId: 'c1' })), 'read:c1');
    assert.strictEqual(mergeKeyOf(event('presence', { userId: 'u1' })), 'presence:u1');
    assert.strictEqual(priorityOfType('message'), 'critical');
    assert.strictEqual(priorityOfType('message_delivered'), 'normal');
    assert.strictEqual(priorityOfType('presence'), 'low');
    assert.strictEqual(priorityOfType('module_status'), 'low');
  }

  /* 17. Под нагрузкой фон ограничен: 5000 квитанций = одно событие в батче. */
  {
    const { scheduler } = manualScheduler();
    const b = new RealtimeBatcher({ dispatch: () => {}, scheduler });
    for (let i = 0; i < 5000; i += 1) b.push(event('message_delivered', { chatId: 'c1', messageId: 'm1' }));
    assert.strictEqual(b.pending().normal, 1);
    // Сообщения не схлопываются: порядок и количество сохраняются.
    for (let i = 0; i < 100; i += 1) b.push(event('message', { message: { id: `m${i}` } }));
    assert.strictEqual(b.pending().critical, 100);
    b.dispose();
  }

  console.log('realtimeQueue: all tests passed');
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
