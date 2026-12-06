/** Документация клиентского API Kinto (доступ по API-ключу). Формат: упрощённый Markdown (см. DocView). */
export const CLIENT_API_DOC = String.raw`
# Клиентский API Kinto

API позволяет своим программам, ботам, виджетам и устройствам работать от имени вашего аккаунта в рамках прав, которые вы выдали ключу. Базовый адрес: ${'`'}https://<домен Kinto>/api${'`'} (на каждом сервере кластера доступен тот же путь). Все пути ниже начинаются с ${'`'}/v1${'`'}.

## 1. Авторизация

Ключ создаётся в «Настройки → API-ключи». Секрет вида ${'`'}kpk_…${'`'} показывается один раз. Передавайте его в заголовке:

${'```'}
Authorization: Bearer kpk_XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX
${'```'}

Ключ действует от вашего имени, но только:
- в рамках выбранных **областей доступа** (scopes);
- для **разрешённых чатов** (если вы ограничили ключ);
- с **разрешённых IP и Origin** (если заданы);
- до **срока действия** и в пределах **лимита запросов в минуту**.

Ключ НЕ может: входить в аккаунт, менять пароль и устройства, управлять ключами, пользоваться админкой, удалять аккаунт. Любой метод, которого нет в таблице ниже, вернёт ${'`'}403 api_key_scope${'`'}.

## 2. Области доступа

${'```'}
chats.read       Список чатов, информация о чатах, ключ серверного чата
messages.read    Чтение сообщений и комментариев, отметка «прочитано»
messages.send    Отправка сообщений и комментариев, индикатор набора
profile.read     Свой и чужие профили, поиск пользователей
profile.write    Изменение своего профиля и аватара
modules.read     Информация о ваших модулях kMesh
${'```'}

## 3. Методы

${'```'}
GET    /v1/me                                         profile.read
PATCH  /v1/me                                         profile.write
PUT    /v1/me/avatar                                  profile.write
DELETE /v1/me/avatar                                  profile.write
GET    /v1/users/search?q=<строка>                    profile.read
GET    /v1/users/<username>/profile                   profile.read
GET    /v1/chats                                      chats.read
GET    /v1/chats/<id>                                 chats.read
GET    /v1/chats/<id>/key                             chats.read
GET    /v1/chats/<id>/messages?before=&after=&limit=  messages.read
GET    /v1/chats/<id>/messages/<messageId>            messages.read
POST   /v1/chats/<id>/read                            messages.read
GET    /v1/chats/<id>/posts/<postId>/comments         messages.read
POST   /v1/chats/<id>/messages                        messages.send
POST   /v1/chats/<id>/mesh-text                       messages.send
POST   /v1/chats/<id>/posts/<postId>/comments         messages.send
POST   /v1/chats/<id>/typing                          messages.send
GET    /v1/modules                                    modules.read
GET    /v1/modules/<id>                               modules.read
GET    /v1/kmesh/v1/modules                           modules.read
POST   /v1/objects                                    messages.send   (загрузка зашифрованного файла)
${'```'}

Пример запроса:

${'```'}
curl -s https://kintoapp.xyz/api/v1/me -H "Authorization: Bearer kpk_…"
${'```'}

Ответ (поля могут дополняться, не полагайтесь на отсутствие новых):

${'```'}
{
  "id": "0b1c…",
  "username": "alice",
  "displayName": "Алиса",
  "email": "alice@example.com",
  "avatar": { "objectId": "…", "key": "…", "mime": "image/jpeg" },
  "birthday": "1998-04-02",
  "location": "Москва"
}
${'```'}

## 4. Чаты и сообщения

Содержимое сообщений на сервере хранится в зашифрованном виде на узлах хранения. Для чатов с **серверным шифрованием** ключ выдаёт метод ${'`'}GET /v1/chats/<id>/key${'`'}; личные **e2e-чаты** ключу недоступны (ответ ${'`'}400 e2e_chat${'`'}).

