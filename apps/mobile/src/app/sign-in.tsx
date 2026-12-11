import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { FadeInDown, FadeInRight, ReduceMotion } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ApiError, describeError } from '@/api/errors';
import { normalizeEmail, useSession } from '@/auth/session';
import { apiConfigured } from '@/config';
import { CodeInput, codeLength } from '@/features/auth/CodeInput';
import { useSyncState } from '@/offline/DataProvider';
import { Banner, Button, color, haptics, radius, space, Text, TextField } from '@/ui';

const resendSeconds = 30;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function SignIn() {
  const { requestCode, verifyCode, state } = useSession();
  const sync = useSyncState();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shake, setShake] = useState(0);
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
    const address = normalizeEmail(email);
    if (!emailPattern.test(address)) {
      setError('Enter the email address your company invited.');
      haptics.error();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await requestCode(address);
      haptics.success();
      setStep('code');
      setCode('');
      setCooldown(resendSeconds);
    } catch (e) {
      setError(describeError(e));
      haptics.error();
    } finally {
      setBusy(false);
    }
  }

  async function submit(value: string) {
    if (value.length !== codeLength || busy) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await verifyCode(email, value);
      haptics.success();
    } catch (e) {
      setError(e instanceof ApiError && e.status === 401 ? 'That code did not work. Check the newest email and try again.' : describeError(e));
      setShake((n) => n + 1);
      setCode('');
      haptics.error();
    } finally {
      setBusy(false);
    }
  }

  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.content, { paddingTop: insets.top + space.xxxl, paddingBottom: insets.bottom + space.xl }]}>
        <Animated.View entering={FadeInDown.duration(380).reduceMotion(ReduceMotion.System)} style={styles.brand}>
          {/* Decorative. expo-image's web <img> takes its alt from accessibilityLabel, not alt. */}
          <Image source={require('../../assets/brand-mark.png')} style={styles.mark} accessibilityLabel="" accessibilityIgnoresInvertColors accessible={false} />
          <Text variant="title3" style={styles.wordmark}>
            DuctDelta
          </Text>
        </Animated.View>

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
          <Animated.View key="email" entering={FadeInDown.duration(320).delay(60).reduceMotion(ReduceMotion.System)} style={styles.step}>
            {height >= 620 ? <Image source={require('../../assets/roof-walk.jpg')} style={styles.photo} contentFit="cover" accessible={false} accessibilityLabel="" /> : null}
            <View style={styles.copy}>
              <Text variant="display" accessibilityRole="header">
                Sign in
              </Text>
              <Text variant="body" tone="secondary">
                Enter your work email to receive a 6-digit sign-in code.
              </Text>
            </View>
            <TextField
              label="Work email"
              testID="email"
              value={email}
              onChangeText={(text) => {
                setEmail(text);
                setError(null);
              }}
              onSubmitEditing={sendCode}
              placeholder="you@company.com"
              keyboardType="email-address"
              inputMode="email"
              textContentType="emailAddress"
              autoComplete="email"
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="send"
              error={error}
            />
            <Button label="Email me a code" size="large" block loading={busy} onPress={sendCode} testID="send-code" disabled={!email.trim()} />
          </Animated.View>
        ) : (
          <Animated.View key="code" entering={FadeInRight.duration(320).reduceMotion(ReduceMotion.System)} style={styles.step}>
            <View style={styles.copy}>
              <Text variant="display" accessibilityRole="header">
                Check your email
              </Text>
              <Text variant="body" tone="secondary">
                Enter the 6-digit code sent to{' '}
                <Text variant="bodyStrong" tone="primary">
                  {normalizeEmail(email)}
                </Text>
                .
              </Text>
            </View>
            <CodeInput value={code} onChange={setCode} onComplete={submit} error={!!error} shakeKey={shake} testID="code" />
            {error ? (
              <Text variant="callout" tone="danger" accessibilityLiveRegion="assertive">
                {error}
              </Text>
            ) : null}
            <Button label="Sign in" size="large" block loading={busy} disabled={code.length !== codeLength} onPress={() => submit(code)} testID="verify" />
            <View style={styles.links}>
              <Button
                label={cooldown > 0 ? `Resend code in ${cooldown}s` : 'Resend code'}
                variant="quiet"
                disabled={cooldown > 0 || busy}
                onPress={sendCode}
              />
              <Button
                label="Use a different email"
                variant="quiet"
                onPress={() => {
                  setStep('email');
                  setError(null);
                  setCode('');
                }}
              />
            </View>
          </Animated.View>
        )}
        <View style={styles.spacer} />
        <Text variant="footnote" tone="muted" align="center">
          Having trouble? Your admin can resend your invite from the DuctDelta workspace.
        </Text>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg.canvas },
  content: { flexGrow: 1, paddingHorizontal: space.xxl, gap: space.xl, width: '100%', maxWidth: 520, alignSelf: 'center' },
  brand: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  mark: { width: 44, height: 44, borderRadius: 12 },
  wordmark: { letterSpacing: -0.3 },
  step: { gap: space.xl },
  photo: { width: '100%', aspectRatio: 2.35, maxHeight: 190, borderRadius: radius.card },
  copy: { gap: space.sm },
  links: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: space.sm },
  spacer: { flex: 1 },
});
