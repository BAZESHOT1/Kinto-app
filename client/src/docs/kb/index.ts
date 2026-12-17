/**
 * Реестр Базы знаний: пользовательская (публичная) и админская.
 *
 * Разделы собираются из content/*-модулей, чтобы документацию можно было
 * обновлять точечно, не трогая страницу и поиск. Старые доки в src/docs
 * (miniApi/kmeshApi/clientApi) входят сюда как разделы «API».
 */
import { CLIENT_API_DOC } from '../clientApi';
import { MINI_API_DOC } from '../miniApi';
import { BOT_KB } from './content/bots';
import { ADMIN_KB_GROUPS } from './content/admin';
import { KMESH_KB } from './content/kmesh';
import type { KbEntry, KbGroup, KbSpace } from './types';

export type { KbEntry, KbGroup, KbSection, KbSpace } from './types';

const START_KB: KbGroup = {
  id: 'start',
  title: 'Начало работы',
  icon: 'rocket-outline',
  sections: [
    {
      id: 'what-is-kinto',
      title: 'Что такое Kinto и как всё устроено',
      tags: ['обзор', 'архитектура', 'hub', 'узел', 'модуль', 'kmesh', 'шифрование', 'мини-приложения', 'боты'],
      body: `# Что такое Kinto

Kinto - мессенджер, который работает и через интернет, и через собственную mesh-сеть **kMesh**. Один и тот же чат, кошелёк и мини-приложения доступны с телефона, ПК и носимых модулей.

## Компоненты

- **Hub** - сервер Kinto: аккаунты, чаты, доставка сообщений, мини-приложения, боты, кошелёк. Клиент ходит в него по HTTPS/WebSocket.
- **Узлы хранения** - серверная инфраструктура Kinto: медиахранилище разворачивается на каждом сервере автоматически и управляется администрацией. К аккаунтам пользователей узлы не привязаны.
- **Модули kMesh** - ESP32/ESP8266-устройства (носимые, шлюзы, ретрансляторы) и LoRa-радио. Они связывают устройства без интернета.
- **Клиенты** - приложение Kinto на iOS/Android, web, Windows (Electron) и мини-приложения.

## Как ходят сообщения

1. Клиент шифрует сообщение и отправляет конверт в Hub (интернет) или в kMesh-сеть (радио/Bluetooth).
2. Hub раздаёт конверт получателям; в mesh-режиме то же делает сеть модулей.
3. Получатель расшифровывает сообщение на устройстве: сервер видит только шифротекст для E2E-чатов.

## Два вида шифрования

- **Серверное** - ключ чата хранится на Hub; удобно для ботов, опросов и истории на новых устройствах.
- **E2E (секретные чаты)** - ключ есть только у участников на их устройствах; Hub не может прочитать содержимое.

## Что ещё есть

- **Mini Apps** - веб-приложения внутри Kinto (магазин, кошелёк, игры, инструменты) с доступом к выбранным возможностям по разрешениям.
- **Боты** - аккаунты-помощники: команды, кнопки, мини-приложения, long polling или webhook.
- **kMesh** - обмен текстом, голосом, файлами и вызовами через модули; монеты Koin ходят по kMesh без интернета.
- **Кошелёк** - Koin и операции внутри Kinto.

## Разделы ниже

- **kMesh** - пользовательский API и ограничения.
- **Mini Apps** - SDK и разрешения.
- **Bots** - Bot API.
- **Client API** - API для интеграций и виджетов.

Если что-то не работает: проверьте соединение (интернет или kMesh), затем перезапустите приложение. Логи и диагностика - в Настройках.`,
    },
    {
      id: 'faq',
      title: 'Частые вопросы',
      tags: ['faq', 'вопросы', 'помощь', 'синхронизация', 'ключи', 'боты', 'модули'],
      body: `## Частые вопросы

### Где взять API-ключ?

Настройки → API-ключи. Ключ даёт доступ к аккаунту для модулей, виджетов и своих приложений; храните его как пароль и отзывайте при подозрении на утечку. Подробности - раздел «API клиента и ключи доступа».

### Как создать бота?

В чате @KintoBots_app: отправьте /newbot и придумайте username. Токен показывается один раз. Управление ботами - Mini → Мои приложения → Боты, документация - раздел «Боты».

### Как подключить модуль kMesh?

Модули → подключить модуль (Bluetooth или USB), затем при желании настроить профиль доступа на странице модуля. Пошагово - в разделе «Подключение модуля».

### Почему сообщение не отправилось?

Без интернета Kinto отправит его через kMesh, если рядом модуль; иначе сообщение останется в очереди до связи. Красная отметка у сообщения означает ошибку отправки: откройте меню сообщения и повторите.

### Что синхронизируется между устройствами?

Тема, акцент, язык, приглушённые чаты, история поиска и папки чатов - через аккаунт. Черновики тоже синхронизируются (текст и ответ на сообщение). Уведомления, кэш и часть настроек остаются на устройстве.

### Безопасно ли вводить секретные данные?

Hub не может прочитать E2E (секретные) чаты, но обычные чаты и мини-приложения работают с серверным шифрованием. Пароль и токены никому не передавайте; мини-приложение не получает ваш токен Kinto.

### Почему звонок не работает без интернета?

Звонки по kMesh требуют модуль и путь до шлюза, а web-версия не умеет kMesh-звонки вовсе (нет Bluetooth). Подробности - в разделе «Звонки по kMesh».

### Как открыть базу знаний без входа?

В браузере: /kb на домене Kinto. Админская часть (/kb/admin) доступна только администраторам.`,
    },
  ],
};

