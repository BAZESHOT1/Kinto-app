/**
 * Транзиентное состояние FLIP-перехода «строка чата → шапка диалога»:
 * строка запоминает рамку своей аватарки перед навигацией, шапка на своём
 * месте анимирует аватарку из этой рамки в свою (см. ChatHeader).
 *
 * Живёт только в памяти и короткий срок: запись старше TTL не используется
 * и сбрасывается таймером в begin() — иначе «залипшая» рамка (навигация не
 * состоялась, шапка не смонтировалась) прятала бы аватарку строки навсегда.
 */
import { create } from 'zustand';

export interface ChatOpenRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Сколько живёт pending-переход без завершения анимации в шапке. */
export const CHAT_OPEN_TRANSITION_TTL_MS = 1500;

export interface ChatOpenTransition {
  chatId: string;
  /** Рамка аватарки строки в оконных координатах на момент нажатия. */
  rect: ChatOpenRect;
  /**
   * Стабильная идентификация аватарки как отрисована в строке:
   * objectId фото или `name:<title>` для градиентных инициалов.
   * Шапка сверяется с ней и при несовпадении не анимирует чужую аватарку.
   */
  avatarId: string | null;
  startedAt: number;
}

interface ChatOpenTransitionState {
  pending: ChatOpenTransition | null;
  begin: (t: Omit<ChatOpenTransition, 'startedAt'> & { startedAt?: number }) => void;
  /** Сбросить только «свой» переход (совпали chatId и, если задан, startedAt). */
  clear: (chatId: string, startedAt?: number) => void;
}

let ttlTimer: ReturnType<typeof setTimeout> | null = null;

export const useChatOpenTransition = create<ChatOpenTransitionState>((set, get) => ({
  pending: null,
  begin: (t) => {
    if (ttlTimer) clearTimeout(ttlTimer);
    const pending: ChatOpenTransition = { ...t, startedAt: t.startedAt ?? Date.now() };
    set({ pending });
    ttlTimer = setTimeout(() => {
      if (get().pending?.startedAt === pending.startedAt) set({ pending: null });
    }, CHAT_OPEN_TRANSITION_TTL_MS);
  },
  clear: (chatId, startedAt) => {
    const cur = get().pending;
    if (!cur || cur.chatId !== chatId) return;
    if (startedAt != null && cur.startedAt !== startedAt) return;
    if (ttlTimer) {
      clearTimeout(ttlTimer);
      ttlTimer = null;
    }
    set({ pending: null });
  },
}));

/** Non-reactive чтение для шапки: не подписываем её на каждый begin/clear. */
export function peekChatOpenTransition(): ChatOpenTransition | null {
  const p = useChatOpenTransition.getState().pending;
  if (!p) return null;
  if (Date.now() - p.startedAt > CHAT_OPEN_TRANSITION_TTL_MS) {
    useChatOpenTransition.getState().clear(p.chatId, p.startedAt);
    return null;
  }
  return p;
}

export function clearChatOpenTransition(chatId: string, startedAt?: number): void {
  useChatOpenTransition.getState().clear(chatId, startedAt);
}

export function beginChatOpenTransition(t: Omit<ChatOpenTransition, 'startedAt'> & { startedAt?: number }): void {
  useChatOpenTransition.getState().begin(t);
}
