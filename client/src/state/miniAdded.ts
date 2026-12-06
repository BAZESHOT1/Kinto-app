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
