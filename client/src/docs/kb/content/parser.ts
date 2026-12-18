/**
 * Раздел Базы знаний «Парсер-бот» (пользовательская и админская части).
 *
 * Источник фактов: services/parser-bot/server.mjs,
 * services/hub/src/routes/parserBot.ts, sql/121_parser_bot.sql,
 * client/app/(app)/parser.tsx.
 */
import type { KbGroup } from '../types';

export const PARSER_KB: KbGroup = {
  id: 'parser-bot',
  title: 'Парсер-бот',
  icon: 'sync-outline',
  sections: [
    {
      id: 'parser-bot',
      title: 'Парсер Reddit и VK → канал',
      tags: ['парсер', 'parser', 'reddit', 'vk', 'автопостинг', 'канал', 'бот', 'подписка', 'koin'],
      body: `# Парсер-бот

@kinto_parser_bot следит за сообществами **Reddit** и **VK** и публикует новые посты в ваш канал или группу Kinto. Доступен всем пользователям.

## Где настроить

Основной интерфейс — **мини-приложение «Kinto Parser»**: кнопка **«Открыть настройки парсеров»** в чате @kinto_parser_bot (или прямая ссылка \`/parser-app/\`). Там список парсеров, форма добавления/редактирования, включение-выключение, проверка сейчас, удаление и подписка.

Экран **«Парсер-бот»** в Mini → «Мои приложения» остаётся deep link'ом на те же настройки.

## Чат с ботом

Напишите @kinto_parser_bot в личные сообщения:

- **/start** (или любое сообщение) — меню и кнопка **«Открыть настройки парсеров»**;
- **/parsers** — ваши парсеры: источник, канал, включён/выключен, следующий запуск и последняя ошибка;
- **/help** — как подключить канал и настроить публикацию.

Кнопки «Мои парсеры» и «Помощь» под меню делают то же самое. Бот отвечает в личном чате; в канал или группу его добавляют только для публикации постов.

## Как подключить канал

1. Добавьте @kinto_parser_bot в канал или группу через «Добавить участников» в настройках чата.
2. Выдайте боту право публикации. В канале это делается в карточке бота на вкладке «Участники»: переключатель **«Публиковать сообщения»** (canPost). Там же можно запретить/разрешить **удаление** и **закрепление** сообщений.
3. На экране парсера выберите канал в списке доступных: в нём показываются только чаты, где бот уже участник, а у вас есть право управлять участниками.

## Источники

- **Reddit**: ссылка вида \`https://www.reddit.com/r/<сабреддит>\`; принимаются и короткие формы \`r/<сабреддит>\`, \`/r/<сабреддит>/\`, а также \`old.reddit.com\`. Публичная лента читается без логина: сначала JSON \`/new.json\`, при блокировке (403/429) — old.reddit.com, затем RSS \`.rss\`. Если сохранить свои OAuth-ключи в «Ключи источников», лента читается токеном вашего приложения.
- **VK**: ссылка на сообщество \`https://vk.com/<сообщество>\`, \`club123\` или \`public123\`. Нужен токен VK: свой в «Ключи источников» или общий серверный. Без токена VK-парсеры честно показывают «нужен токен VK» и не запускаются.

## Ключи источников

Reddit часто блокирует анонимные запросы с серверных IP (403/429). В мини-приложении «Kinto Parser» есть раздел **«Ключи источников»**:

- **Reddit** — client id и client secret OAuth-приложения типа script (\`reddit.com/prefs/apps\`). Бот получает токен вашего приложения и читает ленту через \`oauth.reddit.com\`.
- **VK** — ваш токен VK API. Он используется вместо общего серверного токена.

Кнопка **«Проверить и сохранить»** сначала делает живой запрос к Reddit/VK: неверные ключи не сохраняются (ошибка \`reddit_oauth_invalid\` / \`vk_token_invalid\`). Секреты хранятся **зашифрованными** на сервере парсера, работают только для ваших парсеров и **не показываются после сохранения** — видны лишь края вида \`abcd…wxyz\`. **«Удалить»** убирает ключ источника: парсер вернётся к серверным или анонимным запросам.

## Настройки парсера

- **Шаблон подписи**: \`{{title}}\`, \`{{text}}\`, \`{{url}}\`, \`{{source}}\`, \`{{author}}\`, \`{{date}}\`.
- **Клонировать медиа**: картинка или видео поста скачиваются и загружаются объектом в Kinto. Поддерживаются прямые видеоформаты (mp4/webm — Reddit v.redd.it, VK при наличии прямого файла) в пределах серверного лимита (по умолчанию 8 МБ). HLS (m3u8) не скачивается — пост уйдёт текстом со ссылкой. Если медиа выключено или не получилось (большой файл, сеть), публикуется текст со ссылкой.
- **Интервал**: минимум 15 минут, максимум 7 дней.
- **Включить/выключить** и **«Проверить сейчас»** для внеочередного запуска.

Первый запуск только запоминает уже существующие посты и ничего не публикует: дальше в канал попадают только новые. За один запуск публикуется не больше одного самого свежего поста.

## Лимиты и подписка

- Бесплатно: **до 5 парсеров**.
- Подписка **100 KOIN/мес**: **до 15 парсеров**. Оплата списывается с баланса Koin; автопродление можно отключить — подписка доживёт до конца оплаченного периода.
- Если платёж не прошёл, подписка получает 3 дня льготного доступа и повторные попытки списания; после этого лимит снова 5.
- Повторное нажатие «Оплатить» при неудачном платеже не задваивает списание.

## Статусы и ошибки

В карточке парсера видно последнюю проверку, следующую, число ошибок подряд и короткий журнал. Частые причины:

- \`reddit_403\` / \`reddit_429\` / \`reddit_unreachable\` — Reddit заблокировал IP сервера или ограничил запросы; в тексте ошибки перечислены статусы попыток (JSON, old.reddit, RSS) и подсказка \`reddit_oauth_required\`. Сохраните свои Reddit OAuth-ключи в «Ключи источников» или попробуйте позже;
- \`reddit_subreddit_not_found\` — сабреддита нет или он закрыт;
- \`reddit_oauth_invalid\` / \`reddit_blocked\` — Reddit отклонил ваши OAuth-ключи или блокирует IP даже с ними;
- \`hub_403:no_publish_permission\` — у бота отобрали право публикации в канале;
- \`bot_can_post_disabled\` — в карточке бота выключен canPost;
- \`media_too_large\` — картинка/видео больше серверного лимита, пост уйдёт текстом;
- \`vk_token_invalid\` / \`vk_*\` / «нужен токен VK» — проблема токена или доступности VK API.

При ошибке сервис отступает: 1 минута, затем всё дольше, до часа. Уважайте правила Reddit и VK: парсер не обходит закрытые сообщества и не постит чаще интервала.`,
    },
  ],
};

