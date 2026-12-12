import { useFocusEffect, usePathname } from 'expo-router';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ToastContext, type ToastDestination, type ToastTone } from './Feedback';
import { haptics } from './haptics';
import { Icon, type IconName } from './Icon';
import { Text } from './Text';
import { color, radius, shadow, space } from './tokens';

type ToastState = { message: string; tone: ToastTone; destination: ToastDestination } | null;

const InlineHost = createContext<((available: boolean) => void) | null>(null);
const Confirmation = createContext<string | null>(null);

/** Give a visible, focused header first use of its own space for a receipt. */
export function InlineConfirmation({ children }: { children: ReactNode }) {
  const register = useContext(InlineHost);
  const message = useContext(Confirmation);
  useFocusEffect(useCallback(() => {
    register?.(true);
    return () => register?.(false);
  }, [register]));
  if (!message) return children;
  return (
    <View style={styles.receipt} accessible accessibilityLabel={message} accessibilityLiveRegion="polite" accessibilityRole="alert">
      <Icon name="check-circle" size={20} tint={color.verified.text} />
      <Text variant="smallStrong" tone="verified" style={styles.toastText}>{message}</Text>
    </View>
  );
}

/** Short confirmations ("Copied", "Saved on this phone") clear of the action footer. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<ToastState>(null);
  const [inline, setInline] = useState(false);
  const insets = useSafeAreaInsets();
  const path = usePathname();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A confirmation must not cover the next screen's controls. Only carry
  // it across a route change when the action itself leaves the screen.
  const [previousPath, setPreviousPath] = useState(path);
  if (path !== previousPath) {
    setPreviousPath(path);
    if (toast) setToast(toast.destination === 'next' ? { ...toast, destination: 'current' } : null);
  }
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const show = useCallback((message: string, tone: ToastTone = 'success', destination: ToastDestination = 'current') => {
    if (timer.current) {
      clearTimeout(timer.current);
    }
    setToast({ message, tone, destination });
    if (tone === 'success') {
      haptics.success();
    } else if (tone === 'warning') {
      haptics.warning();
    }
    timer.current = setTimeout(() => setToast(null), 2600);
  }, []);
  const icon: Record<ToastTone, IconName> = { success: 'check-circle', info: 'information-outline', warning: 'alert-outline' };
  const receipt = inline && toast?.destination === 'current' && toast.tone === 'success' ? toast.message : null;
  return (
    <ToastContext.Provider value={show}>
      <InlineHost.Provider value={setInline}>
        <Confirmation.Provider value={receipt}>{children}</Confirmation.Provider>
      </InlineHost.Provider>
      {!receipt && toast?.destination === 'current' ? (
        <View
          pointerEvents="none"
          style={[styles.toast, { top: insets.top + space.sm }]}
          accessible
          accessibilityLabel={toast.message}
          accessibilityLiveRegion="polite"
          accessibilityRole="alert"
        >
          <Icon name={icon[toast.tone]} size={22} tint={toast.tone === 'warning' ? color.unverified.border : '#7EE2A8'} />
          <Text variant="bodyStrong" tone="inverse" style={styles.toastText}>
            {toast.message}
          </Text>
        </View>
      ) : null}
    </ToastContext.Provider>
  );
}

const styles = StyleSheet.create({
  toast: {
    position: 'absolute',
    alignSelf: 'center',
    maxWidth: '90%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    backgroundColor: color.offline.bg,
    borderRadius: radius.pill,
    paddingHorizontal: space.xl,
    paddingVertical: space.md,
    ...shadow.raised,
  },
  toastText: { flexShrink: 1 },
  receipt: {
    alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: space.sm,
    borderRadius: radius.button, padding: space.sm, backgroundColor: color.verified.bg,
  },
});
