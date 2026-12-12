import '@/features/capture/preview.css';

import { focusManager, onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useFonts } from 'expo-font';
import { router, Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { AppState, Image, KeyboardAvoidingView, Platform, useWindowDimensions, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ApiError, ContractError, shortRateLimit } from '@/api/errors';
import { useSession } from '@/auth/session';
import { DataProvider } from '@/offline/DataProvider';
import { onlineNow, subscribeNetwork } from '@/offline/network';
import { color, EmptyState, IconButton, iconFont, Loading, Screen, Text, touch, type } from '@/ui';
import { ToastProvider } from '@/ui/ToastProvider';
import { useWorkCalendar, WorkTimeContext } from '@/ui/useWorkTime';

void SplashScreen.preventAutoHideAsync().catch(() => undefined);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Query functions fall back to the on-device cache themselves.
      networkMode: 'always',
      staleTime: 20_000,
      retry: (failures, error) => {
        // The API asks for one second when a burst of reads fills its bucket.
        // Query's default backoff waits one second, then two.
        if (shortRateLimit(error)) return failures < 2;
        if (error instanceof ContractError || (error instanceof ApiError && error.status < 500)) {
          return false;
        }
        return failures < 2;
      },
    },
    mutations: { networkMode: 'always' },
  },
});

if (Platform.OS !== 'web') {
  onlineManager.setEventListener((setOnline) => {
    const unsubscribe = subscribeNetwork(setOnline);
    setOnline(onlineNow());
    return unsubscribe;
  });
  focusManager.setEventListener((handleFocus) => {
    const subscription = AppState.addEventListener('change', (state) => handleFocus(state === 'active'));
    return () => subscription.remove();
  });
}

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    ...iconFont,
    'Geist-400': require('../../assets/fonts/Geist-Regular.ttf'),
    'Geist-500': require('../../assets/fonts/Geist-Medium.ttf'),
    'Geist-600': require('../../assets/fonts/Geist-SemiBold.ttf'),
    'GeistMono-500': require('../../assets/fonts/GeistMono-Medium.ttf'),
  });
  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: color.bg.canvas }}>
      <SafeAreaProvider>
        <QueryClientProvider client={queryClient}>
          <DataProvider>
            <ToastProvider>
              {/* Android can lay the whole activity behind the keyboard in edge-to-edge mode.
                  Measure at the window origin so native stack headers don't skew the offset. */}
              <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'android' ? 'padding' : undefined}>
                <RootNavigator ready={fontsLoaded || !!fontError} />
              </KeyboardAvoidingView>
            </ToastProvider>
          </DataProvider>
        </QueryClientProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

// On web, the default centred title can cover part of the Back button.
function WebHeaderTitle({ children }: { children: string }) {
  const { width } = useWindowDimensions();
  const maxWidth = Math.max(0, width - 2 * (touch.min + 12));
  return (
    <Text variant="headline" chrome accessibilityRole="header" align="center" numberOfLines={1} style={{ maxWidth }}>
      {children}
    </Text>
  );
}

