export {
  initMessageStore,
  getCachedMessagesSync,
  saveMessagesToStore,
  flushPendingMessageWrites,
  prefetchTopChats,
  loadOlderMessages,
  searchIndexUpsertRows,
  searchIndexQueryRows,
  searchIndexChats,
  searchIndexClear,
  searchIndexStats,
} from './messages.web';
export type { MessageSearchRow } from './messages.web';
