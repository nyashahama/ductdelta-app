import { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, KeyboardAvoidingView, Linking, Platform, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ApiError, describeError, NetworkError } from '@/api/errors';
import { normalizeEmail, useSession } from '@/auth/session';
import { apiConfigured } from '@/config';
import { CodeField } from '@/features/auth/CodeField';
import { commonText, signInText } from '@/messages';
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
  if (error instanceof NetworkError) return { message, brief: error.timedOut ? commonText.timedOut : commonText.noConnection };
  return { message };
}

export default function SignIn() {
  const { requestCode, verifyCode, state } = useSession();
  const insets = useSafeAreaInsets();
  const { width, height, fontScale } = useWindowDimensions();
  const submitting = useRef(false);
  const keyboardOpen = useKeyboardOpen();
  const available = (height - insets.top - insets.bottom) / fontScale;
  const narrow = width / fontScale < 200;
  const shortCode = keyboardOpen && (available < 420 || width / fontScale < 292);
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState(process.env.EXPO_PUBLIC_PREVIEW_EMAIL ?? '');
  const [code, setCode] = useState('');
  const [help, setHelp] = useState(false);
  const [mailFailed, setMailFailed] = useState(false);
  const [artFailed, setArtFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<SignInError | null>(null);
  const [retry, setRetry] = useState(false);
  const address = normalizeEmail(email);
  // Requesting a code and verifying it have separate limits.
  const [cooldown, setCooldown] = useRetryDelay(address);
  const [verifyWait, setVerifyWait] = useRetryDelay(address);

  const reason = state.status === 'signedOut' ? state.reason : null;
  const title = reason === 'serverChanged' ? signInText.serverChanged : reason === 'expired' ? signInText.again : signInText.welcome;
  const guidance = reason === 'serverChanged'
    ? signInText.restoreServer
    : reason === 'expired' ? signInText.sessionEnded
      : signInText.requestCode;

  async function sendCode() {
    if (submitting.current || cooldown) return;
    if (!emailPattern.test(address)) {
      setError({ message: signInText.enterInvitedEmail, brief: signInText.invalidEmail });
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
        setError({ message: signInText.requestLimit, brief: signInText.triesLimit });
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
        setError({ message: signInText.attemptLimit });
      } else if (rejected) {
        setError({ message: signInText.rejected, brief: signInText.latest });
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

  const verifyLabel = verifyWait
    ? commonText.retryIn(waitLabel(verifyWait))
    : retry ? signInText.retry : signInText.verify;
  const codeInHeader = keyboardOpen || available < 540;
  const compactCode = step === 'code' && (codeInHeader || height < 700 || available < 640);
  const compactEmail = step === 'email' && available < (keyboardOpen ? 640 : 510);
  const fieldOnly = compactEmail && keyboardOpen && apiConfigured;
  const feedback = (step === 'email' ? fieldOnly : shortCode) && error?.brief ? error.brief : error?.message;
  const resendIn = shortCode ? signInText.shortResendIn : signInText.resendIn;
  const resendLabel = cooldown ? resendIn(waitLabel(cooldown)) : signInText.resend;
  const welcome = !artFailed && step === 'email' && (!reason || reason === 'signedOut') && apiConfigured && !keyboardOpen && !compactEmail;
  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      {step === 'code' && (
        <TopBar title={shortCode ? signInText.emailCode : codeInHeader ? signInText.checkEmail : signInText.title}
          backLabel={keyboardOpen ? signInText.changeEmail : commonText.back} onBack={changeEmail} />
      )}
      <ScrollView style={[styles.root, step === 'email' && !welcome && { marginTop: insets.top }]} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
        {welcome && <Photo kind="unit" onUnavailable={() => setArtFailed(true)} style={{ height: Math.max(114, Math.min(398, height - 476)) }} />}
        <View style={[
          styles.panel, narrow && styles.narrow, (compactCode || compactEmail) && styles.compact,
          { paddingBottom: keyboardOpen ? 16 : insets.bottom + 20 },
          welcome ? styles.welcome : step === 'email' && { paddingTop: keyboardOpen ? 12 : compactEmail ? 20 : 36 },
        ]}>
          {step === 'email' ? <>
            {!keyboardOpen && <Wordmark />}
            {!fieldOnly && <Text variant={compactEmail ? 'title2' : 'display'} accessibilityRole="header">
              {!apiConfigured ? signInText.setupIncomplete : title}
            </Text>}
            {!apiConfigured ? (
              <Banner tone="danger" title={signInText.noServer}>
                {signInText.updateBuild}
              </Banner>
            ) : <>
              {fieldOnly ? null : reason === 'unconfirmed' && !keyboardOpen ? (
                <Banner tone="unverified" title={signInText.signedOutLocally}>
                  {signInText.checkDevices}
                </Banner>
              ) : <Text tone="secondary">{guidance}</Text>}
              <TextField label={signInText.workEmail} testID="email" value={email}
                onChangeText={(value) => { setEmail(value); setError(null); }}
                onSubmitEditing={() => { if (!cooldown) void sendCode(); }}
                placeholder={narrow ? signInText.shortPlaceholder : signInText.placeholder} keyboardType="email-address" inputMode="email"
                textContentType="emailAddress" autoComplete="email" autoCapitalize="none" autoCorrect={false}
                returnKeyType="send" editable={!busy} error={feedback} />
              <Button label={cooldown ? commonText.retryIn(waitLabel(cooldown)) : signInText.send} size="large" block
                loading={busy} onPress={sendCode} testID="send-code" disabled={!email.trim() || !!cooldown} />
            </>}
          </> : <>
            {!compactCode && <View style={styles.mail}><Icon name="email-outline" size={34} tint={color.action.primary} /></View>}
            {!codeInHeader && <Text variant={compactCode ? 'title1' : 'display'} accessibilityRole="header">{signInText.checkEmail}</Text>}
            <View style={{ gap: 3 }}>
              <Text variant="bodyStrong" selectable>{address}</Text>
              {!codeInHeader && <Text tone="secondary">{signInText.codeOnTheWay}</Text>}
            </View>
            <CodeField value={code} busy={busy} error={!!error} onChange={digits => {
              setCode(digits);
              setError(null);
              setRetry(false);
              if (digits.length === 6) void submit(digits);
            }} />
            {error ? <Text accessibilityLiveRegion="polite" tone="danger">{feedback}</Text>
              : <Text tone="secondary">{shortCode ? signInText.shortExpiry : signInText.expiry}</Text>}
            {!keyboardOpen && <ListRow title={signInText.changeEmail} icon="square-edit-outline" onPress={busy ? undefined : changeEmail} />}
            {!keyboardOpen && <View style={{ flex: 1 }} />}
            {(!keyboardOpen || code.length === 6 || !!verifyWait) && (
              <Button label={verifyLabel} size="large" block
                loading={busy} disabled={code.length !== 6 || !!verifyWait} onPress={() => void submit(code)} />
            )}
            <Button label={resendLabel}
              variant="quiet" disabled={busy || !!cooldown} onPress={sendCode} />
          </>}
          {!keyboardOpen && apiConfigured && <>
            <Button label={signInText.needHelp} variant="quiet" onPress={() => setHelp(!help)} />
            {help && <>
              <Text variant="callout">{signInText.help}</Text>
              <Button label={signInText.emailAdmin} variant="secondary" onPress={() => {
                setMailFailed(false);
                void Linking.openURL(`mailto:?subject=${encodeURIComponent(signInText.inviteSubject)}&body=${encodeURIComponent(signInText.inviteBody)}`)
                  .catch(() => setMailFailed(true));
              }} />
              {mailFailed && <Text tone="danger">{signInText.mailFailed}</Text>}
            </>}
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
  narrow: { paddingHorizontal: 16 },
  compact: { gap: 8, paddingTop: 8 },
  mail: { width: 74, height: 74, borderRadius: 23, backgroundColor: color.action.secondaryBg, alignItems: 'center', justifyContent: 'center' },
});
