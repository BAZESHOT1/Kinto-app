/** Общие типы окна вложений: вкладки и вид чата, от которого зависит набор вкладок. */

/** Тип чата, в котором открыто окно: «Перевод» и «Опрос» меняются от него. */
export type AttachChatType = 'direct' | 'group' | 'channel' | 'support';

/** Вкладки нижнего навбара окна вложений. */
export type AttachTabId = 'gallery' | 'transfer' | 'file' | 'list' | 'audio' | 'poll';

/** Сколько вложений можно добавить в одно сообщение (как в композере). */
export const MAX_ATTACH_FILES = 10;