const API_KB: KbGroup[] = [
  ...KMESH_KB,
  {
    id: 'mini-api',
    title: 'Mini Apps',
    icon: 'grid-outline',
    sections: [
      {
        id: 'mini-api',
        title: 'API Mini приложений',
        tags: ['api', 'mini', 'sdk', 'bridge', 'storage', 'wallet', 'camera', 'geo'],
        body: MINI_API_DOC,
      },
    ],
  },
  ...BOT_KB,
  {
    id: 'client-api',
    title: 'Client API',
    icon: 'code-slash-outline',
    sections: [
      {
        id: 'client-api',
        title: 'API клиента и ключи доступа',
        tags: ['api', 'ключи', 'интеграции', 'виджет', 'developer'],
        body: CLIENT_API_DOC,
      },
    ],
  },
];

export const USER_KB: KbGroup[] = [START_KB, ...API_KB];

export const ADMIN_KB: KbGroup[] = ADMIN_KB_GROUPS;

export function kbGroups(space: KbSpace): KbGroup[] {
  return space === 'admin' ? ADMIN_KB : USER_KB;
}

/** Все разделы плоским списком (навигация, поиск, raw-режим). */
export function kbEntries(space: KbSpace): KbEntry[] {
  const out: KbEntry[] = [];
  for (const group of kbGroups(space)) for (const section of group.sections) out.push({ group, section });
  return out;
}

export function findKbSection(space: KbSpace, id: string): KbEntry | null {
  return kbEntries(space).find((e) => e.section.id === id) ?? null;
}

/** Простой полнотекстовый поиск по заголовку, тегам и телу раздела. */
export function searchKb(space: KbSpace, query: string): KbEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return kbEntries(space);
  const words = q.split(/\s+/).filter(Boolean);
  return kbEntries(space).filter((e) => {
    const haystack = `${e.section.title}\n${e.group.title}\n${(e.section.tags ?? []).join(' ')}\n${e.section.body}`.toLowerCase();
    return words.every((w) => haystack.includes(w));
  });
}

/**
 * Вся база знаний одним Markdown-документом: режим ?raw=1 и буфер обмена
 * для агентов (curl /kb?raw=1 → чистый текст без интерфейса).
 */
export function kbMarkdown(space: KbSpace): string {
  const lines: string[] = [
    `# База знаний Kinto - ${space === 'admin' ? 'администраторам' : 'пользователям и разработчикам'}`,
    '',
    'Формат: Markdown. Разделы идут в порядке навигации, у каждого стабильный id.',
    '',
    '## Содержание',
    '',
  ];
  const entries = kbEntries(space);
  for (const e of entries) lines.push(`- [${e.group.title} / ${e.section.title}](#${e.section.id})`);
  lines.push('');
  let lastGroup = '';
  for (const e of entries) {
    if (e.group.title !== lastGroup) {
      lastGroup = e.group.title;
      lines.push(`# ${lastGroup}`, '');
    }
    lines.push(`<a id="${e.section.id}"></a>`, '', `## ${e.section.title}`, '', e.section.body.trim(), '');
  }
  return lines.join('\n');
}
