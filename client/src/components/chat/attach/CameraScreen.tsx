/**
 * Экран камеры в окне вложений.
 *
 * Web: настоящий in-app видоискатель (getUserMedia) с затвором, переворотом
 * камеры и подтверждением снимка; если браузер не даёт камеру — честный
 * fallback на системную съёмку через <input capture>.
 * Native: expo-camera не установлен, поэтому съёмка идёт системной камерой
 * expo-image-picker; после возврата показываем превью с «Переснять»/«Прикрепить».
 */
import React from 'react';
import { Image, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { MotiView } from 'moti';
import { useTheme } from '../../../theme/useTheme';
import { useReducedMotion } from '../../useReducedMotion';
import { motion } from '../../../theme/motion';
import type { PickedFile } from '../../file';
import { fromB64 } from '../../../crypto/core';
import { bytesToDataUri } from '../MediaMessage';
import { bytesFromDataUrl } from './helpers';
import { WebInput } from './WebInput';
import { LottieLoader } from '../../lottie/LottieLoader';

const WebVideo = 'video' as unknown as React.FC<
  React.VideoHTMLAttributes<HTMLVideoElement> & { ref?: React.Ref<HTMLVideoElement> }
>;

type WebPhase = 'starting' | 'live' | 'captured' | 'error';

export function CameraScreen({
  onClose,
  onPicked,
  onError,
}: {
  onClose: () => void;
  onPicked: (files: PickedFile[]) => void;
  onError?: (message: string) => void;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const web = Platform.OS === 'web';

  if (web) return <WebCamera theme={theme} reduced={reduced} onClose={onClose} onPicked={onPicked} />;
  return <NativeCamera theme={theme} reduced={reduced} onClose={onClose} onPicked={onPicked} onError={onError} />;
}

/* ------------------------------- web ------------------------------- */

function WebCamera({
  theme,
  reduced,
  onClose,
  onPicked,
}: {
  theme: ReturnType<typeof useTheme>;
  reduced: boolean;
  onClose: () => void;
  onPicked: (files: PickedFile[]) => void;
}) {
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const streamRef = React.useRef<MediaStream | null>(null);
  const fallbackRef = React.useRef<HTMLInputElement | null>(null);
  const [facing, setFacing] = React.useState<'environment' | 'user'>('environment');
  const [phase, setPhase] = React.useState<WebPhase>('starting');
  const [shot, setShot] = React.useState<PickedFile | null>(null);

  const stopStream = React.useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  const startStream = React.useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setPhase('error');
      return;
    }
    stopStream();
    setPhase('starting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: facing },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => undefined);
      }
      setPhase('live');
    } catch {
      setPhase('error');
    }
  }, [facing, stopStream]);

  React.useEffect(() => {
    void startStream();
    return () => stopStream();
  }, [startStream, stopStream]);

  const capture = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) return;
    const canvas = document.createElement('canvas');
    // Ограничиваем длинную сторону 1600px: снимок 4K иначе весит мегабайты и тормозит превью.
    const scale = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    // Фронталка зеркалится в превью — снимок тоже, чтобы он совпадал с тем, что видно.
    if (facing === 'user') {
      ctx.translate(canvas.width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(video, 0, 0);
    const { mime, bytes } = bytesFromDataUrl(canvas.toDataURL('image/jpeg', 0.92));
    setShot({ name: `photo-${Date.now()}.jpg`, mime, bytes });
    stopStream();
    setPhase('captured');
  };

  const retake = () => {
    setShot(null);
    void startStream();
  };

  const confirm = () => {
    if (!shot) return;
    onPicked([shot]);
    onClose();
  };

  return (
    <View style={[styles.root, { backgroundColor: theme.background }]}>
      <View style={styles.topRow}>
        <RoundBtn icon="close" label="Закрыть камеру" onPress={() => { stopStream(); onClose(); }} theme={theme} />
        <Text style={[styles.title, { color: theme.textPrimary }]}>Камера</Text>
        {phase === 'live' ? (
          <RoundBtn icon="camera-reverse-outline" label="Перевернуть камеру" onPress={() => setFacing((f) => (f === 'user' ? 'environment' : 'user'))} theme={theme} />
        ) : (
          <View style={{ width: 40 }} />
        )}
      </View>

      <View style={[styles.stage, { backgroundColor: '#000', borderColor: theme.line }]}>
        {phase !== 'captured' ? (
          <WebVideo
            ref={videoRef}
            autoPlay
            playsInline
            muted
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              transform: facing === 'user' ? 'scaleX(-1)' : undefined,
              display: phase === 'live' ? 'block' : 'none',
            }}
          />
        ) : shot ? (
          <Image source={{ uri: bytesToDataUri(shot.bytes, shot.mime) }} resizeMode="cover" style={StyleSheet.absoluteFill} />
        ) : null}
        {phase === 'starting' ? <LottieLoader size={72} color="#fff" mutedColor="rgba(255,255,255,0.55)" /> : null}
        {phase === 'error' ? (
          <View style={styles.centerBox}>
            <Ionicons name="videocam-off-outline" size={38} color="#fff" />
            <Text style={styles.errorTitle}>Камера недоступна</Text>
            <Text style={styles.errorHint}>
              Браузер не дал доступ к камере. Разрешите её в настройках сайта или снимите фото системной камерой.
            </Text>
            <Pressable
              onPress={() => fallbackRef.current?.click()}
              accessibilityRole="button"
              accessibilityLabel="Снять системной камерой"
              style={({ pressed }) => [styles.fallbackBtn, { backgroundColor: theme.accent, opacity: pressed ? 0.85 : 1 }]}
            >
              <Ionicons name="camera-outline" size={17} color={theme.onAccent} />
              <Text style={{ color: theme.onAccent, fontWeight: '700', fontSize: 13.5 }}>Снять системной камерой</Text>
            </Pressable>
          </View>
        ) : null}
      </View>

      <View style={styles.bottomRow}>
        {phase === 'captured' ? (
          <>
            <SecondaryBtn icon="refresh" label="Переснять" onPress={retake} theme={theme} reduced={reduced} />
            <Shutter icon="checkmark" accent onPress={confirm} label="Прикрепить фото" theme={theme} reduced={reduced} />
          </>
        ) : (
          <Shutter icon="camera" onPress={capture} label="Сделать фото" theme={theme} reduced={reduced} disabled={phase !== 'live'} />
        )}
      </View>

      <WebInput
        ref={fallbackRef}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        onChange={async () => {
          const input = fallbackRef.current;
          const f = input?.files?.[0];
          if (!f) return;
          const file: PickedFile = { name: f.name || 'photo.jpg', mime: f.type || 'image/jpeg', bytes: new Uint8Array(await f.arrayBuffer()) };
          input.value = '';
          onPicked([file]);
          onClose();
        }}
      />
      {phase === 'error' ? (
        <Text style={{ color: theme.textSecondary, fontSize: 11, textAlign: 'center', paddingBottom: 4 }}>
          {typeof window !== 'undefined' && !window.isSecureContext
            ? 'Камера работает только по HTTPS или на localhost.'
            : 'Можно пользоваться камерой телефона через системный выбор.'}
        </Text>
      ) : null}
    </View>
  );
}

