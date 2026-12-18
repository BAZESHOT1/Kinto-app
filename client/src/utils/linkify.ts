/**
 * Общий парсер ссылок в пользовательском тексте + безопасное открытие.
 *
 * Один источник для всех мест, где текст показывает ссылку кликабельной:
 * пузыри сообщений (MessageBubble.richText), описания профиля/канала,
 * комментарии. Никаких новых зависимостей: регулярка + ручная валидация.
 *
 * Правила распознавания:
 *  - явные схемы http(s):// и префикс www. принимаются всегда;
 *  - «голый» домен (kintoapp.xyz, example.com/path) принимается, только если
 *    его TLD известен и не похож на расширение файла: main.rs, notes.md и
 *    package.json остаются текстом;
 *  - e-mail (foo@bar.com) ссылкой не считается: символ перед доменом — @;
 *  - хвостовая пунктуация (точка, запятая, закрывающая скобка без пары) не
 *    входит в ссылку.
 *
 * Открытие: kintoapp.xyz/klinto.app маршруты, которые у клиента есть, идут
 * внутри приложения; остальное по умолчанию открывается во встроенном
 * браузере Kinto (/browser) с кнопкой «Открыть в браузере». Внешний браузер
 * остаётся явным выбором: openLinkSafely(url, { inBrowser: false }).
 * Для http:// (без SSL) сначала показываем предупреждение «Небезопасная ссылка».
 */
import { Alert, Linking, Platform } from 'react-native';
import { router } from 'expo-router';

export type LinkSegment =
  | { type: 'text'; text: string }
  | { type: 'link'; text: string; url: string };

/**
 * Известные TLD, которые действительно встречаются в чатах. Список нарочно
 * шире «популярных», но не бесконечный: без него `hello.world` и `file.zip`
 * неотличимы.
 */
const KNOWN_TLDS = new Set(
  (
    'com net org ru io app xyz dev ai me co uk de fr es it nl pl tr kz ua by in cn jp kr br mx ca au ' +
    'ch se no fi dk cz at be pt gr il ae sa ge am uz kg tj tm az md ro bg hu sk si hr rs lt lv ee ' +
    'ie is lu mt cy us tv cc gg to sh fm ly ws nu st pm su ' +
    'tech info online site store shop club space world life live news blog page cloud pro top vip ' +
    'one run fun today email social systems network digital agency studio design art wiki zone ' +
    'mobi asia tel travel jobs cat gov edu mil int academy finance bank insurance legal law ' +
    'doctor health care fit games game play video audio music photo photos pics gallery media film ' +
    'movie stream chat talk forum group team works tools host website link click download ' +
    'space press expert center company solutions services support help docs wiki app software'
  ).split(/\s+/),
);

/** Расширения файлов, которые жадная регулярка домена иначе приняла бы за TLD. */
const FILE_EXTENSIONS = new Set(
  (
    'txt md ts tsx js jsx json pdf png jpg jpeg gif webp svg mp3 mp4 mov avi zip tar gz rar exe apk ipa ' +
    'csv xml yml yaml sql log lock env py rs go c h cpp hpp java kt swift sh bat ps1 cfg ini toml webp heic'
  ).split(/\s+/),
);

