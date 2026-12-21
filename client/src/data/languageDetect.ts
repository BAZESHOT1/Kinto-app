/**
 * Определение языка сообщения для интерфейса перевода.
 *
 * Зачем отдельный модуль: прежняя эвристика «алфавит + пара служебных слов»
 * путала языки одной письменности (русский/украинский/болгарский, испанский/
 * португальский/итальянский) и из-за этого прятала или показывала кнопку
 * «Перевести» не там. Здесь два шага:
 *
 * 1. Письменность по диапазонам Unicode. Это дёшево и надёжно, а для
 *    однозначных письменностей (греческий, иврит, тайский, CJK) уже даёт язык.
 * 2. Внутри многозначной письменности (латиница, кириллица, арабский,
 *    деванагари) - триграммы franc-min на очищенном тексте плюс служебные
 *    слова и характерные буквы. Если сигнала мало, возвращаем null
 *    («не определить»), а не угадываем: интерфейс при null всё равно
 *    предлагает перевод.
 *
 * Очистка текста: ссылки, почта, @упоминания, блоки и вставки кода, цифры,
 * пунктуация и эмодзи не участвуют в определении языка.
 *
 * Модуль не использует Node API: franc-min - чистый ESM с таблицами триграмм,
 * он одинаково собирается Metro/Hermes и Vite.
 */
import { francAll } from 'franc-min';

/* ------------------------------------------------------------- письменности */

export type LanguageScript =
  | 'latin'
  | 'cyrillic'
  | 'greek'
  | 'hebrew'
  | 'arabic'
  | 'devanagari'
  | 'bengali'
  | 'gurmukhi'
  | 'gujarati'
  | 'tamil'
  | 'telugu'
  | 'kannada'
  | 'malayalam'
  | 'sinhala'
  | 'thai'
  | 'lao'
  | 'myanmar'
  | 'ethiopic'
  | 'georgian'
  | 'armenian'
  | 'khmer'
  | 'han'
  | 'kana'
  | 'hangul';

/** CJK - одна группа: иероглифы, кана и хангыль вместе считаются письменностью. */
const CJK: readonly LanguageScript[] = ['han', 'kana', 'hangul'];

/**
 * Цифры и пунктуация, которые попадают в диапазоны письменностей (арабские,
 * индийские и тайские цифры, данда и т.п.). Считаем их разделителями, как
 * требует определение языка: цифры язык не доказывают.
 */
function isNonLetter(cp: number): boolean {
  return (
    cp === 0x00d7 ||
    cp === 0x00f7 ||
    cp === 0x060c ||
    cp === 0x061b ||
    cp === 0x061f ||
    (cp >= 0x0660 && cp <= 0x066d) ||
    (cp >= 0x06f0 && cp <= 0x06f9) ||
    cp === 0x06d4 ||
    (cp >= 0x0964 && cp <= 0x096f) ||
    (cp >= 0x09e6 && cp <= 0x09ef) ||
    (cp >= 0x0a66 && cp <= 0x0a6f) ||
    (cp >= 0x0ae6 && cp <= 0x0aef) ||
    (cp >= 0x0be6 && cp <= 0x0bef) ||
    (cp >= 0x0c66 && cp <= 0x0c6f) ||
    (cp >= 0x0ce6 && cp <= 0x0cef) ||
    (cp >= 0x0d66 && cp <= 0x0d6f) ||
    (cp >= 0x0de6 && cp <= 0x0def) ||
    (cp >= 0x0e50 && cp <= 0x0e5b) ||
    (cp >= 0x0ed0 && cp <= 0x0ed9) ||
    (cp >= 0x1040 && cp <= 0x104f) ||
    (cp >= 0x17d4 && cp <= 0x17e9)
  );
}

/**
 * Письменность одного символа по диапазонам Unicode. Свой классификатор
 * вместо \p{Script=...}: Unicode property escapes есть не во всех движках,
 * на которых работает клиент (Hermes).
 */
