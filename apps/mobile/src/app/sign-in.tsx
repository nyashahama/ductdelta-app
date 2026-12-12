import { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ApiError, describeError } from '@/api/errors';
import { normalizeEmail, useSession } from '@/auth/session';
import { apiConfigured } from '@/config';
import { CodeField } from '@/features/auth/CodeField';
import { Photo } from '@/ui/Photo';
import { TopBar } from '@/ui/TopBar';
import { useKeyboardOpen } from '@/ui/useKeyboardOpen';
import { Wordmark } from '@/ui/Wordmark';
import { Banner, Button, color, haptics, Icon, ListRow, Text, TextField } from '@/ui';

const resendSeconds = 30;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function waitLabel(seconds: number) {
  return seconds < 60 ? `${seconds}s` : `${Math.ceil(seconds / 60)} min`;
}

// The phone may suspend timers while the technician reads the email.
// The server limits requesting a code and verifying it separately.
function useCodeDelay(address: string) {
  const [wait, setWait] = useState<{ address: string; until: number; seconds: number }>();
  const running = !!wait;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      const now = Date.now();
      setWait(current => current && current.until > now
        ? { ...current, seconds: Math.ceil((current.until - now) / 1000) } : undefined);
    }, 1000);
    return () => clearInterval(timer);
  }, [running]);
  const start = useCallback((seconds: number) => {
    setWait(seconds > 0 ? { address, seconds, until: Date.now() + seconds * 1000 } : undefined);
  }, [address]);
  return [wait?.address === address ? wait.seconds : 0, start] as const;
}

