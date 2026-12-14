/** «Мои приложения» магазина Mini: добавленные пользователем приложения (локально, с синхронизацией между устройствами через kv). */
import React from 'react';
import { syncKv } from '../storage/kv';
import type { MiniApp } from '../data/api';

const KEY = 'mini-added-v1';
const listeners = new Set<() => void>();
let cache: MiniApp[] | null = null;

function read(): MiniApp[] {
  if (cache) return cache;
  try {
    cache = JSON.parse(syncKv.getString(KEY) ?? '[]') as MiniApp[];
  } catch {
    cache = [];
  }
  return cache;
}

/**
 * Полка «Мои приложения» = свои приложения с Hub (/mini/my) + локально добавленные
 * через «+». Свои идут первыми и при дубле id побеждают: только их снимок несёт
 * status/reviewNote (модерация), добавленные из каталога — публичный view без статуса.
 */
export function mergeOwnedMiniApps(added: MiniApp[], owned: MiniApp[]): MiniApp[] {
  const seen = new Set<string>();
  const out: MiniApp[] = [];
  for (const a of [...owned, ...added]) {
    if (!seen.has(a.id)) { seen.add(a.id); out.push(a); }
  }
  return out;
}

export function toggleMiniAdded(app: MiniApp): void {
  const cur = read();
  cache = cur.some((a) => a.id === app.id) ? cur.filter((a) => a.id !== app.id) : [app, ...cur].slice(0, 60);
  syncKv.setString(KEY, JSON.stringify(cache));
  listeners.forEach((l) => l());
}

export function useMiniAdded(): MiniApp[] {
  return React.useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; },
    read,
    read,
  );
}
