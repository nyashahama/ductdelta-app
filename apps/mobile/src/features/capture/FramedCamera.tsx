import type { PermissionResponse } from 'expo';
import { useCameraPermissions } from 'expo-camera';
import { useIsFocused } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Platform, ScrollView, StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSequence, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { captureText, commonText } from '@/messages';
import { deleteFiles } from '@/offline/files';
import { useAppActive } from '@/offline/appState';
import { Button, color, haptics, Icon, IconButton, ListRow, PressableScale, Screen, space, Text, type IconName } from '@/ui';

import { CameraPreview, type PhotoCamera } from './CameraPreview';
import { pickPhoto, preparePhoto, type CapturedPhoto } from './photo';

type PreviewStatus = 'opening' | 'slow' | 'ready' | 'failed';

type Props = {
  title: string;
  hint: string;
  detail?: string;
  /** Width over height of the framing guide. */
  aspect?: number;
  onCaptured: (photo: CapturedPhoto) => void;
  onManual?: () => void;
  manualLabel?: string;
  layout?: 'nameplate';
  onClose: () => void;
};

// Read access without prompting. A slow or unavailable permission service
// must not prevent choosing an existing photo or entering the details.
function useCameraAccess(visible: boolean) {
  const [, request, check] = useCameraPermissions({ get: false });
  const [permission, setPermission] = useState<PermissionResponse | null>();
  const checking = useRef<symbol | null>(null);
  const requesting = useRef(false);
  const [waiting, setWaiting] = useState(false);

  useEffect(() => {
    if (!visible || requesting.current) return;
    const attempt = Symbol();
    checking.current = attempt;
    const timer = setTimeout(() => {
      if (checking.current === attempt) setPermission(current => current ?? null);
    }, 1500);
    function finish(result: PermissionResponse | null) {
      clearTimeout(timer);
      if (checking.current === attempt) setPermission(result);
    }
    void check().then(finish, () => finish(null));
    return () => {
      checking.current = null;
      clearTimeout(timer);
    };
  }, [visible, check]);

  async function requestPermission() {
    if (requesting.current) return;
    requesting.current = true;
    setWaiting(true);
    // An older check can return a stale denial after this explicit grant.
    checking.current = null;
    try {
      const result = await request();
      setPermission(result);
      return result;
    } finally {
      requesting.current = false;
      setWaiting(false);
    }
  }
  return { permission, requestPermission, waiting };
}

