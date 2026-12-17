/**
 * Мелкие форматтеры ленты: числа, даты, размеры файлов.
 * Держим их локально, чтобы экран не тянул чужие feature-модули ради строки.
 */

/** Русское склонение: plural(3, 'пост', 'поста', 'постов') → 'поста'. */
export function plural(n: number, one: string, few: string, many: string): string {
  const abs = Math.abs(n) % 100;
  const last = abs % 10;
  if (abs > 10 && abs < 20) return many;
  if (last > 1 && last < 5) return few;
  if (last === 1) return one;
  return many;
}

function shortNumber(n: number): string {
  return n.toLocaleString('ru-RU', { maximumFractionDigits: n >= 100 ? 0 : 1 });
}

/** Компактное число: 999, 12,4 тыс., 1,2 млн. */
export function formatCount(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n)) return '';
  const v = Math.max(0, Math.round(n));
  if (v >= 1_000_000) return `${shortNumber(v / 1_000_000)} млн`;
  if (v >= 1_000) return `${shortNumber(v / 1_000)} тыс.`;
  return String(v);
}

/** Русские подписи тем классификатора ленты (id приходит с Hub). */
const TOPIC_LABEL: Record<string, string> = {
  tech: 'Технологии',
  crypto: 'Крипто',
  news: 'Новости',
  humor: 'Юмор',
  games: 'Игры',
  music: 'Музыка',
  art: 'Искусство',
  education: 'Образование',
  sport: 'Спорт',
  health: 'Здоровье',
  travel: 'Путешествия',
  food: 'Еда',
  business: 'Бизнес',
  politics: 'Политика',
  anime: 'Аниме',
  movies: 'Кино',
  science: 'Наука',
};

/** Тема канала для UI; 'other'/неизвестная пустая тема не показывается. */
export function feedTopicLabel(topic?: string): string | undefined {
  if (!topic || topic === 'other') return undefined;
  return TOPIC_LABEL[topic] ?? topic;
}

/** Подпись второй строки канала: @username · подписчики · тема. */
export function channelMetaLine(channel: { username?: string; subscribers?: number; topic?: string }): string {
  const parts: string[] = [];
  if (channel.username) parts.push(`@${channel.username}`);
  if (channel.subscribers !== undefined && Number.isFinite(channel.subscribers)) {
    parts.push(`${formatCount(channel.subscribers)} ${plural(channel.subscribers, 'подписчик', 'подписчика', 'подписчиков')}`);
  }
  const topic = feedTopicLabel(channel.topic);
  if (topic) parts.push(topic);
  return parts.join(' · ');
}

/** Дата поста: свежее — «5 мин», старше недели — дата. */
export function formatPostDate(iso?: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const diff = Date.now() - date.getTime();
  if (diff >= 0 && diff < 60_000) return 'только что';
  if (diff >= 0 && diff < 3_600_000) return `${Math.floor(diff / 60_000)} мин`;
  if (diff >= 0 && diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} ч`;
  if (diff >= 0 && diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} дн`;
  return date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
}

/** Размер вложения: «1,4 МБ». */
export function formatBytes(n?: number): string {
  if (n === undefined || !Number.isFinite(n) || n <= 0) return '';
  const units = ['Б', 'КБ', 'МБ', 'ГБ'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toLocaleString('ru-RU', { maximumFractionDigits: 1 })} ${units[i]}`;
}

/** Длительность медиа: 1:05, 12:40. */
export function formatDuration(sec?: number): string {
  if (sec === undefined || !Number.isFinite(sec) || sec <= 0) return '';
  const total = Math.round(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}