/* ------------------------------ native ------------------------------ */

function NativeCamera({
  theme,
  reduced,
  onClose,
  onPicked,
  onError,
}: {
  theme: ReturnType<typeof useTheme>;
  reduced: boolean;
  onClose: () => void;
  onPicked: (files: PickedFile[]) => void;
  onError?: (message: string) => void;
}) {
  const [shot, setShot] = React.useState<{ uri: string; mime: string; name: string } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');

  const takePhoto = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const ImagePicker = await import('expo-image-picker');
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) {
        setError('Нет доступа к камере. Разрешите её в настройках телефона.');
        return;
      }
      const res = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 1, exif: false });
      if (!res.canceled && res.assets?.[0]) {
        const a = res.assets[0];
        setShot({ uri: a.uri, mime: a.mimeType ?? 'image/jpeg', name: a.fileName ?? `photo-${Date.now()}.jpg` });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не удалось открыть камеру');
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    if (!shot || busy) return;
    setBusy(true);
    try {
      const FS = await import('expo-file-system');
      const b64 = await FS.readAsStringAsync(shot.uri, { encoding: FS.EncodingType.Base64 });
      onPicked([{ name: shot.name, mime: shot.mime, bytes: fromB64(b64) }]);
      onClose();
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Не удалось прочитать фото';
      setError(msg);
      onError?.(msg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={[styles.root, { backgroundColor: theme.background }]}>
      <View style={styles.topRow}>
        <RoundBtn icon="close" label="Закрыть камеру" onPress={onClose} theme={theme} />
        <Text style={[styles.title, { color: theme.textPrimary }]}>Камера</Text>
        <View style={{ width: 40 }} />
      </View>

      <View style={[styles.stage, { backgroundColor: '#000', borderColor: theme.line }]}>
        {shot ? (
          <Image source={{ uri: shot.uri }} resizeMode="cover" style={StyleSheet.absoluteFill} />
        ) : (
          <View style={styles.centerBox}>
            <Ionicons name="camera-outline" size={44} color="#fff" />
            <Text style={styles.errorTitle}>Системная камера</Text>
            <Text style={styles.errorHint}>
              Снимок откроется в камере телефона, затем вернётся сюда для подтверждения.
            </Text>
          </View>
        )}
        {busy ? (
          <View style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.35)' }]}>
            <LottieLoader size={64} color="#fff" mutedColor="rgba(255,255,255,0.55)" />
          </View>
        ) : null}
      </View>

      {error ? <Text style={{ color: theme.danger, fontSize: 12, textAlign: 'center' }}>{error}</Text> : null}

      <View style={styles.bottomRow}>
        {shot ? (
          <>
            <SecondaryBtn icon="refresh" label="Переснять" onPress={() => { setShot(null); void takePhoto(); }} theme={theme} reduced={reduced} />
            <Shutter icon="checkmark" accent onPress={() => void confirm()} label="Прикрепить фото" theme={theme} reduced={reduced} disabled={busy} />
          </>
        ) : (
          <Shutter icon="camera" onPress={() => void takePhoto()} label="Открыть камеру" theme={theme} reduced={reduced} disabled={busy} />
        )}
      </View>
    </View>
  );
}

