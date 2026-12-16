/**
 * Единая база знаний Kinto: пользовательская и админская.
 *
 * Контент - обычные Markdown-строки в TS-модулях (Metro не умеет импортировать
 * .md напрямую). Один источник для экрана /kb, поиска и «сырого» режима
 * (?raw=1), который удобно забирать агентам.
 */
export interface KbSection {
  /** Стабильный id: якорь диплинка /kb?s=<id> и заголовок в raw-режиме. */
  id: string;
  title: string;
  body: string;
  /** Ключевые слова для поиска (синонимы, английские имена методов). */
  tags?: string[];
}

export interface KbGroup {
  id: string;
  title: string;
  /** Имя иконки Ionicons. */
  icon: string;
  sections: KbSection[];
}

export type KbSpace = 'user' | 'admin';

/** Плоская запись для поиска/навигации. */
export interface KbEntry {
  group: KbGroup;
  section: KbSection;
}
