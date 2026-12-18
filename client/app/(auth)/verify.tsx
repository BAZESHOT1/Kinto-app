import React, { useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { verifyEmail, logout } from '../../src/data/auth';
import * as apiMod from '../../src/data/api';
import { getSession, type User } from '../../src/data/api';
import { humanError } from '../../src/data/queries';
import { useTheme } from '../../src/theme/useTheme';
import { useStore } from '../../src/state/useStore';
import { useHaptics } from '../../src/components/useHaptics';
import {
  AuthButton,
  AuthCodeField,
  AuthLink,
  AuthNote,
  AuthReveal,
  AuthScreen,
} from '../../src/components/auth';

export default function VerifyScreen() {
  const theme = useTheme();
  const haptics = useHaptics();
  const router = useRouter();
  const qc = useQueryClient();
  const params = useLocalSearchParams<{ email?: string }>();
  const meEmail = useStore((s) => s.me?.email);
  const pendingEmail = useStore((s) => s.pendingVerifyEmail);
  // Email нужен и при переходе из письма/регистрации (?email=), и после
  // обычного входа: гард корневого layout ведёт сюда без параметра.
  const email = params.email ?? meEmail ?? pendingEmail ?? '';
  // Hub шлёт 4-значный код подтверждения (randomDigits(4) в routes/auth.ts:
  // и регистрация, и resend-verify). Длина входа следует за сервером.
  const CODE_LENGTH = 4;
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [timesSent, setTimesSent] = useState(0);
  // После регистрации код уже отправлен (pendingVerifyEmail выставлен AuthCard) —
  // держим паузу. После обычного входа кода ещё не было: разрешаем отправить сразу.
  const [resendLeft, setResendLeft] = useState(() => (useStore.getState().pendingVerifyEmail ? 60 : 0));

  const canResend = useMemo(() => resendLeft === 0 && Boolean(email), [resendLeft, email]);

  React.useEffect(() => {
    if (resendLeft <= 0) return;
    const t = setInterval(() => setResendLeft((s) => s - 1), 1000);
    return () => clearInterval(t);
  }, [resendLeft]);

  async function submit() {
    if (!email) {
      setError('Не удалось определить почту. Войдите заново.');
      haptics.error();
      return;
    }
    setBusy(true);
    setError('');
    try {
      await verifyEmail(email, code);
      haptics.success();
      // После регистрации сессия уже есть в api, но не в store — иначе
      // (app)-layout сразу уводит обратно на логин.
      const session = getSession();
      const store = useStore.getState();
      store.setPendingVerifyEmail(null);
      if (session) store.setSession(session);
      // Оптимистично снимаем флаг сразу в трёх местах: store, кэш react-query
      // и постоянный кэш /me. (app)-группа стартует с дисковым кэшем, который
      // мог помнить emailVerified:false, и гард разворачивал обратно на /verify.
      const current = store.me;
      const optimistic: User | null = current ? { ...current, emailVerified: true } : null;
      if (optimistic) store.setMe(optimistic);
      store.markEmailVerified();
      // Без await: не уступаем цикл гарду RootLayout между обновлением и переходом
      // (иначе оба сделали бы replace на /chats). Ответ отменённого запроса не
      // применится: fetchQuery в RootLayout ловит отмену, а свежий /me ниже
      // не откатывает только что подтверждённый флаг.
      void qc.cancelQueries({ queryKey: ['me'] });
      qc.setQueryData<User | undefined>(['me'], (prev) =>
        prev ? { ...prev, emailVerified: true } : optimistic ?? undefined,
      );
      store.pushToast({ kind: 'success', message: 'Email подтверждён' });
      // Явный переход, не полагаемся на гард RootLayout: тот мог не сработать,
      // если me в сторе был null, а сессия ещё не восстановлена.
      router.replace('/chats' as never);
      // Фоновое уточнение: свежий true заменяет профиль полностью, а false не
      // откатывает только что принятый сервером код (реплика могла отстать).
      void apiMod.api
        .me()
        .then((fresh) => {
          const merged: User = fresh.emailVerified ? fresh : { ...fresh, emailVerified: true };
          useStore.getState().setMe(merged);
          qc.setQueryData<User>(['me'], merged);
        })
        .catch(() => undefined);
    } catch (e) {
      setError(humanError(e));
      haptics.error();
    } finally {
      setBusy(false);
    }
  }

  const resend = () => {
    if (!canResend) return;
    haptics.tap();
    setResendLeft(60);
    setTimesSent((c) => c + 1);
    setError('');
    void apiMod.api
      .resendVerify(email)
      .catch((e: unknown) => {
        setError(humanError(e));
        haptics.error();
      });
  };

  const signOut = () => {
    haptics.tap();
    useStore.getState().setPendingVerifyEmail(null);
    void logout();
  };

  return (
    <AuthScreen maxWidth={430}>
      <View style={{ alignItems: 'center' }}>
        <View
          accessible={false}
          importantForAccessibility="no"
          style={{
            width: 56,
            height: 56,
            borderRadius: 18,
            backgroundColor: theme.accentSoft,
            alignItems: 'center',
            justifyContent: 'center',
            marginBottom: 12,
          }}
        >
          <Ionicons name="mail-unread-outline" size={26} color={theme.accent} />
        </View>
        <Text
          accessibilityRole="header"
          style={{ color: theme.textPrimary, fontWeight: '800', fontSize: 21, textAlign: 'center' }}
        >
          Подтверждение почты
        </Text>
        <Text
          style={{
            color: theme.textSecondary,
            fontSize: 13,
            marginTop: 6,
            marginBottom: 18,
            textAlign: 'center',
            lineHeight: 19,
          }}
        >
          {email ? (
            <>
              Код отправлен на{' '}
              <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>{email}</Text>
            </>
          ) : (
            'Введите код из письма.'
          )}
        </Text>
      </View>

      <AuthReveal index={0}>
        <AuthCodeField
          label="Код из письма"
          value={code}
          onChangeText={setCode}
          length={CODE_LENGTH}
          accessibilityLabel="Код подтверждения"
          onSubmitEditing={() => {
            if (code.length === CODE_LENGTH) void submit();
          }}
        />
      </AuthReveal>

      {error ? <AuthNote tone="error" message={error} /> : null}

      <AuthReveal index={1}>
        <AuthButton
          title="Подтвердить"
          loading={busy}
          disabled={code.length !== CODE_LENGTH || !email}
          accessibilityLabel="Подтвердить"
          onPress={() => void submit()}
          style={{ marginTop: 16 }}
        />
      </AuthReveal>

      <View style={{ alignItems: 'center', gap: 12, marginTop: 18 }}>
        <AuthLink
          text={canResend ? 'Отправить код заново' : `Повторная отправка через ${resendLeft}\u00A0с`}
          onPress={resend}
          disabled={!canResend}
          muted={!canResend}
          accessibilityLabel={
            canResend ? 'Отправить код заново' : `Повторная отправка доступна через ${resendLeft} секунд`
          }
        />
        <AuthLink text="Выйти из аккаунта" onPress={signOut} muted />
      </View>
    </AuthScreen>
  );
}
