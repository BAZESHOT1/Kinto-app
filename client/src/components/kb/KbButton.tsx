/**
 * Кнопка «Документация» → единая База знаний (/kb).
 * Используется в кабинетах Mini Apps и Bots: источник документации один.
 */
import React from 'react';
import { useRouter } from 'expo-router';
import { Btn } from '../Btn';

export function KbButton({
  title,
  section,
  variant = 'ghost',
}: {
  title: string;
  /** id раздела базы знаний для диплинка (/kb?s=...). */
  section?: string;
  variant?: 'ghost' | 'primary';
}) {
  const router = useRouter();
  return (
    <Btn
      title={title}
      variant={variant as never}
      onPress={() => router.push((section ? `/kb?s=${section}` : '/kb') as never)}
    />
  );
}
