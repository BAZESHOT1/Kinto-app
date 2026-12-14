/**
 * Шаги первого запуска (coach marks).
 *
 * Якоря существуют только на экране списка чатов; шаги без `anchorKey` —
 * центрированные карточки. Модули/mesh намеренно без якоря: надёжной кнопки
 * «Модули» в навбаре нет (на ПК сайдбар ведёт только в Чаты/Mini/Настройки,
 * на телефоне дока — те же три раздела; капсула модуля появляется лишь при
 * подключённом транспорте). Жесты в чате — тоже центрированный шаг, чтобы
 * не трогать экран диалога ради экскурсии.
 */
import type { Ionicons } from '@expo/vector-icons';

export type TourAnchorKey = 'search' | 'chips' | 'saved';

export interface TourRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TourStep {
  id: string;
  title: string;
  body: string;
  icon: keyof typeof Ionicons.glyphMap;
  /** Ключ якоря в registry; нет ключа — шаг показывается центрированной карточкой. */
  anchorKey?: TourAnchorKey;
}

/** Флаг «обучение уже показывалось» в syncKv (sg:tour-seen-v1). */
export const TOUR_SEEN_KEY = 'sg:tour-seen-v1';

export const TOUR_STEPS: TourStep[] = [
  {
    id: 'search',
    title: 'Поиск чатов и сообщений',
    body: 'Находите людей, группы, каналы и нужные сообщения по ключевым словам — всё в одном поле сверху.',
    icon: 'search',
    anchorKey: 'search',
  },
  {
    id: 'chips',
    title: 'Фильтры списка',
    body: 'Вкладки «Все», «Непрочитанные», «Группы» и «Каналы» быстро отделяют важное от остального.',
    icon: 'chatbubbles-outline',
    anchorKey: 'chips',
  },
  {
    id: 'saved',
    title: 'Избранное',
    body: '«Избранное» — ваш личный чат с собой: сохраняйте заметки, файлы и ссылки, чтобы ничего не потерялось.',
    icon: 'bookmark',
    anchorKey: 'saved',
  },
  {
    id: 'modules',
    title: 'Связь без интернета',
    body: 'Через свои модули и mesh-устройства сообщения доходят даже без интернета. Раздел «Модули» находится в настройках — там подключают устройство.',
    icon: 'hardware-chip-outline',
  },
  {
    id: 'gestures',
    title: 'Жесты в чате',
    body: 'Двойной тап по сообщению ставит ❤️, свайп отвечает на него, а кнопка на голосовом сообщении меняет скорость воспроизведения.',
    icon: 'heart',
  },
];
