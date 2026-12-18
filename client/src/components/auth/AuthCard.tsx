/**
 * Единый auth-экран Kinto: вход, регистрация и восстановление пароля в одном
 * визуальном языке (AuthScreen + AuthField + AuthButton).
 *
 * Логика не менялась: те же вызовы data/auth и data/api, те же переходы по
 * сессии/verify-email. Переработана только презентация:
 *  - иммерсивная оболочка со спокойным градиентом темы и стеклянной карточкой;
 *  - вход/регистрация переключаются пружинным сегментом, контент перетекает;
 *  - восстановление пароля стало трёхшаговым (email → код → новый пароль)
 *    с точками прогресса; API-вызовы прежние (resetRequest/resetConfirm);
 *  - «Запомнить меня» хранит только идентификатор входа локально (сама сессия
 *    персистится в data/api и этой настройкой не управляется);
 *  - haptic-отклики: фокус полей, смена шага/вкладки, успех, ошибка, нажатие.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useTheme } from '../../theme/useTheme';
import { useStore } from '../../state/useStore';
import { login as doLogin, register as doRegister } from '../../data/auth';
import * as api from '../../data/api';
import { humanError } from '../../data/queries';
import { kv } from '../../crypto/storage';
import { useHaptics } from '../useHaptics';
import { AuthScreen } from './AuthScreen';
import { AuthField } from './AuthField';
import { AuthCodeField } from './AuthCodeField';
import { AuthButton } from './AuthButton';
import {
  AuthCheckbox,
  AuthLink,
  AuthNote,
  AuthReveal,
  AuthSegmented,
  AuthStepDots,
  authText,
} from './AuthControls';
import { AuthStepContainer } from './AuthStepContainer';
import { AuthStrengthMeter } from './AuthStrengthMeter';

type Mode = 'login' | 'register';
type Lang = 'ru' | 'en';
type ResetStep = 1 | 2 | 3;
type NoteTone = 'info' | 'error' | 'success';

/** Идентификатор входа для «Запомнить меня» (не пароль и не сессия). */
const REMEMBER_KEY = 'sg:auth-remember';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const USERNAME_RE = /^[a-z0-9_]{3,32}$/;