function RootNavigator({ ready }: { ready: boolean }) {
  const { state, upgradeRequired, retryStorage } = useSession();
  const calendar = useWorkCalendar(state.status === 'signedIn' ? state.tenant.time_zone : 'UTC');
  const loaded = ready && state.status !== 'loading';
  useEffect(() => {
    if (loaded) {
      void SplashScreen.hideAsync().catch(() => undefined);
    }
  }, [loaded]);
  if (!loaded) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: color.action.primary }}>
        <StatusBar style="light" />
        <Image source={require('../../assets/splash-icon.png')} style={{ width: 210, height: 210 }} accessibilityLabel="DuctDelta Field service" />
      </View>
    );
  }
  if (state.status === 'cleaningUp') return <Loading label="Signing out" />;
  if (state.status === 'cleanupFailed' || state.status === 'restoreFailed') {
    const leaving = state.status === 'cleanupFailed';
    return (
      <Screen scrollLabel="Account recovery">
        <EmptyState icon="lock-outline"
          title={leaving ? 'Couldn’t finish signing out' : 'Couldn’t open your sign-in'}
          message={leaving
            ? 'Keep this phone with you. Unlock it and check for free space, then try again before handing it over.'
            : 'Unlock this phone and try again. Keep the app installed to protect unsent work.'}
          actionLabel="Try again" onAction={() => void retryStorage()} />
      </Screen>
    );
  }
  const signedIn = state.status === 'signedIn';
  return (
    <WorkTimeContext.Provider value={calendar}>
      <StatusBar style="dark" />
      <Stack
        screenOptions={({ navigation }) => ({
          // Preserve native back gestures and buttons. A direct link has
          // no previous screen. Web also needs an icon bundled for offline use.
          headerLeft: Platform.OS === 'web' || !navigation.canGoBack() ? ({ canGoBack }) => (
            <IconButton icon="arrow-left" label={canGoBack ? 'Back' : 'Return to workday'}
              onPress={() => canGoBack && router.canGoBack() ? router.back() : router.replace('/')} />
          ) : undefined,
          headerTintColor: color.text.primary,
          headerTitle: Platform.OS === 'web' ? WebHeaderTitle : undefined,
          headerTitleAlign: 'center',
          headerTitleStyle: { ...type.headline, color: color.text.primary },
          headerShadowVisible: false,
          headerStyle: { backgroundColor: color.bg.canvas },
          headerBackButtonDisplayMode: 'minimal',
          contentStyle: { backgroundColor: color.bg.canvas },
        })}
      >
        <Stack.Protected guard={upgradeRequired}>
          <Stack.Screen name="update" options={{ headerShown: false, gestureEnabled: false }} />
        </Stack.Protected>
        <Stack.Protected guard={!upgradeRequired && !signedIn}>
          <Stack.Screen name="sign-in" options={{ headerShown: false }} />
        </Stack.Protected>
        <Stack.Protected guard={!upgradeRequired && signedIn}>
          <Stack.Screen name="(tabs)" options={{ headerShown: false, title: 'Jobs' }} />
          <Stack.Screen name="+not-found" options={{ headerShown: false }} />
          <Stack.Screen name="find-job" options={{ headerShown: false }} />
          <Stack.Screen name="job/new" options={{ presentation: 'modal', title: 'New job' }} />
          <Stack.Screen name="job/[id]/index" options={{ title: '' }} />
          <Stack.Screen name="job/[id]/identify" options={{ headerShown: false, presentation: 'fullScreenModal' }} />
          <Stack.Screen name="job/[id]/start" options={{ presentation: 'modal', title: 'Start diagnosis' }} />
          <Stack.Screen name="job/[id]/close" options={{ title: 'Close job' }} />
          <Stack.Screen name="session/[id]/index" options={{ title: '' }} />
          <Stack.Screen name="session/[id]/close" options={{ title: 'Close out' }} />
          <Stack.Screen name="fix/[id]" options={{ title: 'Fix record' }} />
          <Stack.Screen name="asset/[id]" options={{ title: 'Unit' }} />
          <Stack.Screen name="manual/[id]" options={{ title: 'Service manual' }} />
          <Stack.Screen name="page/[id]" options={{ headerShown: false }} />
          <Stack.Screen name="sync/attention" options={{ headerShown: false }} />
          <Stack.Screen name="sync/index" options={{ headerShown: false }} />
          <Stack.Screen name="history" options={{ headerShown: false }} />
          <Stack.Screen name="profile/drafts" options={{ headerShown: false }} />
          <Stack.Screen name="profile/devices" options={{ headerShown: false }} />
          <Stack.Screen name="profile/about" options={{ headerShown: false }} />
          <Stack.Screen name="profile/sign-out" options={{ headerShown: false }} />
        </Stack.Protected>
      </Stack>
    </WorkTimeContext.Provider>
  );
}