/** Кандидаты ссылок: явная схема/www или последовательность доменных меток. */
const CANDIDATE_RE =
  /(?:https?:\/\/|www\.)[^\s<>"'`]+|(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}(?::\d{2,5})?(?:\/[^\s<>"'`]*)?/gi;

const TRAILING_PUNCT = /[.,;:!?…]+$/;

/** Срезать хвостовую пунктуацию и непарные закрывающие скобки. */
function trimTrailing(value: string): string {
  let out = value.replace(TRAILING_PUNCT, '');
  for (const [open, close] of [
    ['(', ')'],
    ['[', ']'],
    ['{', '}'],
  ] as const) {
    while (out.endsWith(close)) {
      const opens = out.split(open).length - 1;
      const closes = out.split(close).length - 1;
      if (closes <= opens) break;
      out = out.slice(0, -1);
    }
  }
  return out;
}

function hostOf(value: string): string {
  const withoutScheme = value.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  return withoutScheme.split(/[/?#]/, 1)[0].split(':', 1)[0].toLowerCase();
}

/** Достраивает схему: голый домен и www. идут по https. */
export function normalizeLinkUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

/** http:// — без SSL; перед открытием спрашиваем пользователя. */
export function isInsecureLink(url: string): boolean {
  return /^http:\/\//i.test(url);
}

/** Разбить текст на обычные и ссылочные куски (ссылки не пересекаются). */
export function linkify(text: string): LinkSegment[] {
  if (!text) return [{ type: 'text', text }];
  const out: LinkSegment[] = [];
  let last = 0;
  CANDIDATE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CANDIDATE_RE.exec(text))) {
    const raw = match[0];
    const start = match.index;
    const explicit = /^(?:https?:\/\/|www\.)/i.test(raw);
    // Слева не должно быть слова или @: иначе foo@bar.com / abcwww.x.ru
    // разрезались бы на «ссылку» внутри слова.
    const before = start > 0 ? text[start - 1] : '';
    if (before && /[@\w-]/.test(before)) continue;
    const trimmed = trimTrailing(raw);
    if (!trimmed) continue;
    if (!explicit) {
      const host = hostOf(trimmed);
      const labels = host.split('.');
      const tld = labels[labels.length - 1] ?? '';
      const hasPath = /[/?#]/.test(trimmed.replace(/^[^/]*/, ''));
      if (!KNOWN_TLDS.has(tld)) continue;
      if (FILE_EXTENSIONS.has(tld) && !hasPath) continue;
      // Последняя метка не должна быть числом (1.2.3.4 без схемы не ссылка).
      if (/^\d+$/.test(tld)) continue;
    }
    if (start > last) out.push({ type: 'text', text: text.slice(last, start) });
    out.push({ type: 'link', text: trimmed, url: normalizeLinkUrl(trimmed) });
    last = start + trimmed.length;
    CANDIDATE_RE.lastIndex = last;
  }
  if (last < text.length) out.push({ type: 'text', text: text.slice(last) });
  return out.length ? out : [{ type: 'text', text }];
}

/** Внутриприложенческий маршрут для «своих» ссылок (профиль/чат/бот/приглашение). */
export function inAppRouteFor(url: string): string | null {
  // Без new URL: на Hermes глобального URL может не быть, а нам нужны только
  // хост и путь.
  const parsed = /^https?:\/\/([^/?#]+)([^?#]*)/i.exec(url);
  if (!parsed) return null;
  const host = parsed[1].toLowerCase().replace(/^www\./, '').replace(/:\d+$/, '');
  if (host !== 'kintoapp.xyz' && host !== 'klinto.app') return null;
  const path = parsed[2].replace(/\/+$/, '');
  const route = /^\/(user|chat|bot|join)\/[^/]+$/.exec(path);
  return route ? path : null;
}

function openExternal(url: string): void {
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    window.open(url, '_blank', 'noopener,noreferrer');
    return;
  }
  void Linking.openURL(url).catch(() => undefined);
}

/**
 * Открыть ссылку во встроенном браузере Kinto (/browser): тот же кадр WebView/iframe
 * с кнопкой «Открыть в браузере», без согласия и моста MiniApp. Так открываются
 * все ссылки из чатов (сообщения, подписи, комментарии, описания), чтобы обычный
 * url-переход не выбрасывал пользователя из Kinto.
 */
export function openInAppBrowser(rawUrl: string): void {
  const url = normalizeLinkUrl(rawUrl);
  if (!url || !/^https?:\/\//i.test(url)) return;
  router.push({ pathname: '/browser', params: { url } } as never);
}

/**
 * Открыть ссылку: свои маршруты — внутри приложения, чужие — во встроенном
 * браузере Kinto (/browser) по умолчанию или наружу при opts.inBrowser=false.
 * http:// (без SSL) сначала подтверждается: «Небезопасная ссылка».
 */
export function openLinkSafely(rawUrl: string, opts?: { inBrowser?: boolean }): void {
  const url = normalizeLinkUrl(rawUrl);
  if (!url || !/^https?:\/\//i.test(url)) return;
  const inBrowser = opts?.inBrowser ?? true;
  const open = () => {
    const route = inAppRouteFor(url);
    if (route) {
      router.push(route as never);
      return;
    }
    if (inBrowser) {
      openInAppBrowser(url);
      return;
    }
    openExternal(url);
  };
  if (!isInsecureLink(url)) {
    open();
    return;
  }
  const text = `Соединение не защищено (http), данные можно перехватить.\n\n${url}`;
  // На web Alert.alert у react-native-web неполный — используем нативный confirm.
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    if (window.confirm(`Небезопасная ссылка\n\n${text}\n\nОткрыть?`)) open();
    return;
  }
  Alert.alert('Небезопасная ссылка', text, [
    { text: 'Отмена', style: 'cancel' },
    { text: 'Открыть', style: 'destructive', onPress: open },
  ]);
}
