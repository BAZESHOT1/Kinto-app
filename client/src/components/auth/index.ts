/**
 * Auth-дизайн-система Kinto: единый набор примитивов для входа, регистрации,
 * восстановления пароля и подтверждения почты.
 */
export { AuthScreen } from './AuthScreen';
export { AuthField, type AuthFieldProps, type AuthFieldHintTone } from './AuthField';
export { AuthCodeField, type AuthCodeFieldProps } from './AuthCodeField';
export { AuthButton, type AuthButtonVariant } from './AuthButton';
export { AuthStepContainer } from './AuthStepContainer';
export { AuthStrengthMeter } from './AuthStrengthMeter';
export { AuthBackground, tint } from './AuthBackground';
export { AuthLogo } from './AuthLogo';
export {
  AuthReveal,
  AuthLink,
  AuthSegmented,
  AuthStepDots,
  AuthCheckbox,
  AuthNote,
  authText,
  type AuthNoteTone,
  type SegmentOption,
} from './AuthControls';
export { AuthCard } from './AuthCard';
export { authMotion, authSprings, authSpring, useAuthMotion } from './authMotion';
