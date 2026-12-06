/** Набор эмодзи для панели ввода и простой поиск по ключевым словам (рус./англ.). */

const range = (from: number, to: number): string[] => {
  const out: string[] = [];
  for (let c = from; c <= to; c += 1) out.push(String.fromCodePoint(c));
  return out;
};

export const EMOJI_CATEGORIES: { id: string; label: string; icon: string; items: string[] }[] = [
  { id: 'smileys', label: 'Смайлы', icon: '😀', items: [...range(0x1f600, 0x1f64f), ...range(0x1f910, 0x1f92f), ...range(0x1f970, 0x1f97a), '🥱', '🥲', '🥸', '🫠', '🫡', '🫢', '🫣', '🫤', '🫥'] },
  { id: 'gestures', label: 'Жесты', icon: '👍', items: [...range(0x1f446, 0x1f450), '👍', '👎', '✊', '✌️', '🤞', '🤟', '🤘', '🤙', '🙏', '💪', '🤝', '👋', '🤚', '🖐️', '✋', '🖖', '👌', '🤌', '🤏', '☝️', '✍️', '🤳'] },
  { id: 'hearts', label: 'Сердца', icon: '❤️', items: ['❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '🤎', '💔', '❣️', '💕', '💞', '💓', '💗', '💖', '💘', '💝', '💟', '❤️‍🔥', '💋', '💯', '💢', '💥', '💫', '💦', '💨', '🔥', '⭐', '🌟', '✨', '⚡'] },
  { id: 'animals', label: 'Животные', icon: '🐶', items: [...range(0x1f400, 0x1f43e), ...range(0x1f980, 0x1f9ae)] },
  { id: 'food', label: 'Еда', icon: '🍔', items: [...range(0x1f345, 0x1f37f), ...range(0x1f950, 0x1f96b)] },
  { id: 'travel', label: 'Путешествия', icon: '🚗', items: [...range(0x1f680, 0x1f6a4), ...range(0x1f3e0, 0x1f3f0), '🌍', '🌎', '🌏', '🌋', '🏔️', '🏝️'] },
  { id: 'activity', label: 'Активности', icon: '⚽', items: [...range(0x1f3a0, 0x1f3c4), '🎮', '🎲', '🎯', '🎸', '🎹', '🥁', '🏆', '🥇', '🥈', '🥉'] },
  { id: 'objects', label: 'Предметы', icon: '💡', items: [...range(0x1f4a0, 0x1f4ff).filter((e) => !'💢💥💦💨💫💯'.includes(e)), '⌚', '📱', '💻', '⌨️', '🖥️', '🔋', '🔌', '🔑', '🔒', '🔓'] },
  { id: 'symbols', label: 'Символы', icon: '✅', items: ['✅', '❌', '❓', '❗', '‼️', '⚠️', '🚫', '⭕', '➕', '➖', '➗', '✖️', '♻️', '💲', '©️', '®️', '™️', '🔴', '🟠', '🟡', '🟢', '🔵', '🟣', '⚫', '⚪', '🔺', '🔻', '▶️', '⏸️', '⏹️', '🔔', '🔕'] },
];

/** Ключевые слова: эмодзи находятся по слову из названия на русском или английском. */
const KEYWORDS: Record<string, string> = {
  '😀': 'улыбка smile радость happy', '😂': 'смех ржу lol laugh слёзы', '🤣': 'ржач смех rofl', '😊': 'улыбка smile милый',
  '😍': 'любовь влюблён love глаза сердечки', '😘': 'поцелуй kiss', '😎': 'круто cool очки', '😢': 'грусть плач sad cry',
  '😭': 'плач слёзы sob', '😡': 'злой angry гнев', '😱': 'шок страх scream', '🤔': 'думаю hmm think', '😴': 'сон sleep спать',
  '🥳': 'праздник party', '🤯': 'взрыв мозга mind blown', '🙄': 'глаза eyes roll', '😅': 'неловко пот', '😉': 'подмигнуть wink',
  '👍': 'класс лайк ok like отлично', '👎': 'дизлайк плохо dislike', '👋': 'привет пока hi hello wave', '🙏': 'спасибо пожалуйста please thanks',
  '👏': 'аплодисменты clap браво', '💪': 'сила muscle', '🤝': 'сделка рукопожатие', '✌️': 'мир победа peace',
  '❤️': 'сердце любовь heart love красное', '💔': 'разбитое сердце broken', '🔥': 'огонь fire жара круто', '✨': 'блеск sparkles магия',
  '⭐': 'звезда star', '💯': 'сто 100 отлично', '🎉': 'праздник ура party tada', '🎂': 'торт день рождения birthday cake',
  '🐶': 'собака dog пёс', '🐱': 'кот cat кошка', '🦊': 'лиса fox', '🐼': 'панда panda', '🍕': 'пицца pizza', '🍔': 'бургер burger еда',
  '☕': 'кофе coffee', '🍺': 'пиво beer', '⚽': 'футбол football soccer мяч', '🚗': 'машина car авто', '✈️': 'самолёт plane',
  '🏠': 'дом home', '📱': 'телефон phone', '💻': 'ноутбук laptop компьютер', '💡': 'идея lamp bulb', '✅': 'готово галочка done check',
  '❌': 'нет крест no cross', '⚠️': 'внимание warning', '💩': 'какашка poop', '🤡': 'клоун clown', '💀': 'череп skull смерть', '👀': 'глаза eyes смотрю',
};

export function searchEmoji(query: string): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const out = new Set<string>();
  for (const [e, words] of Object.entries(KEYWORDS)) if (words.includes(q) || e === q) out.add(e);
  // Частичное совпадение по началу слова.
  if (!out.size) for (const [e, words] of Object.entries(KEYWORDS)) if (words.split(' ').some((w) => w.startsWith(q))) out.add(e);
  return [...out];
}

/** Автоассоциация: подбирает эмодзи по имени файла (слова на рус./англ.), иначе — нейтральный по порядку. */
export function guessEmoji(fileName: string, index = 0): string {
  const base = fileName.replace(/\.[^.]+$/, '').toLowerCase();
  for (const tok of base.split(/[^a-zа-яё0-9]+/i).filter((t) => t.length > 1)) {
    const hit = searchEmoji(tok)[0];
    if (hit) return hit;
  }
  const fallback = ['😀', '😍', '😂', '😎', '🥳', '😢', '😡', '🤔', '👍', '❤️', '🔥', '🎉'];
  return fallback[index % fallback.length];
}
