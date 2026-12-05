/** Голосовое сообщение и его подпись в превью чата и уведомлениях. */
export const VOICE_LABEL = 'Голосовое сообщение';

type FileLike = { name?: string; mime?: string } | null | undefined;
type MessageLike = { kind?: string; text?: string | null; file?: FileLike };

export function isVoiceMessage(m: MessageLike): boolean {
  return (
    String(m.file?.mime ?? '')
      .toLowerCase()
      .startsWith('audio/') &&
    String(m.file?.name ?? '')
      .toLowerCase()
      .startsWith('voice-')
  );
}

/** Текст сообщения для превью; у голосового без подписи — «Голосовое сообщение». */
export function previewTextOf(m: MessageLike): string {
  const text = String(m.text ?? '').trim();
  return text || (isVoiceMessage(m) ? VOICE_LABEL : '');
}