/* ------------------------------ общее ------------------------------ */

function RoundBtn({
  icon,
  label,
  onPress,
  theme,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  onPress: () => void;
  theme: ReturnType<typeof useTheme>;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={8}
      style={({ pressed }) => [
        styles.roundBtn,
        { backgroundColor: theme.surfaceElevated, opacity: pressed ? 0.7 : 1 },
      ]}
    >
      <Ionicons name={icon} size={21} color={theme.textPrimary} />
    </Pressable>
  );
}

function Shutter({
  icon,
  onPress,
  label,
  accent,
  theme,
  reduced,
  disabled,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  onPress: () => void;
  label: string;
  accent?: boolean;
  theme: ReturnType<typeof useTheme>;
  reduced: boolean;
  disabled?: boolean;
}) {
  return (
    <MotiView
      animate={{ scale: disabled ? 0.96 : 1, opacity: disabled ? 0.45 : 1 }}
      transition={reduced ? { type: 'timing', duration: 0 } : motion.pressSpring}
    >
      <Pressable
        onPress={onPress}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled: Boolean(disabled) }}
        style={({ pressed }) => [
          styles.shutter,
          {
            borderColor: accent ? theme.accent : theme.textPrimary,
            backgroundColor: pressed ? theme.surfacePressed : 'transparent',
          },
        ]}
      >
        <View
          style={[
            styles.shutterInner,
            { backgroundColor: accent ? theme.accent : theme.textPrimary },
          ]}
        >
          <Ionicons name={icon} size={26} color={accent ? theme.onAccent : theme.background} />
        </View>
      </Pressable>
    </MotiView>
  );
}

function SecondaryBtn({
  icon,
  label,
  onPress,
  theme,
  reduced,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  onPress: () => void;
  theme: ReturnType<typeof useTheme>;
  reduced: boolean;
}) {
  return (
    <MotiView
      from={{ opacity: 0, translateY: reduced ? 0 : 6 }}
      animate={{ opacity: 1, translateY: 0 }}
      transition={reduced ? { type: 'timing', duration: 0 } : motion.quick}
    >
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={label}
        style={({ pressed }) => [
          styles.secondaryBtn,
          { backgroundColor: theme.surfaceElevated, borderColor: theme.line, opacity: pressed ? 0.75 : 1 },
        ]}
      >
        <Ionicons name={icon} size={17} color={theme.textPrimary} />
        <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '600' }}>{label}</Text>
      </Pressable>
    </MotiView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0, paddingHorizontal: 14, paddingTop: 4, paddingBottom: 10, gap: 10 },
  topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { fontSize: 15, fontWeight: '700' },
  roundBtn: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  stage: { flex: 1, minHeight: 160, borderRadius: 18, overflow: 'hidden', borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  centerBox: { alignItems: 'center', gap: 7, paddingHorizontal: 22 },
  errorTitle: { color: '#fff', fontSize: 15, fontWeight: '700' },
  errorHint: { color: 'rgba(255,255,255,0.72)', fontSize: 11.5, lineHeight: 16, textAlign: 'center' },
  fallbackBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 12, marginTop: 4 },
  bottomRow: { minHeight: 72, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 18 },
  shutter: { width: 68, height: 68, borderRadius: 34, borderWidth: 3, alignItems: 'center', justifyContent: 'center' },
  shutterInner: { width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center' },
  secondaryBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 13, paddingVertical: 10, borderRadius: 12, borderWidth: 1 },
});