function scriptOf(cp: number): LanguageScript | null {
  if (isNonLetter(cp)) return null;
  if (
    (cp >= 0x41 && cp <= 0x5a) ||
    (cp >= 0x61 && cp <= 0x7a) ||
    (cp >= 0x00c0 && cp <= 0x024f) ||
    (cp >= 0x1e00 && cp <= 0x1eff) ||
    (cp >= 0x2c60 && cp <= 0x2c7f) ||
    (cp >= 0xa720 && cp <= 0xa7ff) ||
    (cp >= 0xab30 && cp <= 0xab6f) ||
    (cp >= 0xfb00 && cp <= 0xfb06)
  ) {
    return 'latin';
  }
  if (
    (cp >= 0x0400 && cp <= 0x052f) ||
    (cp >= 0x1c80 && cp <= 0x1c88) ||
    (cp >= 0x2de0 && cp <= 0x2dff) ||
    (cp >= 0xa640 && cp <= 0xa69f)
  ) {
    return 'cyrillic';
  }
  if ((cp >= 0x0370 && cp <= 0x03ff) || (cp >= 0x1f00 && cp <= 0x1fff)) return 'greek';
  if ((cp >= 0x0590 && cp <= 0x05ff) || (cp >= 0xfb1d && cp <= 0xfb4f)) return 'hebrew';
  if (
    (cp >= 0x0600 && cp <= 0x06ff) ||
    (cp >= 0x0750 && cp <= 0x077f) ||
    (cp >= 0x08a0 && cp <= 0x08ff) ||
    (cp >= 0xfb50 && cp <= 0xfdff) ||
    (cp >= 0xfe70 && cp <= 0xfeff)
  ) {
    return 'arabic';
  }
  if ((cp >= 0x0900 && cp <= 0x097f) || (cp >= 0xa8e0 && cp <= 0xa8ff)) return 'devanagari';
  if (cp >= 0x0980 && cp <= 0x09ff) return 'bengali';
  if (cp >= 0x0a00 && cp <= 0x0a7f) return 'gurmukhi';
  if (cp >= 0x0a80 && cp <= 0x0aff) return 'gujarati';
  if (cp >= 0x0b80 && cp <= 0x0bff) return 'tamil';
  if (cp >= 0x0c00 && cp <= 0x0c7f) return 'telugu';
  if (cp >= 0x0c80 && cp <= 0x0cff) return 'kannada';
  if (cp >= 0x0d00 && cp <= 0x0d7f) return 'malayalam';
  if (cp >= 0x0d80 && cp <= 0x0dff) return 'sinhala';
  if (cp >= 0x0e00 && cp <= 0x0e7f) return 'thai';
  if (cp >= 0x0e80 && cp <= 0x0eff) return 'lao';
  if (cp >= 0x1000 && cp <= 0x109f) return 'myanmar';
  if ((cp >= 0x10a0 && cp <= 0x10ff) || (cp >= 0x2d00 && cp <= 0x2d2f)) return 'georgian';
  if (cp >= 0x1200 && cp <= 0x137f) return 'ethiopic';
  if (cp >= 0x1780 && cp <= 0x17ff) return 'khmer';
  if (cp >= 0x0530 && cp <= 0x058f) return 'armenian';
  if ((cp >= 0x3040 && cp <= 0x309f) || (cp >= 0x30a0 && cp <= 0x30ff) || (cp >= 0x31f0 && cp <= 0x31ff) || (cp >= 0xff66 && cp <= 0xff9f)) {
    return 'kana';
  }
  if ((cp >= 0x1100 && cp <= 0x11ff) || (cp >= 0x3130 && cp <= 0x318f) || (cp >= 0xa960 && cp <= 0xa97f) || (cp >= 0xac00 && cp <= 0xd7af)) {
    return 'hangul';
  }
  if (
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x20000 && cp <= 0x2fa1f)
  ) {
    return 'han';
  }
  return null;
}

/* -------------------------------------------------------------- очистка */