export default function SignIn() {
  const { requestCode, verifyCode, state } = useSession();
  const insets = useSafeAreaInsets();
  const { height, fontScale } = useWindowDimensions();
  const submitting = useRef(false);
  const keyboardOpen = useKeyboardOpen();
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState(process.env.EXPO_PUBLIC_PREVIEW_EMAIL ?? '');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(false);
  const address = normalizeEmail(email);
  const [cooldown, setCooldown] = useCodeDelay(address);
  const [verifyWait, setVerifyWait] = useCodeDelay(address);

  const expired = state.status === 'signedOut' && state.reason === 'expired';
  const unconfirmed = state.status === 'signedOut' && state.reason === 'unconfirmed';

  async function sendCode() {
    if (submitting.current || cooldown) return;
    if (!emailPattern.test(address)) {
      setError('Enter the email address your company invited.');
      haptics.error();
      return;
    }
    submitting.current = true;
    setBusy(true);
    setError(null);
    try {
      await requestCode(address);
      haptics.success();
      setStep('code');
      setCode('');
      setRetry(false);
      setCooldown(resendSeconds);
    } catch (e) {
      if (e instanceof ApiError && e.status === 429 && e.retryAfterSeconds) {
        setCooldown(e.retryAfterSeconds);
        setError('Too many code requests.');
      } else setError(describeError(e));
      haptics.error();
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  async function submit(value: string) {
    if (value.length !== 6 || submitting.current || verifyWait) {
      return;
    }
    submitting.current = true;
    setBusy(true);
    setError(null);
    try {
      await verifyCode(email, value);
      haptics.success();
    } catch (e) {
      const rejected = e instanceof ApiError && e.status === 401;
      if (e instanceof ApiError && e.status === 429 && e.retryAfterSeconds) {
        setVerifyWait(e.retryAfterSeconds);
        setError('Too many attempts.');
      } else setError(rejected ? 'Enter the newest code sent to the address above.' : describeError(e));
      setRetry(!rejected);
      if (rejected) setCode('');
      haptics.error();
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  const changeEmail = useCallback(() => {
    if (submitting.current) return;
    setStep('email');
    setCode('');
    setError(null);
    setRetry(false);
    setCooldown(0);
  }, [setCooldown]);

  useEffect(() => {
    if (step !== 'code') return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      changeEmail();
      return true;
    });
    return () => back.remove();
  }, [step, changeEmail]);

  const verifyLabel = verifyWait ? 'Try again in ' + waitLabel(verifyWait) : retry ? 'Try sign-in again' : 'Verify & sign in';
  const compactCode = step === 'code' && (keyboardOpen || height < 700 || height / fontScale < 640);
  const compactEmail = step === 'email' && (height - insets.top - insets.bottom) / fontScale < (keyboardOpen ? 640 : 510);
  const fieldOnly = compactEmail && keyboardOpen && apiConfigured;
  const welcome = step === 'email' && !expired && !unconfirmed && apiConfigured && !keyboardOpen && !compactEmail;
  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      {step === 'code' && <TopBar title="Sign in" onBack={changeEmail} />}
      <ScrollView style={[styles.root, step === 'email' && !welcome && { marginTop: insets.top }]} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
        {welcome && <Photo kind="unit" style={{ height: Math.max(114, Math.min(398, height - 476)) }} />}
        <View style={[styles.panel, (compactCode || compactEmail) && styles.compact, { paddingBottom: keyboardOpen ? 16 : insets.bottom + 20 }, welcome ? styles.welcome : step === 'email' && { paddingTop: keyboardOpen ? 12 : compactEmail ? 20 : 36 }]}>
          {step === 'email' ? <>
            {!keyboardOpen && <Wordmark />}
            {!fieldOnly && <Text variant={compactEmail ? 'title2' : 'display'} accessibilityRole="header">
              {!apiConfigured ? 'Setup incomplete' : expired ? 'Sign in again' : 'Welcome back'}
            </Text>}
            {!apiConfigured ? (
              <Banner tone="danger" title="No server address">
                This installation has no server address. Ask your administrator for a current build.
              </Banner>
            ) : <>
              {fieldOnly ? null : unconfirmed && !keyboardOpen ? (
                <Banner tone="unverified" title="Signed out on this phone">
                  The server could not confirm sign-out. Sign in again and check Signed-in devices in Profile.
                </Banner>
              ) : <Text tone="secondary">{expired ? 'Your session ended. Sign in with the same account to send your saved changes.' : 'Enter your work email to receive a sign-in code.'}</Text>}
              <TextField label="Work email" testID="email" value={email}
                onChangeText={(value) => { setEmail(value); setError(null); }}
                onSubmitEditing={() => { if (!cooldown) void sendCode(); }}
                placeholder="you@company.com" keyboardType="email-address" inputMode="email"
                textContentType="emailAddress" autoComplete="email" autoCapitalize="none" autoCorrect={false}
                returnKeyType="send" editable={!busy} error={error} />
              <Button label={cooldown ? 'Try again in ' + waitLabel(cooldown) : 'Send code'} size="large" block
                loading={busy} onPress={sendCode} testID="send-code" disabled={!email.trim() || !!cooldown} />
              {!keyboardOpen && !compactEmail && <Text variant="subhead" align="center" tone="secondary">Use your company account.</Text>}
            </>}
          </> : <>
            {!compactCode && <View style={styles.mail}><Icon name="email-outline" size={34} tint={color.action.primary} /></View>}
            <Text variant={compactCode ? 'title1' : 'display'} accessibilityRole="header">Check your email</Text>
            <View style={{ gap: 3 }}>
              <Text variant="bodyStrong" selectable>{address}</Text>
              <Text tone="secondary">If that address has an account, a code is on its way.</Text>
            </View>
            <CodeField value={code} busy={busy} error={!!error} onChange={digits => {
              setCode(digits);
              setError(null);
              setRetry(false);
              if (digits.length === 6) void submit(digits);
            }} />
            {error ? <Text accessibilityLiveRegion="polite" tone="danger">{error}</Text>
              : <Text tone="secondary">Enter the six digits within 10 minutes.</Text>}
            <ListRow title="Change email" icon="square-edit-outline" onPress={busy ? undefined : changeEmail} />
            <View style={{ flex: 1 }} />
            <Button label={verifyLabel} size="large" block
              loading={busy} disabled={code.length !== 6 || !!verifyWait} onPress={() => void submit(code)} />
            <Button label={cooldown ? 'Send a new code in ' + waitLabel(cooldown) : 'Send a new code'}
              variant="quiet" disabled={busy || !!cooldown} onPress={sendCode} />
          </>}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg.canvas },
  content: { flexGrow: 1, width: '100%', maxWidth: 520, alignSelf: 'center' },
  panel: { flexGrow: 1, paddingHorizontal: 24, paddingTop: 14, gap: 18, backgroundColor: color.bg.canvas },
  welcome: { marginTop: -33, borderTopLeftRadius: 32, borderTopRightRadius: 32, paddingTop: 26 },
  compact: { gap: 8, paddingTop: 8 },
  mail: { width: 74, height: 74, borderRadius: 23, backgroundColor: color.action.secondaryBg, alignItems: 'center', justifyContent: 'center' },
});
