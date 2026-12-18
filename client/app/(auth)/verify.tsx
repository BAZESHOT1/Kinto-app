import React, { useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams } from 'expo-router';
import { verifyEmail, logout } from '../../src/data/auth';
import * as apiMod from '../../src/data/api';
import { getSession } from '../../src/data/api';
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
      useStore.getState().setPendingVerifyEmail(null);
      if (session) useStore.getState().setSession(session);
      // Оптимистично снимаем флаг: гард не должен держать на этом экране,
      // даже если /me не ответит сразу.
      const current = useStore.getState().me;
      if (current) useStore.getState().setMe({ ...current, emailVerified: true });
      const fresh = await apiMod.api.me().catch(() => null);
      if (fresh) useStore.getState().setMe(fresh);
      useStore.getState().pushToast({ kind: 'success', message: 'Email подтверждён' });
      // Навигацию на /chats выполнит RootLayout после обновления me/сессии.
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
          text={canResend ? 'Отправить код заново' : `Повторная отправка через ${resendLeft} с`}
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
