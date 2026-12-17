/**
 * Действия из уведомления без открытия приложения (headless).
 *
 * Android: RemoteInput из notifee-действия приходит в onBackgroundEvent
 * (`event.detail.input`). iOS: категория уведомления с текстовым вводом,
 * событие приходит в тот же onBackgroundEvent.
 *
 * Отправка идёт ТЕМ ЖЕ путём, что и из чата: `sendMessage` шифрует конверт,
 * отправляет через Hub, а при недоступности кладёт в outbox (очередь
 * досылается приложением при появлении связи). Приложение не открывается.
 *
 * Ограничения честно:
 *  - в headless нет UI-стора, поэтому сессия восстанавливается с диска, а
 *    транспорт проверяется коротким /health, а не WebSocket;
 *  - если ключей устройства/чата ещё нет, sendMessage не может поставить
 *    сообщение в outbox — текст сохраняется черновиком чата, чтобы не пропал;
 *  - системные FCM-уведомления, нарисованные ОС (приложение убито), действий
 *    не получают: их payload приходит не в JS. Действия есть у уведомлений,
 *    которые рисует notifee (foreground, локальные mesh/pending).
 */
import * as api from '../data/api';
import { useStore } from '../state/useStore';

/** Быстрая проверка транспорта для headless-контекста (нет WS-моста). */
async function probeTransport(): Promise<boolean> {
  const store = useStore.getState();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3_000);
    try {
      const res = await fetch(`${api.apiBase}/health`, { cache: 'no-store', signal: controller.signal });
      store.setTransportKnown(true);
      store.setTransportOnline(res.ok);
      return res.ok;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    store.setTransportKnown(true);
    store.setTransportOnline(false);
    return false;
  }
}

/** Сессия с диска (headless не проходит обычный старт приложения). */
async function ensureSession() {
  let session = api.getSession();
  if (!session) session = await api.initSession();
  if (session && !useStore.getState().session) {
    try {
      useStore.getState().setSession(session as never);
    } catch {
      /* стор недоступен — sendMessage работает и без него */
    }
  }
  return session;
}

async function keepAsDraft(chatId: string, text: string, replyTo?: string): Promise<void> {
  try {
    const { setDraft } = await import('../storage/chatState');
    // Не затираем более свежий черновик пользователя.
    const { getLocalDraft } = await import('../storage/chatState');
    const current = getLocalDraft(chatId);
    if (current.text && current.updatedAt > Date.now() - 60_000) return;
    setDraft(chatId, text, replyTo ?? null);
  } catch {
    /* хранилище недоступно — остаётся только уведомление */
  }
}

/**
 * Отправить быстрый ответ из уведомления. Возвращает true, если сообщение
 * ушло в Hub или легло в outbox/kMesh-очередь (не потеряно).
 */
export async function sendQuickReply(chatId: string, text: string, replyTo?: string): Promise<boolean> {
  const body = text.trim();
  if (!chatId || !body) return false;
  const session = await ensureSession();
  if (!session?.username) return false;
  await probeTransport();
  try {
    const { sendMessage } = await import('../data/messaging');
    const saved = await sendMessage(
      chatId,
      { text: body },
      'text',
      session.username,
      replyTo ? { replyTo } : {},
    );
    if (saved.delivered) return true;
    // pending может значить и outbox, и kMesh-очередь. Если сообщения нет
    // ни там, ни там (localFallback без ключей), сохраняем текст черновиком.
    try {
      const { listOutbox } = await import('../data/db');
      const queued = (await listOutbox()).some((item) => item.id === saved.clientId);
      if (queued || saved.kmeshLabel) return true;
    } catch {
      if (saved.kmeshLabel) return true;
    }
    await keepAsDraft(chatId, body, replyTo);
    return false;
  } catch {
    await keepAsDraft(chatId, body, replyTo);
    return false;
  }
}

/**
 * «Прочитано»: отметить чат прочитанным до уведомлённого сообщения.
 * seq берём из локальной ленты (точнее всего), иначе из lastMessage чата.
 * Возвращает false, если отметить не удалось (офлайн/нет seq).
 */
export async function markNotificationRead(chatId: string, messageId?: string): Promise<boolean> {
  if (!chatId) return false;
  const session = await ensureSession();
  if (!session) return false;
  if (!(await probeTransport())) return false;
  let seq = 0;
  try {
    const { getCachedMessages, loadCachedMessages } = await import('../data/cache');
    const cached = ((await loadCachedMessages(chatId).catch(() => null)) ??
      getCachedMessages(chatId) ??
      []) as Array<{ id?: string; clientId?: string; seq?: number }>;
    if (messageId) {
      const found = cached.find((m) => m.id === messageId || m.clientId === messageId);
      if (found?.seq) seq = Number(found.seq) || 0;
    } else if (cached.length) {
      // Без id сообщения (системное уведомление) честно берём максимум ленты.
      seq = cached.reduce((max, m) => Math.max(max, Number(m.seq) || 0), 0);
    }
  } catch {
    /* кэш недоступен — ниже спросим чат */
  }
  if (!seq) {
    try {
      const chat = await api.api.getChat(chatId);
      seq = Number(chat.lastMessage?.seq ?? 0) || 0;
    } catch {
      return false;
    }
  }
  if (!seq) return false;
  try {
    await api.api.markRead(chatId, seq);
    return true;
  } catch {
    return false;
  }
}