export const PARSER_ADMIN_KB: KbGroup = {
  id: 'admin-parser-bot',
  title: 'Парсер-бот',
  icon: 'sync-outline',
  sections: [
    {
      id: 'admin-parser-bot',
      title: 'Парсер-бот: сервис, подписки и данные',
      tags: ['parser', 'parser-bot', 'reddit', 'vk', 'subscription', 'koin', 'applyledger', 'docker', 'volume', 'deploy'],
      body: `# Парсер-бот (админ)

## Архитектура

- \`services/parser-bot/server.mjs\` — отдельный Node-сервис без npm-зависимостей (только built-ins): опрос Reddit/VK, дедупликация, клонирование медиа, публикация через Bot API Hub и шифрованное хранилище личных ключей источников.
- \`services/hub/src/routes/parserBot.ts\` — API Hub для клиента (\`/v1/parser-bot/*\`, \`/v1/bot-subscriptions/*\`), сев @kinto_parser_bot, сев его mini app, подписки и переключатели прав ботов-участников.
- \`services/hub/parser-app/index.html\` — single-file mini app «Kinto Parser» (раздаётся Hub'ом: \`GET /parser-app/\`, \`registerParserAppStatic\`).
- \`services/hub/src/routes/mini.ts\` — bridge-методы \`parser.*\` (только для parser mini app, гейт \`isParserMiniApp\`).
- \`services/hub/sql/121_parser_bot.sql\` — \`bot_subscription_plans\`, \`bot_subscriptions\`, \`chat_members.bot_permissions\`.
- \`client/app/(app)/parser.tsx\` — экран-deep link; вход из Mini → «Мои приложения».
- \`client/nginx.conf\` — \`location ^~ /parser-app/\` проксирует статику в Hub (зеркало father/wallet); service worker (\`app-sw.js\`) не перехватывает этот путь.

Hub проксирует конфиги парсеров в сервис по \`PARSER_BOT_URL\` с заголовком \`x-parser-secret\` и \`x-parser-user\` (id пользователя). Наружу порт сервиса не публикуется.

## Владелец бота и mini app

- Владелец @kinto_parser_bot — пользователь **imbirok**: \`ensureParserBot()\` выполняет идемпотентный \`UPDATE bots SET owner_id = <imbirok> WHERE bot_user_id = <бот> AND owner_id IS NULL\`, поэтому рестарт не перезаписывает уже назначенного владельца. Доход от подписки идёт владельцу.
- Mini app «Kinto Parser» сидируется в \`ensureParserBot()\` (зеркало father/wallet): \`mini_apps.bot_id = @kinto_parser_bot\`, \`owner_id\` = владелец бота, \`status='approved'\`, \`scopes='{}'\` (bridge гейтится по идентичности приложения), \`secret_hash = bots.token_hash\`, \`bots.mini_app_id\` синхронизируется.
- Bridge-методы: \`parser.config\`, \`parser.list\`, \`parser.channels\`, \`parser.create\`, \`parser.update\`, \`parser.delete\`, \`parser.check\`, \`parser.subscribe\`, \`parser.cancelSubscription\`, \`parser.resumeSubscription\`, \`parser.retrySubscription\`, \`parser.credentialsStatus\`, \`parser.setCredentials\`, \`parser.deleteCredentials\`. Они делегируют тем же функциям \`parserBot.ts\`, что и HTTP-роуты (проверка канала/лимита не дублируется).

## Чат-движок

У @kinto_parser_bot нет polling/webhook-сессии (сервис parser-bot не читает \`bot_updates\`), поэтому direct-сообщения и нажатия callback-кнопок обрабатывает Hub: \`registerParserBotEngine()\` (parserBot.ts) → хук ядра ботов \`registerParserBotHandler\` (bots.ts), вызов из \`index.ts\` рядом с севом бота. Ответы пишутся от имени бота через \`storeServerText\` (как у @kintobots_app и @koin_bot), member-апдейты боту не создаются. Кнопка «Открыть настройки парсеров» открывает mini app бота, если он привязан, иначе ведёт на \`<publicUrl>/parser-app/\`.

## Env

Hub: \`PARSER_BOT_URL\` (http://parser-bot:8090), \`PARSER_BOT_INTERNAL_SECRET\`, \`PARSER_BOT_TOKEN\`.
Сервис: \`PORT\`, \`DATA_DIR\` (/data), \`HUB_URL\` (http://hub:8080), \`PARSER_BOT_TOKEN\` (тот же, что в Hub), \`PARSER_BOT_INTERNAL_SECRET\` (тот же), \`PARSER_CREDENTIALS_KEY\` (мастер-ключ AES-256-GCM для личных ключей источников: 32 байта hex/base64; без неё ключ выводится HKDF из внутреннего секрета), \`VK_API_TOKEN\` (общий серверный токен; без него работают только личные VK-токены), \`VK_API_VERSION\`, \`REDDIT_USER_AGENT\`, \`REDDIT_CLIENT_ID\`/\`REDDIT_CLIENT_SECRET\` (опционально: общий OAuth Reddit), \`POLL_TICK_MS\`, \`MEDIA_MAX_MB\` (лимит скачивания и картинок, и видео).

## Reddit: цепочка фолбэков и видео

- Reddit блокирует datacenter-IP: JSON \`/r/<sub>/new.json\` может вернуть 403/429. Первым пробуется OAuth: личная пара пользователя (\`oauth.reddit.com\`, кэш токена на пользователя до истечения), затем серверная \`REDDIT_CLIENT_ID\`/\`REDDIT_CLIENT_SECRET\`, затем \`www.reddit.com\` JSON → \`old.reddit.com\` JSON → \`www\` RSS \`.rss\` → \`old\` RSS. Ошибка содержит фактический статус (\`reddit_403\`, \`reddit_429\`, \`reddit_unreachable\`) и список попыток, а без личных ключей — подсказку \`reddit_oauth_required\`, а не абстрактный \`reddit_forbidden\`.
- RSS парсится регулярками (без зависимостей): id \`t3_…\`, title, content HTML → текст, картинка из \`<img>\`; видео в RSS нет.
- Публичные redlib-зеркала намеренно не используются (доступность/легальность не гарантированы). Если IP заблокирован полностью: личные OAuth-ключи пользователя, серверная OAuth-пара или другой egress-IP.
- Видео: Reddit \`media.reddit_video.fallback_url\` (прямой mp4, у репостов — \`crosspost_parent_list\`), VK \`video.files.mp4_*\` при наличии. Скачивается с лимитом \`MEDIA_MAX_MB\`, шифруется и уходит в \`sendMedia\` как \`video/*\`. HLS (\`hls_url\`/m3u8) без ffmpeg в сервисе не скачивается: пост публикуется текстом со ссылкой, причина в журнале. Размер/тип проверяются по факту (content-length не доверяем).
- Смоук без сети: \`node services/parser-bot/test/smoke.mjs\` (JSON-фикстура, RSS-фикстура, шаблон, разбор ссылок, шифрование ключей источников).

Токен @kinto_parser_bot задаётся \`PARSER_BOT_TOKEN\` при первом старте (Hub кладёт в bots только sha256). Смена токена = ротация в BotFather/кабинете и обновление env в обоих контейнерах.

## Хранилище

Postgres не используется: каждый парсер лежит отдельным JSON-файлом \`/data/parsers/<uuid>.json\` (конфиг, состояние дедупликации seen[], последний пост, ошибки, журнал). Запись атомарная (tmp → rename), сервис однопроцессный. Volume \`parser_data\`; бэкап — копия каталога. Ограничения: кампания не рассчитана на несколько инстансов сервиса одновременно (каждый имел бы своё состояние и дублировал бы посты).

## Ключи источников (credentials)

Пользователь хранит свои Reddit OAuth и VK-токен в мини-приложении («Ключи источников»). Hub только проксирует запросы в сервис и **никогда не сохраняет секреты**: единственный держатель — parser-bot.

- Файлы: \`/data/credentials/<userId>.json\` (каталог 0700, файл 0600, атомарная запись tmp → rename).
- Формат: \`{v:1, iv, tag, data}\` (base64). \`data\` = AES-256-GCM(JSON \`{reddit:{clientId,clientSecret,username?}, vk:{apiToken}, updatedAt}\`). AAD = \`parser-credentials:<userId>\`: файл нельзя подменить чужим id.
- Мастер-ключ: \`PARSER_CREDENTIALS_KEY\` (32 байта hex/base64). Без неё — HKDF-SHA256 от \`PARSER_BOT_INTERNAL_SECRET\` (salt \`kinto-parser-credentials\`, info \`kinto-parser-credentials-v1\`). Отдельный ключ предпочтительнее: ротация внутреннего секрета сделает сохранённые токены нечитаемыми.
- API сервиса (\`x-parser-secret\` + \`x-parser-user\`): \`PUT /internal/credentials\` \`{reddit?,vk?}\` — живая проверка (Reddit OAuth + \`/r/test/new\`, VK \`users.get\`), сохраняет только при успехе с кодами \`reddit_oauth_invalid\`, \`reddit_blocked\`, \`vk_token_invalid\`; \`GET /internal/credentials/status\` — \`set/valid?/checkedAt\` и маски; \`DELETE /internal/credentials?source=reddit|vk|all\`. Лимит 5 операций в минуту.
- Hub-прокси: HTTP \`/v1/parser-bot/credentials\` (GET/PUT/DELETE) и bridge \`parser.credentialsStatus\` / \`parser.setCredentials\` / \`parser.deleteCredentials\` (гейт \`isParserMiniApp\`).
- Использование: Reddit-парсер пользователя сначала берёт его OAuth-токен (кэш на пользователя до истечения), затем серверную пару, затем публичную цепочку; VK — личный токен, иначе \`VK_API_TOKEN\`, иначе \`vk_token_required\`.
- Ротация: сохранить новые ключи в UI (старые перезаписываются). Удаление: «Удалить» в UI или \`DELETE /internal/credentials?source=…\`. Смена мастер-ключа без перешифровки = потеря всех токенов (их можно ввести заново); бэкап \`/data/credentials\` без ключа бесполезен.

## Подписки и деньги

- План \`pro\`: 100 Koin/мес (100000 milli), период 30 дней, max_units 15; free-лимит 5 зашит в \`parserBot.ts\`.
- Списание идёт двумя проводками \`koin_ledger\`: \`bot_subscription\` (минус у подписчика) и \`bot_subscription_income\` (плюс владельцу бота или самому боту, если owner NULL), \`ref_type='bot_subscription'\`, \`ref_id='<botId>:<userId>:<periodStart>'\` — идемпотентность держит \`applyLedger\`.
- Продление: фоновая задача каждые 10 минут под advisory-lock (\`singleton.ts\`). Неудача: \`past_due\`, \`grace_until\` +3 дня, повторы 1ч/6ч/24ч, затем \`expired\`.
- Управление: \`GET/POST /v1/bot-subscriptions/:botId\` (+ \`/subscribe\`, \`/cancel\`, \`/resume\`, \`/retry\`). Контракт переиспользуемый: тарифы любого бота задаются строками \`bot_subscription_plans\`.

## Права ботов-участников

\`chat_members.bot_permissions = {canPost, canDelete, canPin}\`. \`getMembership\` (chats.ts) накладывает их на матрицу роли (publish/deleteMessages/pinMessages), Bot API явный canPost=false отклоняет. Меняет владелец или админ с \`manageMembers\`: \`PUT /v1/parser-bot/chats/:chatId/members/:userId/permissions\`.

## Деплой

Одиночный сервер: \`docker-compose.hub.yml\` (сервис \`parser-bot\` + volume \`parser_data\`).

Кластер: сервис с профилем \`parser\` в \`docker-compose.cluster.yml\`. Запускайте **только на одном, наименее загруженном сервере**:

\`\`\`bash
docker compose -f docker-compose.cluster.yml --profile parser up -d --build parser-bot
\`\`\`

На всех Hub'ах \`PARSER_BOT_URL\` должен указывать на этот единственный экземпляр (приватный IP/сеть), иначе запросы, попавшие на другой сервер, увидят «сервис недоступен». Порт наружу не открывайте.

## Диагностика

\`\`\`bash
docker logs klinto-parser-bot --since 10m
curl -s http://parser-bot:8090/health   # из hub-контейнера
curl -s http://127.0.0.1:8080/health
\`\`\`

\`/health\` отдаёт число парсеров и \`vkConfigured\`. Ошибки Reddit/VK видны в журнале парсера в клиенте и в JSON-файлах.`,
    },
  ],
};