/** Блоки кода ```...``` / ~~~...~~~ целиком - это код, а не сообщение. */
const CODE_FENCE_RE = /```[\s\S]*?```|~~~[\s\S]*?~~~/g;
/** Вставка кода `...`. */
const INLINE_CODE_RE = /`[^`\n]*`/g;
const URL_RE = /(?:https?:\/\/|www\.)\S+/gi;
const EMAIL_RE = /[\w.+-]+@[\w-]+\.[\w.-]+/g;

/** Символ, который может продолжать @упоминание (буква любого алфавита, цифра, _ и .). */
function isMentionChar(ch: string): boolean {
  return ch === '_' || ch === '.' || (ch >= '0' && ch <= '9') || scriptOf(ch.codePointAt(0) ?? 0) !== null;
}

/**
 * Текст только из букв и пробелов: ссылки, почта, @упоминания, код, цифры,
 * пунктуация и эмодзи выброшены, пробелы схлопнуты. Регистр сохраняется -
 * franc-min приводит его к нижнему сам, а подсказки букв регистронезависимы.
 */
function cleanForLanguage(text: string): string {
  const stripped = text
    .replace(CODE_FENCE_RE, ' ')
    .replace(INLINE_CODE_RE, ' ')
    .replace(URL_RE, ' ')
    .replace(EMAIL_RE, ' ');
  const out: string[] = [];
  let inMention = false;
  for (const ch of stripped) {
    if (ch === '@') {
      inMention = true;
      continue;
    }
    const cp = ch.codePointAt(0) ?? 0;
    if (inMention) {
      if (isMentionChar(ch)) continue;
      inMention = false;
    }
    if (scriptOf(cp)) out.push(ch);
    // Диакритика отдельным кодпоинтом (cafe + U+0301) не должна разрывать слово.
    else if (cp >= 0x0300 && cp <= 0x036f) continue;
    // Пунктуация, цифры и эмодзи - разделители, а не склейка соседних слов.
    else out.push(' ');
  }
  return out.join('').replace(/\s+/g, ' ').trim();
}

/* --------------------------------------------------------- результат */

export type DetectionSource = 'script' | 'franc' | 'stopwords' | 'none';

export interface LanguageDetection {
  /** Код языка приложения (ru, en, uk, ...) или null - «не определить». */
  language: string | null;
  /** Доминирующая письменность. */
  script: LanguageScript | null;
  /** Откуда взялся ответ. */
  source: DetectionSource;
  /** Насколько ответ уверенный (грубая оценка, не вероятность). */
  confidence: 'high' | 'low';
  /** Сколько букв учтено (без ссылок, кода, цифр и эмодзи). */
  letters: number;
  /** Сколько слов из букв учтено. */
  words: number;
  /** Доля букв доминирующей письменности (0..1). */
  scriptShare: number;
}

const EMPTY_DETECTION: LanguageDetection = {
  language: null,
  script: null,
  source: 'none',
  confidence: 'low',
  letters: 0,
  words: 0,
  scriptShare: 0,
};

/** Свежий пустой результат: общий объект нельзя случайно изменить снаружи. */
function emptyDetection(): LanguageDetection {
  return { ...EMPTY_DETECTION };
}

/* ----------------------------------------------------- коды языков */

/**
 * ISO 639-3 (franc-min) -> код языка приложения (ISO 639-1, как в
 * TRANSLATE_LANGUAGES и locale интерфейса).
 */
const FRANC_TO_APP: Record<string, string> = {
  // кириллица
  rus: 'ru',
  ukr: 'uk',
  bel: 'be',
  bul: 'bg',
  srp: 'sr',
  bos: 'bs',
  hrv: 'hr',
  kaz: 'kk',
  uzn: 'uz',
  azj: 'az',
  koi: 'kv',
  // латиница
  eng: 'en',
  deu: 'de',
  fra: 'fr',
  spa: 'es',
  por: 'pt',
  ita: 'it',
  nld: 'nl',
  tur: 'tr',
  pol: 'pl',
  ces: 'cs',
  slk: 'sk',
  slv: 'sl',
  ron: 'ro',
  hun: 'hu',
  swe: 'sv',
  dan: 'da',
  nob: 'no',
  fin: 'fi',
  est: 'et',
  lav: 'lv',
  lit: 'lt',
  cat: 'ca',
  eus: 'eu',
  glg: 'gl',
  vie: 'vi',
  ind: 'id',
  zlm: 'ms',
  tgl: 'tl',
  jav: 'jv',
  sun: 'su',
  swh: 'sw',
  hau: 'ha',
  yor: 'yo',
  ibo: 'ig',
  ceb: 'ceb',
  kin: 'rw',
  lin: 'ln',
  zul: 'zu',
  nya: 'ny',
  som: 'so',
  fuv: 'ff',
  run: 'rn',
  plt: 'mg',
  qug: 'qu',
  mad: 'mad',
  zyb: 'za',
  hms: 'hmn',
  hnj: 'hmn',
  ilo: 'ilo',
  ckb: 'ckb',
  // арабский
  arb: 'ar',
  urd: 'ur',
  pes: 'fa',
  pbu: 'ps',
  skr: 'skr',
  // деванагари
  hin: 'hi',
  mar: 'mr',
  npi: 'ne',
  mai: 'mai',
  bho: 'bho',
  mag: 'mag',
  // CJK и прочее
  zho: 'zh',
  cmn: 'zh',
  jpn: 'ja',
  kor: 'ko',
  tha: 'th',
  ell: 'el',
  heb: 'he',
  amh: 'am',
  sin: 'si',
  ben: 'bn',
  tam: 'ta',
  tel: 'te',
  mal: 'ml',
  guj: 'gu',
  kan: 'kn',
  pan: 'pa',
  mya: 'my',
};

/** Старые/альтернативные теги locale -> современный базовый код. */
const LOCALE_ALIASES: Record<string, string> = {
  iw: 'he',
  in: 'id',
  ji: 'yi',
  jw: 'jv',
  nb: 'no',
  nn: 'no',
  mo: 'ro',
  sh: 'sr',
};

/** Базовый код языка из locale: ru-RU -> ru, pt_BR -> pt, iw -> he. */
export function normalizeLanguageTag(tag: string | null | undefined): string | null {
  if (!tag) return null;
  const base = tag.trim().toLowerCase().replace(/_/g, '-').split('-')[0];
  if (!base) return null;
  return LOCALE_ALIASES[base] ?? base;
}

/** Один и тот же ли язык: сравнение по базовому коду (ru == ru-RU). */
export function sameLanguage(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = normalizeLanguageTag(a);
  const right = normalizeLanguageTag(b);
  return left !== null && left === right;
}

/* ------------------------------------------- служебные слова и буквы */

/**
 * Служебные слова только в «своей» форме: общие для языков слова (не, на, в)
 * в списки не попадают, иначе они голосуют за всех сразу.
 */
const STOP_WORDS: Record<string, readonly string[]> = {
  ru: ['что', 'как', 'это', 'ты', 'мы', 'он', 'она', 'они', 'очень', 'привет', 'спасибо', 'почему', 'где', 'когда', 'всё', 'ещё', 'только', 'или', 'если', 'этот', 'эта', 'эти', 'тебя', 'ему', 'потому', 'теперь', 'сейчас', 'можно', 'нужно', 'чтобы', 'кто', 'чем', 'тоже', 'уже', 'хорошо', 'пожалуйста', 'извини', 'здравствуй'],
  uk: ['та', 'це', 'що', 'як', 'мене', 'є', 'буде', 'дуже', 'дякую', 'привіт', 'будь', 'ласка', 'чому', 'він', 'вона', 'вони', 'але', 'або', 'вже', 'ще', 'тільки', 'також', 'цей', 'ця', 'ці', 'тобі', 'кохаю', 'тепер', 'зараз', 'можна', 'потрібно', 'тому', 'якщо', 'коли', 'хто', 'ніж', 'теж', 'добре', 'вибач'],
  bg: ['аз', 'той', 'тя', 'ние', 'вие', 'това', 'какво', 'къде', 'кога', 'защо', 'много', 'благодаря', 'здравей', 'моля', 'сега', 'може', 'трябва', 'има', 'няма', 'съм', 'си', 'сме', 'са', 'ще', 'още', 'само', 'също', 'защото', 'обичам', 'добре', 'извинявай', 'довиждане'],
  sr: ['је', 'није', 'сам', 'си', 'смо', 'шта', 'зашто', 'где', 'када', 'много', 'хвала', 'здраво', 'молим', 'сада', 'може', 'треба', 'има', 'нема', 'ћу', 'ће', 'још', 'само', 'такође', 'али', 'јер', 'волим', 'добро', 'извини', 'довиђења', 'šta', 'zašto', 'gde', 'kada', 'mnogo', 'hvala', 'zdravo', 'molim', 'sada', 'može', 'treba', 'nema', 'ću', 'će', 'još', 'takođe', 'jer', 'volim', 'dobro'],
  pl: ['to', 'jest', 'są', 'ja', 'ty', 'on', 'ona', 'oni', 'bardzo', 'cześć', 'dzięki', 'dziękuję', 'tak', 'dlaczego', 'gdzie', 'kiedy', 'wszystko', 'jeszcze', 'tylko', 'lub', 'ale', 'jeśli', 'ten', 'ta', 'te', 'cię', 'mu', 'teraz', 'można', 'trzeba', 'mam', 'kocham', 'dobrze', 'przepraszam', 'proszę'],
  en: ['the', 'and', 'is', 'are', 'was', 'were', 'you', 'we', 'they', 'this', 'that', 'with', 'for', 'not', 'what', 'how', 'hello', 'thanks', 'please', 'have', 'from', 'love', 'much', 'so', 'my', 'your'],
  de: ['der', 'die', 'das', 'und', 'ist', 'sind', 'ich', 'du', 'er', 'sie', 'wir', 'ihr', 'nicht', 'was', 'wie', 'hallo', 'danke', 'bitte', 'habe', 'liebe', 'sehr', 'mein', 'dein', 'für', 'mit', 'ein', 'eine', 'zu', 'jetzt', 'kann', 'muss', 'aber', 'oder', 'wenn', 'auch', 'noch', 'nur'],
  fr: ['le', 'la', 'les', 'et', 'est', 'je', 'tu', 'il', 'elle', 'nous', 'vous', 'ils', 'ne', 'pas', 'que', 'qui', 'quoi', 'comment', 'bonjour', 'merci', 'aime', 'beaucoup', 'très', 'mon', 'ton', 'pour', 'avec', 'une', 'un', 'maintenant', 'peut', 'mais', 'ou', 'si', 'aussi', 'encore'],
  es: ['el', 'la', 'los', 'las', 'y', 'es', 'soy', 'eres', 'está', 'estoy', 'hola', 'gracias', 'que', 'cómo', 'qué', 'dónde', 'cuándo', 'muy', 'mucho', 'te', 'quiero', 'amo', 'mi', 'tu', 'para', 'con', 'una', 'un', 'ahora', 'puede', 'pero', 'o', 'si', 'también', 'todavía'],
  pt: ['o', 'a', 'os', 'as', 'e', 'é', 'sou', 'és', 'está', 'estou', 'olá', 'obrigado', 'você', 'não', 'muito', 'te', 'amo', 'meu', 'minha', 'para', 'com', 'uma', 'um', 'agora', 'pode', 'mas', 'ou', 'se', 'também', 'ainda'],
  it: ['il', 'lo', 'la', 'gli', 'le', 'e', 'è', 'sono', 'sei', 'ciao', 'grazie', 'che', 'dove', 'quando', 'molto', 'ti', 'voglio', 'bene', 'mio', 'tuo', 'per', 'con', 'una', 'un', 'adesso', 'può', 'ma', 'o', 'se', 'anche', 'ancora'],
  tr: ['ve', 'bir', 'bu', 'şu', 'ben', 'sen', 'biz', 'siz', 'onlar', 'değil', 'ne', 'nasıl', 'neden', 'nerede', 'çok', 'merhaba', 'teşekkürler', 'lütfen', 'seviyorum', 'seni', 'iyi', 'için', 'ile', 'var', 'yok', 'şimdi', 'ama', 'veya', 'eğer', 'daha'],
  nl: ['de', 'het', 'een', 'en', 'is', 'zijn', 'ik', 'jij', 'hij', 'zij', 'wij', 'jullie', 'niet', 'wat', 'hoe', 'hallo', 'dank', 'alsjeblieft', 'heb', 'hou', 'van', 'heel', 'mijn', 'jouw', 'voor', 'met', 'nu', 'kan', 'moet', 'maar', 'of', 'als', 'ook', 'nog', 'alleen'],
  hi: ['है', 'हैं', 'नहीं', 'क्या', 'कैसे', 'क्यों', 'कहाँ', 'बहुत', 'नमस्ते', 'धन्यवाद', 'कृपया', 'मैं', 'आप', 'हम', 'वह', 'यह', 'और', 'लेकिन', 'या', 'अगर', 'भी', 'अभी', 'सिर्फ', 'का', 'की', 'के', 'को', 'में', 'से', 'हो', 'था', 'थी', 'थे', 'हूँ', 'कि', 'एक', 'लिए', 'रहा', 'रही', 'रहे'],
  mr: ['आहे', 'नाही', 'काय', 'कसे', 'आणि', 'पण', 'खूप', 'नमस्कार', 'धन्यवाद', 'मी', 'तुम्ही', 'आम्ही', 'तो', 'ती', 'हे', 'किंवा', 'जर', 'सुद्धा', 'आता', 'फक्त', 'एक', 'मध्ये', 'साठी'],
  ne: ['छ', 'छन्', 'होइन', 'के', 'कसरी', 'किन', 'कहाँ', 'धेरै', 'नमस्ते', 'धन्यवाद', 'कृपया', 'म', 'तपाईं', 'हामी', 'उनी', 'यो', 'र', 'तर', 'वा', 'यदि', 'पनि', 'अहिले', 'मात्र'],
  ar: ['مرحبا', 'كيف', 'حالك', 'أنا', 'أنت', 'أن', 'نحن', 'هذا', 'هذه', 'هو', 'هي', 'لا', 'نعم', 'شكرا', 'أهلا', 'وسهلا', 'السلام', 'عليكم', 'إلى', 'عن', 'على', 'في', 'اليوم', 'جدا', 'خير', 'بخير', 'كان', 'يكون', 'ماذا', 'لماذا', 'أين', 'متى', 'لكن', 'أو', 'إذا', 'أيضا', 'الآن', 'يمكن', 'يجب', 'أحبك', 'جميل', 'صباح', 'مساء'],
  fa: ['است', 'نیست', 'چه', 'چرا', 'کجا', 'چگونه', 'بسیار', 'سلام', 'ممنون', 'مرسی', 'خواهش', 'میخواهم', 'دوست', 'دارم', 'خوب', 'الان', 'اما', 'یا', 'اگر', 'هم', 'هنوز', 'فقط', 'شما', 'آنها', 'این', 'آن', 'من', 'تو', 'ما', 'برای', 'با', 'که', 'یک', 'در', 'به', 'از', 'روز', 'حال', 'چطور', 'امیدوارم', 'باشید', 'خوبی', 'داشته'],
  ur: ['ہے', 'ہیں', 'نہیں', 'کیا', 'کیسے', 'کیوں', 'کہاں', 'بہت', 'سلام', 'شکریہ', 'مہربانی', 'میں', 'آپ', 'ہم', 'وہ', 'یہ', 'اور', 'لیکن', 'یا', 'اگر', 'بھی', 'ابھی', 'صرف', 'کی', 'کا', 'کہ', 'ٹھیک', 'دن', 'اچھا', 'مجھے', 'امید'],
};

const STOP_WORD_SETS = new Map<string, Set<string>>(
  Object.entries(STOP_WORDS).map(([language, words]) => [language, new Set(words)]),
);

/** Характерные буквы: почти однозначный маркер языка внутри письменности. */
const LETTER_HINTS: Partial<Record<LanguageScript, Record<string, string>>> = {
  cyrillic: {
    'і': 'uk', 'ї': 'uk', 'є': 'uk', 'ґ': 'uk',
    'ў': 'be',
    'ђ': 'sr', 'ћ': 'sr', 'џ': 'sr', 'љ': 'sr', 'њ': 'sr',
    'ќ': 'mk', 'ѓ': 'mk', 'ѕ': 'mk',
    'ы': 'ru', 'э': 'ru', 'ё': 'ru',
    'ъ': 'bg', 'ѝ': 'bg',
  },
  latin: {
    'ß': 'de', 'ñ': 'es', 'ã': 'pt', 'õ': 'pt', 'œ': 'fr',
    'ą': 'pl', 'ć': 'pl', 'ę': 'pl', 'ł': 'pl', 'ń': 'pl', 'ś': 'pl', 'ź': 'pl', 'ż': 'pl',
    'ğ': 'tr', 'ş': 'tr', 'ı': 'tr',
  },
  arabic: {
    'پ': 'fa', 'چ': 'fa', 'ژ': 'fa', 'گ': 'fa',
    'ٹ': 'ur', 'ڈ': 'ur', 'ڑ': 'ur', 'ں': 'ur', 'ے': 'ur', 'ھ': 'ur',
  },
};

/* --------------------------------------------------------------- franc */

/**
 * Порог «достаточно сигнала» для триграмм. 40 букв - уверенный текст.
 * Три слова сами по себе не гарантируют точность («i love you so much»
 * franc-min принимает за другой язык), поэтому для коротких фраз нужен
 * ещё и минимум букв; иначе решают служебные слова.
 */
const FRANC_LONG_LETTERS = 40;
const FRANC_MIN_LETTERS = 24;
const FRANC_MIN_WORDS = 3;
/** Минимум букв вообще: «ok», «да» и эмодзи язык не доказывают. */
const MIN_LETTERS = 3;
/** Чистый franc без поддержки словами уверен только при таком отрыве от второго места. */
const FRANC_CONFIDENT_MARGIN = 0.15;

interface FrancGuess {
  language: string | null;
  /** Отрыв лучшего языка от второго (0..1). */
  margin: number;
}

/** Триграммы franc-min по очищенному тексту доминирующей письменности. */
function francGuess(text: string): FrancGuess | null {
  if (!text) return null;
  const result = francAll(text);
  const best = result[0];
  if (!best || best[0] === 'und') return null;
  const second = result[1];
  return {
    language: FRANC_TO_APP[best[0]] ?? null,
    margin: second ? Math.max(0, best[1] - second[1]) : 1,
  };
}

/* --------------------------------------------------------- сборка */

interface Candidate {
  score: number;
  franc: boolean;
  stop: number;
  hint: number;
}

function candidate(scores: Map<string, Candidate>, language: string): Candidate {
  let entry = scores.get(language);
  if (!entry) {
    entry = { score: 0, franc: false, stop: 0, hint: 0 };
    scores.set(language, entry);
  }
  return entry;
}

/**
 * Язык внутри многозначной письменности: franc-min + служебные слова +
 * характерные буквы. Каждый источник добавляет очки, при равенстве лидеров
 * или слишком слабом сигнале возвращаем null.
 */
function languageWithinScript(
  text: string,
  script: LanguageScript,
  words: string[],
  letters: number,
): { language: string | null; source: DetectionSource; confidence: 'high' | 'low' } {
  const scores = new Map<string, Candidate>();
  const enoughForFranc =
    letters >= FRANC_LONG_LETTERS || (words.length >= FRANC_MIN_WORDS && letters >= FRANC_MIN_LETTERS);
  const guess = enoughForFranc ? francGuess(text) : null;
  let francMargin = 0;

  if (guess?.language) {
    francMargin = guess.margin;
    const entry = candidate(scores, guess.language);
    entry.franc = true;
    entry.score += guess.margin >= FRANC_CONFIDENT_MARGIN ? 2 : 1;
  }

  const lower = words.map((word) => word.toLowerCase());
  for (const [language, dictionary] of STOP_WORD_SETS) {
    let hits = 0;
    for (const word of lower) if (dictionary.has(word)) hits += 1;
    if (hits === 0) continue;
    const entry = candidate(scores, language);
    entry.stop = Math.min(4, hits);
    entry.score += entry.stop;
  }

  const hints = LETTER_HINTS[script];
  if (hints) {
    const seen = new Map<string, number>();
    for (const ch of text.toLowerCase()) {
      const language = hints[ch];
      if (!language) continue;
      const count = (seen.get(language) ?? 0) + 1;
      if (count > 3) continue;
      seen.set(language, count);
      const entry = candidate(scores, language);
      entry.hint = count;
      entry.score += 1;
    }
  }

  let best: string | null = null;
  let bestEntry: Candidate | null = null;
  let tie = false;
  for (const [language, entry] of scores) {
    if (!bestEntry || entry.score > bestEntry.score) {
      best = language;
      bestEntry = entry;
      tie = false;
    } else if (entry.score === bestEntry.score) {
      tie = true;
    }
  }
  if (!best || !bestEntry || tie || bestEntry.score < 2) {
    return { language: null, source: 'none', confidence: 'low' };
  }
  const source: DetectionSource = bestEntry.franc ? 'franc' : 'stopwords';
  const confident =
    bestEntry.score >= 3 ||
    (bestEntry.franc && francMargin >= FRANC_CONFIDENT_MARGIN) ||
    bestEntry.stop >= 2 ||
    bestEntry.hint >= 2;
  return { language: best, source, confidence: confident ? 'high' : 'low' };
}

/** Язык для однозначных письменностей. */
const SCRIPT_LANGUAGE: Partial<Record<LanguageScript, string>> = {
  greek: 'el',
  hebrew: 'he',
  thai: 'th',
  lao: 'lo',
  myanmar: 'my',
  sinhala: 'si',
  ethiopic: 'am',
  georgian: 'ka',
  armenian: 'hy',
  khmer: 'km',
  bengali: 'bn',
  tamil: 'ta',
  telugu: 'te',
  kannada: 'kn',
  malayalam: 'ml',
  gujarati: 'gu',
  gurmukhi: 'pa',
};

/**
 * Определить язык текста сообщения.
 *
 * Возвращает LanguageDetection; `language === null` означает «не определить»
 * (цифры, эмодзи, ссылки, слишком короткий или смешанный текст). Вызывающий
 * код трактует null как «может быть другой язык» и не прячет перевод.
 */
export function detectLanguage(text: string): LanguageDetection {
  const clean = cleanForLanguage(text);
  if (!clean) return emptyDetection();

  const counts = new Map<LanguageScript, number>();
  let total = 0;
  for (const ch of clean) {
    const script = scriptOf(ch.codePointAt(0) ?? 0);
    if (!script) continue;
    counts.set(script, (counts.get(script) ?? 0) + 1);
    total += 1;
  }
  if (total < MIN_LETTERS) return emptyDetection();

  let top: LanguageScript | null = null;
  let topCount = 0;
  for (const [script, count] of counts) {
    if (count > topCount) {
      top = script;
      topCount = count;
    }
  }
  if (!top) return emptyDetection();

  const isCjk = CJK.includes(top);
  const groupCount = isCjk
    ? CJK.reduce((sum, script) => sum + (counts.get(script) ?? 0), 0)
    : topCount;
  const scriptShare = groupCount / total;
  const words = clean.split(' ').filter(Boolean);
  const base = { script: top, letters: total, words: words.length, scriptShare };

  // CJK: кана -> японский, хангыль -> корейский, чистые иероглифы -> китайский.
  if (isCjk) {
    const kana = counts.get('kana') ?? 0;
    const hangul = counts.get('hangul') ?? 0;
    const language = hangul > 0 && hangul >= kana ? 'ko' : kana > 0 ? 'ja' : 'zh';
    return { ...base, language, source: 'script', confidence: 'high' };
  }

  const direct = SCRIPT_LANGUAGE[top];
  if (direct) return { ...base, language: direct, source: 'script', confidence: 'high' };

  // Дальше только письменности с несколькими языками: берём буквы
  // доминирующей письменности, чтобы смешанный текст не путал триграммы.
  let dominant = '';
  for (const ch of clean) {
    const script = scriptOf(ch.codePointAt(0) ?? 0);
    if (script === top) dominant += ch;
    else if (/\s/.test(ch)) dominant += ' ';
  }
  dominant = dominant.replace(/\s+/g, ' ').trim();
  const dominantWords = dominant.split(' ').filter(Boolean);

  const within = languageWithinScript(dominant, top, dominantWords, dominant.length);
  return {
    ...base,
    language: within.language,
    source: within.source,
    confidence: within.confidence,
  };
}

/** Короткая форма: только код языка или null. */
export function detectLanguageCode(text: string): string | null {
  return detectLanguage(text).language;
}
