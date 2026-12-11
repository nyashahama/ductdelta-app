import { Image } from 'expo-image';
import { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ApiError, describeError } from '@/api/errors';
import { normalizeEmail, useSession } from '@/auth/session';
import { apiConfigured } from '@/config';
import { useSyncState } from '@/offline/DataProvider';
import { Banner, Button, color, haptics, space, Text, TextField } from '@/ui';

const resendSeconds = 30;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function SignIn() {
  const { requestCode, verifyCode, state } = useSession();
  const sync = useSyncState();
  const insets = useSafeAreaInsets();
  const submitting = useRef(false);
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState(process.env.EXPO_PUBLIC_PREVIEW_EMAIL ?? '');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(false);
  const [cooldown, setCooldown] = useState(0);

  useEffect(() => {
    if (cooldown <= 0) {
      return;
    }
    const timer = setTimeout(() => setCooldown((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  const unsent = sync.pending + sync.needsAttention;
  const expired = state.status === 'signedOut' && state.reason === 'expired';

  async function sendCode() {
    if (submitting.current) return;
    const address = normalizeEmail(email);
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
      setError(describeError(e));
      haptics.error();
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  async function submit(value: string) {
    if (value.length !== 6 || submitting.current) {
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
      setError(rejected ? 'Enter the newest code sent to the address above.' : describeError(e));
      setRetry(!rejected);
      if (rejected) setCode('');
      haptics.error();
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.content, { paddingTop: insets.top + space.xxxl, paddingBottom: insets.bottom + space.xl }]}>
        <View style={styles.brand}>
          <Image source={require('../../assets/brand-mark.png')} style={styles.mark} accessible={false} accessibilityLabel="" />
          <Text variant="headline">DuctDelta</Text>
        </View>
        {!apiConfigured ? (
          <Banner tone="danger" title="No server address">
            This build was made without EXPO_PUBLIC_API_URL. Ask your admin for a current build.
          </Banner>
        ) : null}
        {expired ? <Banner tone="info" title="Your session ended">Sign in again to keep working.</Banner> : null}
        {unsent > 0 ? (
          <Banner tone="offline" title={`${unsent} unsent ${unsent === 1 ? 'change' : 'changes'} saved on this phone`}>
            Sign in as the same person to send them.
          </Banner>
        ) : null}

        {step === 'email' ? (
          <View key="email" style={styles.step}>
            <View style={styles.copy}>
              <Text variant="display" accessibilityRole="header">Sign in</Text>
              <Text variant="body" tone="secondary">We’ll send a code to your work email.</Text>
            </View>
            <TextField
              label="Work email"
              testID="email"
              value={email}
              onChangeText={(value) => { setEmail(value); setError(null); }}
              onSubmitEditing={sendCode}
              placeholder="you@company.com"
              keyboardType="email-address"
              inputMode="email"
              textContentType="emailAddress"
              autoComplete="email"
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="send"
              editable={!busy}
              error={error}
            />
            <Button label="Email me a code" size="large" block loading={busy} onPress={sendCode} testID="send-code" disabled={!email.trim()} />
          </View>
        ) : (
          <View key="code" style={styles.step}>
            <View style={styles.copy}>
              <Text variant="display" accessibilityRole="header">Enter your code</Text>
              <Text variant="body" tone="secondary">We sent six digits to</Text>
              <Text variant="bodyStrong" selectable>{normalizeEmail(email)}</Text>
              <Button label="Change email" variant="quiet" disabled={busy} style={styles.changeEmail} onPress={() => {
                setStep('email');
                setCode('');
                setError(null);
                setRetry(false);
              }} />
            </View>
            <TextField
              label="Six-digit code"
              testID="code"
              value={code}
              onChangeText={(value) => {
                const digits = value.replace(/\D/g, '').slice(0, 6);
                setCode(digits);
                setError(null);
                setRetry(false);
                if (digits.length === 6) void submit(digits);
              }}
              autoFocus
              inputMode="numeric"
              keyboardType="number-pad"
              textContentType="oneTimeCode"
              autoComplete={Platform.OS === 'android' ? 'sms-otp' : 'one-time-code'}
              autoCorrect={false}
              editable={!busy}
              style={styles.digits}
              error={error}
            />
            {busy ? <Text accessibilityLiveRegion="polite" tone="secondary">Please wait…</Text> : null}
            {retry ? <Button label="Try sign-in again" onPress={() => void submit(code)} disabled={busy} /> : null}
            {cooldown ? (
              <Text variant="footnote" tone="muted">{`You can resend the code in ${cooldown}s.`}</Text>
            ) : <Button label="Resend code" variant="quiet" disabled={busy} onPress={sendCode} />}
          </View>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg.canvas },
  content: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: space.xxl, gap: space.xxl, width: '100%', maxWidth: 480, alignSelf: 'center' },
  brand: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  mark: { width: 32, height: 32, borderRadius: 8 },
  step: { gap: space.xxl },
  copy: { gap: space.xs },
  changeEmail: { alignSelf: 'flex-start', marginLeft: -space.sm },
  digits: { fontSize: 28, letterSpacing: 4, fontVariant: ['tabular-nums'] },
});