/** Full-screen capture with a framing guide, torch and library fallback. */
export function FramedCamera({ title, hint, detail, aspect = 1.5, onCaptured, onManual: manual, manualLabel = captureText.typeInstead, layout, onClose: close }: Props) {
  const insets = useSafeAreaInsets();
  const camera = useRef<PhotoCamera>(null);
  const focused = useIsFocused();
  const foreground = useAppActive();
  const [selection, setSelection] = useState<'camera' | 'slowShot' | 'library' | null>(null);
  const busy = selection !== null;
  const visible = focused && foreground && selection !== 'library';
  // A driver can take several seconds to deliver a valid shot. Let the
  // technician decide when to give up on it instead of dropping it on a timer.
  useEffect(() => {
    if (selection !== 'camera') return;
    const timer = setTimeout(() => setSelection(current => current === 'camera' ? 'slowShot' : current), 8000);
    return () => clearTimeout(timer);
  }, [selection]);
  const { permission, requestPermission, waiting } = useCameraAccess(visible);
  const [{ attempt, status }, setPreview] = useState<{ attempt: number; status: PreviewStatus }>({ attempt: 0, status: 'opening' });
  const ready = status === 'ready';
  const restart = () => setPreview(current => ({ attempt: current.attempt + 1, status: 'opening' }));
  // A previous camera may finish opening after its replacement mounts.
  const updatePreview = useCallback((next: PreviewStatus) => {
    setPreview(current => {
      if (current.attempt !== attempt || current.status === next) return current;
      if (next === 'slow' && current.status !== 'opening') return current;
      return { attempt, status: next };
    });
  }, [attempt]);
  const mountError = useCallback(() => updatePreview('failed'), [updatePreview]);
  const attachCamera = useCallback((instance: PhotoCamera | null) => {
    camera.current = instance;
    if (!instance) updatePreview('opening');
  }, [updatePreview]);
  useEffect(() => {
    if (!visible || !permission?.granted || status !== 'opening') return;
    // Some drivers start a stream without delivering a frame or an error.
    const timer = setTimeout(() => updatePreview('slow'), 8000);
    return () => clearTimeout(timer);
  }, [visible, permission?.granted, status, updatePreview]);
  const [torch, setTorch] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [help, setHelp] = useState(false);
  const nameplate = layout === 'nameplate';
  const flash = useSharedValue(0);
  const flashStyle = useAnimatedStyle(() => ({ opacity: flash.value }));

  async function allow() {
    setError(null);
    try {
      if (nativeSettings) {
        await Linking.openSettings();
        return;
      }
      const result = await requestPermission();
      if (result && !result.granted) {
        setError(Platform.OS === 'web' ? captureText.webPermission :
          captureText.denied);
      }
    } catch {
      setError(captureText.openFailed);
    }
  }

  const nativeSettings = Platform.OS !== 'web' && permission?.canAskAgain === false;
  const permissionAction = (
    <Button label={nativeSettings ? commonText.openSettings : captureText.allow} size="large" block
      loading={waiting} onPress={() => void allow()} testID="allow-camera" />
  );

  const selecting = useRef<symbol | null>(null);
  useEffect(() => () => {
    selecting.current = null;
    setSelection(null);
  }, [focused]);
  function cancelShot() {
    selecting.current = null;
    setSelection(null);
    setTorch(false);
    restart();
  }
  const onClose = () => { selecting.current = null; close(); };
  function onManual() { selecting.current = null; manual?.(); }

  async function choosePhoto(from: 'camera' | 'library', acquire: (attempt: symbol) => Promise<CapturedPhoto | null>) {
    if (!focused || selecting.current) return;
    const attempt = Symbol();
    selecting.current = attempt;
    setSelection(from);
    // Some Android pickers leave the activity visible. Release the camera
    // before opening the picker and while decoding the selected image.
    if (from === 'library') {
      restart();
      setTorch(false);
    }
    setError(null);
    try {
      const photo = await acquire(attempt);
      if (!photo) return;
      if (selecting.current === attempt) onCaptured(photo);
      else deleteFiles([photo.localUri]);
    } catch {
      if (selecting.current === attempt) {
        setError(from === 'library' ? captureText.chooseFailed : captureText.saveFailed);
        haptics.error();
      }
    } finally {
      if (selecting.current === attempt) {
        selecting.current = null;
        setSelection(null);
      }
    }
  }

  function capture() {
    const lens = camera.current;
    if (!lens || !ready) return;
    void choosePhoto('camera', async attempt => {
      haptics.firm();
      flash.set(withSequence(withTiming(0.85, { duration: 60 }), withTiming(0, { duration: 260 })));
      const shot = await lens.takePictureAsync({ quality: 1, exif: false });
      try {
        if (selecting.current !== attempt) return null;
        return await preparePhoto(shot.uri, shot.width, shot.height);
      } finally {
        // This is the camera's temporary original. Never delete a gallery source.
        if (Platform.OS !== 'web') deleteFiles([shot.uri]);
      }
    });
  }

  const library = () => choosePhoto('library', pickPhoto);

  // Android temporarily shows the privacy indicator even in full screen.
  const topInset = Platform.OS === 'android' ? Math.max(insets.top, space.xxl) : insets.top;
  const topBar = (
    <View style={[styles.topBar, { paddingTop: topInset + space.sm }]}>
      {focused && (Platform.OS === 'android' ? <StatusBar hidden style="dark" /> : <StatusBar style="light" />)}
      <IconButton icon={nameplate ? "arrow-left" : "close"} label={captureText.closeCamera} tone="inverse" onPress={onClose} testID="camera-close" />
      <Text variant="headline" tone="inverse" align="center" style={styles.title} chrome>
        {title}
      </Text>
      {nameplate ? (
        <IconButton icon="help-circle-outline" label={captureText.help} tone="inverse" onPress={() => setHelp((shown) => !shown)} />
      ) : permission?.granted && Platform.OS !== 'web' ? (
        <IconButton icon={torch ? 'flashlight' : 'flashlight-off'} label={torch ? captureText.torchOff : captureText.torchOn} tone="inverse" onPress={() => setTorch((t) => !t)} />
      ) : (
        <View style={styles.spacer48} />
      )}
    </View>
  );

  if (permission === undefined) {
    return (
      <View style={styles.root}>
        {topBar}
        <View style={styles.center}>
          <ActivityIndicator color={color.text.inverse} />
          <Text tone="inverse" align="center" accessibilityLiveRegion="polite">{captureText.checkingPermission}</Text>
        </View>
      </View>
    );
  }

  if (nameplate && !permission?.granted) {
    return (
      <View style={styles.nameplatePermissionRoot}>
        <View style={[styles.permissionHeader, { paddingTop: insets.top + space.sm }]}>
          <IconButton icon="arrow-left" label={captureText.closeCamera} onPress={onClose} testID="camera-close" />
          <Text variant="headline" align="center" style={styles.title} chrome>{title}</Text>
          <View style={styles.spacer48} />
        </View>
        <Screen topInset={false} footer={
          <>
            {permissionAction}
            {manual ? <Button label={manualLabel} variant="quiet" block onPress={onManual} testID="manual-entry" /> : null}
          </>
        }>
          <View style={styles.permissionBadge}><Icon name="camera-outline" size={28} tint={color.action.primary} /></View>
          <Text variant="display" accessibilityRole="header">{permission ? captureText.allowAccess : captureText.checkFailed}</Text>
          <Text variant="body" tone="secondary">{captureText.explain}</Text>
          <ListRow icon="image-multiple-outline" title={captureText.choose} onPress={() => void library()} />
          {error ? <Text variant="callout" tone="danger">{error}</Text> : null}
        </Screen>
      </View>
    );
  }

  if (!permission?.granted) {
    return (
      <View style={styles.root}>
        {topBar}
        <ScrollView contentContainerStyle={[styles.permission, { paddingBottom: insets.bottom + space.lg }]} bounces={false}>
          <View style={styles.permissionIcon}>
            <Icon name="camera-outline" size={40} tint={color.text.inverse} />
          </View>
          <Text variant="title2" tone="inverse" align="center">
            {permission ? captureText.allowCamera : captureText.checkFailed}
          </Text>
          <Text variant="body" tone="inverse" align="center" style={styles.soft}>
            {detail ?? captureText.attachFault}
          </Text>
          {error ? <Text variant="callout" tone="inverse" align="center">{error}</Text> : null}
          {permissionAction}
          <View style={styles.permissionLinks}>
            <DarkAction icon="image-multiple-outline" label={captureText.choose} onPress={library} />
            {manual ? <DarkAction icon="keyboard-outline" label={manualLabel} onPress={onManual} /> : null}
          </View>
        </ScrollView>
      </View>
    );
  }

  const preview = (
    <View style={StyleSheet.absoluteFill}>
      {visible && <CameraPreview
        key={attempt}
        ref={attachCamera}
        enableTorch={torch}
        onCameraReady={() => updatePreview('ready')}
        onMountError={mountError}
      />}
      {nameplate ? (
        <View style={styles.nameplateGuide} pointerEvents="none">
          <View style={[styles.nameplateFrame, { aspectRatio: aspect }]} />
        </View>
      ) : (
        <View style={StyleSheet.absoluteFill} pointerEvents="none">
          <View style={styles.mask} />
          <View style={styles.middle}>
            <View style={styles.maskSide} />
            <View style={[styles.frame, { aspectRatio: aspect }]}>
              <Corner style={styles.tl} />
              <Corner style={[styles.tr, { transform: [{ rotate: '90deg' }] }]} />
              <Corner style={[styles.br, { transform: [{ rotate: '180deg' }] }]} />
              <Corner style={[styles.bl, { transform: [{ rotate: '270deg' }] }]} />
            </View>
            <View style={styles.maskSide} />
          </View>
          <View style={[styles.mask, styles.maskBottom]} />
        </View>
      )}
      {visible && (selection === 'slowShot' || (!busy && !ready)) && (
        <View style={[StyleSheet.absoluteFill, styles.center]} pointerEvents="box-none">
          <View style={styles.preparing}>
            {selection === 'slowShot' ? (
              <>
                <Text accessibilityLiveRegion="polite" tone="inverse" chrome align="center">{captureText.slowShot}</Text>
                <Button label={captureText.cancelShot} onPress={cancelShot} />
              </>
            ) : status === 'failed' || status === 'slow' ? (
              <>
                <Text accessibilityLiveRegion="polite" tone="inverse" align="center">
                  {status === 'failed' ? captureText.unavailable : captureText.waiting}
                </Text>
                <Button label={captureText.retry} onPress={restart} />
              </>
            ) : (
              <>
                <ActivityIndicator color={color.text.inverse} />
                <Text accessibilityLiveRegion="polite" tone="inverse" align="center">{captureText.opening}</Text>
              </>
            )}
          </View>
        </View>
      )}
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.flash, flashStyle]} />
    </View>
  );

  const shutter = (
    <PressableScale
      onPress={capture}
      disabled={busy || !ready}
      depth={0.92}
      accessibilityRole="button"
      accessibilityLabel={captureText.takePhoto}
      accessibilityState={{ disabled: busy || !ready, busy }}
      style={[styles.shutter, nameplate && styles.nameplateShutterRing]}
      testID="shutter"
    >
      <View style={[styles.shutterInner, nameplate && styles.nameplateShutterButton, (busy || !ready) && styles.shutterBusy]}>{busy ? <ActivityIndicator color={color.action.primary} /> : null}</View>
    </PressableScale>
  );

  if (nameplate) {
    return (
      <View style={styles.root}>
        {topBar}
        <View style={styles.preview}>{preview}</View>
        <View style={[styles.nameplateControls, { paddingBottom: insets.bottom + space.md }]}>
          <Text variant="subhead" tone="inverse" align="center" chrome>{error ?? (help ? captureText.avoidGlare : hint)}</Text>
          <View style={styles.nameplateShutter}>
            <IconButton icon="image-multiple-outline" label={commonText.photos} disabled={busy} tone="inverse" onPress={() => void library()} />
            {shutter}
            {Platform.OS === 'web' ? <View style={styles.spacer48} /> :
              <IconButton icon={torch ? 'flashlight' : 'flashlight-off'} label={torch ? captureText.torchOff : captureText.torchOn} tone="inverse" onPress={() => setTorch((t) => !t)} />}
          </View>
          {manual ? (
            <PressableScale style={styles.nameplateManual} accessibilityLabel={manualLabel} accessibilityRole="button" testID="manual-entry" onPress={onManual}>
              <Text variant="bodyStrong" tone="inverse" align="center" chrome>{manualLabel}</Text>
            </PressableScale>
          ) : null}
        </View>
      </View>
    );
  }

  return (
    <View style={styles.root}>
      {topBar}
      <Text variant="subhead" tone="inverse" align="center" style={styles.hint} chrome numberOfLines={3} accessibilityLiveRegion="polite">
        {error ?? hint}
      </Text>
      <View style={styles.preview}>{preview}</View>

      <View style={[styles.bottomBar, { paddingBottom: insets.bottom + space.lg }]}>
        <DarkAction icon="image-multiple-outline" label={commonText.photos} disabled={busy} onPress={library} />
        {shutter}
        {manual ? <DarkAction icon="keyboard-outline" label={manualLabel} onPress={onManual} testID="manual-entry" /> : <View style={styles.actionSpace} />}
      </View>
    </View>
  );
}