const T = {
  ru: {
    login: 'Вход',
    register: 'Регистрация',
    welcomeBack: 'С возвращением',
    createAccount: 'Создайте аккаунт',
    loginSubtitle: 'Войдите, чтобы продолжить в Kinto',
    registerSubtitle: 'Пара минут — и вы в сети',
    identifier: 'Email или username',
    password: 'Пароль',
    newPassword: 'Пароль (минимум 8 символов)',
    confirm: 'Повторите пароль',
    email: 'Email',
    username: 'Username (a-z, 0-9, _)',
    displayName: 'Отображаемое имя',
    forgot: 'Забыли пароль?',
    remember: 'Запомнить меня',
    submitLogin: 'Войти',
    submitRegister: 'Создать аккаунт',
    toRegister: 'Нет аккаунта? Регистрация',
    toLogin: 'Уже есть аккаунт? Войти',
    terms: 'Я принимаю условия использования и политику конфиденциальности',
    freeName: 'Имя свободно',
    busyName: 'Имя уже занято',
    nameHint: 'Можно менять раз в 90 дней',
    resetTitle: 'Восстановление доступа',
    resetEmail: 'Введите email — пришлём код сброса.',
    resetCode: 'Код из письма',
    resetNew: 'Новый пароль',
    sendCode: 'Отправить код',
    savePassword: 'Сохранить пароль',
    cancel: 'Отмена',
    resetSent: 'Код отправлен на email',
    resetDone: 'Пароль обновлён. Войдите с новым паролем.',
    needTerms: 'Примите условия, чтобы продолжить.',
    mismatch: 'Пароли не совпадают.',
    weak: 'Слишком простой пароль.',
    rememberHint: 'Логин сохранится на этом устройстве',
    back: 'Назад',
    stepEmail: 'Шаг 1 · Email',
    stepCode: 'Шаг 2 · Код',
    stepPassword: 'Шаг 3 · Новый пароль',
    codeSentTo: 'Код отправлен на',
    codeSent: 'Код отправлен на email',
    continue: 'Продолжить',
    resendCode: 'Отправить код заново',
    changeEmail: 'Изменить email',
    backToLogin: 'Вернуться ко входу',
    capsLock: 'Caps Lock включён',
    showPassword: 'Показать пароль',
    hidePassword: 'Скрыть пароль',
    paste: 'Вставить из буфера',
    codeTooShort: 'Введите код из письма.',
    strength: ['Слишком короткий', 'Слабый', 'Средний', 'Надёжный', 'Отличный'],
  },
  en: {
    login: 'Sign in',
    register: 'Sign up',
    welcomeBack: 'Welcome back',
    createAccount: 'Create your account',
    loginSubtitle: 'Sign in to continue to Kinto',
    registerSubtitle: 'A couple of minutes and you are in',
    identifier: 'Email or username',
    password: 'Password',
    newPassword: 'Password (min 8 characters)',
    confirm: 'Repeat password',
    email: 'Email',
    username: 'Username (a-z, 0-9, _)',
    displayName: 'Display name',
    forgot: 'Forgot password?',
    remember: 'Remember me',
    submitLogin: 'Sign in',
    submitRegister: 'Create account',
    toRegister: 'No account? Sign up',
    toLogin: 'Already have an account? Sign in',
    terms: 'I accept the terms of use and privacy policy',
    freeName: 'Username is available',
    busyName: 'Username is taken',
    nameHint: 'Can be changed once every 90 days',
    resetTitle: 'Account recovery',
    resetEmail: 'Enter your email and we will send a reset code.',
    resetCode: 'Code from email',
    resetNew: 'New password',
    sendCode: 'Send code',
    savePassword: 'Save password',
    cancel: 'Cancel',
    resetSent: 'Reset code sent',
    resetDone: 'Password updated. Sign in with the new password.',
    needTerms: 'Accept the terms to continue.',
    mismatch: 'Passwords do not match.',
    weak: 'Password is too weak.',
    rememberHint: 'Your login stays on this device',
    back: 'Back',
    stepEmail: 'Step 1 · Email',
    stepCode: 'Step 2 · Code',
    stepPassword: 'Step 3 · New password',
    codeSentTo: 'Code sent to',
    codeSent: 'Code sent to your email',
    continue: 'Continue',
    resendCode: 'Resend code',
    changeEmail: 'Change email',
    backToLogin: 'Back to sign in',
    capsLock: 'Caps Lock is on',
    showPassword: 'Show password',
    hidePassword: 'Hide password',
    paste: 'Paste from clipboard',
    codeTooShort: 'Enter the code from the email.',
    strength: ['Too short', 'Weak', 'Fair', 'Strong', 'Excellent'],
  },
} as const;

/** 0–4, та же шкала, что была до редизайна. */
function passwordScore(value: string): number {
  let score = 0;
  if (value.length >= 8) score += 1;
  if (value.length >= 12) score += 1;
  if (/[a-z]/.test(value) && /[A-Z]/.test(value)) score += 1;
  if (/\d/.test(value)) score += 1;
  if (/[^A-Za-z0-9]/.test(value)) score += 1;
  return Math.min(4, score);
}

/**
 * Компактный переключатель языка в шапке карточки.
 * memo: печать в полях не должна перерисовывать пилюлю (пропсы стабильны).
 */
