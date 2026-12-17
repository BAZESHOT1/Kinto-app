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

Mini → «Мои приложения» → карточка **«Парсер-бот Reddit/VK»** (или сразу экран «Парсер-бот»). Там список парсеров, форма добавления и подписка.

## Как подключить канал

1. Добавьте @kinto_parser_bot в канал или группу через «Добавить участников» в настройках чата.
2. Выдайте боту право публикации. В канале это делается в карточке бота на вкладке «Участники»: переключатель **«Публиковать сообщения»** (canPost). Там же можно запретить/разрешить **удаление** и **закрепление** сообщений.
3. На экране парсера выберите канал в списке доступных: в нём показываются только чаты, где бот уже участник, а у вас есть право управлять участниками.

## Источники

- **Reddit**: ссылка вида \`https://www.reddit.com/r/<сабреддит>\`. Используется публичный JSON ленты \`/new.json\`, без логина.
- **VK**: ссылка на сообщество \`https://vk.com/<сообщество>\`, \`club123\` или \`public123\`. Нужен серверный токен VK: без него VK-парсеры честно показывают «нужен токен VK» и не запускаются.

## Настройки парсера

- **Шаблон подписи**: \`{{title}}\`, \`{{text}}\`, \`{{url}}\`, \`{{source}}\`, \`{{author}}\`, \`{{date}}\`.
- **Клонировать медиа**: картинка поста скачивается и загружается объектом в Kinto. Если выключено или не получилось (большой файл, сеть) — публикуется текст со ссылкой.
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

- \`reddit_rate_limited\` / \`reddit_forbidden\` — Reddit ограничил запросы или скрыл сабреддит;
- \`hub_403:no_publish_permission\` — у бота отобрали право публикации в канале;
- \`bot_can_post_disabled\` — в карточке бота выключен canPost;
- \`media_too_large\` — картинка больше серверного лимита, пост уйдёт текстом;
- \`vk_*\` / «нужен токен VK» — проблема токена или доступности VK API.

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

- \`services/parser-bot/server.mjs\` — отдельный Node-сервис без npm-зависимостей (только built-ins): опрос Reddit/VK, дедупликация, клонирование медиа, публикация через Bot API Hub.
- \`services/hub/src/routes/parserBot.ts\` — API Hub для клиента (\`/v1/parser-bot/*\`, \`/v1/bot-subscriptions/*\`), сев @kinto_parser_bot, подписки и переключатели прав ботов-участников.
- \`services/hub/sql/121_parser_bot.sql\` — \`bot_subscription_plans\`, \`bot_subscriptions\`, \`chat_members.bot_permissions\`.
- \`client/app/(app)/parser.tsx\` — экран; вход из Mini → «Мои приложения».

Hub проксирует конфиги парсеров в сервис по \`PARSER_BOT_URL\` с заголовком \`x-parser-secret\` и \`x-parser-user\` (id пользователя). Наружу порт сервиса не публикуется.

## Env

Hub: \`PARSER_BOT_URL\` (http://parser-bot:8090), \`PARSER_BOT_INTERNAL_SECRET\`, \`PARSER_BOT_TOKEN\`.
Сервис: \`PORT\`, \`DATA_DIR\` (/data), \`HUB_URL\` (http://hub:8080), \`PARSER_BOT_TOKEN\` (тот же, что в Hub), \`PARSER_BOT_INTERNAL_SECRET\` (тот же), \`VK_API_TOKEN\` (без него VK-источники пропускаются), \`VK_API_VERSION\`, \`REDDIT_USER_AGENT\`, \`POLL_TICK_MS\`, \`MEDIA_MAX_MB\`.

Токен @kinto_parser_bot задаётся \`PARSER_BOT_TOKEN\` при первом старте (Hub кладёт в bots только sha256). Смена токена = ротация в BotFather/кабинете и обновление env в обоих контейнерах.

## Хранилище

Postgres не используется: каждый парсер лежит отдельным JSON-файлом \`/data/parsers/<uuid>.json\` (конфиг, состояние дедупликации seen[], последний пост, ошибки, журнал). Запись атомарная (tmp → rename), сервис однопроцессный. Volume \`parser_data\`; бэкап — копия каталога. Ограничения: кампания не рассчитана на несколько инстансов сервиса одновременно (каждый имел бы своё состояние и дублировал бы посты).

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