function Corner({ style }: { style: object }) {
  return (
    <View style={[styles.corner, style]}>
      <View style={styles.cornerH} />
      <View style={styles.cornerV} />
    </View>
  );
}

function DarkAction({ icon, label, onPress, testID, disabled = false }: { icon: IconName; label: string; onPress: () => void; testID?: string; disabled?: boolean }) {
  return (
    <PressableScale onPress={onPress} accessibilityRole="button" accessibilityLabel={label} disabled={disabled}
      accessibilityState={{ disabled }} style={[styles.darkAction, disabled && styles.disabled]} testID={testID}>
      <View style={styles.darkIcon}>
        <Icon name={icon} size={24} tint={color.text.inverse} />
      </View>
      <Text variant="footnote" tone="inverse" chrome align="center">
        {label}
      </Text>
    </PressableScale>
  );
}

const veil = 'rgba(8, 14, 11, 0.62)';
const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.offline.bg },
  preparing: { borderRadius: 18, padding: space.md, gap: space.sm, backgroundColor: color.offline.bg },
  nameplatePermissionRoot: { flex: 1, backgroundColor: color.bg.canvas },
  permissionHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: space.md },
  permissionBadge: { width: 64, height: 64, backgroundColor: color.info.bg, alignItems: 'center', justifyContent: 'center', borderRadius: 16 },
  title: { flex: 1 },
  preview: { flex: 1, justifyContent: 'center', overflow: 'hidden' },
  nameplateGuide: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 26 },
  nameplateFrame: { width: '100%', maxHeight: '84%', borderColor: '#FFFFFF', borderWidth: 1, borderRadius: 18 },
  nameplateControls: { paddingTop: 24, alignItems: 'center', gap: space.md },
  nameplateShutter: { width: '100%', maxWidth: 340, flexDirection: 'row', justifyContent: 'space-evenly', alignItems: 'center' },
  nameplateShutterRing: { borderWidth: 1, width: 78, height: 78 },
  nameplateShutterButton: { width: 66, height: 66, borderRadius: 33 },
  nameplateManual: { justifyContent: 'center', minHeight: 48, paddingHorizontal: space.lg },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.md, padding: space.md },
  topBar: { paddingBottom: space.sm, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: space.md },
  spacer48: { width: 48 },
  actionSpace: { flex: 1 },
  mask: { flex: 1, backgroundColor: veil },
  maskBottom: { flex: 1.35 },
  middle: { flexDirection: 'row' },
  maskSide: { width: space.xl, backgroundColor: veil },
  frame: { flex: 1, borderRadius: 18 },
  corner: { position: 'absolute', width: 34, height: 34 },
  cornerH: { position: 'absolute', top: 0, left: 0, width: 34, height: 5, borderRadius: 3, backgroundColor: '#FFFFFF' },
  cornerV: { position: 'absolute', top: 0, left: 0, width: 5, height: 34, borderRadius: 3, backgroundColor: '#FFFFFF' },
  tl: { top: -2, left: -2 },
  tr: { top: -2, right: -2 },
  br: { bottom: -2, right: -2 },
  bl: { bottom: -2, left: -2 },
  flash: { backgroundColor: '#FFFFFF' },
  hint: { paddingHorizontal: space.xl, paddingBottom: space.md },
  soft: { opacity: 0.86 },
  disabled: { opacity: 0.5 },
  bottomBar: {
    paddingHorizontal: space.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingTop: space.xl,
  },
  shutter: { width: 80, height: 80, borderRadius: 40, borderWidth: 5, borderColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' },
  shutterInner: { width: 62, height: 62, borderRadius: 31, backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' },
  shutterBusy: { opacity: 0.7 },
  darkAction: { flex: 1, alignItems: 'center', gap: space.xs, minHeight: 64 },
  darkIcon: { width: 48, height: 48, borderRadius: 24, backgroundColor: 'rgba(255,255,255,0.16)', alignItems: 'center', justifyContent: 'center' },
  permission: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: space.xxl, gap: space.lg },
  permissionIcon: {
    alignSelf: 'center',
    width: 88,
    height: 88,
    borderRadius: 28,
    backgroundColor: 'rgba(255,255,255,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  permissionLinks: { flexDirection: 'row', justifyContent: 'center', gap: space.xxl, paddingTop: space.md },
});