${'```'}
GET /v1/chats/<id>/key
→ { "key": "<base64, 32 байта>", "version": 3, "rotatedAt": "2026-12-01T10:00:00.000Z" }
${'```'}

### Чтение

${'```'}
GET /v1/chats/<id>/messages?limit=50&before=120
→ [
  {
    "id": "…", "seq": 119, "chatId": "…", "kind": "text",
    "objectId": "…",                    // шифртекст на узлах хранения
    "envelopeB64": "<base64url>",       // шифртекст inline, если сообщение короткое
    "nonce": "<base64>", "header": { "nonce": "<base64>" },
    "sizeBytes": 64, "replyTo": null, "clientId": "…",
    "senderUserId": "…", "senderUsername": "bob",
    "createdAt": "2026-12-05T20:11:03.000Z",
    "reactions": [], "delivered": true, "read": false
  }
]
${'```'}

- ${'`'}before${'`'} — вернуть сообщения старше указанного ${'`'}seq${'`'}; ${'`'}after${'`'} — новее. ${'`'}limit${'`'} до 100.
- Текст расшифровывается так: AES-256-GCM, ключ — ${'`'}key${'`'} чата (base64), nonce — ${'`'}header.nonce${'`'}, шифртекст — ${'`'}envelopeB64${'`'} либо содержимое объекта ${'`'}objectId${'`'} (последние 16 байт — тег). Открытый текст — JSON ${'`'}{"text":"…"}${'`'}.
- Файлы (${'`'}kind${'`'} ≠ text) шифруются отдельным ключом, который лежит внутри зашифрованного сообщения.

### Отправка

1. Зашифруйте ${'`'}{"text":"Привет"}${'`'} ключом чата (AES-256-GCM, случайный nonce 12 байт).
2. Загрузите шифртекст как объект: ${'`'}POST /v1/objects${'`'} с ${'`'}Content-Type: application/octet-stream${'`'} → ${'`'}201 { "id": "<objectId>", "sizeBytes": 64, "sha256": "…", "replicas": 3 }${'`'}.
3. Отправьте сообщение:

${'```'}
POST /v1/chats/<id>/messages
{
  "objectId": "<id из шага 2>",
  "nonce": "<nonce, base64>",
  "kind": "text",
  "clientId": "my-bot-0001",          // защита от дублей при повторе запроса
  "replyTo": "<id сообщения>",        // необязательно
  "pushText": "Привет",               // короткий текст для уведомления (необязательно)
  "inlineB64": "<шифртекст base64url>" // необязательно, для коротких сообщений (до 8 КБ)
}
→ 201 { "type": "message", "chatId": "…", "message": { "id": "…", "seq": 120, "createdAt": "…", … } }
${'```'}

Лимит: 120 сообщений в минуту на аккаунт. В каналах публикуют владелец и участники с правом publish; в личные чаты нельзя писать заблокировавшему вас пользователю.

## 5. Ошибки

Формат: ${'`'}{ "error": "<код>", "message": "<описание>" }${'`'}.

${'```'}
401 invalid_api_key        ключ не найден
403 api_key_disabled       ключ отключён владельцем
403 api_key_expired        срок действия истёк
403 api_key_scope          нет нужной области либо метод недоступен ключам
403 api_key_chat_scope     чат не входит в список разрешённых
403 api_key_ip_denied      IP не в списке разрешённых
403 api_key_origin_denied  Origin не в списке разрешённых
403 api_key_module_only    ключ модуля работает только с самого модуля
403 not_a_member           вы не участник чата
403 banned                 вам запрещено писать в чат
429 rate_limited           превышен лимит запросов
${'```'}

## 6. Рекомендации

- Выдавайте ключу минимум прав и ограничивайте чатами и IP.
- Не храните ключ в коде страниц и репозиториях. Утёк — перевыпустите или удалите ключ.
- При ${'`'}429${'`'} повторяйте запрос с задержкой; отправку делайте идемпотентной через ${'`'}clientId${'`'}.
- Для интеграций внутри самого Kinto (мини-приложения) используйте Mini API — он безопаснее и не выдаёт доступ к аккаунту.
`;
