import { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ApiError, describeError, NetworkError } from '@/api/errors';
import { normalizeEmail, useSession } from '@/auth/session';
import { apiConfigured } from '@/config';
import { CodeField } from '@/features/auth/CodeField';
import { Photo } from '@/ui/Photo';
import { TopBar } from '@/ui/TopBar';
import { useKeyboardOpen } from '@/ui/useKeyboardOpen';
import { useRetryDelay, waitLabel } from '@/ui/useRetryDelay';
import { Wordmark } from '@/ui/Wordmark';
import { Banner, Button, color, haptics, Icon, ListRow, Text, TextField } from '@/ui';

const resendSeconds = 30;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type SignInError = { message: string; brief?: string };

function requestError(error: unknown): SignInError {
  const message = describeError(error);
  if (error instanceof NetworkError) return { message, brief: error.timedOut ? 'Timed out.' : 'No connection.' };
  return { message };
}

export default function SignIn() {
  const { requestCode, verifyCode, state } = useSession();
  const insets = useSafeAreaInsets();
  const { width, height, fontScale } = useWindowDimensions();
  const submitting = useRef(false);
  const keyboardOpen = useKeyboardOpen();
  const available = (height - insets.top - insets.bottom) / fontScale;
  const shortCode = keyboardOpen && (available < 420 || width / fontScale < 292);
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState(process.env.EXPO_PUBLIC_PREVIEW_EMAIL ?? '');
  const [code, setCode] = useState('');
  const [artFailed, setArtFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<SignInError | null>(null);
  const [retry, setRetry] = useState(false);
  const address = normalizeEmail(email);
  // Requesting a code and verifying it have separate limits.
  const [cooldown, setCooldown] = useRetryDelay(address);
  const [verifyWait, setVerifyWait] = useRetryDelay(address);

  const reason = state.status === 'signedOut' ? state.reason : null;
  const title = reason === 'serverChanged' ? 'Server changed' : reason === 'expired' ? 'Sign in again' : 'Welcome back';
  const guidance = reason === 'serverChanged'
    ? 'Keep this app installed. Ask your lead to restore the original server connection to finish earlier work.'
    : reason === 'expired' ? 'Your session ended. Sign in with the same account to continue your saved work.'
      : 'Enter your work email to receive a sign-in code.';

  async function sendCode() {
    if (submitting.current || cooldown) return;
    if (!emailPattern.test(address)) {
      setError({ message: 'Enter the email address your company invited.', brief: 'Invalid email.' });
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
        setError({ message: 'Too many code requests.', brief: 'Too many tries.' });
      } else setError(requestError(e));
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
        setError({ message: 'Too many attempts.' });
      } else if (rejected) {
        setError({ message: 'Enter the newest code sent to the address above.', brief: 'Try the latest code.' });
      } else setError(requestError(e));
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
  const codeInHeader = keyboardOpen || available < 540;
  const compactCode = step === 'code' && (codeInHeader || height < 700 || available < 640);
  const compactEmail = step === 'email' && available < (keyboardOpen ? 640 : 510);
  const fieldOnly = compactEmail && keyboardOpen && apiConfigured;
  const feedback = (step === 'email' ? fieldOnly : shortCode) && error?.brief ? error.brief : error?.message;
  const resendLabel = !cooldown ? 'Send a new code' : (shortCode ? 'Resend in ' : 'Send a new code in ') + waitLabel(cooldown);
  const welcome = !artFailed && step === 'email' && (!reason || reason === 'signedOut') && apiConfigured && !keyboardOpen && !compactEmail;
  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      {step === 'code' && <TopBar title={shortCode ? 'Email code' : codeInHeader ? 'Check your email' : 'Sign in'} backLabel={keyboardOpen ? 'Change email' : 'Back'} onBack={changeEmail} />}
      <ScrollView style={[styles.root, step === 'email' && !welcome && { marginTop: insets.top }]} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
        {welcome && <Photo kind="unit" onUnavailable={() => setArtFailed(true)} style={{ height: Math.max(114, Math.min(398, height - 476)) }} />}
        <View style={[styles.panel, (compactCode || compactEmail) && styles.compact, { paddingBottom: keyboardOpen ? 16 : insets.bottom + 20 }, welcome ? styles.welcome : step === 'email' && { paddingTop: keyboardOpen ? 12 : compactEmail ? 20 : 36 }]}>
          {step === 'email' ? <>
            {!keyboardOpen && <Wordmark />}
            {!fieldOnly && <Text variant={compactEmail ? 'title2' : 'display'} accessibilityRole="header">
              {!apiConfigured ? 'Setup incomplete' : title}
            </Text>}
            {!apiConfigured ? (
              <Banner tone="danger" title="No server address">
                This installation has no server address. Ask your administrator for a current build.
              </Banner>
            ) : <>
              {fieldOnly ? null : reason === 'unconfirmed' && !keyboardOpen ? (
                <Banner tone="unverified" title="Signed out on this phone">
                  The server could not confirm sign-out. Sign in again and check Signed-in devices in Profile.
                </Banner>
              ) : <Text tone="secondary">{guidance}</Text>}
              <TextField label="Work email" testID="email" value={email}
                onChangeText={(value) => { setEmail(value); setError(null); }}
                onSubmitEditing={() => { if (!cooldown) void sendCode(); }}
                placeholder={width / fontScale < 200 ? 'me@work.test' : 'you@company.com'} keyboardType="email-address" inputMode="email"
                textContentType="emailAddress" autoComplete="email" autoCapitalize="none" autoCorrect={false}
                returnKeyType="send" editable={!busy} error={feedback} />
              <Button label={cooldown ? 'Try again in ' + waitLabel(cooldown) : 'Send code'} size="large" block
                loading={busy} onPress={sendCode} testID="send-code" disabled={!email.trim() || !!cooldown} />
              {!keyboardOpen && !compactEmail && <Text variant="subhead" align="center" tone="secondary">Use your company account.</Text>}
            </>}
          </> : <>
            {!compactCode && <View style={styles.mail}><Icon name="email-outline" size={34} tint={color.action.primary} /></View>}
            {!codeInHeader && <Text variant={compactCode ? 'title1' : 'display'} accessibilityRole="header">Check your email</Text>}
            <View style={{ gap: 3 }}>
              <Text variant="bodyStrong" selectable>{address}</Text>
              {!codeInHeader && <Text tone="secondary">If that address has an account, a code is on its way.</Text>}
            </View>
            <CodeField value={code} busy={busy} error={!!error} onChange={digits => {
              setCode(digits);
              setError(null);
              setRetry(false);
              if (digits.length === 6) void submit(digits);
            }} />
            {error ? <Text accessibilityLiveRegion="polite" tone="danger">{feedback}</Text>
              : <Text tone="secondary">{shortCode ? 'Use within 10 min' : 'Enter the six digits within 10 minutes.'}</Text>}
            {!keyboardOpen && <ListRow title="Change email" icon="square-edit-outline" onPress={busy ? undefined : changeEmail} />}
            {!keyboardOpen && <View style={{ flex: 1 }} />}
            {(!keyboardOpen || code.length === 6 || !!verifyWait) && (
              <Button label={verifyLabel} size="large" block
                loading={busy} disabled={code.length !== 6 || !!verifyWait} onPress={() => void submit(code)} />
            )}
            <Button label={resendLabel}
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
