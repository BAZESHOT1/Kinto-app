/** Какие сообщения сейчас видны в ленте диалога: анимированные стикеры играют только у видимых. */
import React from 'react';

let visible = new Set<string>();
const listeners = new Set<() => void>();

export function setVisibleMessageIds(ids: Iterable<string | undefined>): void {
  const next = new Set<string>();
  for (const id of ids) if (id) next.add(id);
  const same = next.size === visible.size && [...next].every((id) => visible.has(id));
  if (same) return;
  visible = next;
  listeners.forEach((l) => l());
}

export function useMessageVisible(id: string): boolean {
  return React.useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => visible.has(id),
    () => false,
  );
}
