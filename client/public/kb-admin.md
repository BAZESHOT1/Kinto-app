# База знаний Kinto - администраторам

Формат: Markdown. Разделы идут в порядке навигации, у каждого стабильный id.

## Содержание

- [Администрирование / Обзор админской базы знаний](#admin-overview)
- [Администрирование / Роли и доступы](#admin-access)
- [Администрирование / Где что лежит в репозитории](#admin-repo-map)
- [Hub / Архитектура Hub](#admin-hub-architecture)
- [Hub / Маршруты Hub](#admin-hub-routes)
- [Hub / Инструменты автора канала (Hub)](#admin-hub-channel-creator-tools)
- [Hub / Обработка фото и видео (ffmpeg)](#admin-media-processing)
- [Hub / Фоновые задачи](#admin-hub-background)
- [Hub / Аутентификация, сессии и realtime](#admin-hub-auth-realtime)
- [База данных / PostgreSQL в Hub](#admin-db-overview)
- [База данных / Миграции: как устроены и как добавить](#admin-db-migrations)
- [База данных / Обзор таблиц](#admin-db-tables)
- [База данных / Полезные SQL-запросы](#admin-db-queries)
- [Кластер / Кластер из трёх серверов](#admin-cluster-architecture)
- [Кластер / Отказоустойчивость и runbook](#admin-cluster-ha)
- [Кластер / DNS-failover через Cloudflare](#admin-cluster-dns)
- [Кластер / HA-аудит и остаточные риски](#admin-cluster-audit)
- [Деплой / Порядок выкладки](#admin-deploy-order)
- [Деплой / update-server.sh: что делает](#admin-deploy-update-server)
- [Деплой / Новый сервер с нуля](#admin-deploy-bootstrap)
- [Деплой / Откат](#admin-deploy-rollback)
- [Резервные копии / Бэкапы Hub](#admin-backup-overview)
- [Резервные копии / Проверка восстановления (restore-drill)](#admin-backup-restore-drill)
- [Резервные копии / Секреты вокруг бэкапов](#admin-backup-secrets)
- [kMesh / kMesh в эксплуатации](#admin-kmesh-ops)
- [kMesh / Гибридная связь и протокол приложений](#admin-kmesh-hybrid)
- [kMesh / Ключи модулей (nodeKeys)](#admin-kmesh-keys)
- [kMesh / Баны модулей и кластеров](#admin-kmesh-bans)
- [Модули и прошивка / Идентичность модуля](#admin-modules-identity)
- [Модули и прошивка / Привязка и передача модуля](#admin-modules-transfer)
- [Модули и прошивка / OTA по kMesh](#admin-modules-ota)
- [Модули и прошивка / Сборка и версии прошивки](#admin-modules-firmware)
- [Звонки / LiveKit и серверы звонков](#admin-calls-architecture)
- [Звонки / Голос через E-kMesh](#admin-calls-mesh)
- [Звонки / Диагностика звонков](#admin-calls-diagnostics)
- [Безопасность / Секреты и ключи](#admin-security-secrets)
- [Безопасность / TLS и сертификаты](#admin-security-tls)
- [Безопасность / Что нельзя коммитить](#admin-security-rules)
- [Админ-панель / Вкладки панели](#admin-panel-overview)
- [Админ-панель / Отдельный админ-SPA (/admin)](#admin-panel-web)
- [Админ-панель / Действия модерации и API](#admin-panel-actions)
- [Админ-панель / Просмотр документации и БЗ](#admin-panel-docs)
- [Релизы / Версии и правило bump](#admin-release-versions)
- [Релизы / Публикация и сборки](#admin-release-publish)
- [Релизы / Документация в том же коммите](#admin-release-docs)
- [Диагностика / Быстрая диагностика Hub и сервера](#admin-diagnostics-hub)
- [Диагностика / Метрики маршрутизации kMesh](#admin-diagnostics-routing)
- [Диагностика / Отладка модуля через bridge](#admin-diagnostics-module-debug)
- [Диагностика / Типичные проблемы](#admin-diagnostics-common)
- [Перевод сообщений / Провайдеры перевода, лимиты и приватность](#admin-translate)
- [Парсер-бот / Парсер-бот: сервис, подписки и данные](#admin-parser-bot)

# Администрирование

<a id="admin-overview"></a>

## Обзор админской базы знаний

Админская база знаний Kinto - справочник оператора: Hub, база данных, кластер, деплой, бэкапы, kMesh, модули, звонки, безопасность, админ-панель, релизы и диагностика.

## Откуда берётся контент

- Файл содержания: `client/src/docs/kb/content/admin.ts` (этот документ).
- Типы: `client/src/docs/kb/types.ts` (`KbGroup`, `KbSection`).
- Реестр: `client/src/docs/kb/index.ts` - `ADMIN_KB_GROUPS` подключается как `ADMIN_KB` и отдаётся в пространстве `admin`.
- Подробные исходники: `services/hub/docs/*.md`, `docs/*.md`, скрипты `scripts/*`.

## Как читать

- Навигация - по группам слева; поиск ищет по заголовку, тегам и тексту раздела.
- У каждого раздела есть стабильный id (например, `admin-db-migrations`) - на него можно ссылаться из тикета или чата.
- Raw-режим: `/kb/admin?raw=1` отдаёт всю базу знаний одним Markdown-документом (функция `kbMarkdown()` в `client/src/docs/kb/index.ts`). Удобно забирать агенту или складывать в тикет.

## Правило актуальности

Любое изменение пользовательской или админской функции обязано обновить базу знаний **в том же коммите** (`AGENTS.md`). Новая ручка, лимит, разрешение или настройка - новый раздел или правка существующего; удалённая функция удаляется из БЗ.

## Что здесь искать

- Hub и БД: `admin-hub`, `admin-db`.
- Кластер, деплой, бэкапы: `admin-cluster`, `admin-deploy`, `admin-backup`.
- kMesh, модули, звонки: `admin-kmesh`, `admin-modules`, `admin-calls`.
- Безопасность, панель, релизы: `admin-security`, `admin-panel`, `admin-release`.
- Диагностика: `admin-diagnostics`.

<a id="admin-access"></a>

## Роли и доступы

## Кто такой администратор

- Администратор - пользователь с `users.role = 'admin'` в базе Hub.
- `requireAdmin()` в Hub (`services/hub/src/auth.ts`) пускает админа по JWT пользователя **или** по заголовку `x-admin-token`, равному `HUB_ADMIN_TOKEN` из окружения сервера.
- `x-admin-token` нужен для скриптов, `curl` и аварийного доступа; обычный клиент ходит под JWT.
- Обычный пользователь проходит только `requireAuth()`; админ-маршруты для него закрыты. Отказ намеренно выглядит как **404** `not_found`, а не 401/403 (см. `admin-panel-web`).
- `resolveAdmin()` в `auth.ts` - та же проверка для раздачи HTML админки: `x-admin-token`, `Authorization: Bearer` или `?access_token=`.

## Где включается панель

- В клиенте: «Админка» (настройки, «О приложении», навбар) - показывается только при роли admin и открывает отдельный SPA `/admin` в WebView.
- API: все админ-маршруты лежат под `/v1/admin/*` (см. `admin-panel-actions`).

## Как выдаётся роль

- Через админ-панель: «Аккаунты» → карточка аккаунта → «Роль» (`PATCH /v1/admin/users/:id/role`, тело `{role: 'user'|'admin'}`).
- Список ролей и число аккаунтов в каждой: `GET /v1/admin/users/roles`; фильтр по роли есть и в каталоге `GET /v1/admin/users/directory?role=`.
- Меняет роль только действующий администратор по **пользовательскому JWT**: `x-admin-token` для этого маршрута не принимается, потому что в журнале нужен конкретный актор.
- Каждое изменение пишется в `audit_log` (`user_role_changed`: кто, кому, from → to) и уходит целевому клиенту realtime-событием `role_changed` (обновить `me.role`).
- Защита: допустимы только `user` и `admin`; боту роль не меняется (403 `bot_role_not_changeable`); последнего администратора нельзя разжаловать ни себе, ни другому (409 `last_admin`).
- Роль читается из БД на каждый админ-запрос, поэтому действует без перевыпуска токена: повышение сразу открывает `/v1/admin/*`, понижение сразу закрывает.
- Или напрямую в БД (`update users set role = 'admin' where username = '...';`) с последующей проверкой.

## Правила безопасности

- `HUB_ADMIN_TOKEN` - секрет: только в `.env` серверов (права 600), не в репозитории и не в базе знаний.
- Каждое действие модерации пишется в `audit_log`: кто, что, над кем и с какой причиной. Причина блокировки обязательна.
- Модерация удаляет/блокирует данные, но не читает E2E-переписку: Hub не владеет ключами секретных чатов.
- Удалённые объекты и сообщения по возможности восстановимы (soft delete, `/restore`), но не полагайтесь на это как на откат: перед массовыми действиями лучше бэкап.

<a id="admin-repo-map"></a>

## Где что лежит в репозитории

## Каталоги репозитория

- `client/` - приложение Expo/React Native (web, iOS, Android, Windows), в том числе `client/src/docs/kb/` (эта база знаний).
- `admin/` - отдельный админ-SPA (Expo web-only), раздаётся под `/admin`. В публичный репозиторий не публикуется: `scripts/publish-public.mjs` зеркалит только `client/` и `firmware/`.
- `services/hub/` - Hub: `src/` (Fastify-приложение), `sql/` (миграции), `docs/` (серверная документация).
- `services/node/` - узел хранения фрагментов (системный, разворачивается администрацией на сервере).
- `services/firmware-builder/` - сборщик прошивок для модулей.
- `services/kmesh-audio/` - мост голоса kMesh ↔ LiveKit.
- `services/patroni/`, `services/haproxy/` - кластер PostgreSQL и маршрутизация SQL.
- `firmware/klinto_core/` - прошивка модулей (PlatformIO), `VERSION` и `BUILD`.
- `docs/` - общерепозиторные доки: `cluster.md`, `cluster-ha.md`, `operations.md`, `backup-restore-drill.md`, `release-process.md`, `calls.md`, `MODULE-DEBUG.md`, `ROUTING_METRICS.md`.
- `scripts/` - эксплуатационные скрипты: `update-server.sh`, `backup-hub.sh`, `self-heal.sh`, `install-self-heal.sh`, `bootstrap-new-server.sh`, `publish-public.mjs`, `dns-failover.mjs`.
- `docker-compose.cluster.yml`, `docker-compose.call.yml` (и другие compose-файлы) - раскладка стеков.

## Что развёрнуто на сервере

- Корень развёртки: `/opt/swarmgram`.
- `/opt/swarmgram/src` - клон приватного репозитория (обновляется `update-server.sh`).
- `/opt/swarmgram/.env` - секреты сервера (права 600, никогда не в git).
- `/opt/swarmgram/web` и `web.old` - текущий и предыдущий web-бандл.
- `/opt/swarmgram/backups` - зашифрованные архивы БД.
- `/opt/swarmgram/scripts` - стабильные копии эксплуатационных скриптов.
- `/opt/swarmgram/certs`, `nginx.conf` - сертификаты и конфиг nginx.

## Канон версий

Источник истины для серверов - `origin/main` приватного репозитория (`BAZESHOT1/swarmgram`), а не соседний сервер и не рабочее дерево разработчика.

# Hub

<a id="admin-hub-architecture"></a>

## Архитектура Hub

Hub (`services/hub`) - главный сервер Kinto: Fastify + TypeScript, PostgreSQL 17, драйвер `pg`. Точка входа - `src/index.ts`: применяет миграции (`db.ts`), поднимает маршруты, WebSocket и фоновые задачи.

## Что делает Hub

- Аккаунты, username (смена раз в 90 дней), профили, устройства и публичные ключи.
- Чаты, группы, каналы, сообщения, реакции, просмотры, приглашения, опросы, боты, мини-приложения.
- Метаданные и конверты сообщений (`object_id + nonce + header`), выдача подписанных билетов к узлам хранения.
- Мониторинг узлов, квоты, кредиты, реестр модулей kMesh, OTA-задачи и сборка прошивок.
- Админ-API и панель модерации.

## Чего Hub не делает

- Не расшифровывает E2E-чаты: ключи секретных чатов есть только у участников.
- Не хранит тяжёлые медиа целиком: зашифрованные объекты раскладываются фрагментами по узлам хранения (`HUB_REPLICAS`).
- Исключение по ключам: для **server-чатов** Hub хранит ключи чата в `chat_key_versions.key_enc`, зашифрованные `HUB_KEY_SECRET` (это нужно шлюзам и ботам).

## Контейнеры на сервере

- `klinto-postgres` / `klinto-patroni` - база Hub (PostgreSQL 17).
- `klinto-hub` - сам Hub, слушает 8080 (в кластере только 127.0.0.1:8080 за nginx).
- `klinto-firmware` - сборщик прошивок, порт 8090 только внутри сети.
- `klinto-web` - nginx: отдаёт собранный web-клиент и проксирует `/api`.
- `swarmgram-node-*` (или `klinto-node-*`) - узлы хранения фрагментов, обычно 3 реплики.
- `klinto-livekit`, `klinto-kmesh-audio` - стек звонков (см. `admin-calls`).

## Проверка живости

```bash
curl -s http://127.0.0.1:8080/health
docker ps --format '{{.Names}} {{.Status}}'
```

`/health` возвращает `{"ok":true,"service":"klinto-hub","version":"<версия>"}`, если жива БД. Версия дублируется в `services/hub/package.json` и в строке `version` ответа `/health` (`src/index.ts`).

<a id="admin-hub-routes"></a>

## Маршруты Hub

Все маршруты Hub идут под префиксом `/v1`; через nginx снаружи это `/api/v1`. Регистрация - в `services/hub/src/index.ts`.

## Карта маршрутов

- `auth.ts` - регистрация, вход, подтверждение email, refresh токена, восстановление пароля.
- `users.ts`, `devices.ts` - профиль `/me`, username, устройства и prekeys.
- `accountKeys.ts`, `keys.ts` - публичные ключи аккаунта (ECDH P-256) и резерв ключей.
- `chats.ts`, `channels.ts`, `messages.ts`, `search.ts` - чаты, группы, каналы (комментарии с ветками и реакциями), сообщения, реакции, просмотры, приглашения, глобальный поиск каналов `/channels/search`. Инструменты автора канала - в `channels.ts` (`/chats/:id/stats`, `/chats/:id/comments/review`, скрытие комментариев) и `scheduled.ts` (список/перенос/отмена отложенных публикаций).
- `objects.ts`, `nodes.ts` - хранение шифртекстов: `objects/init` → 3 реплики → `commit`; регистрация и heartbeat узлов.
- `modules.ts` - модули аккаунта (устаревшая серверная модель), привязка, блокировка, передача, OTA-задачи.
- `kmeshV1.ts`, `kmeshV2.ts` - всё про kMesh: presence, relay, архив, поиск, лента, downlink, топология, модули по MAC, OTA, баны.
- `mesh.ts`, `meshNetwork.ts`, `offlineSync.ts` - mesh-реестр и конфигурация, офлайн-синхронизация.
- `firmware.ts`, `fwStore.ts` - сборка прошивок: валидация конфига, очередь, статус, скачивание, релизы.
- `calls.ts` - звонки LiveKit и kMesh-мост.
- `mini.ts`, `stickers.ts`, `bots.ts`, `botFather.ts`, `walletBot.ts`, `koin.ts`, `polls.ts`, `topics.ts`, `support.ts` - мини-приложения, стикеры, боты, кошелёк, опросы, темы, поддержка.
- `admin.ts`, `adminStickers.ts` - админ-API: аккаунты, узлы, модули, чаты, жалобы, аудит, документация `/admin/docs`.
- `notifications.ts`, `stats.ts`, `network.ts`, `export.ts` - push-настройки, статистика, сеть, экспорт данных.

## Кэш ленты

`GET /v1/feed` кэширует страницы в памяти инстанса Hub: первая страница (без курсора) живёт в LRU `userId:limit` 200 записей с TTL 45 с, курсорные страницы - в отдельном LRU на 100 записей с TTL 15 с (ретрай или возврат назад по тому же курсору не пересчитывает пулы и не расшифровывает превью заново). Новый пост канала инкрементит глобальную эпоху обоих кэшей (`bumpFeedEpoch` из `routes/messages.ts`), после чего все записи старой эпохи считаются промахом. Хит помечен заголовком `x-feed-cache: hit`. Кэши не разделяются между инстансами и не требуют БД; потолок памяти первой страницы ≈ 200 × 24 КБ.

Курсор ленты - `base64url(JSON {s,p,u,r,k?})`. `s/p/u/r` - прежние offset'ы (и счётчик резервного пула R), `k` - keyset-ключи последнего отданного ряда каждого рекомендательного пула: S - `messages.seq`, P - `[вес темы, updated_at, id]`, U - `[updated_at, id]`. Если ключ пула есть, страница выбирается по `WHERE ... < ключ ORDER BY ... LIMIT` и offset игнорируется - глубокая пагинация не пересчитывает и не пропускает строки при вставках. Старый курсор без `k` обслуживается offset-путём как раньше, а следующий курсор уже несёт ключи: первое использование старого курсора бесшовно переводит его на keyset.

R - случайные посты каналов, которые зритель ещё не видел: выборка идёт по `feed_seen(user_id, message_id, seen_at, PK(user_id,message_id))` (миграция `124_feed_seen.sql`), куда пакетно пишется всё отданное страницей. Вместо `ORDER BY random()` по всей таблице берётся случайная точка в пространстве `messages.seq` и читается диапазон по индексу первичного ключа (вперёд, при нехватке - назад), поэтому стоимость не растёт с размером таблицы. `r` - монотонный маркер прогресса курсора. Когда непросмотренного не остаётся, Hub удаляет до 2000 самых старых отметок пользователя и повторяет цикл, а если постов нет вовсе - отдаёт случайное из всех. Ответ по-прежнему обрезается до 24 КБ, поэтому R-посты, не влезшие в страницу, всё равно отмечаются просмотренными (иначе возвращались бы вечно).

Стабильность и метрики ленты: три пула S/P/U идут параллельно (`Promise.all`), каждый обёрнут в собственный таймаут (3 с) и `try/catch` - упавший пул возвращает пустой массив, страница собирается из остальных. Докачка конвертов с узлов ограничена общим бюджетом времени страницы (1,2 с) и числом конвертов, поэтому медленные узлы не держат запрос; посты сверх бюджета отдают header-превью. Обогащение (комментарии, реакции, просмотры, blurhash, подписчики) - пачка запросов `ANY($1::uuid[])` с таймаутом 2 с каждый. После каждой страницы в лог пишется строка `feed_page` со стадиями `pools_ms/random_ms/enrich_ms/seen_ms/total_ms`, числом постов по пулам и признаком кэша.

Индексы ленты - миграция `129_feed_indexes.sql`: `chats_channel_feed_idx` (свежесть активных каналов для U) и `messages_created_at_idx` (ленивый индексатор поиска). Составной индекс по теме для P проверяли по EXPLAIN и не добавили: планировщик и так использует `chats_feed_topic_match_idx`, а основную стоимость даёт сортировка по весу. На 100k сообщений U ускорился с ~5-22 мс до ~0,6-0,9 мс, индексатор - с ~154 мс до ~0,2 мс, R - с ~1,5 с (`ORDER BY random()`) до ~5 мс.

## Хранение объектов

1. `POST /v1/objects/init` выбирает 3 реплики в разных подсетях и выдаёт билеты на запись.
2. Клиент сам кладёт шифртекст: `PUT <node>/fragments/:oid/:idx`.
3. `POST /v1/objects/:id/commit` фиксирует подтверждения.

## Realtime

WebSocket `/ws?token=<access>` (см. `admin-hub-auth-realtime`).

<a id="admin-hub-channel-creator-tools"></a>

## Инструменты автора канала (Hub)

## Где код

- `services/hub/src/routes/channels.ts` - статистика канала, очередь модерации комментариев, скрытие/возврат комментария.
- `services/hub/src/routes/scheduled.ts` - список отложенных публикаций, перенос времени, отмена; доставка в `deliverDueScheduled()` из тика `monitor.ts`.
- `services/hub/src/routes/chats.ts` - матрица прав (`can`/`getMembership`), баны (`POST /chats/:id/bans`), аудит.
- `services/hub/sql/130_channel_creator_tools.sql` - `post_comments.hidden_at/hidden_by`, индексы очереди и видимых комментариев.
- Клиент: `client/src/components/chatinfo/Manage*.tsx`, `client/src/data/api.ts`, `client/src/data/messaging.ts`.

## Эндпоинты

- `GET /v1/chats/:id/stats?days=7|30|90` - сводка (подписчики, прирост, посты, просмотры, реакции, комментарии, скрытые) и последние 30 постов со счётчиками. Доступ: владелец или `chat_members.role = 'admin'` (роль, не матрица прав). Источники - `message_views`, `message_reactions`, `post_comments`, `chat_members.joined_at`.
- `GET /v1/chats/:id/comments/review?filter=all|hidden|visible` - очередь комментариев канала (до 100, свежие первыми). Доступ: `deleteMessages` или `manageBans` (владелец всегда).
- `POST /v1/chats/:id/posts/:messageId/comments/:commentId/hide` и `DELETE .../hide` - мягкое скрытие и возврат. Те же права, что у очереди. Пишется `chat_audit` (`comment_hidden`/`comment_unhidden`) и realtime-событие.
- `GET /v1/chats/:id/scheduled` - в канале владелец/админ видят все pending-строки, остальные - только свои. `PATCH /v1/scheduled/:sid {sendAt}` - перенос времени, `DELETE /v1/scheduled/:sid` - отмена. Автор строки всегда может отменить/перенести свою; чужую в канале - только владелец/админ канала.

## Правила и данные

- Скрытый комментарий остаётся строкой: ответы, ветки и реакции целы, но обычная выдача (`GET .../comments`) его не отдаёт, и счётчик комментариев под постом (`messages.ts`) его не считает.
- Планировать публикацию в канал может только владелец или администратор с правом `publish`; модератор с `publish` публикует сразу, но не планирует.
- Перенос времени валидируется: будущее, не дальше 366 дней; строка должна быть `pending`. Конверт уже зашифрован, содержимое не меняется.
- Воркер берёт due-строки `FOR UPDATE SKIP LOCKED`, клеймит `pending → delivering`, доставляет через `storeChatMessage` и удаляет строку; повторная доставка дедуплицируется `messages(chat_id, client_id)`.
- Миграция идемпотентна (`IF NOT EXISTS`) и применяется при старте Hub вместе с остальными `services/hub/sql/*.sql`.

<a id="admin-media-processing"></a>

## Обработка фото и видео (ffmpeg)

## Где код

- `services/hub/src/mediaProcess.ts` - форматы, лимиты, вызовы ffmpeg/ffprobe, матрица возможностей сборки.
- `services/hub/src/routes/objects.ts` - маршруты `POST /v1/objects/:id/process` и `GET /v1/media/capabilities` (в блоке после `commit`).
- Клиент: `client/src/data/uploader.ts` (сжатие фото, определение форматов), `client/src/data/messaging.ts` (вызов обработки и метаданные вложения), `client/src/components/chat/attach/*` (нормализация MIME и флаг «как файл»).

## Как работает

1. Клиент сжимает фото сам (2048 px, JPEG/WebP). Если формат не декодируется или это видео - после загрузки объекта вызывает `POST /objects/:id/process` с ключом файла в `x-sg-file-key`.
2. Hub скачивает шифротекст с живой реплики, расшифровывает его в памяти, гоняет ffmpeg и шифрует результат тем же ключом.
3. Новые объекты (сжатое медиа + миниатюра 320 px) раскладываются обычным путём: `pickNodes` → `putFragment` → `fragments`; место в квоте пересчитывается.
4. Исходный объект удаляется с узлов и из БД, если на него нет ссылок (`messages`, `scheduled_messages`, стикеры, аватарки, фоны). Иначе он остаётся - защита от гонки «сообщение уже ушло со старым objectId».
5. Ключ файла не сохраняется; на диск попадают только временные открытые байты в `TMP_DIR`, удаляются в `finally`.

## Реальная поддержка форматов

ffmpeg установлен в образе (`Dockerfile`: `apk add --no-cache curl ffmpeg`), но набор кодеков зависит от сборки Alpine. HEIC/HEIF - это контейнер ISOBMFF (`mov`) + HEVC-декодер; AVIF - тот же контейнер + AV1; WebM - `matroska` + VP9/Opus. Проверяйте на сервере:

```bash
docker exec klinto-hub ffmpeg -version
docker exec klinto-hub ffmpeg -decoders 2>/dev/null | grep -E 'hevc|av1|vp9|webp|tiff'
docker exec klinto-hub ffmpeg -encoders 2>/dev/null | grep -E 'libx264|aac|libwebp'
```

Или авторизованно: `GET /api/v1/media/capabilities` - тот же разбор, что видит код.

На проверенной сборке (ffmpeg 8.0.1, Alpine) реально декодируются HEIC (настоящий .heic), AVIF, WebM/VP9, MOV/HEVC, TIFF, BMP и WebP; кодируются libx264, AAC и libwebp. Это проверено прогоном файлов через контейнер, а не только списком кодеков.

## Лимиты и защита CPU

- Вход до `HUB_MAX_UPLOAD_MB` (по умолчанию 25 МБ).
- Видео: не длиннее 180 секунд, таймаут перекодирования 120 с; фото - 25 с, миниатюра - 20 с.
- Не больше 2 параллельных ffmpeg-заданий на процесс Hub, остальные ждут.
- 12 запросов обработки в минуту на пользователя.

## Диагностика

- Логи: `media_processed`, `media_process_skipped`, `media_original_kept`, `media_thumb_store_failed`, `media_fragment_delete_failed`.
- Причина отказа приходит клиенту как `reason`: `unsupported_format`, `video_too_long`, `ffmpeg_failed`, `ffmpeg_unavailable`, `already_optimal`.
- «Пустое» место на узлах после обработки: проверьте, что удаление фрагментов прошло (`docker logs klinto-hub | grep media_`).

<a id="admin-hub-background"></a>

## Фоновые задачи

Фоновые модули Hub (`services/hub/src`):

- `monitor.ts` - heartbeat узлов (degraded/offline), публичный ping, планировщик отложенных сообщений.
- `replicator.ts` - восстановление недостающих копий фрагментов и проверка SHA-256; порченая или пропавшая (404 от узла) реплика помечается `corrupt` и вычёркивается, а sweep заново реплицирует объекты ниже `replicas_desired`. Индекс файла на узле всегда совпадает с индексом строки в `fragments`.
- `push.ts` - воркер push-уведомлений (FCM).
- `drain.ts` - вывод узлов из эксплуатации.
- `kmeshDownlink.ts`, `kmeshRpc.ts` - очередь доставки сообщений на шлюзы kMesh и разбор RPC от модулей.
- `ota.ts` - планы и патчи OTA-обновлений модулей.
- `callServers.ts` - проверка здоровья серверов звонков (каждые 10 с).
- `meshAudio.ts` - поллер аудио kMesh для звонков.

## Singleton в кластере

В кластере Hub запущен на каждом сервере. Каждый тик фоновой задачи сначала берёт PostgreSQL advisory-lock (`services/hub/src/singleton.ts`): кто взял блокировку, тот и выполняет тик, остальные пропускают. Так нет дублей уведомлений, репликации и OTA при нескольких инстансах.

## Диагностика

```bash
docker logs klinto-hub --since 10m 2>&1 | grep -E 'error|warn|singleton' | tail -20
```

Если фоновая задача «зависла», проверьте `pg_locks` и `pg_stat_activity` в PostgreSQL: держатель advisory-lock мог умереть, не освободив сессию.

<a id="admin-hub-auth-realtime"></a>

## Аутентификация, сессии и realtime

## Токены

- Access-токен живёт ~15 минут, refresh-токен - отдельно (90 дней со скользящим продлением).
- Клиент обновляет токен сам, single-flight (один refresh на все запросы), и повторяет запрос после 401.
- Повторное использование только что ротированного refresh (до 10 минут) не разлогинивает, а выдаёт новую пару.
- `requireAuth()` проверяет пользовательский JWT; `requireAdmin()` дополнительно требует роль admin или `x-admin-token`.

## Лимиты

- `rateLimit(key, n, windowMs)` - простой лимитер в Hub. Пример: 5 сборок прошивки в час на пользователя.
- CORS разрешён только известным origin из `HUB_CORS_ORIGINS` (не «любой origin»).

## WebSocket

- Клиент подключается к `/ws?token=<access>`.
- Hub публикует события `message`, статусы модулей, доставку и т.п.
- При обрыве клиент переподключается с backoff 2→30 с, обновляет токен перед открытием и догоняет пропущенное.
- При событии `online` или возврате на вкладку - немедленный reconnect.

## Как события расходятся между серверами

Hub на каждом узле свой (stateless), а WebSocket-клиенты подключены к разным инстансам. События между ними идут через PostgreSQL `LISTEN/NOTIFY` (канал `sg_ws_events`): клиент на втором Hub получает сообщение в реальном времени.

## Проверка

```bash
docker logs klinto-hub 2>&1 | grep -E 'ws_event_bus' | tail
curl -s http://127.0.0.1:8080/health
```

Если события не доходят между серверами, проверьте лидерство БД и логи `ws_event_bus`: LISTEN-соединение могло потеряться после переключения Patroni.

# База данных

<a id="admin-db-overview"></a>

## PostgreSQL в Hub

Hub использует PostgreSQL 17. В кластере это контейнер `klinto-patroni` на каждом сервере; Hub ходит в локальный haproxy `:5432`, который направляет запросы на текущего лидера Patroni.

## Основы

- База `klinto`, пользователь `klinto` (пароли - в `.env`, не в репозитории).
- Схема создаётся миграциями `services/hub/sql/NNN_*.sql` при старте Hub.
- Таблица `_migrations` хранит, какие файлы уже применены.
- Пул соединений: до 8 (`services/hub/src/db.ts`), таймауты 10–30 с.
- Бэкапы и восстановление: `admin-backup`.

## Проверка подключения

```bash
docker exec klinto-patroni psql -U klinto -d klinto -c 'select version();'
docker exec klinto-patroni psql -U klinto -d klinto -c 'select count(*) from _migrations;'
curl -s http://127.0.0.1:8080/health
```

## Правила работы

- Читать можно свободно; любые `update/delete` в проде - только после бэкапа и с записью, что и зачем сделано.
- Не удаляйте строки из `_migrations`: Hub попытается применить файл заново.
- Не редактируйте уже применённые миграции: изменится только файл на диске, БД этого не увидит.
- Для тяжёлых запросов используйте `--read-only` сессию и смотрите `pg_stat_activity`.

<a id="admin-db-migrations"></a>

## Миграции: как устроены и как добавить

## Как это работает

- Файлы лежат в `services/hub/sql/`, имя: `NNN_краткое_имя.sql` (например, `112_chat_folders.sql`).
- Hub при старте читает каталог, сортирует имена и применяет всё, чего нет в `_migrations` (`services/hub/src/db.ts`).
- Перед применением берётся advisory-lock `sg_migrate`: при нескольких инстансах Hub миграции выполнит один, остальные дождутся и увидят готовый список.
- Каждый файл применяется в транзакции вместе с записью в `_migrations`. Ошибка откатывает файл целиком.
- Все миграции пишутся идемпотентно (`IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`), чтобы повторный запуск был безопасен.

## Как добавить миграцию

1. Возьмите следующий свободный номер: `ls services/hub/sql | sort | tail`.
2. Создайте файл `NNN_короткое_имя.sql` с шапкой-комментарием: что и зачем меняется.
3. Пишите **вперёд-совместимо**: добавляйте колонки/таблицы/индексы, не ломайте старый Hub. Миграции не откатываются автоматически, старый образ должен пережить новую схему.
4. Не изменяйте уже применённые файлы и не переиспользуйте номера.
5. Проверьте на отдельной БД (drill-контейнер из `admin-backup-restore-drill`), затем обновите сервер A первым.
6. Поднимите версию Hub (`services/hub/package.json` и `version` в `/health`) и обновите документацию в том же коммите.

## Шаблон

```sql
-- Kinto Hub - migration NNN: short description.
ALTER TABLE users ADD COLUMN IF NOT EXISTS some_flag boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS users_some_flag_idx ON users (some_flag) WHERE some_flag;
```

## Полезные запросы

```bash
# последние применённые
docker exec klinto-patroni psql -U klinto -d klinto -c   'select name, applied_at from _migrations order by applied_at desc limit 10;'

# что сейчас выполняется
docker exec klinto-patroni psql -U klinto -d klinto -c   'select pid, state, wait_event_type, left(query, 120) from pg_stat_activity where datname = $$klinto$$;'
```

Если Hub не стартует после миграции: смотрите `docker logs klinto-hub` (строка `applying NNN...` и ошибка SQL), не удаляйте запись из `_migrations` вслепую и не запускайте старый образ на новой схеме без понимания.

<a id="admin-db-tables"></a>

## Обзор таблиц

Полная схема растёт с миграциями; ниже - карта групп из `services/hub/docs/02-database.md`. Всегда сверяйтесь с `services/hub/sql/` (нумерация сквозная, на момент написания последняя миграция - 112).

## Аккаунты и устройства

- `users` - аккаунт: username, email, роль (`user`/`admin`), статус, квоты, профиль и настройки.
- `username_history` - история смены username (ограничение раз в 90 дней).
- `devices` - устройства; `identity_pub` - публичный ключ подписи (JWK P-256), по нему проверяются подписи kMesh.
- `prekeys` - одноразовые ключи для начала E2E-сессии.
- `refresh_tokens`, `email_codes` - сессии и коды подтверждения почты.
- `account_chat_keys`, `key_backups` - публичные ключи аккаунта (ECDH) и резерв ключей.
- `user_blocks`, `user_reports`, `user_warnings` - блокировки, жалобы, предупреждения.
- `push_tokens`, `push_notifications` - push.

## Чаты и сообщения

- `chats`, `chat_members` - диалоги, секретные чаты, группы, каналы и участники.
- `chat_keys`, `chat_key_versions` - ключи чатов; в `key_enc` серверные ключи, зашифрованные `HUB_KEY_SECRET`.
- `messages` - `kind`, `header` (JSON), `object_id`/`nonce` или встроенный шифртекст, `msg_uuid` (уникален в чате).
- `message_receipts`, `message_reactions`, `message_views` - доставка, реакции, просмотры. У реакций на сообщение PK (сообщение, пользователь, эмодзи), но API держит правило «одна реакция на пользователя»: новая заменяет прежнюю, повторная снимает.
- `chat_invite_links`, `chat_join_requests`, `chat_bans`, `chat_audit`, `post_comments`, `post_comment_reactions` - группы и каналы; у комментариев `parent_comment_id` (ветка, удаление корня каскадом), реакции — PK (комментарий, автор, эмодзи).

## Хранение (узлы)

- `nodes`, `node_claims`, `node_events`, `blocked_nodes` - системные узлы хранения, claim-токены развёртывания, события, блокировки по IP/HW. С миграции 115 `nodes.owner_id` всегда `NULL`: узлы не принадлежат пользователям.
- `objects`, `fragments`, `object_grants` - зашифрованные объекты и реплики (3 копии в разных подсетях).
- `node_contributions` - вклад узлов (байты и аптайм); кредиты владельцам больше не начисляются.

## Модули (устаревшая серверная модель)

- `modules` - `hardware_id` (`esp32-<MAC>`), роль, плата, прошивка, батарея, владелец, `public_id`, блокировка.
- `module_neighbors`, `module_networks`, `module_shadows`, `module_transfers`.
- `module_ota_jobs`, `firmware_releases` - OTA-задания и последняя версия прошивки по плате (`<версия>/<сборка>`).
- `firmware_builds` - история серверных сборок (конфиг, статус, прогресс, `.bin`, версия).
- `mesh_config` - singleton глобальной mesh-сети (SSID, канал, параметры LoRa).

## kMesh

- `kmesh_v1_presence` - последний presence узла (шлюз, RSSI, батарея, роль, `display_name`, срок жизни).
- `kmesh_v1_links` - прямые связи узел↔сосед (`rssi`, `flags`: 1 - шлюз, 2 - LoRa), источник карты кластера.
- `kmesh_v1_gateways` - активные шлюзы.
- `kmesh_v1_node_bindings` - привязка nodeId к пользователю.
- `kmesh_v1_messages`, `kmesh_v1_archive`, `kmesh_v1_sync_events` - сообщения из mesh, архив, синхронизация.
- `kmesh_v1_downlink` - очередь доставки с Hub на модули через шлюз.
- `kmesh_v1_chat_refs` - `chat_ref = CRC16(chatId)` ↔ чат для маршрутизации.
- `kmesh_v1_entity_map` - сопоставление сущностей для поиска.
- `kmesh_nodes_telemetry` - телеметрия узлов (роль, заряд, LoRa).
- `kmesh_ota_releases`, `kmesh_ota_manifests` - OTA-релизы и манифесты.
- `kmesh_v2_payloads` - слепые конверты kMesh v2.
- `kmesh_banned_macs`, `kmesh_ban_state`, `kmesh_cluster_bans` - баны модулей.

## Личность и владение модулями

- `user_net_identities` - `net_id` (u32) и `ble_prefix` (8 hex) для BLE-имени `KL-<PREFIX>-<MOD6>`.
- `user_modules` - владение по MAC: `module_mac` (PK), `mod6`, `owner_user_id`, `custom_name`.
- `module_transfer_contracts` - передача модуля между аккаунтами.

## Прочее

`audit_log` (журнал админ-действий), `handover_events`, `telemetry_reports`, `offline_sync_batches`, `mesh_inbox`, `mesh_devices`, `search_history`, а также таблицы ботов, мини-приложений, стикеров, поддержки и кошелька из миграций 091–112.

<a id="admin-db-queries"></a>

## Полезные SQL-запросы

## Базовые

```sql
-- последние версии прошивки по платам
select board, version from firmware_releases;

-- модули по MAC
select module_mac, custom_name, owner_user_id from user_modules order by module_mac limit 20;

-- свежие связи kMesh (карта кластера)
select node_id, neighbor_id, rssi from kmesh_v1_links
 where seen_at > now() - interval '10 minutes';

-- сколько сообщений за сутки
select count(*) from messages where created_at > now() - interval '24 hours';

-- открытые жалобы
select id, status, reason, created_at from user_reports where status = 'open' order by created_at;

-- последние действия админов
select a.created_at, u.username as actor, a.action, a.target
  from audit_log a left join users u on u.id = a.actor_id
 order by a.created_at desc limit 20;
```

## Репликация и здоровье

```bash
docker exec klinto-patroni patronictl -c /etc/patroni/patroni.yml list

docker exec klinto-patroni psql -U postgres -tAc   'select application_name, state, sync_state,
          pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn) as lag_bytes
     from pg_stat_replication;'

docker exec klinto-patroni psql -U postgres -tAc   'select slot_name, active, wal_status from pg_replication_slots;'
```

## Размеры

```sql
select relname, pg_size_pretty(pg_total_relation_size(oid)) as size
  from pg_class where relkind = 'r'
 order by pg_total_relation_size(oid) desc limit 15;

select pg_size_pretty(pg_database_size('klinto'));
```

Не используйте `n_live_tup` как точный счётчик: это оценка планировщика. Для сверки бэкапа берите `count(*)`.

# Кластер

<a id="admin-cluster-architecture"></a>

## Кластер из трёх серверов

Кластер Kinto - три сервера (A/B/C), на каждом полный стек: nginx + Hub + haproxy + Patroni/PostgreSQL + etcd + сборщик прошивок + ядро звонков + узел хранения 5 ГБ. Адреса: A `185.231.244.213`, B `185.231.246.8`, C `95.169.162.28` (`docs/cluster.md`).

## Компоненты

- **Cloudflare DNS** раздаёт `kintoapp.xyz`, `hub.kintoapp.xyz`, `get.kintoapp.xyz` на три сервера (round-robin, без собственного health-check).
- **etcd** - по одному члену на сервер (кворум 2 из 3): потеря любого одного сервера не ломает DCS.
- **Patroni + PostgreSQL 17** - лидер и синхронная реплика (`synchronous_mode: true`, `synchronous_node_count: 1`), остальные streaming-реплики.
- **haproxy** на каждом сервере направляет SQL на текущего лидера (`/primary` на `:8008`).
- **Hub** - stateless, свой на каждом сервере; события между ними через PostgreSQL `LISTEN/NOTIFY`.
- **Прошивки** собираются на любом сервере, артефакты хранятся в БД (`firmware_builds`).
- **Узлы хранения** - три по 5 ГБ, `HUB_REPLICAS=2`: потеря любого узла не теряет фрагменты.
- **Сертификат** Let's Encrypt выпускается на A; deploy-хук копирует его на B и C и перезагружает nginx.

## Порты и firewall

- Публично: 22, 80, 443, 9090 (узел хранения).
- Между серверами кластера и локальным docker-bridge: 2379/12379 (etcd client), 2380/12380 (etcd peer), 8008 (Patroni REST), 5432 (PostgreSQL).
- Hub слушает только `127.0.0.1:8080`; снаружи доступен через nginx/Cloudflare.

## Файлы

- `docker-compose.cluster.yml` - стек одного сервера (etcd1 на каждом узле; профиль `etcd2` не используется).
- `services/patroni/` - образ Patroni + PostgreSQL, `patroni.yml` (общие настройки, индивидуальные через `PATRONI_*` в `.env`).
- `services/haproxy/haproxy.cfg` - маршрутизация на лидера.
- В `.env` каждого сервера: `PATRONI_NAME`, `PATRONI_CONNECT`, `ETCD1_*`, `ETCD_INITIAL_CLUSTER`, пароли PostgreSQL, `NODE_*`.

<a id="admin-cluster-ha"></a>

## Отказоустойчивость и runbook

## Гарантии

- `synchronous_mode: true`, `synchronous_node_count: 1`: коммит подтверждается после записи на синхронную реплику. При падении лидера promoted-реплика не теряет подтверждённые транзакции.
- `synchronous_mode_strict` не задан (false): при потере sync standby лидер продолжает писать. Это осознанный выбор «доступность важнее нулевого RPO».
- Асинхронная реплика может отставать; при аварии лидера её не повышают первой, пока доступна синхронная.
- WAL-архива нет (`archive_mode=off`, pgbackrest нет): восстановление реплики - только `patronictl reinit --force`, PITR отсутствует.
- `max_slot_wal_keep_size=-1`: слот под лежащую реплику может забить диск WAL. Рекомендация аудита - ограничить (например, 2 GB) после понимания последствий.

## Runbook: один сервер недоступен

```bash
docker exec klinto-patroni patronictl -c /etc/patroni/patroni.yml list
docker exec klinto-patroni psql -U postgres -tAc   'select application_name, state, sync_state from pg_stat_replication;'
docker exec klinto-etcd1 etcdctl endpoint health --cluster
curl -s http://127.0.0.1:8080/health
```

- **Упал не-лидер**: лидер работает, etcd-кворум 2/3. Вернувшийся узел сам догоняет по WAL.
- **Упал лидер**: Patroni повышает синхронную реплику за ~30–60 с; haproxy везде переключится по `/primary`. Проверьте `patronictl list`, новый TL и `/api/health` через каждый IP.
- **Упал etcd-член**: кворум сохраняется, вернувшийся догоняет сам. Если член потерял данные: `etcdctl member remove <id>` на живом, затем `member add` и пересоздать контейнер. Только когда живы 2 члена.
- **Упали два узла**: кворума нет, автопереключение невозможно. Не форсируйте лидера на двух разрозненных частях (split-brain). Сначала поднимите etcd-кворум.

## Runbook: реплика потеряла WAL

```bash
# 1) точно ли это нужно (на лидере)
docker exec klinto-patroni psql -U postgres -tAc   'select slot_name, active, wal_status from pg_replication_slots;'
# 2) что говорит Patroni
docker logs klinto-patroni --since 30m | tail -50
# 3) полная переинициализация (ДАННЫЕ УЗЛА БУДУТ ЗАМЕНЕНЫ)
docker exec klinto-patroni patronictl -c /etc/patroni/patroni.yml reinit klinto --force klinto-c
```

Не запускайте `reinit` на лидере и одновременно на двух репликах.

## Плановое переключение (switchover)

Только в окно обслуживания: lag 0, `/api/health` на всех IP, свободное место > 2 GB, исправный DNS-failover.

```bash
docker exec klinto-patroni patronictl -c /etc/patroni/patroni.yml list
docker exec klinto-patroni patronictl -c /etc/patroni/patroni.yml switchover klinto   --leader klinto-b --candidate klinto-a --force
```

После: TL вырос, lag 0, `/api/health` 200, логи Hub без ошибок.

## Полный отказ

1. Сначала etcd-кворум (2 из 3), не форсируя PostgreSQL.
2. Если лидер уцелел - просто верните остальные узлы.
3. Если лидера нет и есть реплика с полным WAL - Patroni выберет её.
4. Если данных нет ни на одном узле - восстановление из бэкапа (`admin-backup-restore-drill`), PITR нет.

**Никогда** не удаляйте etcd-данные живых узлов и не форсируйте лидера без кворума.

<a id="admin-cluster-dns"></a>

## DNS-failover через Cloudflare

Cloudflare раздаёт A-записи round-robin и сам не проверяет здоровье серверов. Пул живых серверов ведёт `scripts/dns-failover.mjs`.

## Как работает

- Скрипт запускается по cron раз в минуту на каждом сервере (`scripts/install-dns-failover.sh`).
- Проверяет `https://<ip>/api/health` напрямую по IP (SNI/Host `kintoapp.xyz`), для доменов `kintoapp.xyz`, `hub.kintoapp.xyz`, `get.kintoapp.xyz`.
- Сервер, не ответивший **3 раза подряд** (≈3 минуты), убирается из A-записей; возвращается после **первой** успешной проверки.
- Состояние неудач хранится в `/var/tmp/klinto-dns-failover.json`.

## Защиты от ложных срабатываний

- Нет интернета у самого проверяющего хоста - ничего не меняем.
- Не отвечает ни один сервер - DNS не трогаем.
- В DNS всегда остаётся хотя бы одна запись.
- Работа идемпотентна: повторный запуск не плодит дубли.

## Секреты и конфиг

- `CF_API_TOKEN` и `CF_ZONE_ID` лежат только в `/opt/swarmgram/dns-failover.env` на серверах (права 600), в репозитории их нет.
- Опционально: `DNS_FAILOVER_DOMAINS`, `DNS_FAILOVER_STATE`.

## Клиент при сбое

Клиент не знает конкретных адресов серверов: при сбое он повторяет запрос по другому имени из пула Cloudflare (`hub.kintoapp.xyz` ↔ `kintoapp.xyz`).

## Диагностика

```bash
grep dns-failover /var/log/syslog | tail
cat /var/tmp/klinto-dns-failover.json
```

Если в логе `dns list failed ... Authentication error` - токен Cloudflare невалиден или истёк. Нужен новый токен в `dns-failover.env` на всех узлах. Пока узел лежит и токен сломан, Cloudflare продолжает отдавать его IP.

<a id="admin-cluster-audit"></a>

## HA-аудит и остаточные риски

Аудит отказоустойчивости (`docs/cluster-ha.md`, дата аудита 2026-12-16) фиксирует фактическое состояние и риски. Состояние лидера меняется - цифры ниже иллюстративны, перепроверяйте.

## Как снимать аудит

```bash
docker exec klinto-patroni patronictl -c /etc/patroni/patroni.yml list
docker exec klinto-etcd1 etcdctl member list
docker exec klinto-etcd1 etcdctl endpoint health
sha256sum /opt/swarmgram/web/index.html
df -h /
crontab -l
```

## Остаточные риски (проверять при каждом аудите)

- **Диск A**: был заполнен почти полностью (колебался в пределах сотен МБ). Самый вероятный источник отказа: WAL, сборка Hub, docker. Крупные потребители: volume сборщика прошивок, `backup-repo`, `backups`, etcd, pgdata. Чистка: `docker builder prune -f`, `journalctl --vacuum-size=100M`; старые образы и бэкапы удалять только с подтверждением владельца.
- **DNS-failover**: на момент аудита не работал из-за невалидного Cloudflare-токена.
- **Нет PITR**: `archive_mode=off`, pgbackrest нет; восстановление только из дампа или полный `reinit`.
- **`max_slot_wal_keep_size=-1`**: неограниченный WAL под лежащую реплику.
- **Hub-образы не идентичны побайтно**: при одной версии разные digest (сборка на каждом узле). Версия и revision-label сверяются, но общий registry был бы надёжнее.
- **SSH-управление**: C доступен только с A; потеря A отрезает управление C (сервис на C продолжает работать).
- **Сертификат**: рассылается с A; если A недоступна при продлении, B/C останутся на старом.
- **Split-brain**: защищён etcd-кворумом (2/3); без кворума не форсировать.
- **Бэкапы**: только на A/B; офсайт и регулярный restore-drill требуют подтверждения.

## Версии компонентов

Сверка идёт с `origin/main`: Hub - `services/hub/package.json`, web - `client/package.json` против `Release X.Y.Z` в `web/index.html`, kMesh - `firmware/klinto_core/VERSION` + `BUILD`. `scripts/self-heal.sh --check` показывает таблицу «local / expected / status» без изменений.

# Деплой

<a id="admin-deploy-order"></a>

## Порядок выкладки

## Общая схема (AGENTS.md)

1. Локальные правки → коммит и push в **приватный** репозиторий `BAZESHOT1/swarmgram`.
2. Обновление серверов через `update-server.sh --with-web`.
3. Публикация клиента и прошивок в публичный `Kinto-app` (`scripts/publish-public.mjs`).
4. Дождаться нативных сборок (Android APK, iOS IPA) в CI и создать релиз.
5. При изменении прошивки - собрать бинарники через builder (ESP32-C3 gateway + ESP32 wearable).

## Порядок обновления серверов

Сервер A (обычно лидер Patroni) → проверки → сервер B → проверки → C и остальные.

```bash
ssh root@185.231.244.213 'bash /opt/swarmgram/scripts/update-server.sh --with-web'
# проверки: health, версия, кластер БД, логи
curl -s http://127.0.0.1:8080/health
docker exec klinto-patroni patronictl -c /etc/patroni/patroni.yml list
docker logs klinto-hub --since 5m | grep -E 'hub_started|error' | tail -5

ssh root@185.231.246.8 'bash /opt/swarmgram/scripts/update-server.sh --with-web'
```

Миграции применяются на первом обновлённом узле (A), остальные догоняют репликацией.

## Проверки после обновления кластера

- `/health` на всех серверах: `"ok":true`, версия совпадает.
- `patronictl list`: лидер один, реплики `streaming`, lag 0.
- Кросс-серверный WebSocket: два клиента на разных серверах видят события друг друга.
- Веб-клиент открывается через Cloudflare (`https://kintoapp.xyz`).

## Важное предупреждение про web

Никогда не переставляйте каталог `web` вручную (`mv web web.old`): bind-mount nginx останется на старом inode, и сайт отдаст 404. Только `update-server.sh --with-web` (он пересоздаёт контейнер web).

<a id="admin-deploy-update-server"></a>

## update-server.sh: что делает

Скрипт: `scripts/update-server.sh` (на сервере - `/opt/swarmgram/scripts/update-server.sh`). Запуск: `update-server.sh [--with-web]`.

## Шаги

1. **Исходники**: `git fetch origin main` + `git reset --hard origin/main` в `/opt/swarmgram/src`. Затем из репозитория копируются `docker-compose.cluster.yml`, `haproxy.cfg`, `nginx.conf`, `docker-compose.call.yml`; синхронизируются `services/firmware-builder`, `services/call-node`, `services/kmesh-audio` и `firmware/klinto_core`.
2. **Сборка Hub**: `docker tag klinto/hub:deploy klinto/hub:rollback`, затем `docker build` нового `klinto/hub:deploy` с `GIT_REVISION` (label `org.opencontainers.image.revision`). Также собирается `klinto/kmesh-audio:latest`, если каталог есть.
3. **Перезапуск**: `docker compose up -d --no-build hub`, пересоздание `web`, при `CALL_DOMAIN` в `.env` - стек звонков (`docker-compose.call.yml`). Через 20 с проверяется `/health`; при провале автоматический откат на `klinto/hub:rollback` и exit 1.
4. **Web (`--with-web`)**: берёт `WEB_BUNDLE` (по умолчанию `/tmp/klinto-web.tgz`), распаковывает в `web.new`, сохраняет `web.old`/`web.prev`, подменяет и перезапускает `klinto-web`, проверяет HTTP 200 на `https://127.0.0.1/` с `Host: kintoapp.xyz`; при провале откатывает на `web.old`.

## Блокировки и защита

- `flock /var/tmp/klinto-update.lock`: ручной запуск и self-heal не пересекаются.
- Если Hub уже обновлён, повторный запуск безопасен: git идемпотентен, образ пересобирается.
- `SELF_HEAL_ENABLE=1` дополнительно включает cron self-heal (`install-self-heal.sh --enable`). Обычный деплой поведение cron не меняет.

## Что скрипт НЕ делает

- Не синхронизирует `scripts/` целиком: эксплуатационные скрипты вроде `backup-hub.sh` кладутся на сервер вручную (`scp`) или обновляются self-heal-механизмом для своих двух файлов.
- Не откатывает миграции БД.
- Не перезапускает все контейнеры кластера: обновляется hub, web, при наличии - стек звонков и сборщик прошивок.

## Лог и проверка

```bash
tail -50 /var/log/klinto-update.log 2>/dev/null || true
docker ps --format '{{.Names}} {{.Status}}'
curl -s http://127.0.0.1:8080/health
```

<a id="admin-deploy-bootstrap"></a>

## Новый сервер с нуля

Скрипт: `scripts/bootstrap-new-server.sh`. Запускается **на новом сервере** (Ubuntu 24.04, root):

```bash
bash bootstrap-new-server.sh <IP_этого_сервера> <IP_основного_сервера> [replica|primary]
```

## Предварительно

- Read-only deploy-ключ репозитория в `/root/.ssh/swarmgram_deploy` (выдаётся `gh repo deploy-key add ...`).
- SSH-доступ с основного сервера (в том числе `authorized_keys`).
- Свободное место и понимание, что `.env` будет скопирован с основного сервера.

## Что делает скрипт

1. Система: swap 2 ГБ, docker, ufw (публично 22/80/443/9090; порты кластера только между серверами и docker-bridge).
2. Клонирует приватный репозиторий в `/opt/swarmgram/src` (`github.com-swarmgram` из `~/.ssh/config`).
3. Копирует с основного сервера `.env`, сертификаты, `nginx.conf`, `backup.sh`, файлы кластера и web-бандл из последнего релиза `Kinto-app`.
4. Правит `.env` под этот сервер: `PATRONI_NAME`, `PATRONI_CONNECT`, `ETCD1_NAME/HOST`, `NODE_PUBLIC_URL`, `NODE_NAME`, `NODE_CAPACITY_GB=5`; добавляет `HUB_IMAGE_TAG=deploy`.
5. Поднимает `etcd1` и `patroni` (Patroni сам клонирует БД с лидера), затем весь стек.

## После скрипта вручную

1. На основном сервере: `etcdctl member add <имя> --peer-urls=http://<НОВЫЙ_IP>:2380`, дописать сервер в `ETCD_INITIAL_CLUSTER` в `.env` нового узла.
2. Добавить A-запись нового IP в Cloudflare.
3. Дописать узел в `services/patroni/patroni.yml` (`etcd3.hosts`) и `haproxy.cfg` на остальных серверах.
4. Обновить `docs/cluster.md`.

## primary или replica

`primary` создаёт etcd-кластер заново и первичную БД - только для полностью нового кластера. В существующий кластер добавляется `replica`.

<a id="admin-deploy-rollback"></a>

## Откат

## Hub

```bash
docker tag klinto/hub:rollback klinto/hub:deploy
docker compose -f docker-compose.cluster.yml up -d --no-build hub
curl -s http://127.0.0.1:8080/health
```

`update-server.sh` делает это автоматически, если `/health` не ответил после сборки.

## Web

```bash
cd /opt/swarmgram
rm -rf web && mv web.old web
docker restart klinto-web
```

Скрипт делает такой откат сам, если новая версия не отдала HTTP 200. Каталоги `web.old`/`web.prev` хранят ровно одну предыдущую версию.

## Миграции БД

Автоматического отката нет. Миграции пишутся совместимыми вперёд (добавление колонок и таблиц), поэтому старый Hub обычно работает на новой схеме. Если откат всё же нужен:

- Не удаляйте записи из `_migrations` вслепую и не редактируйте применённые файлы.
- Восстановите БД из бэкапа (`admin-backup-restore-drill`) в отдельную среду, проверьте, затем решайте.
- Бэкапы: cron 03:15 на сервере A, архивы в `/opt/swarmgram/backups`.

## Self-heal

```bash
/opt/swarmgram/scripts/self-heal.sh --check   # таблица без изменений
/opt/swarmgram/scripts/self-heal.sh --apply   # обновить при отставании
```

При провале после обновления self-heal проверяет версии и откатывает web (`web.old -> web`); после неудачи действует backoff 6 часов.

## Аварийный принцип

Сначала стабилизировать сервис (откат образа/веба), потом разбираться с данными. Не смешивайте откат кода и восстановление БД в одном окне.

# Резервные копии

<a id="admin-backup-overview"></a>

## Бэкапы Hub

Скрипт: `scripts/backup-hub.sh` (на сервере `/opt/swarmgram/scripts/backup-hub.sh`).

## Что попадает в архив

- `pg_dump -Fc` всей БД из локального `klinto-patroni` (PostgreSQL 17): пользователи, чаты, сообщения, ключи, объекты, модули и т.д.
- `.env` сервера - без `HUB_KEY_SECRET` ключи server-чатов не восстановить.
- `docker-compose.cluster.yml` (на старом узле - `docker-compose.hub.yml`).
- `backup-info.txt` (stamp, host, роль источника, версии) и `SHA256SUMS`.

## Формат и защита

- Архив: `/opt/swarmgram/backups/klinto-hub-<STAMP>.tar.gz.enc`.
- Шифрование: AES-256-CBC (pbkdf2), пароль из `/root/.klinto-backup.pass` (переопределяется `BACKUP_PASS_FILE`).
- Пароль обязан лежать **вне сервера**: менеджер паролей и офлайн-копия. Потеря сервера вместе с паролем = потеря архивов.
- Ротация: 7 дней по умолчанию (`BACKUP_KEEP_DAYS`), только после успешного бэкапа.

## Когда и где

- Cron **только на сервере A**, ежедневно 03:15: `15 3 * * * /opt/swarmgram/scripts/backup-hub.sh >> /var/log/klinto-backup.log 2>&1`. Старая single-server документация упоминала запуск каждые 6 часов; актуальный кластерный runbook - ежедневно 03:15 на A.
- Дамп идёт из локального Patroni на A; фактическая роль пишется как `source_role=leader|replica|unknown`.
- `flock` в скрипте локальный для хоста: cron на нескольких серверах дал бы несколько дампов и расходящиеся копии.

## Конфиг и алерты: `.backup.env` (600)

```bash
BACKUP_REMOTE="/opt/swarmgram/offsite-copy.sh"   # офсайт (rclone copyto и т.п.)
BACKUP_ALERT_WEBHOOK_URL=https://<webhook>
BACKUP_ALERT_ON_SUCCESS=1                        # dead-man's switch
BACKUP_PASS_FILE=/root/.klinto-backup.pass
```

- При ошибке уходит webhook `status=failed`; при успехе - только если `BACKUP_ALERT_ON_SUCCESS=1`.
- Sentinel успеха `backups/.last-success` обновляется только после полного успеха, включая офсайт. Sentinel провала: `.last-failure`.
- `skipped_lock` не обновляет sentinel успеха.

## Проверка

```bash
grep -E '\[backup\] result=(success|failed|skipped_lock)' /var/log/klinto-backup.log | tail -10
cat /opt/swarmgram/backups/.last-success
ls -lh /opt/swarmgram/backups/ | tail
```

Возраст последнего успеха: если sentinel старше 26 часов для суточного cron - алерт. Локальный cron на мёртвом хосте ничего не пришлёт, поэтому основной внешний контроль - dead-man's switch (успешный webhook раз в сутки), а failed-webhook - для оперативности.

<a id="admin-backup-restore-drill"></a>

## Проверка восстановления (restore-drill)

Критерий приёмки: **документированный restore-drill прошёл не более 7 дней назад**, и о провале бэкапа приходит алерт. Пока в журнале нет записи PASS не старше недели, бэкапы нельзя считать рабочими.

## Порядок

1. **Подготовка на A**: `df -h`, `ls -l /root/.klinto-backup.pass` (не печатать содержимое), `bash -n` скрипта, `command -v docker flock openssl curl tar sha256sum`.
2. **Счётчики до/после**: замерить `count(*)` по users, chats, messages, objects, chat_key_versions, account_chat_keys, chat_keys, key_backups, modules, user_modules непосредственно перед ручным бэкапом и после.
3. **Бэкап**: `/opt/swarmgram/scripts/backup-hub.sh; echo "exit=$?"`. Успех - только строка `[backup] result=success` и exit 0. Сверить `sha256sum` архива с записью sentinel. Увезти офсайт (rclone или `scp` на машину оператора).
4. **Restore в ОТДЕЛЬНУЮ среду**: отдельный контейнер `klinto-restore-drill`, отдельная БД `klinto_drill`, порт только на loopback, лучше на машине оператора. **Никогда** не восстанавливать в `klinto-patroni` или БД `klinto` на A/B/C.
5. **Sanity checks** (PASS только если все пункты).

## Команды restore

```bash
export DRILL_DIR="$HOME/klinto-drill-<STAMP>"   # не в OneDrive/синхронизируемой папке
mkdir -p "$DRILL_DIR"; chmod 700 "$DRILL_DIR"
openssl enc -d -aes-256-cbc -pbkdf2 -pass file:<path-to-passphrase-copy>   -in "$DRILL_DIR/klinto-hub-<STAMP>.tar.gz.enc" -out "$DRILL_DIR/a.tar.gz"
tar -xzf "$DRILL_DIR/a.tar.gz" -C "$DRILL_DIR"
chmod 600 "$DRILL_DIR/env"
(cd "$DRILL_DIR" && sha256sum -c SHA256SUMS)

docker run -d --name klinto-restore-drill -e POSTGRES_USER=klinto   -e POSTGRES_PASSWORD=drill-only-not-prod -e POSTGRES_DB=klinto_drill   -p 127.0.0.1:15432:5432 postgres:17
docker cp "$DRILL_DIR/db.dump" klinto-restore-drill:/tmp/restore.dump
docker exec klinto-restore-drill pg_restore -U klinto -d klinto_drill   --no-owner /tmp/restore.dump > "$DRILL_DIR/restore.log" 2>&1
grep -E 'ERROR|FATAL' "$DRILL_DIR/restore.log" || echo 'ERROR/FATAL нет'
```

Проверка ключей: поднять настоящий Hub против восстановленной БД с `.env` из того же архива и прочитать `key_material_check` в логе. Ожидается `failed=0` и `total` равный числу `chat_key_versions` в drill-БД.

## Критерии PASS

- `sha256sum -c SHA256SUMS` - все OK; sha256 архива на сервере = офсайт-копии = записи в журнале.
- `pg_restore` exit 0 и ни одной строки `ERROR|FATAL` (предупреждения разобрать).
- Счётчики: для каждой таблицы `before <= restored <= after`. `restored < before` - FAIL/разбирательство; «меньше текущего прода спустя часы» - это writes-after-snapshot, не FAIL.
- `key_material_check`: `failed=0`, `total` = числу `chat_key_versions`.
- Архив расшифрован паролем из внешнего менеджера (не только с сервера) - проверка, что пароль не потерян вместе с сервером.

После drill удалить расшифрованный каталог (`rm -rf "$DRILL_DIR"`) и контейнеры. Журнал drill ведётся в `docs/backup-restore-drill.md`; запись PASS не должна быть старше 7 дней.

## Troubleshooting

- `pg_restore -l` падает - дамп битый или версия mismatch: только PG17 ↔ PG17.
- `key_material_check failed > 0` - `db.dump` и `env` из разных архивов или не подхватился `HUB_KEY_SECRET_OLD`.
- Дамп/роль не читаются из `klinto-patroni` - контейнер жив? внутри Patroni `local all all trust`, пароль не нужен.
- Место на диске - `df -h`; ротация работает только после успешного бэкапа.

<a id="admin-backup-secrets"></a>

## Секреты вокруг бэкапов

Архив содержит `.env` целиком: `HUB_KEY_SECRET` (+OLD), `HUB_JWT_SECRET`, `HUB_ADMIN_TOKEN`, `POSTGRES_PASSWORD`, SMTP и прочие секреты сервера. Единственная защита файла - AES-256-CBC.

## Правила

- Пароль архива: минимум две копии вне сервера A (менеджер паролей + офлайн). Ни одна копия не должна существовать только на сервере.
- Автогенерация пароля скриптом при первом запуске - сразу вынести и подтвердить, что он сохранён.
- Офсайт-цель: приватное хранилище с шифрованием at-rest и минимальным доступом, в другом failure-домене, чем A. Шифрование архива уже есть; rclone/bucket - второй контур, не замена паролю.
- **Не класть архив в Git/GitHub** (ни публичный, ни приватный, ни как release-asset): шифртекст навсегда останется в истории, а ротация пароля старые копии не отзывает. `backups/*.enc` в `.gitignore` не случайно.
- Расшифрованный drill-каталог (`env`, `db.dump`) - живые prod-секреты: только вне OneDrive и синхронизируемых папок, `chmod 700`, удалить после drill.
- Webhook URL - capability-URL: только в `.backup.env` (600) на сервере. rclone-конфиг тоже 600.
- В журнал drill пишутся только хеши шифртекста/дампа, счётчики и `key_material_check` - без секретов.

## Если пароль потерян

Архив не восстановить. Поэтому проверка «расшифровать паролем из внешнего менеджера» входит в критерии PASS drill, а не считается формальностью.

# kMesh

<a id="admin-kmesh-ops"></a>

## kMesh в эксплуатации

kMesh - радиосеть из ESP32-модулей. Прошивка универсальна: она переносит пакеты и не знает про чаты, звонки или файлы. Прикладные функции добавляются на клиенте и Hub без перепрошивки.

## Роли и транспорты

- **Носимый** (`KL_ROLE_Wearable` = 0): телефон подключается по BLE. Гибрид: клиент, ретранслятор и «мобильный шлюз», если у телефона есть интернет.
- **Ретранслятор** (1): стационарный узел, мост между ESP-NOW и LoRa.
- **Шлюз** (2): стационарный выход в интернет (Wi-Fi STA → Hub по HTTP(S)), обычно ESP32-C3.

Транспорты: **ESP-NOW** (E-kMesh, быстрый, годится для голоса), **LoRa** (L-kMesh, дальний и медленный, кадр до 228 байт, длиннее - фрагментация), **BLE** только телефон↔модуль, **Serial** для отладки, **HTTP(S)** только у шлюза (и мобильного шлюза через телефон).

## Соты и каналы

- Кластер задаёт шлюз: Wi-Fi канал AP (1–13) и `gateway_id`.
- Каждому каналу соответствуют своя LoRa-частота и sync word: `868.1 + 0.2·(ch−1)` МГц, sync `0x10 + ch` (канал 1 → 868.1 МГц / 0x11, канал 13 → 870.5 МГц / 0x1D). План каналов - `klinto_channel_plan`.
- Соты с разными каналами не мешают друг другу; узел на границе слышит соседние соты.
- Носимый после загрузки стоит 1.8 с на последнем канале и шлёт `GW_PROBE` каждые ~450 мс; если маяка нет, обходит 13 каналов по 160 мс. Первый услышанный маяк фиксирует канал (`cell locked`). Маяки пропали на 20 с → 30 с попыток на прежнем канале → полный обход. Пока телефон подключён по BLE, модуль каналы не перебирает.
- Известное ограничение: захват соты иногда занимает 30–70 с.

## Шлюз и Hub

- Шлюз подключается к Wi-Fi (NVS `wifi/*`, затем сборка), затем работает по HTTP(S).
- **Uplink**: `POST /v1/kmesh/v1/relay` (+ `presence`, `archive`), заголовки `x-kmesh-key`, `x-gateway-id`, `Authorization: Bearer <module_token>`.
- **Downlink**: `GET /v1/kmesh/v1/downlink?gateway_id=` по умолчанию раз в **1.8 с**, до 8 записей. Hub может вернуть `poll_ms` (250–5000): во время E-kMesh-звонка 300 мс.
- **v2**: `POST /v1/kmesh/v2/relay` (слепой конверт в `kmesh_v2_payloads`), `GET /v1/kmesh/v2/downlink`.
- **Мобильный шлюз** (телефон с интернетом): `/kmesh/v1/mobile/{relay,archive,downlink,presence}`. Пересланные байты клиент считает отдельно от трафика модуля и отправляет `POST /v1/koin/phone-relay` (таблица `koin_phone_relay_reports`); джоб `settlePendingPhoneRelay` начисляет владельцу телефона награду по ставке `koin_phone_relay_reward_per_mb_milli` (milli за 1 МБ, 0 - выключено) записью ledger `phone_relay_earning`; награда считается не более чем за 5 ГБ в день на пользователя (защита от накрутки клиентских счётчиков). С пользователя модуля ничего не списывается.
- **Клиентские API**: `/kmesh/v1/{search,feed,history,sync,messages,topology,modules,...}`; привязка узла `/kmesh/v1/node/bind`; OTA `/kmesh/v1/ota/*`.
- **Таблицы**: `kmesh_v1_archive`, `_downlink`, `_presence`, `_links`, `_node_bindings`, `ota_*`, `kmesh_v2_payloads`.

## Пакет и маршрутизация

Формат v4: заголовок 38 байт, пакет ≤ 256 байт: `0xA7 | ver=4 | packet_id u32 | msg_uuid u64 | src u32 | dst u32 | next_hop u32 | last_hop u32 | type u8 | flags u8 | ttl u8 | hops u8 | len u8 | frag_index u8 | frag_total u8 | qos u8 | payload (≤200) | crc16`.

Типы: `DATA 1`, `ACK 2`, `RREQ 3`, `RREP 4`, `GW_BEACON 5`, `NODE_PRESENCE 6`, `SYNC_ARCHIVE 7`, `OTA_ANNOUNCE/CHUNK/NACK 8–10`, `GW_PROBE 11`, `DATA_PAYLOAD 12`.

- Таблица соседей (64), маршруты по `RREQ/RREP` (повтор через 2.5 с), дедупликация `(src, packet_id)`.
- Presence: носимый раз в 30 с, стационарные раз в 120 с (Trickle); список «кого слышу» уходит в `NODE_PRESENCE` → шлюз → Hub.
- Флаги: `NEED_ACK`, `TO_INTERNET`, `FROM_INTERNET`, `TEMP_MESH_KEY`, `PERM_USER_KEY`, `NEED_CLOUD_ARCHIVE`, `COMPRESSED_UNISHOX`, `SERVER_RESIGN`. `qos = 2` (VOICE) вытесняет остальные очереди.

<a id="admin-kmesh-hybrid"></a>

## Гибридная связь и протокол приложений

## Один тип данных

Технические кадры (обнаружение, маршрутизация, ACK, фрагментация, шлюзы, OTA) понимает прошивка. Весь прикладной трафик идёт одним типом **DATA_PAYLOAD (12)** с непрозрачным зашифрованным телом; типы 1 и 7 устарели.

- RPC `0x33`: `[0x33][flags][конверт]`.
- Новые возможности должны ехать через `DATA_PAYLOAD`, а не через новые опкоды.
- Полное описание формата, лимитов по размеру, скорости и задержке - `services/hub/docs/kmesh-app-protocol.md`.

## Конверт KM2 (v2)

```text
"KM2" | ver=1 | flags (bit0=VOICE) | scheme | keyId u32 | nonce 12 | cipherLen u16 | ciphertext||tag
```

Схемы:

- `1` - ECDH P-256 + AES-GCM (ключ чата, знают только собеседники).
- `2` - сессионный ключ приложения ↔ Hub.
- `0x10` - голос звонка (ключ звонка).

Общего ключа для данных v2 нет. `TEMP_MESH_KEY` (общий ключ KMesh_v1) сохранён только для обратной совместимости и защиты `/kmesh/v1/relay`; в прошивку вшивается при сборке и в публичные репозитории не попадает.

## Uplink/downlink приложения

- Клиент ↔ модуль: BLE-кадр `0x53 0x47 | ver=3 | type | flags | seq u16 | len u16 | payload | crc16`; RPC-опкоды `SEND_TEXT 01`, `MSG_ACK 02`, `SYNC_*`, `PRESENCE 07`, `SEARCH`, `FEED`, `HISTORY`, `SEND_ENVELOPE 0e`, `CHAT_KEY 0f/10`, `LOCAL_SEARCH 20/21`, `DATA_PAYLOAD 33`.
- При наличии интернета клиент ходит в Hub напрямую; без интернета сообщение уходит через подключённый модуль.
- Если есть шлюз, API-запросы (поиск, чаты, история, отправка) идут через зашифрованный relay-туннель: Hub выдаёт устройству `meshRelayKey` при входе, шлюз видит только blob, не токен и не содержимое. Медиа через шлюз - только превью ≤ 64 КБ.
- Режим связи отображается в шапке чата: интернет / через шлюз / модульная сеть.

## Гибридная маршрутизация

Модуль сам выбирает транспорт по метрике (см. `admin-diagnostics-routing`): Wi-Fi/ESP-NOW предпочтительнее, LoRa - fallback для дальности. TTL Wi-Fi 16, LoRa 8, при переходе Wi-Fi → LoRa TTL делится пополам. Для голоса канал выбирается по `qos`: E-kMesh (ESP-NOW) или L-kMesh (LoRa).

<a id="admin-kmesh-keys"></a>

## Ключи модулей (nodeKeys)

## Модель

- У каждого модуля свой 256-битный транспортный ключ; его выдаёт Hub владельцу модуля. **Общего ключа сети нет**: узел без личного (или стартового) ключа в сеть не принимается.
- Ретрансляторы ключ не знают: пакет запечатывает конечный модуль, а открывает Hub по `src_id` (и наоборот).
- `services/hub/src/nodeKeys.ts` - выдача, кэш (15 с), проверка и ротация.

## Жизненный цикл

1. Выдача создаёт «ожидающий» ключ (pending).
2. Он доставляется модулю подписанной Hub командой: по BLE/USB или по mesh, запечатанной прежним ключом.
3. Первый пакет, открывшийся новым ключом, подтверждает доставку: pending становится действующим.
4. Срок действия ключа - 14 дней (`NODE_KEY_TTL_DAYS`); просроченный ключ не принимается.
5. Hub сам обновляет ключ модуля, который выходит на связь, через 7 дней (`NODE_KEY_REFRESH_DAYS`).

## Управляющие пакеты и подписи

Маяки, presence, RREQ/RREP подписаны ECDSA P-256. Подпись self-contained: сжатый pubkey 33 байта + `r‖s` 64 байта = 97 байт в конце payload. В digest входят `type, packet_id, msg_uuid, src, dst, payload`, но не `next_hop, ttl, hops` (их меняет ретранслятор). Ретрансляторы подпись не проверяют, проверяет получатель.

Приватный ключ создаётся при первом запуске и хранится в NVS `klinto3/km2_priv` (32 байта). Ключ и публичная точка кэшируются под мьютексом.

## Что нельзя делать

- Коммитить `pio/local.h` (персональный boot-ключ) или `ota_signing_key.pem`.
- Переиспользовать один ключ на парк модулей или публиковать `TEMP_MESH_KEY`.
- Копировать NVS одного модуля на другой: личность и ключи привязаны к устройству.

<a id="admin-kmesh-bans"></a>

## Баны модулей и кластеров

## Баны модулей по MAC

- MAC ESP32 неизменяем, поэтому бан по MAC переживает перепрошивку.
- Таблица `kmesh_banned_macs`: `mac`, `node_id`, `reason`, `banned_by`, `banned_at`. Забаненный модуль отключается от кластера, его пакеты игнорируются.
- `kmesh_ban_state` хранит версию списка банов, которая растёт при каждом ban/unban. Шлюз раздаёт список узлам подписанной командой `NODE_CONFIG`.
- `kmesh_cluster_bans` (`gateway_id`, `node_id`, `kind` = `ban`/`unban`, `seq`, `ttl_s`): Hub отказывает забаненному модулю при обращении через шлюз и рассылает в **этот** кластер событие `ban(node_id, ttl 72 ч)`; при unban - событие отмены. Шлюз опрашивает `GET /kmesh/v1/bans?since=<seq>` и получает только события своего кластера.

## Баны узлов хранения

- `blocked_nodes` (`ip`, `hw_hash`, `reason`, `active`): блокировка узла по IP и HW-отпечатку.
- В админ-панели: вкладка «Узлы» → `POST /v1/admin/nodes/:id/block` с текстом причины; разблокировка - `/unblock`; список активных банов - `GET /v1/admin/blocked`.

## Через админ-панель

- «Модули» → `POST /v1/admin/modules/:id/block` / `:id/unblock` с причиной (ID/плата).
- «Узлы» → block/unblock с причиной.
- Все действия попадают в `audit_log`; причина обязательна.
- Разбан не гарантирует возврат данных: модуль мог быть уже удалён из владения, а его пакеты отброшены.

## Диагностика

```bash
docker exec klinto-patroni psql -U klinto -d klinto -c   'select mac, reason, banned_at from kmesh_banned_macs order by banned_at desc limit 20;'
docker exec klinto-patroni psql -U klinto -d klinto -c   'select gateway_id, node_id, kind, seq from kmesh_cluster_bans order by seq desc limit 20;'
```

# Модули и прошивка

<a id="admin-modules-identity"></a>

## Идентичность модуля

## Три идентификатора

1. **Название** - отображаемое имя (до 15 символов), задаётся при прошивке или переименовании; видно на карте и в списке.
2. **MAC** (eFuse, `esp32-<12 hex>`) - привязка и защита от кражи: модуль принадлежит аккаунту по MAC. `mod6` - последние 3 байта.
3. **UUID/префикс владельца** - в BLE-имени `KL-<PREFIX8>-<MOD6>`: `PREFIX8` из `user_net_identities.ble_prefix`. По нему приложение мгновенно узнаёт свои модули без интернета. Свободный модуль рекламируется как `KL-00000000-<MOD6>`.

## Производные идентификаторы

- `hardware_id` = `esp32-<MAC>` из eFuse: не меняется при перепрошивке.
- `public_id` - 8 цифр: FNV-1a 32 от hardwareId `% 100000000`. Показывается пользователю; по нему добавляют ретранслятор/шлюз.
- `nodeId` модуля = FNV-1a от hex-MAC с битовой маской (`kl_node_id_from_mac()` в прошивке, `nodeIdFromMac()` в клиенте) - по нему модуль находится на карте.

## Владение

- `user_modules`: `module_mac` (PK), `mod6`, `owner_user_id`, `custom_name`.
- Прошитый модуль до привязки принадлежит скрытому `system_modules`; `POST /v1/modules/register` (без пользовательского токена) создаёт/обновляет запись и выдаёт module-токен; `pair`/`claim` переводят владельца на аккаунт.
- Статус: gateway/repeater online при heartbeat < 150 с; wearable - только при `attached` (BLE/USB) и heartbeat < 90 с. Шлюз обновляет `last_seen` модулей, которых видит в mesh (gossip).

## Проверка

```sql
select module_mac, mod6, custom_name, owner_user_id from user_modules
 where module_mac = 'esp32-....';
select user_id, net_id, ble_prefix from user_net_identities;
```

<a id="admin-modules-transfer"></a>

## Привязка и передача модуля

## Основные операции

- **Привязка**: `POST /kmesh/v1/modules/claim` (MAC → `user_modules`), выдаётся `claimToken` - подписанное подтверждение владельца для модуля.
- **Удаление**: `DELETE /kmesh/v1/modules/:mac` (только владелец; работает и для модулей, о которых нет данных).
- **Переименование**: `PATCH /kmesh/v1/modules/:mac`.
- **Передача**: только через контракт `module_transfer_contracts` с подтверждением старого владельца: `transfer/request`, `accept`, `reject`, `cancel`. `claim_token` выдаётся новому владельцу.

## Shadow-записи

- При перепривязке у старого владельца остаётся shadow-запись «Был привязан на другом устройстве» с действиями «Удалить» и «Это не я».
- Shadow автоматически скрывается, если модуль вернулся к прежнему владельцу.
- Чужие и свободные модули приложение не подключает автоматически и не показывает по ним уведомления.

## Правила для оператора

- Не привязывайте чужой модуль через админку без запроса владельца: MAC-владение - часть защиты от кражи.
- При спорной ситуации сначала проверьте `user_modules` и `module_transfer_contracts` (кто текущий владелец, есть ли открытый контракт).
- Удаление модуля из аккаунта не стирает его физическую прошивку; модуль переиспользуется.

## Запросы

```sql
select * from module_transfer_contracts order by created_at desc limit 20;
select module_mac, custom_name, owner_user_id from user_modules
 where module_mac = 'esp32-....';
```

<a id="admin-modules-ota"></a>

## OTA по kMesh

## Как устроена прошивка модуля

- Память: два OTA-слота приложения (`app0`/ `app1`) и NVS - данные модуля.
- В NVS хранится всё, что нужно после обновления: владелец (`klinto3`: префикс, net id, эпоха, имя), транспорты (`hw/if`), LoRa (чип `lc`, пины `ls`, мощность `lw`), делитель батареи (`bp`, `br`), светодиод (`ld`), мощность ESP-NOW (`ep`), тип (`rl`), Wi-Fi шлюза (`wifi`). С прошивки 178 значения при первом запуске переносятся из сборки (`hw/seed`), дальше NVS главнее сборки.
- Поэтому OTA-образ общий для всех модулей одного чипа и варианта. Модули до 178 нужно один раз прошить по USB сборкой 178+, иначе общий образ не знает их пинов и настроек.

## Раскатка

1. Админка → OTA → «Собрать релиз»: Hub собирает канонические образы текущей прошивки для выбранных чипов, два варианта - узел (BLE) и шлюз (Wi-Fi/HTTP); подпись манифеста включает вариант.
2. «Раскатка»: выбрать кластеры (шлюзы или «все») и транспорты раздачи (ESP-NOW, LoRa).
3. Шлюз кластера раз в 2 минуты спрашивает Hub. Если раскатка его касается, он сначала обновляется сам (полный образ по Wi-Fi прямо в слот), затем раздаёт образы узлам: дельта-патч, если есть, иначе полный образ окнами по HTTP Range.
4. Узел пишет образ в неактивный слот, проверяет подпись и SHA-256, перезагружается. После подтверждения он 6 минут раздаёт свой образ соседям того же чипа и варианта - каскад. OTA-пакеты не ретранслируются (TTL 1) и идут только по выбранным транспортам.
5. **Защита от сломанной прошивки**: перед перезагрузкой модуль запоминает транспорты, по которым слышал сеть последние 10 минут. Новая прошивка подтверждается, только когда по каждому из них снова пришли пакеты (шлюз - ещё и ответ Hub). Нет связи 10 минут или три неудачных запуска подряд → откат на прошлый слот, сборка помечается сломанной и больше не ставится.

## Ограничения и скорость

- Образ принимается только для своего чипа и варианта (и то и другое в подписанном манифесте).
- Полный образ ~1.4 МБ: по ESP-NOW минуты на хоп, по LoRa часы (дельта-патчи меньше).
- Шлюз раздаёт образы для всех чипов своего кластера по очереди (примерно 40 минут на полный образ).
- Анти-откат по `BUILD` (монотонный номер сборки).

## Диагностика

- Админка → OTA показывает релизы и прогресс; Hub пишет `ota`-события.
- Модуль в serial: этапы загрузки, проверка подписи, откат.
- `firmware_releases` хранит последнюю версию по плате в формате `<версия>/<сборка>`.

<a id="admin-modules-firmware"></a>

## Сборка и версии прошивки

## Версии

- Версия прошивки: `firmware/klinto_core/VERSION` (формат как у приложения: `1.15.7`).
- Внутренний монотонный номер сборки: `firmware/klinto_core/BUILD` (`1.15.7/266` на момент написания) - по нему OTA защищается от отката.
- Модуль сообщает `"firmware":"1.15.7","build":266`. Старые модули сообщали `1.4/<сборка>`; для них любая версия нового формата считается новее.
- Hub хранит последнюю сборку по плате в `firmware_releases.version`; клиент сравнивает версии по числам.

## Сборка

- Сборщик: `services/firmware-builder` (PlatformIO + pioarduino, Arduino-ESP32 3.3.12), по одному на каждом сервере кластера.
- Платы: C3, ESP32, S3 (8 МБ), C6; разделы OTA свои у каждой платы.
- Библиотеки всех четырёх чипов лежат ОДНОВРЕМЕННО: мастер-копия `/data/pio-libs-master` + жёсткие ссылки в пакете. Установка одного чипа больше не затирает каталоги остальных (иначе «missing SConscript»).
- `ESP32_BOARDS` задаёт поддерживаемые платы; `MIN_FREE_MB` (4000) - минимум для полной установки пакетов, `MIN_BUILD_FREE_MB` (300) - перед каждой сборкой. Неиспользуемые чипы из пакета удаляются автоматически.
- Предзагрузка при старте идёт СИНХРОННО до HTTP-сервера (никаких pio-процессов параллельно сборке), бюджет - `WARMUP_BUDGET_SEC` (1800 с).
- Флот: `FIRMWARE_BUILDER_PEERS` - базовые URL Hub'ов соседних серверов через запятую. Hub опрашивает `/health` всех сборщиков (`queue.active`, `queue.queued`, `freeMb`, `libChips`) и отправляет сборку наименее загруженному; запрос к соседу идёт через `/v1/internal/builder/*` с короткоживущим внутренним JWT (общий `HUB_JWT_SECRET`). Порты сборщиков наружу НЕ открываются. Для HTTPS по IP сертификат проверяется по SNI `FIRMWARE_BUILDER_PEER_SNI` (hub.kintoapp.xyz).
- Статус флота для «Сервер и сеть»: `FLEET_STATUS_URLS` - базовые URL серверов через запятую (по умолчанию пусто). Одна запись = один сервер: при записи Hub'а (`https://<ip>`) Hub опрашивается по `/api/health` (nginx проксирует `/api/` в Hub) с запасным `/health`, а Patroni REST - на том же хосте `http://<host>:<FLEET_STATUS_PATRONI_PORT>` (по умолчанию 8008, без TLS). При записи Patroni (`http://<host>:8008`) Hub ищется на том же хосте по HTTPS 443. `FLEET_LOCAL_PATRONI_URL` (по умолчанию `http://127.0.0.1:8008`) задаёт локальный Patroni REST: в docker-кластере Patroni в host-сети, поэтому из контейнера Hub `127.0.0.1` - это сам контейнер, и для полной карточки локального сервера нужен адрес хоста (например `http://172.18.0.1:8008`); без него локальные роль/лаг берутся из SQL, а версия Patroni не показывается. `FLEET_STATUS_SNI` задаёт SNI/Host при HTTPS-запросе по IP (по умолчанию хост `HUB_PUBLIC_URL`): сертификат nginx выписан на домен, поэтому для IP сверка сертификата с именем хоста отключена (как в `scripts/dns-failover.mjs`), а для обычного домена TLS проверяется полностью. Hub отдаёт `GET /v1/status/fleet` БЕЗ адресов: метки «Сервер 1..N», текущий сервер сессии, доступные/недоступные серверы, версия и задержка Hub, роль/состояние/лаг БД, версия Patroni/число узлов/виден ли лидер, «виден отсюда» по каждому соседу, наличие плат и очередь сборщика. С `?detail=1` администратор (роль `admin` в `users`) дополнительно получает реальные адреса Hub/Patroni и цели сборщиков - обычному пользователю они не отдаются никогда. Указывайте прямые адреса серверов (как у `FIRMWARE_BUILDER_PEERS`), а не общий домен Cloudflare: иначе запрос уйдёт на случайный узел. Локации серверов: `FLEET_SERVER_LOCATIONS` - явный список `хост=Город,CC` через точку с запятой (ключ - хост из `FLEET_STATUS_URLS`, например `185.231.244.213=Moscow,RU;95.169.162.28=Amsterdam,NL`); `FLEET_SELF_HOST` задаёт публичный хост/IP ЭТОГО сервера (из контейнера свой адрес не виден), чтобы локация была и у локальной карточки. Без явной настройки Hub определяет локацию публичного IP через бесплатный ip-api.com (не чаще 1 запроса в секунду, кэш успеха 24 часа, ошибки - 10 минут; `FLEET_GEO_LOOKUP=0` полностью отключает геолookup). Клиенту уходят только город и код страны - ни IP, ни домен сервера не отдаются; для приватных адресов геолookup не выполняется.
- Сборка возвращает **merged.bin** (пишется с `0x0`). Старые app-only сборки помечены `merged=false` и из браузера не прошиваются.
- Длинные сборки: Hub и builder ждут до 50-55 минут. `sdkconfig.defaults` сохраняется между сборками по окружению (`/data/pio-sdkconfig`), поэтому pioarduino не пересобирает ESP-IDF на каждый запуск; build-path на плату кэширует объекты. Зависшая сборка без heartbeat от Hub 3 минуты помечается failed, а при падении сборщика Hub один раз повторяет сборку автоматически.

## Прошивка и обновление

- По USB из браузера (Chrome/Edge на HTTPS, `navigator.serial`, esptool-js) или через bridge отладки (`admin-diagnostics-module-debug`).
- По OTA (см. `admin-modules-ota`).
- После записи клиент читает MAC и автоматически привязывает модуль.

## Серверная сборка

`POST /v1/firmware/build` валидирует конфиг (`validateConfig`: плата, роль, связь, LoRa-чип и пины, батарея, имя модуля), подставляет глобальные mesh-параметры из `mesh_config`, пишет строку в `firmware_builds` и в фоне отправляет запрос сборщику (`FIRMWARE_BUILDER_URL`). Готовый `.bin` лежит на диске Hub; после успеха обновляется `firmware_releases`.

## Удалённая настройка железа

С прошивки 177+ можно менять без перепрошивки: тип, делитель батареи, LoRa-чип и семь пинов, мощность ESP-NOW и LoRa. Hub подписывает команду ключом OTA: `KLINTO-CFG1|<mod6>|<epoch>|<p>` (ECDSA P-256, DER). `epoch` строго растёт, поэтому старую команду нельзя повторить; подпись привязана к `mod6`.

# Звонки

<a id="admin-calls-architecture"></a>

## LiveKit и серверы звонков

## Схема

- Клиент → `POST /v1/calls/start` на **любой** Hub (через Cloudflare) → Hub выбирает сервер звонка из `call_servers` (регион, загрузка, health), привязывает звонок (`calls.server_id`) и возвращает `{server.url = wss://ru1|ru2|eu1.kintoapp.xyz, token}`.
- Все участники звонка получают адрес именно того сервера, где идёт звонок (`call_incoming`, `/calls/:id/join`).
- API звонков децентрализовано (любой Hub, общая БД), медиа идёт напрямую на домен сервера звонка.

## Почему домен звонка без Cloudflare

Медиа использует UDP, а прокси Cloudflare его не пропускает. Домены серверов звонков указывают прямо на серверы: UDP 7882, TCP 7881, TURN 3478/udp и 5349/tls.

## Таблица call_servers

Поля: `id`, `domain`, `signal_url`, `bridge_url`, `capacity`, `enabled`, `healthy`. Сейчас: `ru1.kintoapp.xyz` (A), `ru2.kintoapp.xyz` (B), `eu1.kintoapp.xyz` (C). Здоровье проверяет каждый Hub раз в 10 с.

Добавить сервер: `PUT /v1/admin/call-servers/:id {domain, region, capacity}` и `scripts/setup-call-server.sh <домен> <ip>`.

## Контейнеры (`docker-compose.call.yml`)

- `klinto-livekit` - LiveKit (UDP 7882, TCP 7881, TURN 3478/udp и 5349/tls), webhook → Hub.
- `klinto-kmesh-audio` - kMesh audio gateway (`services/kmesh-audio`): участник комнаты от имени пользователя без интернета, перекодирует Opus ↔ Codec2. Порт 8095; nginx `/kmesh-bridge/`. Профиль `standalone` добавляет Caddy (TLS) для сервера вне кластера.
- Общие секреты в `.env` серверов: `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `CALL_BRIDGE_SECRET`; домен и IP - `CALL_DOMAIN`, `CALL_PUBLIC_IP`.

## Проверка

```bash
docker ps --format '{{.Names}} {{.Status}}' | grep -E 'livekit|kmesh-audio'
curl -s http://127.0.0.1:8080/health
```

Здоровье серверов звонков видно в админ-панели («Обзор» → callServers) и в таблице `call_servers` (`healthy`, `fail_count`, `last_check_at`).

<a id="admin-calls-mesh"></a>

## Голос через E-kMesh

kMesh-мост позволяет участвовать в звонке без интернета: голос идёт через модуль и шлюз, а мост на сервере звонка входит в комнату LiveKit от имени участника.

## Подключение

- `POST /v1/calls/:id/mesh/join` → Hub выдаёт ключ голоса (AES-128-GCM, `HMAC(секрет моста, callId|userId)`) и регистрирует участника на **kMesh audio gateway** сервера звонка.
- Голос: Codec2 в конверте kMesh v2 `DATA_PAYLOAD` (`scheme 0x10`, voice priority).

## Путь пакетов

- **Uplink**: модуль → шлюз → `kmesh_v2_payloads` → поллер Hub (80 мс) → мост (`/uplink`) → PCM → аудиотрек участника в комнате.
- **Downlink**: мост (микс остальных участников → Codec2) → `/v1/internal/calls/audio-down` → пакет в `kmesh_v1_downlink` узла → шлюз.
- Во время кMesh-звонка Hub просит шлюз опрашивать downlink чаще (`poll_ms = 300` вместо 1800).

## Формат аудио

`[ver=1][codec 0=3200|1=1200][frameIdx u32][n][кадры]`; шифртекст = `nonce(12)‖AES-GCM‖tag` (nonce внутри шифртекста, потому что Hub хранит принятый конверт без поля nonce). Одинаковый формат в `client/src/call/meshWire.ts`, `services/kmesh-audio/src/wire.js` и `services/hub/src/meshAudio.ts`.

## Канал и нагрузка эфира

Приоритет на клиенте: **Интернет → E-kMesh → L-kMesh**.

- **E-kMesh**: есть путь до Hub через шлюз по ESP-NOW (`gi` = 0 или 254). Голос Codec2 3200, `DATA_PAYLOAD` с `qos = 4` (строго ESP-NOW).
- **L-kMesh**: путь до Hub по LoRa (`gi` = 1) и нагрузка LoRa-канала кластера < 60 %. Голос Codec2 1200, 6 кадров в пакете (~240 мс), `qos = 3` (строго LoRa).
- Прошивка выбирает транспорт по `qos`: `KL_QOS_VOICE_LORA = 3`, `KL_QOS_VOICE_ESPNOW = 4`. Клиент ставит флаги `0x02` (LoRa) / `0x04` (ESP-NOW) в `DATA_PAYLOAD`; Hub ставит `qos` в downlink по `call_participants.via` (`l-kmesh` / `e-kmesh`).
- **Нагрузка эфира** (`klinto_load.h`): пассивно, без служебных пакетов. Узел суммирует время в эфире переданных и услышанных кадров (LoRa - формула Semtech, ESP-NOW - 1 Мбит/с + 60 байт заголовков 802.11) в скользящем окне 10 с. Клиенту уходит в info модуля по BLE: `"ld":[LoRa%,ESP-NOW%]`, `"gi"` - транспорт до шлюза.

## Клиенты

Web/Windows: `livekit-client` + Web Audio (Codec2 WASM). Android/iOS: `@livekit/react-native` и нативный Codec2 (`modules/klinto-codec2`); микрофон берётся на 48 кГц и понижается до 8 кГц. Прошивка модулей универсальна и о звонках не знает.

<a id="admin-calls-diagnostics"></a>

## Диагностика звонков

## С чего начать

1. `/health` Hub и `docker ps` по контейнерам `klinto-livekit`, `klinto-kmesh-audio`.
2. Таблица `call_servers`: `healthy`, `fail_count`, `last_check_at`. Если сервер нездоров, Hub не должен его выбирать.
3. Логи Hub (`calls`, `mesh_audio`) и моста:
```bash
docker logs klinto-hub --since 10m 2>&1 | grep -iE 'call|mesh_audio' | tail -30
docker logs klinto-kmesh-audio --since 10m 2>&1 | tail -30
```
4. Активные звонки и участники:

```sql
select id, server_id, started_at, ended_at from calls
 where ended_at is null order by started_at desc;
select call_id, user_id, via from call_participants
 where call_id = '<id>';
```

## Типичные причины

- **Нет медиа, но сигналинг работает** → UDP 7882/TCP 7881/TURN закрыты или домен звонка проксируется Cloudflare. Проверьте DNS (A-запись напрямую) и firewall.
- **Не слышно mesh-участника** → мост не получил ключ или пакеты: проверьте `CALL_BRIDGE_SECRET` одинаковый у Hub и моста, `kmesh_v2_payloads`, `kmesh_v1_downlink`, `poll_ms=300`.
- **Голос рвётся через LoRa** → высокая нагрузка эфира (`ld` в info модуля), режим L-kMesh выбирается только при загрузке < 60 %.
- **Модуль не в звонке** → шлюз недоступен, `mesh/join` не выполнен, ключ звонка не совпал.
- **Звонок создан, но участник не подключается** → все участники должны идти на тот же `server.url`; проверьте `calls.server_id`.

## Тесты

- `services/kmesh-audio/test/e2e.mjs` - мост ↔ LiveKit.
- `test/hub-mesh-e2e.mjs` - Hub ↔ мост ↔ комната (боевые серверы).

Тесты запускаются вручную; в CI они не заменяют проверку на живом звонке.

# Безопасность

<a id="admin-security-secrets"></a>

## Секреты и ключи

## Критические секреты

**Hub и данные**

- `HUB_JWT_SECRET` - подпись access/refresh токенов. Обязателен в production.
- `HUB_KEY_SECRET` - AES-шифрование ключей server-чатов (`chat_key_versions.key_enc`). **Не терять**: без него история server-чатов станет нечитаемой.
- `HUB_KEY_SECRET_OLD` - временно для ротации.
- `HUB_ADMIN_TOKEN` - аварийный админ-доступ (`x-admin-token`).

**Звонки**

- `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` - общие для всех серверов LiveKit; токены подписывает Hub.
- `CALL_BRIDGE_SECRET` - Hub ↔ kMesh audio gateway.
- `CALL_DOMAIN`, `CALL_PUBLIC_IP` - не секреты, но часть конфигурации звонков.

**Инфраструктура**

- Пароли PostgreSQL (superuser и репликация), `POSTGRES_PASSWORD`.
- `CF_API_TOKEN`, `CF_ZONE_ID` - Cloudflare DNS-failover (`/opt/swarmgram/dns-failover.env`, 600).
- SMTP: `SMTP_HOST/PORT/USER/PASS/FROM`.
- Пароль архива бэкапа `/root/.klinto-backup.pass` и `BACKUP_PASS_FILE`.
- Read-only deploy-ключ GitHub `/root/.ssh/swarmgram_deploy` (кластер) и deploy-ключ публикации.
- `OTA_SIGNING_KEY` / `firmware/klinto_core/ota_signing_key.pem` - приватный ключ подписи OTA (вне git; публичный в прошивке `klinto_ota_pubkey.h`).
- Android keystore и его пароли - только в GitHub Actions secrets.

## Где они живут

- `/opt/swarmgram/.env` на каждом сервере (600), не в репозитории.
- `/opt/swarmgram/.backup.env` (600) - настройки бэкапа и webhook.
- `/opt/swarmgram/dns-failover.env` (600) - Cloudflare-токен.
- GitHub Actions secrets - для сборок клиента/прошивки.
- Менеджер паролей оператора - вторые копии паролей, без которых восстановление невозможно.

## Проверка целостности ключей

При старте Hub расшифровывает все `chat_key_versions` и пишет в лог `key_material_check`:

```json
{"total":N,"ok":N,"failed":0}
```

Если `failed > 0` - `HUB_KEY_SECRET` не совпадает с тем, которым создавались ключи. Не удаляйте данные: восстановите `.env` из бэкапа или подставьте старый секрет.

## Ротация `HUB_KEY_SECRET`

1. Добавьте текущий секрет как `HUB_KEY_SECRET_OLD`, новый - `HUB_KEY_SECRET`.
2. Перезапустите Hub, проверьте `key_material_check` (`failed=0`).
3. Перешифруйте все версии ключей штатным путём.
4. Только после этого удалите старый секрет.

## Ротация JWT-секрета

Смена `HUB_JWT_SECRET` разлогинивает всех, у кого токены подписаны прежним секретом. Делайте это осознанно, в окно обслуживания.

## Правила

- Никогда не печатайте значения секретов в лог, тикет или чат.
- Не копируйте `.env` в синхронизируемые папки в открытом виде.
- При подозрении на утечку: сменить секрет, перезапустить затронутые сервисы, проверить `audit_log`, разобрать бэкапы.

<a id="admin-security-tls"></a>

## TLS и сертификаты

## Основные домены

- Публичные имена: `kintoapp.xyz`, `www.kintoapp.xyz`, `hub.kintoapp.xyz`, `get.kintoapp.xyz` (через Cloudflare).
- Сертификат Let's Encrypt выпускается **на сервере A**.
- Deploy-хук `/etc/letsencrypt/renewal-hooks/deploy/klinto.sh` копирует сертификат на B и C и перезагружает nginx там. Продление автоматическое (certbot cron/timer).
- Hub слушает `127.0.0.1:8080`, TLS терминирует nginx на портах 80/443.

## Домены серверов звонков

`ru1`, `ru2`, `eu1.kintoapp.xyz` указывают напрямую на серверы (DNS без Cloudflare), иначе не пройдёт UDP-медиа. TLS для них выпускается на самих серверах звонков (см. `scripts/setup-call-server.sh`); стек `standalone` использует Caddy.

## Проверка

```bash
curl -skI https://kintoapp.xyz | head
echo | openssl s_client -servername kintoapp.xyz -connect 127.0.0.1:443 2>/dev/null | openssl x509 -noout -subject -dates
docker logs klinto-web --since 24h 2>&1 | grep -iE 'ssl|cert' | tail
```

## Риски

- Если A недоступна в момент продления, сертификат на B/C не обновится (пока работает старый).
- Просроченный сертификат = недоверие клиентов и сбой Web Serial/HTTPS-функций.
- Private key сертификата и `.env` не публикуются и не коммитятся.

<a id="admin-security-rules"></a>

## Что нельзя коммитить

## Запрещено

- `.env`, `.env.*`, `.backup.env`, `dns-failover.env`, `self-heal.env` и любые файлы с токенами.
- `firmware/klinto_core/ota_signing_key.pem` (приватный OTA-ключ) и `firmware/klinto_core/pio/local.h` (личный boot-ключ).
- `google-services.json.bak`, service-account JSON, keystore (`.jks`/`.keystore`) и пароли к нему.
- Архивы бэкапов `backups/*.enc` и расшифрованные дампы `db.dump`/`env` из drill.
- Приватные SSH-ключи (`swarmgram_deploy`, `id_ed25519`), Cloudflare-токены, webhook URL.
- Логи с секретами (проверяйте перед вложением в тикет).

## Как это защищено

- `.gitignore` скрывает секретные файлы из индекса.
- `scripts/publish-public.mjs` публикует только `client/`, `firmware/` и whitelisted workflows через `git archive` (только отслеживаемые файлы) и проверяет guard-список (`ota_signing_key.pem`, `google-services.json.bak`, `service-account`): при попадании завершается с ошибкой.
- Deploy-ключ на серверах read-only: сервер может тянуть код, но не пушить.
- В публичный `Kinto-app` не попадают `services/`, `docs/`, `scripts/`, compose-файлы, `.env*` и приватные ключи.

## Если секрет уже попал в git

Удалить файл и закоммитить недостаточно: история сохранит значение. Нужно сменить сам секрет (токен/ключ/пароль), а чистку истории делать отдельным решением. Для архива бэкапа ротация пароля старые копии не отзывает.

## Перед публикацией

```bash
git status --short
node scripts/publish-public.mjs   # guard-проверка встроена
```

# Админ-панель

<a id="admin-panel-overview"></a>

## Вкладки панели

Админ-панель - отдельное приложение `admin/` (см. `admin-panel-web`), а не экран клиента. В веб-клиенте осталась только кнопка «Админка» (роль admin), которая открывает `/admin` в WebView/iframe. API - `/v1/admin/*` (Hub).

## Вкладки и их группы

**Главное**

- **Обзор** (`OverviewPanel`) - дашборд: пользователи (всего/активные/новые/suspended), чаты, сообщения за сутки и час, звонки, шлюзы и узлы kMesh, открытые жалобы, занятое место из квоты, серверы звонков, версии прошивок по чипам, график сообщений за 7 дней, последние записи аудита. Источник: `GET /v1/admin/overview`.

**Модерация**

- **Аккаунты** - список пользователей, статус, роль, квоты, удаление, предупреждения.
- **Чаты** - блокировка/разблокировка/удаление/восстановление чатов и сообщений.
- **Жалобы** - очередь `user_reports`, решения с комментарием.
- **Mini** (`MiniPanel`) - модерация мини-приложений.
- **Стикеры и GIF** (`StickersPanel`) - модерация стикерпаков.
- **Поддержка** (`SupportPanel`) - тикеты поддержки.

**kMesh**

- **Узлы** - узлы хранения и блокировки по IP/HW.
- **Модули** - модули по MAC, блокировка/разблокировка с причиной. «Уведомить владельца» (одиночно и массово) доставляется сообщением в чат «Поддержка» владельца: push открывает этот чат, отдельного системного уведомления нет.
- **OTA** (`OtaPanel`) - релизы OTA, раскатка по кластерам и транспортам, прогресс.

**Система**

- **Отладка** (`ModuleDebugPanel`) - bridge на ПК, COM-порты, прошивка, логи.
- **Журнал** - `audit_log` последних действий.
- **База данных** (`DocsPanel`) - просмотр `.md`-документации Hub.

## Правило

Все действия применяются сразу и записываются в журнал модерации. Перед массовыми действиями убедитесь, что есть бэкап и понятная причина.

<a id="admin-panel-web"></a>

## Отдельный админ-SPA (/admin)

## Где живёт

- Исходники: `admin/` в приватном репозитории `swarmgram` (не в публичном Kinto-app).
- `scripts/publish-public.mjs` копирует только `client/` и `firmware/`, поэтому админка в публичный клиент не попадает.
- Стек: Expo Router, web-only (React Native Web). Общий дизайн и API-слой клиента переиспользуются через алиасы `@client/*` и `@client-app/*` (`admin/metro.config.js`, `admin/tsconfig.json`); у админки свои `package.json` и `app.json`.

## Сборка и деплой

```bash
cd admin && npm install && npm run build     # → admin/dist
tar -czf /tmp/klinto-admin.tgz -C admin/dist .
# на сервере:
/opt/swarmgram/scripts/update-server.sh --with-admin
```

`update-server.sh --with-admin` раскладывает бандл в `/opt/swarmgram/admin-web` (volume Hub'а `./admin-web:/app/admin-web:ro`), предыдущая версия остаётся в `admin-web.old`. nginx проксирует `/admin` и `/admin/*` в Hub (`/v1/admin/web/*`, `services/hub/src/routes/adminWeb.ts`). Каталога нет - 404.

## Вход и токен

- Своего логина у админки нет: администратор сначала входит в обычный Kinto.
- Web (тот же origin): сессия из cookie/localStorage веб-клиента.
- WebView в нативном клиенте: access-token передаётся заголовком `Authorization` на запрос документа и во фрагменте URL `#access_token=...` для самого SPA (фрагмент не уходит на сервер и не пишется в логи). Токен живёт в памяти админки и не перезаписывает сессию основного приложения.

## 404-матрица

Требование: для не-админа и неавторизованного пользователя админка не существует (404, не 401/403).

- **HTML-оболочка** `/admin` (и SPA-fallback путей без расширения): Hub проверяет `resolveAdmin()`; не админ - 404.
- **API** `/v1/admin/*`: `requireAdmin()` при отказе бросает `not_found` - 404 для всех, включая неавторизованных.
- **Ассеты** `/admin/_expo/*` (JS/CSS/шрифты): отдаются публично. Это код без данных и секретов; браузер запрашивает их без токена документа, иначе страница не отрисуется даже админу. Данные всё равно закрыты на `/v1/admin/*`.
- **Админ**: HTML 200, API - по токену (`Authorization: Bearer`, `?access_token=` или `x-admin-token`).

## Кнопка в клиенте

Пункт «Админка» виден только при `me.role === 'admin'`: настройки, «О приложении», навбар и ПК-меню ведут на `/admin-web` (WebView на native, iframe на web).

<a id="admin-panel-actions"></a>

## Действия модерации и API

## API админ-панели

Все маршруты требуют `requireAdmin()`.

**Аккаунты**

- `GET /v1/admin/users` - список; `GET /v1/admin/users/directory?role=...` - каталог с фильтрами по роли, статусу и плану.
- `GET /v1/admin/users/roles` - роли и число аккаунтов в каждой.
- `POST /v1/admin/users/:id/status` - статус (active/suspended и т.п.).
- `PATCH /v1/admin/users/:id/role` - роль (`{role}`; JWT админа, защита последнего админа и ботов, аудит, realtime `role_changed`).
- `POST /v1/admin/users/:id/role` - legacy-смена роли по `x-admin-token` для скриптов.
- `POST /v1/admin/users/:id/quota` - квота/план.
- `POST /v1/admin/users/:id/warn` - предупреждение.
- `DELETE /v1/admin/users/:id` - удаление.

**Узлы**

- `GET /v1/admin/nodes`, `POST /v1/admin/nodes/:id/block`, `POST /v1/admin/nodes/:id/unblock` (причина текстом), `POST /v1/admin/nodes/:id/drain` (плавный вывод), `POST /v1/admin/nodes/:id/status`.
- `GET /v1/admin/blocked`, `DELETE /v1/admin/blocked/:id` - активные блокировки IP+HW.
- `POST /v1/admin/kinto-nodes`, `DELETE /v1/admin/kinto-nodes/:nodeId` - официальные узлы.

**Модули**

- `GET /v1/admin/modules`, `POST /v1/admin/modules/:id/block`, `POST /v1/admin/modules/:id/unblock` (причина ID/плата).

**Чаты и сообщения**

- `GET /v1/admin/chats?type=...`, `POST /v1/admin/chats/:id/block|unblock`, `DELETE /v1/admin/chats/:id`.
- `POST /v1/admin/chats/:id/restore`, `POST /v1/admin/messages/:id/restore`, `DELETE /v1/admin/messages/:id`.

**Жалобы**

- `GET /v1/admin/reports`, `POST /v1/admin/reports/:id/resolve` (решение и комментарий модератора).

**Аудит**

- `GET /v1/admin/audit` - последние 100 записей `audit_log` с актором.

## Как это работает

- Каждое действие пишется в `audit_log` (`actor_id`, `action`, `target`, `meta`, `created_at`).
- Блокировка чата/канала сохраняет причину и текст для пользователя; удаление помечает `deleted_at` (soft delete), восстановление снимает пометку.
- Предупреждение пользователю видно в его профиле; жалобы имеют статусы open/resolved/dismissed.
- Причина обязательна почти везде: без неё действие бессмысленно для аудита.

## Проверка из терминала

```bash
curl -s -H "Authorization: Bearer <admin-access>" https://kintoapp.xyz/api/v1/admin/overview | head -c 500
# или аварийно:
curl -s -H "x-admin-token: <HUB_ADMIN_TOKEN>" http://127.0.0.1:8080/v1/admin/audit | head -c 500
```

Токены не сохраняйте в истории shell и не вставляйте в тикеты.

<a id="admin-panel-docs"></a>

## Просмотр документации и БЗ

## Два разных просмотрщика

- **«База данных» в админ-панели** (`DocsPanel`) показывает `.md`-файлы с сервера Hub: `GET /v1/admin/docs` (список) и `GET /v1/admin/docs/:name` (содержимое). Каталог задаётся `DOCS_DIR` (по умолчанию `<cwd>/docs`). Имена проверяются регуляркой `[\w.-]+\.md` - читать произвольные файлы нельзя.
- **База знаний Kinto** (`/kb` и `/kb/admin`) - встроенная в клиент документация из `client/src/docs/kb/`. Это другой источник: TS-модули, а не `.md` на сервере.

## Raw-режим

`/kb/admin?raw=1` отдаёт всю админскую БЗ одним Markdown-документом (заголовок, оглавление, разделы с якорями). Удобно для поиска, копирования в тикет или загрузки агенту.

## Что обновлять

- Пользовательские и админские функции → `client/src/docs/kb/content/*` и реестр `client/src/docs/kb/index.ts`.
- Серверные операции → `services/hub/docs/*` (их же видит DocsPanel, если каталог смонтирован).
- Устаревшие строки документации в `client/src/docs/miniApi.ts`, `kmeshApi.ts`, `clientApi.ts` тоже правятся.

## Если документация расходится с кодом

Источник истины - код и `origin/main`, а не старый документ. Проверяйте по коду маршрутов, конфигов и скриптов, затем правьте документацию в том же коммите.

# Релизы

<a id="admin-release-versions"></a>

## Версии и правило bump

## Обязательное правило (`AGENTS.md`)

Каждое изменение кода поднимает соответствующую версию **в том же коммите**:

- `firmware/klinto_core/VERSION` и `firmware/klinto_core/BUILD` - при **любом** изменении прошивки (даже в одну строку).
- `client/package.json` `version` - при **любом** изменении клиента.
- `services/hub/package.json` `version` - при изменении Hub (если файл есть).

Никогда не оставляйте код изменённым со старой версией. Забыли - исправьте до публикации.

## Дополнительно для Hub

Версия Hub дублируется в `services/hub/src/index.ts` - в строке `version` ответа `/health`. Оба места должны совпадать.

## Форматы

- Клиент и Hub: семантический `X.Y.Z`.
- Прошивка: `VERSION` (`X.Y.Z`) + монотонный `BUILD` (целое). OTA сравнивает по `BUILD` для анти-отката; модуль сообщает пару `"firmware"/"build"`.
- Миграции: сквозной номер `NNN`, не переиспользуется.

## Текущие значения (на момент написания, сверяйтесь с файлами)

- Клиент: `client/package.json`.
- Hub: `services/hub/package.json` и `/health`.
- Прошивка: `firmware/klinto_core/VERSION` и `BUILD`.

## Почему это важно

По версиям работают self-heal (сверка с `origin/main`), OTA-анти-откат, сравнение «обновление доступно» в клиенте и проверки деплоя. Расхождение версий ломает автоматику и доверие к релизу.

<a id="admin-release-publish"></a>

## Публикация и сборки

## Публикация открытой части

```bash
node scripts/publish-public.mjs
# или с текстом коммита:
node scripts/publish-public.mjs --message "Kinto client 1.32.34: ..."
```

Скрипт клонирует `BAZESHOT1/Kinto-app` во временный каталог и одним коммитом копирует:

- `client/` - исходники приложения;
- `firmware/` - `klinto_core`, `FLASHING.md`;
- workflows: `android-apk.yml`, `ios-unsigned.yml`, `kmesh-core.yml`, `web-build.yml`, `windows-exe.yml` (публичные варианты из `.github/workflows-public/`, если есть).

Экспорт идёт через `git archive` (только отслеживаемые файлы), затем guard-проверка приватных файлов. Нет изменений - нет коммита. История не дублируется.

## Нативные сборки (GitHub Actions в Kinto-app)

- `Android APK` - подписанный APK (секреты `ANDROID_KEYSTORE_*`), триггер: push `client/**`.
- `iOS unsigned IPA` - unsigned IPA (установка через Sideloadly), push `client/**`.
- `Web client` - web-бандл в релиз **web-latest**, ассет `klinto-web.tgz`, push `client/**`.
- `KMesh_v1 core` - host-тесты ядра прошивки + typecheck клиента, push `firmware/**` или `client/src/kmesh/**`.
- `Windows EXE` - сборка Windows-оболочки.

## Что делать после

1. Дождаться зелёных сборок.
2. Создать релиз с APK/IPA (iOS - `gh release create vX.Y.Z Klinto-unsigned.ipa`).
3. Web-бандл из релиза `web-latest` доставить на сервер как `WEB_BUNDLE` (по умолчанию `/tmp/klinto-web.tgz`): `update-server.sh` сам его не скачивает, а `bootstrap-new-server.sh` умеет брать ассет из последнего релиза Kinto-app.
4. Обновить серверы (см. `admin-deploy-order`).
5. Если менялась прошивка - собрать бинарники через builder (ESP32-C3 gateway + ESP32 wearable).

## Не публикуется

`services/`, `docs/`, `scripts/`, `docker-compose*.yml`, `.env*`, `ota_signing_key.pem`.

<a id="admin-release-docs"></a>

## Документация в том же коммите

## Правило (`AGENTS.md`)

Любое изменение, которое добавляет, меняет или удаляет пользовательскую или админскую функцию, обязано обновить базы знаний **в том же коммите**:

- **Пользовательская БЗ** (`client/src/docs/kb/content/*` + реестр `client/src/docs/kb/index.ts`, экран `/kb`): kMesh user API, Mini Apps API, Bots API, Client API, «как всё устроено».
- **Админская БЗ** (`client/src/docs/kb/content/admin.ts`, экран `/kb/admin`): Hub/кластер/БД/деплой/бэкап/релиз/модерация/диагностика.
- **Устаревшие строки документации** (`client/src/docs/miniApi.ts`, `kmeshApi.ts`, `clientApi.ts`) и репозиторные доки (`docs/*`, `services/hub/docs/*`), если изменение их касается.

Никогда не выпускайте функцию с устаревшей документацией. Новая ручка, разрешение, лимит, эндпоинт или настройка = правка БЗ; удалённое = удаление из БЗ. Сомневаетесь - добавьте короткий раздел с примером.

## Как добавить раздел в админскую БЗ

1. Откройте `client/src/docs/kb/content/admin.ts`.
2. Выберите группу (`KbGroup`) или создайте новую: `id`, `title`, `icon` (имя иконки Ionicons), `sections`.
3. Добавьте `KbSection`: стабильный `id` (например, `admin-db-migrations`), `title`, `tags` для поиска, `body` в Markdown.
4. Поддерживаемый Markdown: заголовки `#`, `##`, `###`; абзацы; списки `- `; блоки кода в тройных обратных кавычках; инлайн-`code` и **bold**. **Не** используйте таблицы, заголовки четвёртого уровня и ссылки - они не отрисуются; пишите списки, пути и URL простым текстом.
5. Проверьте TypeScript: `cd client && npx tsc -p tsconfig.json --noEmit`.
6. Проверьте raw-режим: `/kb/admin?raw=1`.
7. Поднимите `client/package.json` version в том же коммите.

## Синхронизация с репозиторными доками

Если источник истины - `docs/*` или `services/hub/docs/*`, обновите и их, и БЗ (или перенесите контент в БЗ, оставив в доке короткую ссылку). Не допускайте, чтобы два документа противоречили друг другу: старый документ часто описывает прежний сервер или прежнюю раскладку (например, два etcd на A вместо одного на каждом узле).

# Диагностика

<a id="admin-diagnostics-hub"></a>

## Быстрая диагностика Hub и сервера

## Первые команды

```bash
curl -s http://127.0.0.1:8080/health
docker exec klinto-firmware curl -s localhost:8090/health
docker logs klinto-hub 2>&1 | grep -E 'key_material_check|error' | tail
df -h /                      # свободно должно быть > 300 МБ
docker ps --format '{{.Names}} {{.Status}}'
```

## Что смотреть дальше

- **Hub не отвечает**: `docker ps`, `docker logs klinto-hub --tail 100`, проверка БД (`SELECT 1`), не заполнен ли диск.
- **БД**: `patronictl list`, `pg_stat_replication`, haproxy на `:5432`, `/primary` на `:8008`.
- **Ключи**: `key_material_check` в логе, `failed` должно быть 0.
- **Web**: `curl -skI https://127.0.0.1/ -H 'Host: kintoapp.xyz'`, логи `klinto-web`, `nginx.conf`.
- **Сертификат**: `openssl s_client`, даты, логи продления.
- **Сборщик прошивок**: health на 8090, место на диске, логи контейнера.
- **Бэкапы**: `grep '\[backup\] result=' /var/log/klinto-backup.log | tail`, возраст sentinel.
- **DNS-failover**: `dns list failed` в логе, токен.
- **Обновление**: `/health` версия, git `origin/main` в `/opt/swarmgram/src`, логи update-server.

## Полезные проверки

```bash
docker logs klinto-hub --since 10m 2>&1 | grep -E 'error|warn' | tail -30
docker stats --no-stream --format 'table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}'
journalctl --vacuum-size=100M   # только при нехватке места, осознанно
```

## Правила разбора

- Сначала стабилизируйте сервис (откат, рестарт), потом ищите причину.
- Не перезапускайте всё подряд: рестарт Hub на лидере БД безопасен, рестарт Patroni без кворума - нет.
- Сохраняйте логи до чистки: `docker logs ... > /tmp/incident.log`.
- Любое действие в проде фиксируйте: время, команда, результат.

<a id="admin-diagnostics-routing"></a>

## Метрики маршрутизации kMesh

Источник: `docs/ROUTING_METRICS.md`. Это параметры выбора маршрута в прошивке.

## EWMA задержки

```text
sample = now_ms - sent_at
ewma = (ewma == 0) ? sample : ewma * (1 - ALPHA) + sample * ALPHA
```

- `ALPHA = 0.25`.
- Замер обновляется только по ACK.
- При 3 потерях ACK подряд `metric = INFINITY`, маршрут удаляется через `ROUTE_EXPIRY_MS = 45000`.

## Составная метрика

```text
metric = ewma_rtt_ms + hop_count * 35 + queue_depth * 8
```

- Порог Wi-Fi: `WIFI_PREFERRED_THRESHOLD = 120`.
- LoRa: `LORA_PREFERRED_THRESHOLD = 400` (fallback).

## Handover

- `HANDOVER_THRESHOLD` = -85 dBm (когда пора уходить).
- `HANDOVER_TARGET` = -75 dBm (куда стремимся).
- `HANDOVER_HYSTERESIS` = 3 beacon.
- `HANDOVER_RETRY_DELAY_MS` = 15000.
- `BORDER_ELECTION_COOLDOWN_MS` = 60000.

## Border election

```text
score = min(rssi_a, rssi_b) - queue_depth * 4
```

- Кандидаты с `min_rssi < -95` или `queue_depth > 8` отбрасываются.
- Выбираются top-2 (основной и резервный).
- Основной переизбирается, только если его score упал ниже 90% от лучшего.

## TTL

- Wi-Fi: 16.
- LoRa: 8.
- Wi-Fi → LoRa: `floor(ttl / 2)`.
- TTL 0 - drop + счётчик `mesh_ttl_expired`.

## Приоритеты трафика

`text` > `telemetry_request` > `search` > `telemetry` > `ota` > `media`.

- Медиа по Wi-Fi: полный файл.
- Медиа по LoRa: только thumbnail ≤ 2 КБ при `lora_queue_depth < 3`, иначе `media_dropped_due_to_lora_congestion`.

## Presence

- `ONLINE_SERVER` - transportOnline и heartbeat < 5000 мс.
- `ONLINE_MESH` - есть ACK от mesh-получателя.
- `OFFLINE_QUEUED` - outbox > 0 и нет ACK.
- Переход `ONLINE_MESH → ONLINE_SERVER` инициирует `outbox.flush(20)`.

## Где смотреть на модуле

Serial-лог `[diag] ... q=... fwd=... load=LoRa/ESP-NOW` и `[route] ... metric=...` (см. следующий раздел).

<a id="admin-diagnostics-module-debug"></a>

## Отладка модуля через bridge

## Bridge

Веб-админка → вкладка «Отладка» → `ModuleDebugPanel`. На ПК запускается локальный bridge:

```bat
cd tools/module-bridge
npm install
start.cmd
```

Bridge слушает `127.0.0.1:8787` и даёт браузеру: список COM-портов и автоопределение модуля (`SG-INFO`: MAC, роль, прошивка), мониторы нескольких портов (SSE, последние 600 строк), DTR/RTS reset, прошивку `merged.bin` через esptool в `0x0`, скачивание готовой сборки из Hub по `buildId` + access token.

## Требования

- Python 3.12 + `pip install esptool pyserial`.
- Node.js + `serialport` (`npm install`).
- USB-кабель с линиями данных (не charge-only) и драйвер CH340/CP210x.

## Порты и режим

- Монитор: **115200** 8N1.
- Роль прошивки должна совпадать с физической ролью платы, иначе шлюз поднимет SoftAP на «носимой» плате и сломает себе канал.
- На wearable после первого USB-кадра текстовые логи замолкают (USB CDC занят бинарным протоколом). Смотрите лог до подключения клиента или через `SG-INFO` и `[diag]`.

## Ожидаемые строки после загрузки

- `SG-INFO {...}` - `hardwareId`, `publicId`, `role` не пустые.
- `[boot] firmware=... role=... conn=...` - совпадает со сборкой.
- `[espnow] ready if=... ch=... rate=normal` - gateway `if=1`, узел `if=0`, канал 1..13.
- `[wifi] softAP SG-MESH ch11 ...` и `[wifi] sta connected ip=... gw=... ch=N rssi=...` - только у gateway.
- `[channel] discovered ch=N` - у wearable/repeater, N = канал шлюза.
- `[cluster] cid=...` - одинаковый у всех узлов кластера.
- `[lora] SX1262 ready 869.525 MHz SF9` - если LoRa включён.

## Поля [diag]

- `wifi=1` - транспорт поднят (`0` - Wi-Fi не инициализирован).
- `lora=1` - радио готово (`0` при `conn=wifi_lora` - смотреть `[lora] ... init failed`).
- `sta=1` - шлюз в сети роутера (`0` - нет uplink).
- `ch` - 1..13, должен совпадать у всех узлов (расхождение = разные кластеры).
- `apClients` - у шлюза `>0` (`0` - узлы не видят SoftAP).
- `espnow tx/rx` - оба растут (`rx=0` - неверный канал/нет пиров).
- `espnow fail` - единицы; рост = ошибки отправки.
- `q` - 0..10; устойчивый рост = нет маршрута/ACK.
- `fwd` - растёт при трафике (`0` - узел ничего не пересылает).

## Частые симптомы

- `espnow rx=0` при `tx>0` → узел на другом канале, чем шлюз. Проверить `[channel] discovered` и `ch` у обоих.
- `espnow send err` после смены канала → пиры не пересозданы. Должно быть `[espnow] channel X -> Y, reinit`, затем `ready`.
- `discover failed` → шлюз не поднял SoftAP или другой канал. Проверить `[wifi] softAP` и ACK на шлюзе.
- `PHY normal` при `KL_ESPNOW_LR=1` → IDF не даёт LR на AP, пока шлюз держит STA к роутеру. Выключить LR.
- `relay_expired` в ответе Hub → повтор со старым `ts`; модуль должен ACK до похода в Hub, проверить синхронизацию времени.
- `[lora] duty budget full` → исчерпан лимит 1%/10% в час; уменьшить трафик.
- `[wifi] WARN subnet collision` → подсеть SoftAP совпала с роутером; сменить подсеть роутера или `meshApAddress()`.
- `cid` скачет → в якоря попал чужой/свой `hw`; смотреть `is_anchor`, дубли ADVERT, nginx-логи Hub.
- `q` растёт, `fwd=0` → нет маршрута и ACK: `[route] pending` → `path timeout` → flood.
- Модуль не виден → драйвер/кабель/порт; нет `SG-INFO` → неверный baud или плата не сбросилась (DTR/RTS).

## Чек-лист стенда

1. Прошить gateway и wearable.
2. Открыть оба монитора, дождаться `SG-INFO` и `[boot] ready`.
3. Gateway: `sta=1`, `apClients>0`, `espnow rx>0`.
4. Wearable: `[channel] discovered ch=N`, где N = `ch` шлюза.
5. `[cluster] cid` одинаковый; `[border]` - только у реальных мостов.
6. `[handover]` не появляется без пересечения границы кластера.
7. В админке Hub: `GET /v1/devices` и `GET /v1/mesh/network` показывают модули по MAC, кластерам, RSSI и хендоверам.

<a id="admin-diagnostics-common"></a>

## Типичные проблемы

## Hub и web

- **Сайт отдаёт 404 после обновления** → каталог `web` переставляли вручную; bind-mount остался на старом inode. Верните `web.old` и обновляйте только `update-server.sh --with-web`.
- **Hub unhealthy после деплоя** → `docker logs klinto-hub`, обычно миграция или отсутствующий секрет. `update-server.sh` уже откатил образ; разберите лог и повторите.
- **События не доходят между серверами** → LISTEN/NOTIFY `sg_ws_events`: проверьте, что Hub переподключился после смены лидера БД.
- **401 после сна** → истёк access-токен; клиент должен сделать refresh. Если refresh отклонён - истёк или отозван refresh-токен (90 дней).
- **Миграция зависла** → `pg_stat_activity`, `pg_locks`; возможно, другой Hub держит advisory-lock.

## База данных и кластер

- **Запись не идёт** → нет лидера или haproxy не видит `/primary`; `patronictl list`.
- **Реплика отстала/сломалась** → `pg_replication_slots.wal_status`, логи Patroni; восстановление `reinit --force`.
- **Диск заполнен** → `df -h`, крупные потребители (docker volumes, WAL, backups, build cache). Чистить осознанно, сначала `docker builder prune -f`/`journalctl --vacuum-size=100M`.
- **Нет кворума** → жив 1 узел: не форсировать лидера, сначала etcd, затем БД.

## Бэкапы

- **Нет свежего бэкапа** → `/var/log/klinto-backup.log`, sentinel `.last-success`, место на диске, пароль, cron на A.
- **Restore упал** → версия PostgreSQL (только 17 ↔ 17), целостность дампа, место.
- **key_material_check failed>0** → `db.dump` и `env` из разных архивов или не подхвачен `HUB_KEY_SECRET_OLD`.
- **Пароль архива потерян** → восстановить невозможно; поэтому drill требует внешнюю копию пароля.

## DNS, TLS, деплой

- **DNS отдаёт мёртвый сервер** → `dns-failover` не работает (токен, cron); проверить лог и `dns-failover.env`.
- **Сертификат истёк** → продление на A, hook копирования на B/C; проверьте даты `openssl x509`.
- **Self-heal ничего не делает** → `--check`; возможные причины: GitHub недоступен, диск < 2 GB, недавний apply (< 30 мин), backoff 6 ч после неудачи.
- **Сервер обновился «не туда»** → `origin/main` источник истины; локальные незакоммиченные bump'ы на сервер не попадут.

## kMesh и модули

- `espnow rx=0` → разные каналы; `discover failed` → нет SoftAP.
- `q` растёт → нет маршрута/ACK; `fwd=0` при трафике → узел не пересылает.
- Модуль не появляется в списке → драйвер, кабель, порт, baud.
- OTA не идёт → шлюз опрашивает Hub раз в 2 минуты, проверить кластер/транспорт/подпись и свободный слот.

## Звонки

- Нет медиа → UDP/TCP/TURN-порты, DNS домена звонка без Cloudflare.
- Нет mesh-голоса → ключ звонка, `CALL_BRIDGE_SECRET`, `kmesh_v2_payloads`, `poll_ms`, `kmesh_v1_downlink`.

## Главный принцип

Сначала проверьте самое дешёвое: `/health`, `docker ps`, логи, диск, время (`date`). Потом трогайте данные. Любое изменение в проде - с записью, что сделано.

# Перевод сообщений

<a id="admin-translate"></a>

## Провайдеры перевода, лимиты и приватность

## Где это в коде

- Маршрут: `services/hub/src/routes/translate.ts`, регистрация в `services/hub/src/index.ts`.
- Клиент: `client/src/data/translation.ts` (настройки, кэш, дедупликация, подсказка про отключение), кнопка и блок перевода - в `client/src/components/MessageBubble.tsx`, настройки - в `client/app/(app)/settings.tsx` (переключатель) и `client/app/(app)/language.tsx` (язык перевода).
- Определение языка для кнопки «Перевести»: `client/src/data/languageDetect.ts` (`detectLanguage`, `detectLanguageCode`, `sameLanguage`, `normalizeLanguageTag`) и обёртки `detectTextLanguage` / `shouldOfferTranslation` в `client/src/data/translation.ts`.
  - Письменность по диапазонам Unicode (`scriptOf`, без `\p{Script=...}` - Hermes не всегда это умеет). CJK считается одной группой: кана → `ja`, хангыль → `ko`, чистые иероглифы → `zh`; однозначные письменности (греческий, иврит, тайский, армянский, грузинский, бенгальский и т.д.) дают язык сразу.
  - Для латиницы, кириллицы, арабского и деванагари - `franc-min` (ISO 639-3) на очищенном тексте. Триграммы включаются только при ≥ 40 буквах или ≥ 3 словах и ≥ 24 буквах: на «i love you» статистика ошибается чаще, чем служебные слова. Очки складываются из franc, служебных слов и характерных букв (`і/ї/є/ґ`, `ы/э/ё`, `ђ/ћ/џ`, `ß/ñ/ã/ł/ğ` и т.д.).
  - `FRANC_TO_APP` переводит коды 639-3 в коды приложения (`rus`→`ru`, `ukr`→`uk`, `bul`→`bg`, `srp`→`sr`, `spa`→`es`, `por`→`pt`, `ita`→`it`, ...), `normalizeLanguageTag` сводит locale к базовому коду (`ru-RU`→`ru`, `pt_BR`→`pt`, `iw`→`he`), `sameLanguage` сравнивает их.
  - Ссылки, блоки и вставки кода, @упоминания, почта, цифры и эмодзи вычищаются до определения; смешанный текст решается по доминирующей письменности. Если сигнала мало, возвращается `null` (unknown) - кнопка перевода остаётся.
  - `franc-min` - чистый ESM без Node API, поэтому работает и в Hermes/Metro, и в web-сборке.
  - Честные ограничения: одно-двухсловные сообщения без характерных букв часто дают unknown; сербский латиницей может определиться как боснийский/хорватский; персидский и урду короткими фразами путаются с арабским.
- Миграций и таблиц нет: кэш и настройки живут в памяти/на устройстве.

## API

- `POST /v1/translate` (auth): `{ text, to, from? }` → `{ text, to, from, detected, provider, cached }`.
- `GET /v1/translate/status` (auth): `{ available, provider, maxChars }` - клиент показывает честное «недоступно», не отправляя текст.
- Ошибки: `400` невалидный текст/язык, `429` лимит, `503 translate_unavailable` провайдер не настроен, `502 translate_failed` все провайдеры ответили ошибкой.

## Провайдеры (переменные окружения)

Цепочка читается на каждый запрос, порядок фиксирован:

1. **LibreTranslate** - `LIBRETRANSLATE_URL` (обязателен для этого провайдера, например `https://translate.example.com`), `LIBRETRANSLATE_API_KEY` (необязателен). Запрос: `POST {URL}/translate` JSON `{ q, source: from || 'auto', target, format: 'text', api_key? }`.
2. **DeepL** - `DEEPL_API_KEY`, необязательный `DEEPL_API_URL` (по умолчанию `https://api-free.deepl.com`; для платного - `https://api.deepl.com`). Запрос: `POST /v2/translate`, заголовок `DeepL-Auth-Key`.

Если настроены оба, при ошибке первого пробуется второй. Если не настроен ни один - `503 translate_unavailable` (текст в лог не пишется).

## Лимиты и кэш

- `MAX_CHARS = 2000` на сообщение.
- `rateLimit('translate:<userId>', 60, 60_000)` - 60 запросов в минуту на пользователя (in-memory, как остальные лимитеры Hub).
- Кэш переводов в памяти: ключ `target + текст`, LRU на 500 записей, TTL 1 час. Кэш не общий между репликами/серверами кластера: после рестарта пуст, на другом сервере свой.
- Таймаут провайдера 12 с на попытку (`AbortSignal.timeout`).

## Приватность и безопасность

- Hub **не логирует текст сообщений**: только `length`, `outLength`, языки, провайдер, код ошибки.
- Провайдер перевода видит открытый текст - это неизбежно. Для E2E-чатов перевод скрыт на клиенте (кнопки нет, автоперевода нет), но серверный маршрут не знает, из какого чата пришёл текст: это ограничение контракта, а не гарантия.
- Ключи провайдеров хранятся только в окружении Hub и клиенту не раскрываются.
- В логах ошибок провайдера - только HTTP-код/короткий код, без тела ответа.

## Эксплуатация

- Проверить: `curl -s -H "Authorization: Bearer <token>" https://hub/v1/translate/status`.
- Провайдер недоступен - клиенты увидят «Не удалось перевести · Повторить»; проверьте сеть до `LIBRETRANSLATE_URL`/DeepL и квоту ключа.
- Квота DeepL тратится на каждый уникальный текст; повторные сообщения отдаёт кэш.
- Web-сборка клиента и Hub обновляются вместе: старый клиент без маршрута просто не покажет кнопку перевода.

# Парсер-бот

<a id="admin-parser-bot"></a>

## Парсер-бот: сервис, подписки и данные

# Парсер-бот (админ)

## Архитектура

- `services/parser-bot/server.mjs` — отдельный Node-сервис без npm-зависимостей (только built-ins): опрос Reddit/VK, дедупликация, клонирование медиа, публикация через Bot API Hub и шифрованное хранилище личных ключей источников.
- `services/hub/src/routes/parserBot.ts` — API Hub для клиента (`/v1/parser-bot/*`, `/v1/bot-subscriptions/*`), сев @kinto_parser_bot, сев его mini app, подписки и переключатели прав ботов-участников.
- `services/hub/parser-app/index.html` — single-file mini app «Kinto Parser» (раздаётся Hub'ом: `GET /parser-app/`, `registerParserAppStatic`).
- `services/hub/src/routes/mini.ts` — bridge-методы `parser.*` (только для parser mini app, гейт `isParserMiniApp`).
- `services/hub/sql/121_parser_bot.sql` — `bot_subscription_plans`, `bot_subscriptions`, `chat_members.bot_permissions`.
- `client/app/(app)/parser.tsx` — экран-deep link; вход из Mini → «Мои приложения».
- `client/nginx.conf` — `location ^~ /parser-app/` проксирует статику в Hub (зеркало father/wallet); service worker (`app-sw.js`) не перехватывает этот путь.

Hub проксирует конфиги парсеров в сервис по `PARSER_BOT_URL` с заголовком `x-parser-secret` и `x-parser-user` (id пользователя). Наружу порт сервиса не публикуется.

## Владелец бота и mini app

- Владелец @kinto_parser_bot — пользователь **imbirok**: `ensureParserBot()` выполняет идемпотентный `UPDATE bots SET owner_id = <imbirok> WHERE bot_user_id = <бот> AND owner_id IS NULL`, поэтому рестарт не перезаписывает уже назначенного владельца. Доход от подписки идёт владельцу.
- Mini app «Kinto Parser» сидируется в `ensureParserBot()` (зеркало father/wallet): `mini_apps.bot_id = @kinto_parser_bot`, `owner_id` = владелец бота, `status='approved'`, `scopes='{}'` (bridge гейтится по идентичности приложения), `secret_hash = bots.token_hash`, `bots.mini_app_id` синхронизируется.
- Bridge-методы: `parser.config`, `parser.list`, `parser.channels`, `parser.create`, `parser.update`, `parser.delete`, `parser.check`, `parser.subscribe`, `parser.cancelSubscription`, `parser.resumeSubscription`, `parser.retrySubscription`, `parser.credentialsStatus`, `parser.setCredentials`, `parser.deleteCredentials`. Они делегируют тем же функциям `parserBot.ts`, что и HTTP-роуты (проверка канала/лимита не дублируется).

## Чат-движок

У @kinto_parser_bot нет polling/webhook-сессии (сервис parser-bot не читает `bot_updates`), поэтому direct-сообщения и нажатия callback-кнопок обрабатывает Hub: `registerParserBotEngine()` (parserBot.ts) → хук ядра ботов `registerParserBotHandler` (bots.ts), вызов из `index.ts` рядом с севом бота. Ответы пишутся от имени бота через `storeServerText` (как у @kintobots_app и @koin_bot), member-апдейты боту не создаются. Кнопка «Открыть настройки парсеров» открывает mini app бота, если он привязан, иначе ведёт на `<publicUrl>/parser-app/`.

## Env

Hub: `PARSER_BOT_URL` (http://parser-bot:8090), `PARSER_BOT_INTERNAL_SECRET`, `PARSER_BOT_TOKEN`.
Сервис: `PORT`, `DATA_DIR` (/data), `HUB_URL` (http://hub:8080), `PARSER_BOT_TOKEN` (тот же, что в Hub), `PARSER_BOT_INTERNAL_SECRET` (тот же), `PARSER_CREDENTIALS_KEY` (мастер-ключ AES-256-GCM для личных ключей источников: 32 байта hex/base64; без неё ключ выводится HKDF из внутреннего секрета), `VK_API_TOKEN` (общий серверный токен; без него работают только личные VK-токены), `VK_API_VERSION`, `REDDIT_USER_AGENT`, `REDDIT_CLIENT_ID`/`REDDIT_CLIENT_SECRET` (опционально: общий OAuth Reddit), `POLL_TICK_MS`, `MEDIA_MAX_MB` (лимит скачивания и картинок, и видео).

## Reddit: цепочка фолбэков и видео

- Reddit блокирует datacenter-IP: JSON `/r/<sub>/new.json` может вернуть 403/429. Первым пробуется OAuth: личная пара пользователя (`oauth.reddit.com`, кэш токена на пользователя до истечения), затем серверная `REDDIT_CLIENT_ID`/`REDDIT_CLIENT_SECRET`, затем `www.reddit.com` JSON → `old.reddit.com` JSON → `www` RSS `.rss` → `old` RSS. Ошибка содержит фактический статус (`reddit_403`, `reddit_429`, `reddit_unreachable`) и список попыток, а без личных ключей — подсказку `reddit_oauth_required`, а не абстрактный `reddit_forbidden`.
- RSS парсится регулярками (без зависимостей): id `t3_…`, title, content HTML → текст, картинка из `<img>`; видео в RSS нет.
- Публичные redlib-зеркала намеренно не используются (доступность/легальность не гарантированы). Если IP заблокирован полностью: личные OAuth-ключи пользователя, серверная OAuth-пара или другой egress-IP.
- Видео: Reddit `media.reddit_video.fallback_url` (прямой mp4, у репостов — `crosspost_parent_list`), VK `video.files.mp4_*` при наличии. Скачивается с лимитом `MEDIA_MAX_MB`, шифруется и уходит в `sendMedia` как `video/*`. HLS (`hls_url`/m3u8) без ffmpeg в сервисе не скачивается: пост публикуется текстом со ссылкой, причина в журнале. Размер/тип проверяются по факту (content-length не доверяем).
- Смоук без сети: `node services/parser-bot/test/smoke.mjs` (JSON-фикстура, RSS-фикстура, шаблон, разбор ссылок, шифрование ключей источников).

Токен @kinto_parser_bot задаётся `PARSER_BOT_TOKEN` при первом старте (Hub кладёт в bots только sha256). Смена токена = ротация в BotFather/кабинете и обновление env в обоих контейнерах.

## Хранилище

Postgres не используется: каждый парсер лежит отдельным JSON-файлом `/data/parsers/<uuid>.json` (конфиг, состояние дедупликации seen[], последний пост, ошибки, журнал). Запись атомарная (tmp → rename), сервис однопроцессный. Volume `parser_data`; бэкап — копия каталога. Ограничения: кампания не рассчитана на несколько инстансов сервиса одновременно (каждый имел бы своё состояние и дублировал бы посты).

## Ключи источников (credentials)

Пользователь хранит свои Reddit OAuth и VK-токен в мини-приложении («Ключи источников»). Hub только проксирует запросы в сервис и **никогда не сохраняет секреты**: единственный держатель — parser-bot.

- Файлы: `/data/credentials/<userId>.json` (каталог 0700, файл 0600, атомарная запись tmp → rename).
- Формат: `{v:1, iv, tag, data}` (base64). `data` = AES-256-GCM(JSON `{reddit:{clientId,clientSecret,username?}, vk:{apiToken}, updatedAt}`). AAD = `parser-credentials:<userId>`: файл нельзя подменить чужим id.
- Мастер-ключ: `PARSER_CREDENTIALS_KEY` (32 байта hex/base64). Без неё — HKDF-SHA256 от `PARSER_BOT_INTERNAL_SECRET` (salt `kinto-parser-credentials`, info `kinto-parser-credentials-v1`). Отдельный ключ предпочтительнее: ротация внутреннего секрета сделает сохранённые токены нечитаемыми.
- API сервиса (`x-parser-secret` + `x-parser-user`): `PUT /internal/credentials` `{reddit?,vk?}` — живая проверка (Reddit OAuth + `/r/test/new`, VK `users.get`), сохраняет только при успехе с кодами `reddit_oauth_invalid`, `reddit_blocked`, `vk_token_invalid`; `GET /internal/credentials/status` — `set/valid?/checkedAt` и маски; `DELETE /internal/credentials?source=reddit|vk|all`. Лимит 5 операций в минуту.
- Hub-прокси: HTTP `/v1/parser-bot/credentials` (GET/PUT/DELETE) и bridge `parser.credentialsStatus` / `parser.setCredentials` / `parser.deleteCredentials` (гейт `isParserMiniApp`).
- Использование: Reddit-парсер пользователя сначала берёт его OAuth-токен (кэш на пользователя до истечения), затем серверную пару, затем публичную цепочку; VK — личный токен, иначе `VK_API_TOKEN`, иначе `vk_token_required`.
- Ротация: сохранить новые ключи в UI (старые перезаписываются). Удаление: «Удалить» в UI или `DELETE /internal/credentials?source=…`. Смена мастер-ключа без перешифровки = потеря всех токенов (их можно ввести заново); бэкап `/data/credentials` без ключа бесполезен.

## Подписки и деньги

- План `pro`: 100 Koin/мес (100000 milli), период 30 дней, max_units 15; free-лимит 5 зашит в `parserBot.ts`.
- Списание идёт двумя проводками `koin_ledger`: `bot_subscription` (минус у подписчика) и `bot_subscription_income` (плюс владельцу бота или самому боту, если owner NULL), `ref_type='bot_subscription'`, `ref_id='<botId>:<userId>:<periodStart>'` — идемпотентность держит `applyLedger`.
- Продление: фоновая задача каждые 10 минут под advisory-lock (`singleton.ts`). Неудача: `past_due`, `grace_until` +3 дня, повторы 1ч/6ч/24ч, затем `expired`.
- Управление: `GET/POST /v1/bot-subscriptions/:botId` (+ `/subscribe`, `/cancel`, `/resume`, `/retry`). Контракт переиспользуемый: тарифы любого бота задаются строками `bot_subscription_plans`.

## Права ботов-участников

`chat_members.bot_permissions = {canPost, canDelete, canPin}`. `getMembership` (chats.ts) накладывает их на матрицу роли (publish/deleteMessages/pinMessages), Bot API явный canPost=false отклоняет. Меняет владелец или админ с `manageMembers`: `PUT /v1/parser-bot/chats/:chatId/members/:userId/permissions`.

## Деплой

Одиночный сервер: `docker-compose.hub.yml` (сервис `parser-bot` + volume `parser_data`).

Кластер: сервис с профилем `parser` в `docker-compose.cluster.yml`. Запускайте **только на одном, наименее загруженном сервере**:

```bash
docker compose -f docker-compose.cluster.yml --profile parser up -d --build parser-bot
```

На всех Hub'ах `PARSER_BOT_URL` должен указывать на этот единственный экземпляр (приватный IP/сеть), иначе запросы, попавшие на другой сервер, увидят «сервис недоступен». Порт наружу не открывайте.

## Диагностика

```bash
docker logs klinto-parser-bot --since 10m
curl -s http://parser-bot:8090/health   # из hub-контейнера
curl -s http://127.0.0.1:8080/health
```

`/health` отдаёт число парсеров и `vkConfigured`. Ошибки Reddit/VK видны в журнале парсера в клиенте и в JSON-файлах.