const LocalePill = React.memo(function LocalePill({
  lang,
  onPick,
}: {
  lang: Lang;
  onPick: (lang: Lang) => void;
}) {
  const theme = useTheme();
  const haptics = useHaptics();
  return (
    <View style={[styles.localePill, { backgroundColor: theme.surfacePressed }]} accessibilityRole="tablist">
      {(['ru', 'en'] as const).map((value) => {
        const active = lang === value;
        return (
          <Pressable
            key={value}
            onPress={() => {
              haptics.tap();
              onPick(value);
            }}
            accessibilityRole="tab"
            accessibilityLabel={value === 'ru' ? 'Русский' : 'English'}
            accessibilityState={{ selected: active }}
            hitSlop={10}
            style={[styles.localeItem, active && { backgroundColor: theme.accentSoft }]}
          >
            <Text
              style={{
                color: active ? theme.accent : theme.textSecondary,
                fontSize: 10.5,
                fontWeight: '800',
                letterSpacing: 0.3,
              }}
            >
              {value.toUpperCase()}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
});

export function AuthCard({ initialMode = 'login' }: { initialMode?: Mode }) {
  const theme = useTheme();
  const router = useRouter();
  const haptics = useHaptics();
  const locale = useStore((s) => s.locale);
  const setLocale = useStore((s) => s.setLocale);
  const lang: Lang = locale === 'en' ? 'en' : 'ru';
  const t = T[lang];

  const [mode, setMode] = React.useState<Mode>(initialMode);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [showPassword, setShowPassword] = React.useState(false);
  const [loginDone, setLoginDone] = React.useState(false);
  const [registerDone, setRegisterDone] = React.useState(false);

  const [identifier, setIdentifier] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [email, setEmail] = React.useState('');
  const [username, setUsername] = React.useState('');
  const [usernameTouched, setUsernameTouched] = React.useState(false);
  const [displayName, setDisplayName] = React.useState('');
  const [confirm, setConfirm] = React.useState('');
  const [terms, setTerms] = React.useState(false);
  const [available, setAvailable] = React.useState<boolean | null>(null);
  const [remember, setRemember] = React.useState(true);

  const [resetOpen, setResetOpen] = React.useState(false);
  const [resetStep, setResetStep] = React.useState<ResetStep>(1);
  const [resetEmail, setResetEmail] = React.useState('');
  const [resetCode, setResetCode] = React.useState('');
  const [resetPassword, setResetPassword] = React.useState('');
  const [resetBusy, setResetBusy] = React.useState(false);
  const [resetNote, setResetNote] = React.useState('');
  const [resetNoteTone, setResetNoteTone] = React.useState<NoteTone>('info');

  const loginPassRef = React.useRef<TextInput>(null);
  const regEmailRef = React.useRef<TextInput>(null);
  const regUserRef = React.useRef<TextInput>(null);
  const regNameRef = React.useRef<TextInput>(null);
  const regPassRef = React.useRef<TextInput>(null);
  const regConfirmRef = React.useRef<TextInput>(null);
  const resetEmailRef = React.useRef<TextInput>(null);
  const resetCodeRef = React.useRef<TextInput>(null);
  const resetPassRef = React.useRef<TextInput>(null);

  // Запоминаем только идентификатор входа: сессией управляет data/api.
  React.useEffect(() => {
    let alive = true;
    void kv
      .get(REMEMBER_KEY)
      .then((raw) => {
        if (!alive || !raw) return;
        try {
          const saved = JSON.parse(raw) as { identifier?: string };
          if (saved.identifier) setIdentifier((cur) => cur || saved.identifier || '');
        } catch {
          /* старый формат/мусор — просто игнорируем */
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const persistRemember = React.useCallback(
    (value: string) => {
      if (remember) {
        void kv.set(REMEMBER_KEY, JSON.stringify({ identifier: value })).catch(() => undefined);
      } else {
        void kv.remove(REMEMBER_KEY).catch(() => undefined);
      }
    },
    [remember],
  );

  // Автогенерация username из email, пока пользователь не изменил вручную.
  React.useEffect(() => {
    if (usernameTouched) return;
    const local = email.split('@')[0] || '';
    const clean = local.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 24);
    setUsername(clean);
  }, [email, usernameTouched]);

  const checkName = React.useCallback(async (name: string) => {
    const normalized = name.trim().toLowerCase();
    if (!USERNAME_RE.test(normalized)) {
      setAvailable(null);
      return;
    }
    try {
      const r = await api.api.checkUsername(normalized);
      setAvailable(r.available);
    } catch {
      setAvailable(null);
    }
  }, []);

  /* ------------------------------------------------------------- handlers -- */

  const submitLogin = async () => {
    setError('');
    setLoginDone(false);
    setBusy(true);
    try {
      await doLogin(identifier.trim(), password);
      setLoginDone(true);
      persistRemember(identifier.trim());
      haptics.success();
      useStore.getState().pushToast({ kind: 'success', message: t.login });
      // Навигацию выполняет RootLayout по появлению сессии — один replace,
      // без гонки двух переходов (из-за неё нативный стек мог зависнуть).
    } catch (e) {
      const message = humanError(e);
      setError(message);
      haptics.error();
      useStore.getState().pushToast({ kind: 'error', message });
    } finally {
      setBusy(false);
    }
  };

  const submitRegister = async () => {
    setError('');
    setRegisterDone(false);
    if (!terms) {
      setError(t.needTerms);
      haptics.error();
      return;
    }
    if (password !== confirm) {
      setError(t.mismatch);
      haptics.error();
      return;
    }
    if (password.length < 8) {
      setError(t.weak);
      haptics.error();
      return;
    }
    setBusy(true);
    try {
      const res = await doRegister({ email, username, password, displayName: displayName || username });
      setRegisterDone(true);
      haptics.success();
      if (res.needEmailVerify) {
        useStore.getState().setPendingVerifyEmail(res.user.email);
        router.replace(`/verify?email=${encodeURIComponent(res.user.email)}` as never);
      } else {
        // RootLayout уведёт на /chats после появления сессии в store.
        useStore.getState().setSession(res.session);
      }
    } catch (e) {
      const message = humanError(e);
      setError(message);
      haptics.error();
      useStore.getState().pushToast({ kind: 'error', message });
    } finally {
      setBusy(false);
    }
  };

  const sendReset = async () => {
    setResetBusy(true);
    setResetNote('');
    try {
      const res = await api.api.resetRequest(resetEmail.trim());
      setResetStep(2);
      setResetNoteTone('success');
      setResetNote(res.devCode ? `${t.resetSent}: ${res.devCode}` : t.resetSent);
      haptics.tap();
    } catch (e) {
      setResetNoteTone('error');
      setResetNote(humanError(e));
      haptics.error();
    } finally {
      setResetBusy(false);
    }
  };

  const goToPasswordStep = () => {
    if (resetCode.trim().length < 4) {
      setResetNoteTone('error');
      setResetNote(t.codeTooShort);
      haptics.error();
      return;
    }
    setResetNote('');
    setResetStep(3);
    haptics.tap();
  };

  const finishReset = () => {
    setResetOpen(false);
    setResetStep(1);
    setResetCode('');
    setResetPassword('');
    setResetNote('');
  };

  const confirmReset = async () => {
    if (resetPassword.length < 8) {
      setResetNoteTone('error');
      setResetNote(t.weak);
      haptics.error();
      return;
    }
    setResetBusy(true);
    setResetNote('');
    try {
      await api.api.resetConfirm(resetEmail.trim(), resetCode.trim(), resetPassword);
      finishReset();
      haptics.success();
      useStore.getState().pushToast({ kind: 'success', message: t.resetDone });
    } catch (e) {
      setResetNoteTone('error');
      setResetNote(humanError(e));
      haptics.error();
    } finally {
      setResetBusy(false);
    }
  };

  const closeReset = () => {
    finishReset();
    haptics.tap();
  };

  const openReset = () => {
    setResetEmail(identifier.includes('@') ? identifier : '');
    setResetStep(1);
    setResetNote('');
    setResetNoteTone('info');
    setResetOpen(true);
    setError('');
    haptics.tap();
  };

  const resetBack = () => {
    haptics.tap();
    if (resetStep === 1) {
      finishReset();
      return;
    }
    setResetStep((s) => (s === 3 ? 2 : 1));
  };

  /* ------------------------------------------------------------ derived --- */

  const score = passwordScore(password);
  const loginValid = identifier.trim().length >= 3 && password.length > 0;
  const registerValid =
    EMAIL_RE.test(email.trim()) &&
    USERNAME_RE.test(username) &&
    available !== false &&
    password.length >= 8 &&
    confirm === password &&
    terms;
  const resetEmailValid = EMAIL_RE.test(resetEmail.trim());
  const resetCodeValid = resetCode.trim().length >= 4;
  const resetPasswordValid = resetPassword.length >= 8;
  const stepKey = resetOpen ? `reset-${resetStep}` : mode;

  /* ---------------------------------------------------------------- ui ---- */

  return (
    <AuthScreen maxWidth={440}>
      {/* Шапка карточки */}
      <View style={styles.header}>
        <View style={styles.headerText}>
          {resetOpen ? (
            <View style={styles.resetHead}>
              <Pressable
                onPress={resetBack}
                accessibilityRole="button"
                accessibilityLabel={t.back}
                hitSlop={8}
                style={[styles.backBtn, { backgroundColor: theme.surfacePressed }]}
              >
                <Ionicons name="chevron-back" size={19} color={theme.textPrimary} />
              </Pressable>
              <View style={styles.headerText}>
                <Text accessibilityRole="header" style={[authText.title, { color: theme.textPrimary }]}>
                  {t.resetTitle}
                </Text>
                <Text style={[authText.subtitle, { color: theme.textSecondary }]}>
                  {[t.stepEmail, t.stepCode, t.stepPassword][resetStep - 1]}
                </Text>
              </View>
            </View>
          ) : (
            <>
              <Text accessibilityRole="header" style={[authText.title, { color: theme.textPrimary }]}>
                {mode === 'login' ? t.welcomeBack : t.createAccount}
              </Text>
              <Text style={[authText.subtitle, { color: theme.textSecondary }]}>
                {mode === 'login' ? t.loginSubtitle : t.registerSubtitle}
              </Text>
            </>
          )}
        </View>
        {!resetOpen ? <LocalePill lang={lang} onPick={setLocale} /> : null}
      </View>

      {/* Точки прогресса восстановления / переключатель входа и регистрации */}
      {resetOpen ? (
        <View style={styles.dotsWrap}>
          <AuthStepDots
            count={3}
            active={resetStep - 1}
            accessibilityLabel={
              lang === 'en' ? `Step ${resetStep} of 3` : `Шаг ${resetStep} из 3`
            }
          />
        </View>
      ) : (
        <View style={styles.switchWrap}>
          <AuthSegmented
            options={[
              { value: 'login', label: t.login },
              { value: 'register', label: t.register },
            ]}
            value={mode}
            onChange={(value) => {
              haptics.tap();
              setMode(value);
              setError('');
            }}
          />
        </View>
      )}

      <View style={styles.stepGap} />

      <AuthStepContainer stepKey={stepKey}>
        {resetOpen ? (
          resetStep === 1 ? (
            <>
              <AuthReveal index={0}>
                <Text style={[authText.step, { color: theme.textSecondary, marginBottom: 12 }]}>
                  {t.resetEmail}
                </Text>
              </AuthReveal>
              <AuthReveal index={1}>
                <AuthField
                  ref={resetEmailRef}
                  label={t.email}
                  value={resetEmail}
                  onChangeText={setResetEmail}
                  icon="mail-outline"
                  autoCapitalize="none"
                  autoCorrect={false}
                  spellCheck={false}
                  autoComplete="email"
                  textContentType="emailAddress"
                  keyboardType="email-address"
                  inputMode="email"
                  returnKeyType="send"
                  onSubmitEditing={() => {
                    if (resetEmailValid) void sendReset();
                  }}
                  secureToggleLabel={{ show: t.showPassword, hide: t.hidePassword }}
                />
              </AuthReveal>
              {resetNote ? <AuthNote tone={resetNoteTone} message={resetNote} /> : null}
              <AuthReveal index={2}>
                <AuthButton
                  title={t.sendCode}
                  loading={resetBusy}
                  disabled={!resetEmailValid}
                  onPress={() => void sendReset()}
                  style={{ marginTop: 16 }}
                />
              </AuthReveal>
              <AuthReveal index={3}>
                <AuthLink
                  text={t.backToLogin}
                  onPress={closeReset}
                  centered
                  style={{ marginTop: 16 }}
                />
              </AuthReveal>
            </>
          ) : resetStep === 2 ? (
            <>
              <AuthReveal index={0}>
                <Text style={[authText.step, { color: theme.textSecondary, marginBottom: 12 }]}>
                  {t.codeSentTo} <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>{resetEmail}</Text>
                </Text>
              </AuthReveal>
              <AuthReveal index={1}>
                <AuthCodeField
                  ref={resetCodeRef}
                  label={t.resetCode}
                  value={resetCode}
                  onChangeText={setResetCode}
                  pasteLabel={t.paste}
                  onSubmitEditing={goToPasswordStep}
                />
              </AuthReveal>
              {resetNote ? <AuthNote tone={resetNoteTone} message={resetNote} /> : null}
              <AuthReveal index={2}>
                <AuthButton
                  title={t.continue}
                  disabled={!resetCodeValid}
                  onPress={goToPasswordStep}
                  style={{ marginTop: 16 }}
                />
              </AuthReveal>
              <AuthReveal index={3}>
                <View style={{ alignItems: 'center', gap: 12, marginTop: 16 }}>
                  <AuthLink
                    text={t.resendCode}
                    onPress={() => void sendReset()}
                    disabled={resetBusy}
                  />
                  <AuthLink
                    text={t.changeEmail}
                    muted
                    onPress={() => {
                      haptics.tap();
                      setResetStep(1);
                      setResetNote('');
                    }}
                  />
                </View>
              </AuthReveal>
            </>
          ) : (
            <>
              <AuthReveal index={0}>
                <Text style={[authText.step, { color: theme.textSecondary, marginBottom: 12 }]}>
                  {t.resetNew}
                </Text>
              </AuthReveal>
              <AuthReveal index={1}>
                <AuthField
                  ref={resetPassRef}
                  label={t.newPassword}
                  value={resetPassword}
                  onChangeText={setResetPassword}
                  icon="lock-closed-outline"
                  secure={!showPassword}
                  passwordVisible={showPassword}
                  onToggleSecure={() => setShowPassword((v) => !v)}
                  secureToggleLabel={{ show: t.showPassword, hide: t.hidePassword }}
                  capsLockLabel={t.capsLock}
                  autoComplete="new-password"
                  textContentType="newPassword"
                  returnKeyType="done"
                  onSubmitEditing={() => {
                    if (resetPasswordValid) void confirmReset();
                  }}
                />
              </AuthReveal>
              {resetPassword ? (
                <AuthStrengthMeter score={passwordScore(resetPassword)} label={t.strength[passwordScore(resetPassword)]} />
              ) : null}
              {resetNote ? <AuthNote tone={resetNoteTone} message={resetNote} /> : null}
              <AuthReveal index={2}>
                <AuthButton
                  title={t.savePassword}
                  loading={resetBusy}
                  disabled={!resetPasswordValid}
                  onPress={() => void confirmReset()}
                  style={{ marginTop: 16 }}
                />
              </AuthReveal>
              <AuthReveal index={3}>
                <AuthLink
                  text={t.changeEmail}
                  muted
                  centered
                  onPress={() => {
                    haptics.tap();
                    setResetStep(2);
                  }}
                  style={{ marginTop: 16 }}
                />
              </AuthReveal>
            </>
          )
        ) : mode === 'login' ? (
          <>
            <AuthReveal index={0}>
              <AuthField
                label={t.identifier}
                value={identifier}
                onChangeText={(v) => {
                  setIdentifier(v);
                  setError('');
                }}
                icon="at-outline"
                autoCapitalize="none"
                autoCorrect={false}
                spellCheck={false}
                autoComplete="username"
                textContentType="username"
                inputMode="email"
                returnKeyType="next"
                blurOnSubmit={false}
                onSubmitEditing={() => loginPassRef.current?.focus()}
                secureToggleLabel={{ show: t.showPassword, hide: t.hidePassword }}
              />
            </AuthReveal>
            <AuthReveal index={1}>
              <AuthField
                ref={loginPassRef}
                label={t.password}
                value={password}
                onChangeText={(v) => {
                  setPassword(v);
                  setError('');
                }}
                icon="lock-closed-outline"
                secure={!showPassword}
                passwordVisible={showPassword}
                onToggleSecure={() => setShowPassword((v) => !v)}
                secureToggleLabel={{ show: t.showPassword, hide: t.hidePassword }}
                capsLockLabel={t.capsLock}
                autoComplete="current-password"
                textContentType="password"
                returnKeyType="go"
                onSubmitEditing={() => {
                  if (loginValid) void submitLogin();
                }}
                containerStyle={{ marginTop: 12 }}
              />
            </AuthReveal>
            <AuthReveal index={2}>
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  marginTop: 14,
                  marginBottom: 4,
                }}
              >
                <AuthCheckbox
                  checked={remember}
                  onToggle={() => setRemember((v) => !v)}
                  label={t.remember}
                  accessibilityLabel={`${t.remember}. ${t.rememberHint}`}
                  style={{ flexShrink: 1 }}
                />
                <AuthLink text={t.forgot} onPress={openReset} accessibilityLabel={t.forgot} />
              </View>
            </AuthReveal>
            {error ? <AuthNote tone="error" message={error} /> : null}
            <AuthReveal index={3}>
              <AuthButton
                title={t.submitLogin}
                loading={busy}
                success={loginDone}
                disabled={!loginValid}
                onPress={() => void submitLogin()}
                style={{ marginTop: 16 }}
              />
            </AuthReveal>
            <AuthReveal index={4}>
              <View style={{ alignItems: 'center', marginTop: 16 }}>
                <AuthLink
                  text={t.toRegister}
                  centered
                  onPress={() => {
                    setMode('register');
                    setError('');
                  }}
                />
              </View>
            </AuthReveal>
          </>
        ) : (
          <>
            <AuthReveal index={0}>
              <AuthField
                ref={regEmailRef}
                label={t.email}
                value={email}
                onChangeText={(v) => {
                  setEmail(v);
                  setError('');
                }}
                icon="mail-outline"
                autoCapitalize="none"
                autoCorrect={false}
                spellCheck={false}
                autoComplete="email"
                textContentType="emailAddress"
                keyboardType="email-address"
                inputMode="email"
                returnKeyType="next"
                blurOnSubmit={false}
                onSubmitEditing={() => regUserRef.current?.focus()}
              />
            </AuthReveal>
            <AuthReveal index={1}>
              <AuthField
                ref={regUserRef}
                label={t.username}
                value={username}
                onChangeText={(v) => {
                  setUsernameTouched(true);
                  setUsername(v.toLowerCase().replace(/\s/g, ''));
                  setError('');
                  void checkName(v);
                }}
                icon="person-outline"
                autoCapitalize="none"
                autoCorrect={false}
                spellCheck={false}
                autoComplete="username-new"
                textContentType="username"
                returnKeyType="next"
                blurOnSubmit={false}
                onSubmitEditing={() => regNameRef.current?.focus()}
                success={available === true}
                hint={available === null ? t.nameHint : available ? t.freeName : t.busyName}
                hintTone={available === true ? 'success' : available === false ? 'danger' : 'muted'}
                containerStyle={{ marginTop: 12 }}
              />
            </AuthReveal>
            <AuthReveal index={2}>
              <AuthField
                ref={regNameRef}
                label={t.displayName}
                value={displayName}
                onChangeText={setDisplayName}
                icon="id-card-outline"
                autoComplete="name"
                textContentType="name"
                returnKeyType="next"
                blurOnSubmit={false}
                onSubmitEditing={() => regPassRef.current?.focus()}
                containerStyle={{ marginTop: 12 }}
              />
            </AuthReveal>
            <AuthReveal index={3}>
              <AuthField
                ref={regPassRef}
                label={t.newPassword}
                value={password}
                onChangeText={(v) => {
                  setPassword(v);
                  setError('');
                }}
                icon="lock-closed-outline"
                secure={!showPassword}
                passwordVisible={showPassword}
                onToggleSecure={() => setShowPassword((v) => !v)}
                secureToggleLabel={{ show: t.showPassword, hide: t.hidePassword }}
                capsLockLabel={t.capsLock}
                autoComplete="new-password"
                textContentType="newPassword"
                returnKeyType="next"
                blurOnSubmit={false}
                onSubmitEditing={() => regConfirmRef.current?.focus()}
                containerStyle={{ marginTop: 12 }}
              />
            </AuthReveal>
            {password ? (
              <AuthStrengthMeter score={score} label={t.strength[score]} />
            ) : null}
            <AuthReveal index={4}>
              <AuthField
                ref={regConfirmRef}
                label={t.confirm}
                value={confirm}
                onChangeText={setConfirm}
                icon="shield-checkmark-outline"
                secure={!showPassword}
                passwordVisible={showPassword}
                onToggleSecure={() => setShowPassword((v) => !v)}
                secureToggleLabel={{ show: t.showPassword, hide: t.hidePassword }}
                capsLockLabel={t.capsLock}
                autoComplete="new-password"
                textContentType="newPassword"
                returnKeyType="go"
                onSubmitEditing={() => {
                  if (registerValid) void submitRegister();
                }}
                error={
                  password.length > 0 && confirm.length >= password.length && confirm !== password
                    ? t.mismatch
                    : null
                }
                containerStyle={{ marginTop: 12 }}
              />
            </AuthReveal>
            <AuthReveal index={5}>
              <AuthCheckbox
                checked={terms}
                onToggle={() => setTerms((v) => !v)}
                label={t.terms}
                style={{ marginTop: 14 }}
              />
            </AuthReveal>
            {error ? <AuthNote tone="error" message={error} /> : null}
            <AuthReveal index={6}>
              <AuthButton
                title={t.submitRegister}
                loading={busy}
                success={registerDone}
                disabled={!registerValid}
                onPress={() => void submitRegister()}
                style={{ marginTop: 16 }}
              />
            </AuthReveal>
            <AuthReveal index={7}>
              <View style={{ alignItems: 'center', marginTop: 16 }}>
                <AuthLink
                  text={t.toLogin}
                  centered
                  onPress={() => {
                    setMode('login');
                    setError('');
                  }}
                />
              </View>
            </AuthReveal>
          </>
        )}
      </AuthStepContainer>
    </AuthScreen>
  );
}

const styles = StyleSheet.create({
  localePill: { flexDirection: 'row', gap: 2, borderRadius: 999, padding: 3 },
  localeItem: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999 },
  header: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  headerText: { flex: 1 },
  resetHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  backBtn: {
    width: 36,
    height: 36,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dotsWrap: { alignItems: 'center', marginTop: 16, marginBottom: 6 },
  switchWrap: { marginTop: 18 },
  stepGap: { height: 16 },
});
