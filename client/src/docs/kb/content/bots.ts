/**
 * Раздел «Боты» Базы знаний: Bot API, создание, обновления, отправка,
 * кнопки, клавиатуры, команды, приватность, мини-приложения и лимиты.
 *
 * Источник фактов: services/hub/src/routes/bots.ts, botFather.ts,
 * messages.ts и apiKeys.ts; UI кабинета - client/app/(app)/mini-dev.tsx.
 * Первый раздел группы (bots-api) остаётся стабильным id для диплинка /kb?s=bots-api.
 */
import type { KbGroup } from '../types';

export const BOT_KB: KbGroup[] = [
  {
    id: 'bots',
    title: 'Боты',
    icon: 'hardware-chip-outline',
    sections: [
      {
        id: 'bots-api',
        title: 'Bot API: обзор',
        tags: ['api', 'боты', 'bots', 'bot api', 'token', 'webhook', 'getupdates', 'kbt', 'mps'],
        body: `# Bot API

Бот в Kinto - это аккаунт-помощник с собственным username и токеном. Бот отправляет и редактирует сообщения, прикрепляет inline-кнопки и reply-клавиатуры, принимает обновления через long polling или webhook, публикует файлы и открывает привязанное мини-приложение.

## Базовые адреса

- Через API Kinto: \`https://<домен>/api/v1/bot/*\` - канонический префикс.
- Алиас того же API: \`https://<домен>/api/bot/*\`.
- Напрямую на Hub: \`https://<hub>/v1/bot/*\` (у Hub есть и shorthand \`/bot/*\`).

Остальные ресурсы (загрузка файлов-объектов, нажатия кнопок) живут по обычным путям \`/api/v1/...\`.

## Авторизация

Каждый запрос несёт заголовок \`Authorization: Bearer <токен>\`. Токен бота начинается с \`kbt_\`; у «оботенного» мини-приложения это \`mps_\`-секрет. Подробности и ротация - в разделе «Авторизация и токены».

## Методы по токену бота

Отправка:

- \`sendMessage\`, \`sendMedia\` - текст или файл.
- \`sendPhoto\`, \`sendVideo\`, \`sendAudio\`, \`sendVoice\`, \`sendVideoNote\`, \`sendSticker\`, \`sendAnimation\`, \`sendDocument\` - типовые алиасы \`sendMedia\` с проверкой MIME.
- \`sendMediaGroup\` - альбом из 2-10 файлов одним сообщением.
- \`sendPoll\` - опрос в группе или канале.
- \`sendChatAction\` - «печатает…» и другие действия.

Пересылка, правка и удаление:

- \`forwardMessage\`, \`copyMessage\` - переслать или скопировать текст/медиа.
- \`forwardMessages\`, \`copyMessages\` - то же пачкой до 50 сообщений.
- \`editMessage\`, \`editMessageCaption\`, \`editMessageButtons\`, \`deleteMessage\`, \`deleteMessages\` (пачка до 100).

Кнопки и клавиатуры:

- \`answerCallbackQuery\`, \`setReplyKeyboard\`, \`removeReplyKeyboard\`.

Чат, участники и модерация:

- \`getChat\`, \`getChatMember\`, \`getChatAdministrators\`, \`getChatMemberCount\`.
- \`banChatMember\`, \`unbanChatMember\`, \`restrictChatMember\`, \`promoteChatMember\`, \`demoteChatMember\`.
- \`pinChatMessage\`, \`unpinChatMessage\`, \`unpinAllChatMessages\`.
- \`setChatTitle\`, \`setChatDescription\`, \`leaveChat\`.
- \`getChatHistory\` - последние сообщения чата (новые первыми).

Обновления:

- \`getUpdates\` (GET или POST, long polling с \`timeout\`), \`setWebhook\`, \`deleteWebhook\`, \`getWebhookInfo\`.

Профиль, команды и файлы:

- \`getMe\` (и \`GET /bot/me\`), \`setWelcomeMessage\`, \`setAvatar\`, \`deleteAvatar\`.
- \`setMyCommands\`, \`getMyCommands\`, \`deleteMyCommands\`.
- \`setChatMenuButton\`, \`getChatMenuButton\` - меню-кнопка мини-приложения.
- \`getFile\` - метаданные объекта и пути скачивания.

Расширения Kinto (не Telegram):

- \`scenarios\` - CRUD сценариев автопостинга, команд, модерации и розыгрышей.
- \`createInvoice\`, \`invoices\` - счета бота: создание, список, чтение, отмена.

## Что умеют боты

- Публиковать текст, медиа, альбомы и опросы в группы и каналы; в канал - только с правом \`publish\`.
- Вести автопостинг: расписание, /команды, модерация и розыгрыши через сценарии.
- Модерировать чат: банить, мьютить, менять роли, закреплять сообщения и удалять чужие при праве \`deleteMessages\`.
- Читать карточку чата и участников, пересылать и копировать сообщения, получать файлы.
- Работать как бот Mini App: тот же токен может быть секретом привязанного мини-приложения.

## Управление владельцем

Обычная сессия приложения, не токен бота:

- \`GET /bots/my\`
- \`POST /bots/:botId/rotate-token\`
- \`PATCH /bots/:botId\`
- \`POST /bots/:botId/avatar\`, \`DELETE /bots/:botId/avatar\`
- \`GET /bots/:botId/commands\`
- \`POST /bots/:botId/link-mini\`, \`POST /bots/:botId/unlink-mini\`

## Быстрый старт

1. Откройте чат с @kintobots_app и отправьте \`/newbot\` (или создайте бота в кабинете «Kinto Bots»).
2. Сохраните токен: он показывается один раз.
3. Напишите боту \`/start\` с обычного аккаунта и начните вызывать \`getUpdates\` со своего сервера.

## Формат ошибок

При ошибке Hub отвечает HTTP-кодом и JSON:

\`\`\`json
{ "error": "bot_not_started", "message": "bot_not_started", "details": { "hint": "..." } }
\`\`\`

\`details\` есть не всегда. Превышение лимита - HTTP 429 с кодом \`too_many_requests\`.

Дальше в базе: создание бота, токены, обновления, отправка, правка, кнопки, клавиатура, команды, приватность, мини-приложения, управление владельцем, лимиты и готовые примеры.`,
      },
      {
        id: 'bots-create',
        title: 'Создание бота',
        tags: ['создание', 'create', 'newbot', 'newapp', 'newbotmini', 'mybots', 'botfather', 'kintobots_app'],
        body: `# Создание бота

## Только BotFather или его мини-приложение

В Bot API нет HTTP-метода создания бота. Бот появляется одним из двух путей:

- в чате с @kintobots_app - команды \`/newbot\`, \`/newbotmini\`;
- в мини-приложении «Kinto Bots» - кабинет отца-бота. Это first-party приложение, которому доступны bridge-методы \`bots.*\`.

Прямого \`POST /bots\` для создания нет. HTTP-управление существующим ботом доступно владельцу: \`PATCH /bots/:botId\`, привязка мини-приложения, аватар, ротация токена.

## Команды @kintobots_app

- \`/start\` - приветствие и меню.
- \`/newbot\` - создать бота.
- \`/newapp\` - создать mini app без бота.
- \`/newbotmini\` - создать бота и mini app одним комплектом.
- \`/mybots\` - мои боты и приложения.
- \`/help\` - справка.
- \`/cancel\` - отменить текущее действие.

## Сценарий /newbot

1. Username бота.
2. Отображаемое имя (1–64 символа).
3. Описание (необязательно, до 280 символов; \`/skip\` или \`-\` пропускает).

В конце BotFather присылает токен \`kbt_...\` отдельным сообщением. Токен больше не покажется.

## Правила username

- 3–32 символа: только \`a-z\`, \`0-9\` и \`_\` (дефис не разрешён, поэтому из списка суффиксов реально доступны \`_bot\`, \`bot\`, \`_app\` и \`app\`).
- Обязательно оканчивается на бот-суффикс: \`_bot\`, \`bot\`, \`-bot\`, \`_app\`, \`app\` или \`-app\` (регистр не важен) и не равен просто \`bot\` или \`app\`.
- Если суффикса нет, создание отклоняется с кодом \`bot_username_suffix_required\` и подсказкой добавить \`_bot\` (например, \`my_shop\` → \`my_shop_bot\`). Правило действует только для новых ботов: существующие usernames не переименовываются.
- Глобально уникален среди пользователей и ботов.
- Зарезервированные системные имена заняты; имя, освободившееся менее 12 месяцев назад, тоже зарезервировано.
- После создания username не меняется (\`bot_username_immutable\`).

## Кто и сколько ботов может создать

- Создавать ботов может любой пользователь - через @kintobots_app или мини-приложение «Kinto Bots».
- Отдельного лимита на число ботов нет: ограничение - уникальность username и здравый смысл.
- Лимит 10 мини-приложений на пользователя (\`MAX_APPS_PER_USER\`) действует на \`/newapp\` и \`/newbotmini\`; \`/newbot\` его не проверяет.
- Один бот привязывается к одному мини-приложению, одно приложение - к одному боту.

## Сценарий /newbotmini

Пять шагов: username, отображаемое имя бота (2–40 символов, оно же название mini app), https-адрес приложения, категория, scopes. В конце выдаётся один секрет: это и токен бота, и секрет мини-приложения. Статус приложения - «одобрен» или «на модерации» (зависит от автоодобрения).

## Сценарий /newapp

Четыре шага: название (2–40), https-адрес, категория, scopes. Создаётся только mini app, без бота; секрет \`mps_...\` показывается один раз. Максимум 10 мини-приложений на пользователя.

## Сессия сценария

Одна сессия на пользователя, шаги идут в личном чате с ботом. Сессия протухает через 15 минут бездействия. \`/cancel\` прерывает её сразу.

## Токен

Токен показывается один раз и хранится в базе только как sha256-хэш. Сообщение с токеном остаётся в истории чата: сохраните секрет и удалите сообщение. Перевыпуск - \`POST /bots/:botId/rotate-token\` или кнопка в кабинете.

## После создания

Боту уже настроены команды \`/start\` и \`/help\`. Откройте чат с ботом и отправьте \`/start\`; username бота неизменяем, а описание, приветствие, webhook и команды можно менять в кабинете.`,
      },
      {
        id: 'bots-auth',
        title: 'Авторизация и токены',
        tags: ['auth', 'token', 'kbt', 'mps', 'ротация', 'rotate', 'bearer', '401', '403'],
        body: `# Авторизация и токены

## Заголовок

Все запросы Bot API авторизуются заголовком:

\`\`\`text
Authorization: Bearer <токен>
\`\`\`

\`\`\`bash
curl https://hub.kintoapp.xyz/api/v1/bot/me -H "Authorization: Bearer kbt_..."
\`\`\`

## Два вида токена

- \`kbt_...\` - обычный токен бота (\`/newbot\`, \`/newbotmini\`, ротация).
- \`mps_...\` - секрет «оботенного» мини-приложения: у него \`mini_apps.secret_hash\` совпадает с \`bots.token_hash\`, поэтому один секрет работает и в Mini API, и в Bot API.

В обоих случаях Hub находит бота по sha256-хэшу токена. Plaintext не хранится.

## Кто допускается к каким методам

- Bot-token методы: только бот с токеном \`kbt_\`/\`mps_\`. Сессия приложения или ключ \`kpk_\` получат 403 \`bot_token_required\`.
- Owner-методы (\`/bots/my\`, \`rotate-token\`, \`PATCH /bots/:botId\`, аватар, link-mini): только сессия владельца. Токен бота или \`kpk_\` получат 403 \`session_required\`.
- \`GET /bots/:botId/commands\`, \`getMyCommands\`, \`deleteMyCommands\` принимают и бота (свой бот), и сессию владельца (с \`?botId=\`; у \`/bots/:botId/commands\` ещё и участник чата с \`?chatId=\`).

## Проверка токена

\`GET /bot/me\` возвращает карточку:

\`\`\`json
{
  "id": "uuid",
  "botId": "uuid",
  "userId": "uuid",
  "username": "my_shop_bot",
  "displayName": "My Shop",
  "description": "Что умеет бот",
  "welcomeText": "Здравствуйте!",
  "avatar": null,
  "ownerId": "uuid владельца",
  "canReadAllMessages": false,
  "webhookUrl": null,
  "miniAppId": null,
  "pinnedMiniAppId": null,
  "miniApp": null,
  "allowedUpdates": null,
  "status": "active",
  "suspended": false,
  "createdAt": "2026-02-01T10:00:00.000Z"
}
\`\`\`

## Ротация

\`POST /bots/:botId/rotate-token\` (сессия владельца) возвращает новый токен:

- старый токен перестаёт работать сразу;
- если бот привязан к мини-приложению, его секрет меняется на тот же новый токен (в ответе появляется \`miniSecret\`).

Токен не восстанавливается: хранится только хэш. Потеряли - делайте ротацию.

## Ошибки авторизации

- 401 \`invalid_bot_token\` - токен неизвестен или не от бота.
- 401 \`bot_disabled\` - бот приостановлен (\`suspended\`).
- 403 \`bot_token_required\` - метод ждёт бот-токен, а прислана сессия/ключ.
- 403 \`session_required\` - метод ждёт сессию владельца, а прислан бот-токен/ключ.
- 429 \`too_many_requests\` - слишком много запросов авторизации.`,
      },
      {
        id: 'bots-updates',
        title: 'Получение обновлений',
        tags: ['updates', 'getupdates', 'webhook', 'polling', 'offset', 'long polling', 'setwebhook', 'allowed_updates'],
        body: `# Получение обновлений

## Типы обновлений

- \`message\` - новое сообщение в чате, где бот участник.
- \`callback_query\` - нажата inline-кнопка с \`callbackData\`.
- \`member_joined\` - участник вошёл в чат.
- \`member_left\` - участник вышел.
- \`member_removed\` - участника удалили.
- \`payment\` - событие по счёту или подписке бота (оплата, отмена, продление, ошибка списания; см. «Платежи бота»).

Список \`allowedUpdates\` фильтрует эти типы; \`null\` означает все. Фильтр применяется и к polling, и к webhook.

## getUpdates (long polling)

\`GET /bot/getUpdates?offset=0&limit=100&timeout=25\` или \`POST /bot/getUpdates\` с теми же полями в JSON-теле (как в Telegram).

- \`offset\` - 0 или больше. Всё с \`update_id < offset\` считается подтверждённым (offset-as-ack).
- \`limit\` - 1..100, по умолчанию 100.
- \`timeout\` - 0..25 секунд (по умолчанию 0). Если новых обновлений нет, сервер ждёт до timeout, проверяя очередь примерно раз в 400 мс.
- \`allowed_updates\` (или \`allowedUpdates\`) - массив типов или строка через запятую: отфильтровать ответ на этот запрос (\`invalid_allowed_updates\` для неизвестного типа).
- Ответ: \`{ updates: [...], nextOffset: number }\`.

\`\`\`json
{
  "updates": [
    { "update_id": 123, "message": { "id": "uuid", "chatId": "uuid", "text": "Привет" } }
  ],
  "nextOffset": 124
}
\`\`\`

\`update_id\` монотонно растёт. Передавайте \`nextOffset\` в следующий \`offset\`, иначе получите те же обновления снова. Polling-ответ дополнительно кладёт \`date\` обновления на верхний уровень.

## Webhook

\`POST /bot/setWebhook\`

\`\`\`json
{
  "url": "https://bot.example.com/kinto/webhook",
  "secretToken": "s3cret",
  "allowedUpdates": ["message", "callback_query"]
}
\`\`\`

- \`url\` обязателен: https (http только для localhost/127.0.0.1), до 500 символов.
- \`secretToken\` до 256 символов; Hub присылает его в заголовке \`x-kinto-bot-secret\`.
- \`allowedUpdates\` - непустой массив известных типов или \`null\`.
- Ответ: \`{ ok: true, url }\`.

Доставка: каждый апдейт отдельным POST с JSON \`{ update_id, ...payload }\`. Любой ответ 2xx = подтверждение. Таймаут запроса 10 секунд. При ошибке - повтор с backoff 1 минута, 5 минут, 30 минут, 2 часа; после 10 попыток апдейт отбрасывается.

- \`POST /bot/deleteWebhook\` (или \`DELETE\`) снимает webhook.
- \`GET /bot/getWebhookInfo\` возвращает \`{ url, pendingCount, lastError }\`.

## Не смешивайте polling и webhook

Если установлен webhook, не вызывайте \`getUpdates\`: неподтверждённые обновления может забрать любой из двух путей, и часть сообщений потеряется или придёт дважды. Выберите один способ.

## Пример обновления message

\`\`\`json
{
  "update_id": 412,
  "message": {
    "id": "0f8a2c3e-1111-4a2b-9c3d-123456789abc",
    "chatId": "7d1c2b3a-2222-4c5d-8e6f-abcdef012345",
    "seq": 128,
    "date": "2026-02-01T10:20:30.000Z",
    "chat": { "id": "7d1c2b3a-2222-4c5d-8e6f-abcdef012345", "type": "direct", "encryption": "server" },
    "sender": { "id": "9a8b7c6d-3333-4e5f-8a9b-0123456789ab", "username": "alice", "displayName": "Алиса", "isBot": false },
    "kind": "text",
    "text": "/start привет",
    "replyToId": null,
    "asChannel": false,
    "command": { "name": "start", "args": "привет" },
    "mentionMe": false
  }
}
\`\`\`

Поля message:

- \`id\`, \`chatId\`, \`seq\`, \`date\`, \`chat\` {id, type, encryption}, \`sender\` {id, username, displayName, isBot}.
- \`kind\` - тип сообщения (\`text\`, \`media\`, ...).
- \`text\` - текст; у медиа может быть пустым.
- \`caption\` - подпись медиа, если есть.
- \`file\` - метаданные файла {id, name, mime, size, width?, height?, duration?} без ключа расшифровки.
- \`replyToId\` - id сообщения, на которое ответили (или null).
- \`asChannel\` - сообщение опубликовано как пост канала.
- \`command\` - {name, args} только если команда адресована этому боту.
- \`mentionMe\` - true, если в тексте есть @упоминание бота.
- \`inlineButtons\` - присутствует, только если у сообщения есть inline-кнопки.

## Пример callback_query

\`\`\`json
{
  "update_id": 414,
  "callback_query": {
    "id": "b6f1c2d3-4444-4a5b-8c9d-ef0123456789",
    "data": "buy:42",
    "chatId": "7d1c2b3a-2222-4c5d-8e6f-abcdef012345",
    "messageId": "0f8a2c3e-1111-4a2b-9c3d-123456789abc",
    "messageSeq": 128,
    "from": { "id": "9a8b7c6d-3333-4e5f-8a9b-0123456789ab", "username": "alice", "displayName": "Алиса", "isBot": false }
  }
}
\`\`\`

\`messageSeq\` есть, только если сообщение ещё существует.

## Пример chat_member

\`\`\`json
{
  "update_id": 415,
  "chat_member": {
    "chatId": "7d1c2b3a-2222-4c5d-8e6f-abcdef012345",
    "event": "member_joined",
    "user": { "id": "uuid", "username": "carol", "displayName": "Кэрол", "isBot": false },
    "actor": { "id": "uuid", "username": "alice", "displayName": "Алиса", "isBot": false }
  }
}
\`\`\`

Для \`member_removed\` в \`user\` лежит удалённый участник, в \`actor\` - кто удалил. Для \`member_joined\`/\`member_left\` \`user\` совпадает с \`actor\`.

## Офлайн и туннели

Бот-сервер должен дозвониться до Hub. Long polling использует исходящие соединения и работает из-за NAT. Webhook требует, чтобы Hub дозвонился до вашего https-адреса: за NAT нужен публичный туннель (Cloudflare Tunnel, ngrok и т.п.) или сервер с публичным адресом. \`http://localhost\` разрешён только для разработки, когда бот и Hub на одной машине. Без интернета или доступа к Hub бот не работает; kMesh для Bot API не используется.`,
      },
      {
        id: 'bots-send',
        title: 'Отправка сообщений',
        tags: ['send', 'sendmessage', 'sendmedia', 'медиа', 'файл', 'chatid', 'username', 'bot_not_started'],
        body: `# Отправка сообщений

## sendMessage

\`POST /bot/sendMessage\`

\`\`\`json
{
  "chatId": "uuid чата",
  "text": "Привет!",
  "replyTo": "uuid сообщения",
  "buttons": [[{ "text": "Сайт", "url": "https://example.com" }]],
  "replyKeyboard": { "rows": [["Да", "Нет"]] },
  "clientId": "my-dedup-key"
}
\`\`\`

- \`chatId\` или \`username\` - обязательно одно. \`username\` резолвит уже существующий direct-чат с ботом; если пользователь ещё не открыл чат, вернётся 400 \`bot_not_started\`. Бот не может начать чат первым.
- \`text\` обязателен, непустой, до 4000 символов (\`text_too_long\`).
- \`replyTo\` (алиас \`replyToMessageId\`) - id сообщения в этом же чате.
- \`buttons\` - inline-кнопки (см. «Inline-кнопки и callback»).
- \`replyKeyboard\` - отсутствует: не менять; \`null\`: снять; \`{ rows }\`: поставить после успешной отправки.
- \`clientId\` до 128 символов; повтор с тем же clientId дедуплицируется.

Ответ:

\`\`\`json
{ "ok": true, "messageId": "uuid", "id": "uuid", "chatId": "uuid", "seq": 42, "createdAt": "2026-02-01T10:20:30.000Z", "deduped": false }
\`\`\`

HTTP 201 - новое сообщение, 200 - дубликат по \`clientId\` (\`deduped: true\`).

\`\`\`bash
curl -X POST https://hub.kintoapp.xyz/api/v1/bot/sendMessage -H "Authorization: Bearer kbt_..." -H "Content-Type: application/json" -d '{"chatId":"uuid","text":"Привет"}'
\`\`\`

Основные ошибки:

- 400 \`chat_required\`, \`invalid_chat\`, \`invalid_text\`, \`text_too_long\`, \`bot_not_started\`, \`bot_e2e_forbidden\`, \`bot_chat_unsupported\`, \`cannot_chat_with_self\`, \`invalid_reply_to\`.
- 403 \`not_a_member\`, \`banned\`, \`user_blocked\`, \`no_publish_permission\`.
- 404 \`chat\` или \`user\`.

## sendMedia

Сначала загрузите зашифрованный объект обычным путём \`POST /v1/objects\` (бот-токен принимается; файл шифрует сам бот). Формат байтов как у клиента: 12 байт nonce + AES-256-GCM ciphertext+tag, ключ base64url передаётся в \`file.key\`.

\`POST /bot/sendMedia\`

\`\`\`json
{
  "chatId": "uuid чата",
  "objectId": "uuid объекта",
  "file": {
    "key": "base64url-ключ",
    "name": "photo.jpg",
    "mime": "image/jpeg",
    "width": 512,
    "height": 512
  },
  "caption": "Подпись",
  "buttons": [],
  "replyKeyboard": null
}
\`\`\`

- \`objectId\` (или \`file.id\`) обязателен; объект должен быть active и принадлежать боту.
- \`file.key\` обязателен; \`name\` до 255, \`mime\` до 120; \`width\`, \`height\`, \`duration\` необязательны.
- \`caption\` до 4000 символов.
- Потолок загрузки - \`HUB_MAX_UPLOAD_MB\` (по умолчанию 25 МБ).
- Ответ как у \`sendMessage\`, плюс \`fileId\`.

## Алиасы медиа

\`sendPhoto\`, \`sendVideo\`, \`sendAudio\`, \`sendVoice\`, \`sendVideoNote\`, \`sendSticker\`, \`sendAnimation\`, \`sendDocument\` - тот же контракт, что \`sendMedia\` (\`objectId\` + \`file.key\`), но с проверкой MIME:

- \`sendPhoto\`, \`sendSticker\` - \`image/*\`;
- \`sendVideo\`, \`sendVideoNote\` - \`video/*\`;
- \`sendAudio\`, \`sendVoice\` - \`audio/*\`;
- \`sendAnimation\` - \`image/*\` или \`video/*\`;
- \`sendDocument\` - любой тип.

MIME присылает сам бот, это дружелюбная проверка, а не защита. Несовпадение - 400 \`invalid_media_type\`. В ответе есть \`mediaType\`.

## sendMediaGroup (альбом)

\`POST /bot/sendMediaGroup\`

\`\`\`json
{
  "chatId": "uuid",
  "media": [
    { "objectId": "uuid1", "file": { "key": "...", "name": "1.jpg", "mime": "image/jpeg" } },
    { "objectId": "uuid2", "file": { "key": "...", "name": "2.jpg", "mime": "image/jpeg" } }
  ],
  "caption": "Альбом"
}
\`\`\`

- 2-10 файлов, все объекты принадлежат боту и active.
- Альбом хранится одним сообщением (\`files\` в payload): клиент показывает сетку файлов; подпись одна - \`caption\` или подпись первого элемента.
- Ответ: \`{ ok, messageId, chatId, seq, fileIds, asChannel, deduped }\`.

## sendPoll

\`POST /bot/sendPoll\`

\`\`\`json
{
  "chatId": "uuid",
  "question": "Куда идём?",
  "options": ["Парк", { "text": "Кино" }],
  "isAnonymous": true,
  "allowsMultipleAnswers": false
}
\`\`\`

- Только группа или канал: в direct опросов нет (\`poll_direct_unsupported\`).
- Вопрос до 500 символов, 2-10 вариантов до 200 каждый (\`invalid_poll_question\`, \`invalid_poll_options\`).
- Опрос создаётся от имени бота; в канале - от имени канала (\`asChannel\`), голоса - обычные \`poll_votes\`.
- Ответ: \`{ ok, messageId, poll, asChannel, deduped }\`.

## sendChatAction

\`POST /bot/sendChatAction\` - \`{ "chatId": "uuid", "action": "typing" }\`.

Допустимы действия Telegram: \`typing\`, \`upload_photo\`, \`record_video\`, \`upload_video\`, \`record_voice\`, \`upload_voice\`, \`upload_document\`, \`find_location\`, \`record_video_note\`, \`upload_video_note\`. Клиент показывает событие как «печатает…». Неизвестное действие - 400 \`invalid_action\`.

## Каналы

Если бот состоит в канале с правом публикации, сообщение уходит как пост канала (в обновлении \`asChannel: true\`). Без права - 403 \`no_publish_permission\`.

- Пост канала в клиенте выглядит как обычное сообщение: тот же пузырь и фон, что в личных чатах.
- Владелец канала и администраторы могут отредактировать пост, в том числе подпись к медиа (медиа сохраняется); бот правит только свои сообщения через \`editMessage\`.

## Куда бот может писать

- Только в чаты, где он участник, или в direct-чат, который пользователь уже открыл.
- Боты не создают чаты и не вступают в них: бота добавляет человек.
- E2E-чаты ботам недоступны: отправка вернёт \`bot_e2e_forbidden\`.`,
      },
      {
        id: 'bots-edit',
        title: 'Редактирование и удаление',
        tags: ['edit', 'editmessage', 'editmessagebuttons', 'deletemessage', 'deletemessages', '48 часов', 'удаление'],
        body: `# Редактирование и удаление

## editMessage

\`POST /bot/editMessage\`

\`\`\`json
{ "chatId": "uuid", "messageId": "uuid", "text": "Новый текст", "buttons": null }
\`\`\`

- Только своё сообщение (\`not_your_message\`, 403).
- Только текстовое сообщение (\`bot_edit_text_only\`).
- Не старше 48 часов (\`edit_window_expired\`).
- \`text\` до 4000 символов.
- \`buttons\`: не передан - кнопки не трогаются; \`null\` - снять; массив - заменить.

Ответ: \`{ ok: true, messageId, chatId, seq }\`.

## editMessageButtons

\`POST /bot/editMessageButtons\`

\`\`\`json
{ "chatId": "uuid", "messageId": "uuid", "buttons": [[{ "text": "Ещё", "callbackData": "more" }]] }
\`\`\`

- Только своё сообщение.
- Меняет только кнопки: текст не перешифровывается и не редактируется.
- \`buttons\` обязателен; \`null\` снимает кнопки.
- Ответ: \`{ ok: true, messageId, chatId, buttons }\`.

## editMessageCaption

\`POST /bot/editMessageCaption\`

\`\`\`json
{ "chatId": "uuid", "messageId": "uuid", "caption": "Новая подпись" }
\`\`\`

- Только своё медиа-сообщение (\`bot_edit_media_only\` для текстовых), окно 48 часов.
- Меняет только подпись: файл, альбом и кнопки остаются. Пустая строка убирает подпись.
- \`caption\` до 4000 символов; \`message_unreadable\` - payload не расшифровался.
- Ответ: \`{ ok: true, messageId, chatId, seq, caption }\`.

## deleteMessage

\`POST /bot/deleteMessage\`

\`\`\`json
{ "chatId": "uuid", "messageId": "uuid" }
\`\`\`

- Своё сообщение - всегда; чужое - только с правом \`deleteMessages\` (бот-модератор или администратор чата), иначе 403 \`not_your_message\`.
- Удаляет для всех участников (как удаление scope=all у клиента).
- Ответ: \`{ ok: true }\`.

## deleteMessages

\`POST /bot/deleteMessages\`

\`\`\`json
{ "chatId": "uuid", "messageIds": ["uuid", "uuid"] }
\`\`\`

- Пачка до 100 сообщений одного чата (\`messageId\` как одиночный алиас).
- Все id проверяются до удаления: одна ошибка прав или отсутствия роняет всю пачку (\`invalid_message_ids\`, \`not_your_message\`, \`message\`).
- Ответ: \`{ ok: true, chatId, deleted: ["uuid", ...] }\`.

\`\`\`bash
curl -X POST https://hub.kintoapp.xyz/api/v1/bot/editMessage -H "Authorization: Bearer kbt_..." -H "Content-Type: application/json" -d '{"chatId":"uuid","messageId":"uuid","text":"Новый текст"}'
\`\`\`

Основные ошибки: 403 \`not_your_message\`; 400 \`bot_edit_text_only\`, \`bot_edit_media_only\`, \`edit_window_expired\`, \`invalid_text\`, \`text_too_long\`, \`buttons_required\`, \`invalid_buttons\`; 404 \`message\`; 409 \`message_unreadable\`.`,
      },
      {
        id: 'bots-moderation',
        title: 'Чат, участники и модерация',
        tags: ['getchat', 'getchatmember', 'getchatadministrators', 'модерация', 'ban', 'mute', 'restrict', 'promote', 'pin', 'администратор'],
        body: `# Чат, участники и модерация

Бот действует в чате по своей роли (владелец, admin, moderator, member) и персональным переключателям участника: \`canPost\` → publish, \`canDelete\` → deleteMessages, \`canPin\` → pinMessages. Владелец или администратор чата меняет их в карточке участника.

## Информация

\`POST /bot/getChat\` - \`{ chatId }\` или \`{ username }\` (direct-чат).

Ответ: \`{ ok, id, type, title, description, memberCount, pinnedMessageId, avatar, visibility, isPublic, encryption, myRole, myPermissions }\`.

\`POST /bot/getChatMember\` - \`{ chatId, userId }\`.

- \`status\`: \`creator\` | \`administrator\` | \`member\` | \`restricted\` | \`left\` | \`kicked\`.
- \`role\`, \`permissions\`, \`untilDate\` (мьют или бан), \`joinedAt\`, \`user\`.
- В канале чужого участника видно только администрации (\`not_admin\`); себя бот видит всегда.

\`POST /bot/getChatAdministrators\` - владелец, администраторы и модераторы (\`{ administrators: [...] }\`). В канале - только администрации.

\`POST /bot/getChatMemberCount\` - \`{ count }\` (в канале это подписчики).

## Модерация

Все действия пишутся в журнал \`chat_audit\` и рассылают realtime-события участникам.

- \`banChatMember\` \`{ chatId, userId, reason?, untilDate? | durationHours? }\` - бан и удаление из чата. Право \`manageBans\`.
- \`unbanChatMember\` \`{ chatId, userId }\` - снять бан.
- \`restrictChatMember\` \`{ chatId, userId, minutes? | untilDate? | durationHours?, canSendMessages?, reason? }\` - мьют; \`canSendMessages: true\`, \`minutes: 0\` или \`unmute: true\` снимают.
- \`promoteChatMember\` \`{ chatId, userId, role: "admin" | "moderator" }\` - повысить; \`demoteChatMember\` - вернуть в member. Право \`manageRoles\`; роль admin назначает только владелец.
- \`pinChatMessage\` \`{ chatId, messageId }\` / \`unpinChatMessage\` \`{ chatId }\` / \`unpinAllChatMessages\` \`{ chatId }\`. Право \`pinMessages\` (в direct не требуется).
- \`setChatTitle\` \`{ chatId, title }\` (≤64) и \`setChatDescription\` \`{ chatId, description }\` (≤500, пусто очищает) - группы и каналы, право \`manageInfo\` или владелец.
- \`leaveChat\` \`{ chatId }\` - выйти из группы/канала (в группе остаётся системное \`member_left\`); личные чаты покинуть нельзя: \`leave_chat_unsupported\`.
- \`getChatHistory\` \`{ chatId, limit? (1..100, по умолчанию 50), beforeSeq? }\` - история новыми первыми с расшифрованным Hub-ом текстом. В группе без \`canReadAllMessages\` бот видит только свои сообщения; в direct и канале - все. Ответ: \`{ ok, chatId, messages: [{ id, seq, kind, createdAt, sender, text, caption, file, replyToId, unreadable }], nextBeforeSeq }\`.

Нельзя банить или мьютить владельца чата и себя: \`cannot_ban_owner\`, \`cannot_mute_owner\`, \`cannot_ban_self\`, \`cannot_mute_self\`. В direct модерации нет: \`moderation_direct_unsupported\`.

Основные ошибки: 403 \`no_permission\`, \`not_admin\`, \`insufficient_role\`, \`admin_role_requires_owner\`; 400 \`user_id_required\`, \`invalid_message\`, \`invalid_role\`, \`invalid_minutes\`, \`invalid_duration\`, \`invalid_until_date\`, \`mute_unsupported_chat\`, \`chat_info_unsupported\`, \`leave_chat_unsupported\`, \`invalid_before_seq\`; 404 \`user\`, \`member\`, \`message\`.`,
      },
      {
        id: 'bots-forward',
        title: 'Пересылка, копирование и файлы',
        tags: ['forward', 'copy', 'forwardmessage', 'copymessage', 'getfile', 'файл', 'скачать'],
        body: `# Пересылка, копирование и файлы

## forwardMessage и copyMessage

\`POST /bot/forwardMessage\` и \`POST /bot/copyMessage\`

\`\`\`json
{ "chatId": "uuid целевого чата", "fromChatId": "uuid чата-источника", "messageId": "uuid" }
\`\`\`

- Бот должен состоять в обоих чатах; в целевой канал - иметь право \`publish\`.
- \`forwardMessage\` сохраняет шапку «переслано от» (\`header.forward\`): канал раскрывается названием, у группы - автор.
- \`copyMessage\` отправляет то же содержимое заново без шапки.
- Переносятся текст и медиа; опросы и системные сообщения - 400 \`forward_kind_unsupported\`.
- У медиа-альбома получатели гарантированно получают доступ к первому файлу; для остальных файлов нужен grant или повторная отправка.
- \`clientId\` дедуплицирует повтор, как у отправки.
- Ответ: \`{ ok, messageId, chatId, seq, forwarded, asChannel, deduped }\`.

## Пачки: forwardMessages и copyMessages

\`POST /bot/forwardMessages\` и \`POST /bot/copyMessages\`

\`\`\`json
{ "chatId": "uuid", "fromChatId": "uuid", "messageIds": ["uuid", "uuid"] }
\`\`\`

- До 50 id за запрос (\`invalid_message_ids\`); источник и получатель резолвятся один раз.
- Каждое сообщение отправляется отдельно: плохие id попадают в \`failed: [{ messageId, error }]\`, остальные доходят.
- Ответ: \`{ ok, chatId, forwarded, asChannel, messages: [{ messageId, chatId, seq, createdAt }], failed }\`.

## getChatHistory

\`POST /bot/getChatHistory\` - \`{ chatId, limit?, beforeSeq? }\`: последние сообщения новыми первыми, текст расшифрован Hub-ом. В группе без \`canReadAllMessages\` бот видит только свои сообщения; в direct и канале - все. Отдельный раздел - в «Чат, участники и модерация».

## getFile

\`POST /bot/getFile\` - \`{ fileId: "uuid объекта" }\` (алиас \`objectId\`).

Бот видит свои объекты, объекты с явным grant и объекты из чатов, где он состоит.

Ответ:

\`\`\`json
{
  "ok": true,
  "fileId": "uuid",
  "fileUniqueId": "uuid",
  "fileSize": 12345,
  "sha256": "...",
  "downloadPath": "/v1/objects/uuid",
  "downloadUrl": "https://hub.example/v1/objects/uuid",
  "proxyUrl": "https://hub.example/v1/objects/uuid/proxy"
}
\`\`\`

Скачивание - \`GET /v1/objects/:id\` с тем же bot-токеном (\`Authorization: Bearer kbt_...\`); \`/proxy\` - резервный путь через Hub, когда узел недоступен. Нет доступа - 403 \`no_access\`, объекта нет - 404 \`object\`.`,
      },
      {
        id: 'bots-buttons',
        title: 'Inline-кнопки и callback',
        tags: ['buttons', 'inline', 'callback', 'callbackdata', 'webapp', 'answerCallbackQuery', 'url'],
        body: `# Inline-кнопки и callback

## Формат

\`buttons\` в \`sendMessage\`/\`sendMedia\`/\`editMessage\`/\`editMessageButtons\` - массив рядов:

\`\`\`json
[
  [{ "text": "Открыть сайт", "url": "https://example.com" }],
  [
    { "text": "Купить", "callbackData": "buy:42" },
    { "text": "Мини", "webApp": {} }
  ]
]
\`\`\`

Ограничения:

- до 8 рядов, до 8 кнопок в ряду;
- \`text\` от 1 до 64 символов после trim;
- ровно одно действие: \`url\`, \`webApp\` или \`callbackData\`;
- \`url\` до 512 символов, https (http только для localhost/127.0.0.1/::1);
- \`webApp\` доступен только при привязанном мини-приложении; \`appId\` обязан совпадать с ним или не указываться;
- \`callbackData\` от 1 до 256 символов.

Коды ошибок: \`invalid_buttons\`, \`invalid_button_text\`, \`invalid_button_action\`, \`invalid_button_url\`, \`webapp_bot_not_linked\`, \`webapp_app_mismatch\`, \`invalid_button_callback\`.

## Нажатие

Клиент нажимает кнопку и вызывает:

\`POST /api/v1/chats/:chatId/messages/:messageId/callback\`

\`\`\`json
{ "buttonPath": [1, 0] }
\`\`\`

Можно вместо этого передать \`{ "row": 1, "column": 0 }\` или \`{ "callbackData": "buy:42" }\`.

- Работает только для callback-кнопок: \`url\` и \`webApp\` обрабатывает клиент.
- Лимит: 30 нажатий в минуту на пользователя.
- Ответ: \`{ ok: true, callbackId }\`.
- Бот-автор получает обновление \`callback_query\` (если оно не отфильтровано \`allowedUpdates\`).

## answerCallbackQuery

\`POST /bot/answerCallbackQuery\`

\`\`\`json
{ "callbackId": "uuid из callback_query", "text": "Готово", "showAlert": false }
\`\`\`

- \`text\` до 200 символов;
- \`showAlert: true\` покажет alert вместо тоста;
- ответ: \`{ ok: true }\`.

\`\`\`bash
curl -X POST https://hub.kintoapp.xyz/api/v1/bot/answerCallbackQuery -H "Authorization: Bearer kbt_..." -H "Content-Type: application/json" -d '{"callbackId":"uuid","text":"Готово"}'
\`\`\`

Ошибки: \`no_inline_buttons\`, \`not_callback_button\`, \`button_owner_not_bot\`, \`button_owner_gone\` (нажатие); \`callback\` (404), \`not_your_callback\` (403) - при ответе.

## webApp-кнопка

Открывает привязанное к боту мини-приложение прямо из чата. Внутри приложения тот же секрет может использоваться как \`mps_\`-секрет Mini API.`,
      },
      {
        id: 'bots-keyboard',
        title: 'Reply-клавиатура',
        tags: ['keyboard', 'replykeyboard', 'setreplykeyboard', 'removereplykeyboard', 'клавиатура'],
        body: `# Reply-клавиатура

## Установка

\`POST /bot/setReplyKeyboard\`

\`\`\`json
{ "chatId": "uuid", "rows": [["Да", "Нет"], ["Отмена"]] }
\`\`\`

- от 1 до 2 рядов;
- от 1 до 3 кнопок в ряду;
- каждая кнопка - строка от 1 до 64 символов после trim;
- только строки.

\`POST /bot/removeReplyKeyboard\` с \`{ chatId }\` (или \`username\`) снимает клавиатуру бота в этом чате.

Можно приложить к сообщению: поле \`replyKeyboard\` в \`sendMessage\`/\`sendMedia\`. \`undefined\` не трогает клавиатуру, \`null\` снимает, объект \`{ rows }\` ставит после успешной отправки.

## Как это видит клиент

Клиент рисует кнопки над полем ввода. Нажатие отправляет обычное сообщение с текстом кнопки: отдельного события «нажата reply-кнопка» бот не получает.

## Хранение

Хранится последняя клавиатура каждого бота в чате (пара chat × bot). Если несколько ботов ставят клавиатуры, клиент показывает самую свежую (\`chatInfo.replyKeyboard\`), но состояние у каждого бота своё: снятие одним ботом может открыть клавиатуру другого.

Ошибки: \`invalid_reply_keyboard\`, \`invalid_reply_keyboard_button\`.`,
      },
      {
        id: 'bots-commands',
        title: 'Команды, профиль и оформление',
        tags: ['commands', 'setmycommands', 'getmycommands', 'welcome', 'avatar', 'description', 'профиль'],
        body: `# Команды, профиль и оформление

## Команды

\`POST /bot/setMyCommands\`

\`\`\`json
{
  "commands": [
    { "command": "start", "description": "Запустить" },
    { "command": "help", "description": "Справка" }
  ]
}
\`\`\`

- до 100 команд;
- \`command\`: \`[a-z0-9_]{1,32}\`, без \`/\`, приводится к нижнему регистру, уникальна;
- \`description\` до 256 символов;
- \`GET /bot/getMyCommands\` возвращает \`{ commands }\`;
- \`POST /bot/deleteMyCommands\` очищает список.

Сессия владельца может работать с ботом через \`?botId=\` (get/delete) или \`GET /bots/:botId/commands\`.

## Приветствие

\`POST /bot/setWelcomeMessage\`

\`\`\`json
{ "text": "Здравствуйте! Я помогу с заказом." }
\`\`\`

- до 500 символов; \`null\` или пусто снимает текст (алиас поля - \`welcomeText\`);
- показывается карточкой в незапущенном прямом чате с ботом - над кнопкой «Старт», до первого сообщения пользователя.

## Описание

До 280 символов. Меняется в BotFather при создании, в кабинете разработчика или через \`PATCH /bots/:botId\` с \`{ "description": "..." }\`. Отдаётся в \`GET /bot/me\` как \`description\`.

## Аватар

- \`POST /bot/setAvatar\` с \`{ objectId, key, mime? }\`: объект загрузил сам бот; \`mime\` по умолчанию \`image/jpeg\` и должен начинаться с \`image/\`.
- \`DELETE /bot/deleteAvatar\` (или POST) снимает аватар.
- Владелец может сделать то же сессией: \`POST /bots/:botId/avatar\` и \`DELETE /bots/:botId/avatar\`.

Ошибки: \`invalid_commands\`, \`invalid_command\`, \`invalid_welcome_text\`, \`welcome_text_too_long\`, \`invalid_avatar_mime\`, \`object\` (404).`,
      },
      {
        id: 'bots-privacy',
        title: 'Приватность и видимость',
        tags: ['приватность', 'privacy', 'e2e', 'server', 'canreadall', 'группы', 'каналы'],
        body: `# Приватность и видимость

## Только server-чаты

Боты работают только в чатах с серверным шифрованием. В E2E-чатах ботов нет: Hub не может прочитать содержимое, бот не получит обновлений, а отправка вернёт \`bot_e2e_forbidden\`. Прямой чат человека с ботом всегда серверный.

## Что бот видит

- **Прямой чат**: все сообщения пользователя, кроме системных и собственных сообщений бота.
- **Группа или канал**: только если включено \`canReadAllMessages\`, либо сообщение адресовано боту - команда \`/cmd@bot\`, @упоминание бота или ответ на сообщение бота.
- Служебные чаты (поддержка, «Избранное») ботам недоступны.
- События участников приходят как \`member_joined\`, \`member_left\`, \`member_removed\`. Удалённый бот о своём удалении не узнает.

## Файлы

Входящий файл приходит метаданными: id, имя, mime, размер, ширина/высота/длительность. Ключа расшифровки в обновлении нет - бот не может прочитать файл пользователя. Для отправки своих файлов бот шифрует их сам и передаёт ключ в \`file.key\`.

## Ограничения

- Бот не создаёт чаты (\`bot_cannot_create_chats\`) и не вступает в них (\`bot_cannot_join\`): его добавляет человек.
- Системные боты @kintobots_app и @koin_bot работают только в личных чатах (\`system_bot_no_groups\`).
- Username бота неизменяем (\`bot_username_immutable\`).
- Бот не получает собственные сообщения и системные события.
- Бан или блокировка пользователя останавливают отправку (\`banned\`, \`user_blocked\`).

## canReadAllMessages

Флаг владельца: бот видит каждое сообщение в группах, где состоит. Без флага - только команды, упоминания и ответы. В прямом чате флаг не нужен.

Флаг меняется в кабинете разработчика или через \`PATCH /bots/:botId\` с \`{ "canReadAllMessages": true }\`.`,
      },
      {
        id: 'bots-mini',
        title: 'Боты и мини-приложения',
        tags: ['mini', 'webapp', 'link-mini', 'unlink-mini', 'mps', 'newbotmini', 'father-app'],
        body: `# Боты и мини-приложения

## Привязка

\`POST /bots/:botId/link-mini\` с \`{ "miniAppId": "uuid" }\` (сессия владельца; владелец должен владеть и ботом, и приложением).

- Один бот ↔ одно приложение.
- Конфликты: \`mini_already_linked\`, \`bot_already_linked\`.
- Секреты синхронизируются: \`mini_apps.secret_hash := bots.token_hash\`.
- В ответе есть пояснение: если plaintext токена неизвестен, вызовите rotate-token и получите токен, валидный для обоих API.

Отвязка: \`POST /bots/:botId/unlink-mini\` или \`DELETE /bots/:botId/link-mini\`.

## webApp-кнопки

\`webApp\` в inline-кнопке открывает привязанное мини-приложение прямо из чата. Без привязки кнопка отклоняется: \`webapp_bot_not_linked\`.

## Меню-кнопка мини-приложения

Настраиваемая пилюля над полем ввода в прямом чате с ботом (как menu button в Telegram). Хранится на боте (\`bots.menu_button\`, миграция 125), действует во всех его прямых чатах.

\`POST /bot/setChatMenuButton\`

\`\`\`json
{ "text": "Открыть игру", "color": "accent", "webAppUrl": "https://example.com/app" }
\`\`\`

- \`text\` - до 32 символов (пусто - дефолт «Открыть приложение»);
- \`color\` - пресет \`accent\` | \`success\` | \`danger\` | \`warning\` | \`neutral\` или hex \`#RGB\`/\`#RRGGBB\` (нормализуется в верхний \`#RRGGBB\`);
- \`webAppUrl\` - https-ссылка (можно \`null\`/«none», чтобы снять); кнопке нужно привязанное мини-приложение **или** этот URL, иначе \`menu_button_requires_web_app\`;
- альтернативная форма - \`{ "menuButton": { ... } }\`; \`menuButton: null\` или \`{ "none": true }\` снимает кнопку;
- это set-семантика: не переданное поле сбрасывается. Лимит 30 изменений в минуту.

\`POST /bot/getChatMenuButton\` (или GET) → \`{ ok, menuButton, effectiveMenuButton, miniAppId }\`: \`menuButton\` - сохранённый конфиг или null, \`effectiveMenuButton\` - то, что видит пользователь (с дефолтами).

Владелец может сделать то же через \`PATCH /bots/:botId\` с \`{ "menuButton": { "text": "...", "color": "..." } }\` (частичное обновление, \`null\` снимает).

Ошибки: \`invalid_menu_button\`, \`invalid_menu_button_text\`, \`menu_button_text_too_long\`, \`invalid_menu_button_color\`, \`invalid_menu_button_url\`, \`menu_button_requires_web_app\`.

## «Оботенные» мини-приложения

У мини-приложения может появиться бот: его секрет \`mps_...\` совпадает с токеном бота, поэтому один секрет работает и в Mini API, и в Bot API. \`/newbotmini\` создаёт такую пару сразу: \`kbt_\`-токен = секрет mini app.

## Father mini-app

«Kinto Bots» - first-party мини-приложение @kintobots_app. Только ему доступны bridge-методы \`bots.*\` (создание, список, патч, команды, привязка mini, ротация, аватар, suspend). Обычным мини-приложениям эти методы недоступны.

Интерфейс кабинета: вкладки «Мои боты», «Мини-аппы», «Создать бота» и «Создать пару»; тёмная или светлая тема приходит из Kinto. Карточки ботов показывают статус, привязанное мини-приложение и быстрые действия (сохранить, ротировать токен, приостановить, убрать webhook), а форма создания проверяет username до отправки и подсказывает суффикс \`_bot\`.

## В приложении

Экран «Разработчикам» → «Боты»:

- кнопка «Создать бота» открывает чат @kintobots_app;
- карточки ботов позволяют менять описание, приветствие, webhook, \`canReadAllMessages\`, команды, аватар, закреплённое мини-приложение, меню-кнопку (текст + цвет-пресет/hex) и выпускать новый токен;
- кнопка «Документация Bots API» открывает этот раздел базы знаний.`,
      },
      {
        id: 'bots-owner',
        title: 'Управление ботами владельцем',
        tags: ['owner', 'bots/my', 'patch', 'rotate', 'avatar', 'commands', 'link-mini', 'кабинет'],
        body: `# Управление ботами владельцем

Эти методы принимают только сессию владельца. Токен бота и ключ \`kpk_\` получают 403 \`session_required\`.

## Список ботов

\`GET /bots/my\` → \`{ bots: [...] }\`.

Поля карточки: \`id\`/\`botId\`/\`userId\`, \`username\`, \`displayName\`, \`description\`, \`welcomeText\`, \`avatar\` {objectId, key, mime} или null, \`canReadAllMessages\`, \`webhookUrl\`, \`miniAppId\`, \`pinnedMiniAppId\`, \`miniApp\` {id, name} или null, \`menuButton\` {text, color, webAppUrl} или null, \`status\`, \`suspended\`, \`createdAt\`.

## Ротация токена

\`POST /bots/:botId/rotate-token\` → \`{ ok, token, botId, miniSecret? }\`.

Старый токен сразу недействителен. \`miniSecret\` - тот же токен для привязанного мини-приложения.

## Настройки

\`PATCH /bots/:botId\` - частичный патч (принимает \`canReadAllMessages\` или \`can_read_all\`):

- \`description\` до 280, \`null\` очищает;
- \`welcomeText\` до 500, \`null\` очищает;
- \`webhookUrl\` (https) или \`null\`;
- \`webhookSecret\` до 256 или \`null\`;
- \`canReadAllMessages\` - boolean;
- \`allowedUpdates\` - массив типов обновлений или \`null\`;
- \`commands\` - до 100 команд;
- \`menuButton\` - \`{ text?, color?, webAppUrl? }\` (частично; \`null\` снимает) - меню-кнопка мини-приложения, см. «Боты и мини-приложения».

Ответ: карточка бота (как \`/bot/me\`).

## Аватар

- \`POST /bots/:botId/avatar\` с \`{ objectId, key, mime }\`;
- \`DELETE /bots/:botId/avatar\`.

Объект изображения загружается сессией владельца заранее.

## Команды

\`GET /bots/:botId/commands\` → \`{ commands }\`. Доступ: владелец, сам бот, или участник чата с ботом (передайте \`?chatId=\`).

## Привязка мини-приложения

- \`POST /bots/:botId/link-mini\` с \`{ miniAppId }\`;
- \`POST /bots/:botId/unlink-mini\`;
- \`DELETE /bots/:botId/link-mini\` - алиас отвязки.

\`\`\`bash
curl https://hub.kintoapp.xyz/api/v1/bots/my -H "Authorization: Bearer <токен сессии>"
\`\`\`

Ошибки: 403 \`not_owner\`, \`session_required\`; 404 \`bot\`, \`mini_app\`; 409 \`mini_already_linked\`, \`bot_already_linked\`; 400 \`invalid_mini_app\`.`,
      },
      {
        id: 'bot-payments',
        title: 'Платежи бота: счета и подписки',
        tags: ['платежи', 'payments', 'invoice', 'счёт', 'подписка', 'subscription', 'koin', 'пополнение', 'createInvoice', 'payment'],
        body: `# Платежи бота

Бот принимает оплату в KOIN: выставляет счёт пользователю, ведёт подписки и получает события через обновление \`payment\`. Все суммы - целые **милии KOIN** (1 KOIN = 1000 милии). Деньги двигаются только на Hub и только с подтверждения пользователя: бот не может списать чужой баланс или начислить себе KOIN.

## Счёт (invoice)

\`POST /bot/createInvoice\`

\`\`\`json
{
  "chatId": "uuid direct-чата с ботом",
  "amountMilli": 50000,
  "description": "Подписка на месяц",
  "payload": { "order": 42 },
  "clientId": "order-42",
  "expiresInSec": 86400
}
\`\`\`

- Плательщик - пользователь, у которого уже есть direct-чат с ботом: можно передать \`chatId\`, \`userId\` или \`username\`. Иначе \`bot_not_started\`/\`payer_required\`.
- \`amountMilli\` (или \`amountKoin\`) - от 1 до 1 000 000 000 милии (1 млн KOIN).
- \`description\` - до 200 символов, \`payload\` - любой JSON до 4 КБ (вернётся в событии оплаты).
- \`clientId\` - обязательный ключ идемпотентности: повтор с тем же \`clientId\` возвращает тот же счёт (\`duplicate: true\`).
- \`expiresInSec\` - от 60 секунд до 30 дней (по умолчанию сутки).
- Ответ: \`201 { ok, invoice }\` или \`200\` для повтора.

Создание счёта **не двигает деньги**: счёт \`pending\`, пока пользователь сам не подтвердит оплату в Kinto.

- \`GET /bot/invoices?status=&limit=&offset=\` - счета бота.
- \`GET /bot/invoices/:invoiceId\` - один счёт.
- \`POST /bot/invoices/:invoiceId/cancel\` - отменить неоплаченный счёт.

## Оплата пользователем

Пользователь видит счёт в Kinto (событие \`koin_invoice\` в реальном времени, а также в кошельке) и подтверждает:

- \`GET /koin/invoices?status=\` - счета к оплате;
- \`GET /koin/invoices/:id\`;
- \`POST /koin/invoices/:id/pay\` - оплатить с баланса (повтор идемпотентен, \`duplicate: true\`);
- \`POST /koin/invoices/:id/cancel\`.

Оплата - две записи ledger с общим ref (списание у плательщика, зачисление получателю), поэтому повтор кнопки не задваивает деньги. Не хватает баланса - HTTP 402 \`insufficient_funds\`; истёк срок - \`invoice_expired\`; чужой счёт - \`not_payer\`.

## Событие payment

Приходит в \`getUpdates\`/webhook, если \`payment\` разрешён в \`allowedUpdates\`:

\`\`\`json
{
  "update_id": 900,
  "payment": {
    "type": "invoice_paid",
    "invoiceId": "uuid",
    "amountMilli": 50000,
    "description": "Подписка на месяц",
    "payload": { "order": 42 },
    "payer": { "id": "uuid", "username": "alice" },
    "at": "2026-12-18T10:00:00.000Z"
  }
}
\`\`\`

Типы: \`invoice_paid\`, \`invoice_canceled\`, \`invoice_expired\`, \`subscription_started\`, \`subscription_renewed\`, \`subscription_failed\`, \`subscription_canceled\`, \`subscription_resumed\`.

## Подписки

Тарифы задаёт владелец бота сессией:

\`\`\`http
PUT /bot-subscriptions/:botId/plans
{ "plan": "pro", "label": "Pro", "amountMilli": 100000, "periodDays": 30, "maxUnits": 15, "features": { "parsers": 15 } }
\`\`\`

- \`GET /bot-subscriptions/:botId/plans\` - все тарифы (включая скрытые); \`active: false\` скрывает тариф из каталога.
- \`GET /bot-subscriptions/:botId/subscribers\` - подписчики бота (владелец).
- Пользователь оформляет подписку из кабинета/Kinto: \`GET /bot-subscriptions/:botId\`, \`POST …/subscribe {plan}\`, \`…/cancel\`, \`…/resume\`, \`…/retry\`.
- Продление автоматическое: за день до конца периода Hub списывает сумму с баланса подписчика в пользу владельца бота (или самого бота). Не удалось - статус \`past_due\`, 3 дня льготного доступа и повторные попытки; затем \`expired\`.
- Отмена выключает автопродление: подписка доживает оплаченный период.

## Пополнение баланса

Реального платёжного шлюза (карты) пока нет. Пользователь создаёт заявку \`POST /koin/topup-requests {amountMilli, note}\`, поддержка проверяет её и администратор подтверждает (\`POST /admin/koin/topup-requests/:id/resolve {action: "approve"|"reject"}\`) - только тогда KOIN зачисляются. Пополнить иначе можно переводом от другого пользователя (\`POST /koin/transfer\`) или получив Koin-чек в чате.

## Безопасность

- Бот не может инициировать списание: счёт оплачивает пользователь.
- Суммы, срок и плательщик проверяются на Hub; баланс никогда не уходит в минус.
- Получатель платежа фиксируется при создании счёта - бот не может его подменить.
- Один \`clientId\` = один счёт; секреты и токены в счёт не попадают.`,
      },
      {
        id: 'bots-limits',
        title: 'Лимиты и ошибки',
        tags: ['лимиты', 'limits', '429', 'ошибки', 'errors', 'rate limit'],
        body: `# Лимиты и ошибки

## Лимиты

- **Авторизация**: 300 запросов/мин на IP и 600/мин на бота.
- **Отправка** (\`sendMessage\`, \`sendMedia\`, \`setReplyKeyboard\`, \`removeReplyKeyboard\`): 120/мин на бота.
- **Правка** (\`editMessage\`, \`editMessageButtons\`): 60/мин на бота.
- **Нажатие inline-кнопки**: 30/мин на пользователя.
- **Модерация и служебные вызовы** (\`banChatMember\`, \`restrictChatMember\`, \`promoteChatMember\`, \`pinChatMessage\` и т.п.): 60/мин на бота.
- При превышении: HTTP 429 \`too_many_requests\`.

Лимитер хранится в памяти каждого инстанса Hub, поэтому в кластере суммарный порог может быть выше указанного.

## Формат ошибки

\`\`\`json
{ "error": "invalid_buttons", "message": "invalid_buttons", "details": null }
\`\`\`

- \`error\` - машиночитаемый код;
- \`message\` - обычно тот же код или пояснение;
- \`details\` - дополнительные данные (например, \`max\` у \`text_too_long\` или \`hint\` у \`bot_not_started\`).

## Частые коды

Авторизация и доступ:

- \`invalid_bot_token\`, \`bot_disabled\`, \`bot_token_required\`, \`session_required\`, \`too_many_requests\`.

Чат и отправка:

- \`chat_required\`, \`invalid_chat\`, \`chat\`, \`user\`, \`not_a_member\`;
- \`bot_not_started\`, \`bot_e2e_forbidden\`, \`bot_chat_unsupported\`;
- \`banned\`, \`user_blocked\`, \`no_publish_permission\`, \`cannot_chat_with_self\`, \`invalid_reply_to\`.

Сообщения:

- \`message\`, \`not_your_message\`, \`bot_edit_text_only\`, \`edit_window_expired\`, \`invalid_text\`, \`text_too_long\`.

Кнопки:

- \`invalid_buttons\`, \`invalid_button_text\`, \`invalid_button_action\`, \`invalid_button_url\`, \`invalid_button_callback\`;
- \`webapp_bot_not_linked\`, \`webapp_app_mismatch\`, \`no_inline_buttons\`, \`not_callback_button\`;
- \`callback\`, \`not_your_callback\`.

Файлы:

- \`file_required\`, \`invalid_object\`, \`file_key_required\`, \`object\`, \`object_too_large\`.

Чат, участники, модерация:

- \`user_id_required\`, \`invalid_message\`, \`invalid_role\`, \`invalid_minutes\`, \`invalid_duration\`, \`invalid_until_date\`;
- \`no_permission\`, \`not_admin\`, \`insufficient_role\`, \`admin_role_requires_owner\`;
- \`cannot_ban_self\`, \`cannot_ban_owner\`, \`cannot_mute_self\`, \`cannot_mute_owner\`;
- \`moderation_direct_unsupported\`, \`roles_direct_unsupported\`, \`administrators_direct_unsupported\`, \`mute_unsupported_chat\`.

Пересылка, опросы, альбомы, файлы:

- \`forward_kind_unsupported\`, \`forward_to_same_chat\`, \`message_unreadable\`, \`invalid_media_type\`, \`invalid_media_group\`;
- \`poll_direct_unsupported\`, \`invalid_poll_question\`, \`invalid_poll_options\`, \`invalid_action\`;
- \`no_access\`.

Webhook, команды, клавиатура:

- \`invalid_url\`, \`https_required\`, \`invalid_allowed_updates\`;
- \`invalid_commands\`, \`invalid_command\`;
- \`invalid_reply_keyboard\`, \`invalid_reply_keyboard_button\`.

## HTTP-коды

- 400 - неверные поля или состояние (например, бот не может писать первым).
- 401 - токен неизвестен или бот отключён.
- 403 - нет прав (чужое сообщение, не участник, не владелец).
- 404 - чат, пользователь, сообщение или объект не найдены.
- 409 - конфликт (например, E2E-чат или уже привязанное мини-приложение).
- 429 - лимит запросов.

## Диагностика

- 401: проверьте префикс токена и что бот не \`suspended\`.
- 403 \`bot_token_required\`: вы попали в bot-метод с сессией вместо токена бота.
- 400 \`bot_not_started\`: пользователь должен сначала написать боту и открыть direct-чат.
- 404 \`object\`: объект не загружен ботом или ещё не active.
- Webhook молчит: \`getWebhookInfo\` покажет \`lastError\` и \`pendingCount\`.`,
      },
      {
        id: 'bots-examples',
        title: 'Примеры: echo-бот и webhook',
        tags: ['примеры', 'examples', 'echo', 'node', 'polling', 'webhook', 'curl'],
        body: `# Примеры

## Эхо-бот на long polling (Node.js)

Файл \`echo-bot.mjs\`. Токен передаётся переменной окружения. Подтверждённые обновления Hub уже не вернёт, но чтобы после перезапуска не обработать последнюю пачку повторно, сохраните \`nextOffset\` и передайте его через \`BOT_OFFSET\`.

\`\`\`js
const BASE = 'https://hub.kintoapp.xyz/api/v1/bot';
const TOKEN = process.env.BOT_TOKEN;

async function call(method, body) {
  const res = await fetch(BASE + '/' + method, {
    method: body ? 'POST' : 'GET',
    headers: {
      authorization: 'Bearer ' + TOKEN,
      'content-type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(method + ': ' + (data.error || res.status));
  return data;
}

let offset = Number(process.env.BOT_OFFSET || 0);
for (;;) {
  try {
    const page = await call('getUpdates?offset=' + offset + '&timeout=25');
    offset = page.nextOffset;
    for (const u of page.updates) {
      const msg = u.message;
      if (msg && msg.text) {
        await call('sendMessage', {
          chatId: msg.chatId,
          text: 'Эхо: ' + msg.text,
          replyTo: msg.id,
        });
      }
      if (u.callback_query) {
        await call('answerCallbackQuery', {
          callbackId: u.callback_query.id,
          text: 'Нажато: ' + u.callback_query.data,
        });
      }
    }
  } catch (e) {
    console.error(String(e));
    await new Promise((r) => setTimeout(r, 3000));
  }
}
\`\`\`

Запуск:

\`\`\`bash
BOT_TOKEN=kbt_... node echo-bot.mjs
\`\`\`

Перед запуском пользователь должен открыть чат с ботом и нажать «Старт» / отправить \`/start\`: бот не может начать чат первым.

## Webhook-сервер (Node.js)

\`\`\`js
import http from 'node:http';

const API = process.env.BOT_API || 'https://hub.kintoapp.xyz/api/v1/bot';
const TOKEN = process.env.BOT_TOKEN;
const SECRET = process.env.WEBHOOK_SECRET;

async function reply(chatId, text) {
  await fetch(API + '/sendMessage', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + TOKEN,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ chatId, text }),
  });
}

http.createServer((req, res) => {
  if (req.method !== 'POST') { res.writeHead(405).end(); return; }
  if (req.headers['x-kinto-bot-secret'] !== SECRET) { res.writeHead(401).end(); return; }
  let raw = '';
  req.on('data', (chunk) => { raw += chunk; });
  req.on('end', async () => {
    res.writeHead(200).end('ok');
    try {
      const update = JSON.parse(raw);
      const msg = update.message;
      if (msg && msg.text) await reply(msg.chatId, 'Эхо: ' + msg.text);
    } catch (e) {
      console.error(String(e));
    }
  });
}).listen(8080, () => console.log('webhook on :8080'));
\`\`\`

## Установка webhook

\`\`\`bash
curl -X POST https://hub.kintoapp.xyz/api/v1/bot/setWebhook -H "Authorization: Bearer kbt_..." -H "Content-Type: application/json" -d '{"url":"https://bot.example.com/webhook","secretToken":"s3cret","allowedUpdates":["message","callback_query"]}'
\`\`\`

Проверка:

\`\`\`bash
curl https://hub.kintoapp.xyz/api/v1/bot/getWebhookInfo -H "Authorization: Bearer kbt_..."
\`\`\`

## Проверка токена и отправка

\`\`\`bash
curl https://hub.kintoapp.xyz/api/v1/bot/me -H "Authorization: Bearer kbt_..."
curl -X POST https://hub.kintoapp.xyz/api/v1/bot/sendMessage -H "Authorization: Bearer kbt_..." -H "Content-Type: application/json" -d '{"chatId":"uuid","text":"Привет"}'
\`\`\`

## Чек-лист

- Токен живёт только на сервере, не в клиенте и не в репозитории.
- Выбран один способ приёма обновлений: polling или webhook.
- Webhook отвечает 2xx быстрее 10 секунд; тяжёлую работу делает после ответа.
- offset сохраняется между перезапусками, иначе будут дубли.
- Для webhook нужен публичный https-адрес (или туннель); long polling работает из-за NAT.
- Файл сначала загружается объектом от имени бота, затем отправляется с ключом в \`file.key\`.
- Пользователь должен сам начать чат с ботом.`,
      },
    ],
  },
];
