/**
 * Черновик пересылки: сообщение, выбранное для пересылки, и получатель.
 * Живёт в памяти: после выбора получателя открывается его диалог, где над полем ввода
 * показывается превью, а отправка идёт вместе с обычной отправкой.
 */
import { create } from 'zustand';
import type { MessagePayload } from '../data/chatkit';

export interface ForwardDraft {
  /** Чат-получатель; превью показывается только в нём. */
  targetChatId: string;
  kind: 'text' | 'media';
  /** Содержимое оригинала (те же ссылки/ключи файлов — повторной загрузки нет). */
  payload: Pick<MessagePayload, 'text' | 'file' | 'files'>;
  /** Имя исходного отправителя (для канала — название канала). */
  fromName: string;
  fromId?: string;
  /** Скрыть отправителя: шапка «Переслано от…» не показывается. */
  hidden: boolean;
  /** Короткая подпись превью. */
  preview: string;
}

interface ForwardState {
  draft: ForwardDraft | null;
  setDraft: (d: ForwardDraft | null) => void;
  setHidden: (hidden: boolean) => void;
}

export const useForwardDraft = create<ForwardState>((set) => ({
  draft: null,
  setDraft: (draft) => set({ draft }),
  setHidden: (hidden) => set((s) => (s.draft ? { draft: { ...s.draft, hidden } } : s)),
}));
