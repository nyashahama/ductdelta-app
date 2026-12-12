import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

type NativeOutput = {
  ios: { infoPlist: Record<string, unknown> };
  android: { manifest: { manifest: { application: { $: Record<string, string> }[]; 'uses-permission': { $: Record<string, string> }[] } } };
};

// Expo Go has its own permissions. A plugin can remove a permission requested
// by another plugin, so exercise their combined output for a standalone build.
it('allows foreground camera and voice capture without requesting location or background recording', () => {
  const config = execFileSync(process.execPath, [require.resolve('expo/bin/cli'), 'config', '--type', 'introspect', '--json'], {
    cwd: join(__dirname, '..'), encoding: 'utf8', timeout: 30_000, maxBuffer: 8 * 1024 * 1024,
  });
  const { ios, android }: NativeOutput = JSON.parse(config)._internal.modResults;
  // SQLite contains saved jobs and media. SecureStore excludes only its own files.
  expect(android.manifest.manifest.application[0]?.$['android:allowBackup']).toBe('false');
  const permissions = android.manifest.manifest['uses-permission']
    .filter(entry => entry.$['tools:node'] !== 'remove')
    .map(entry => entry.$['android:name']);
  expect(permissions).toEqual(expect.arrayContaining(['android.permission.CAMERA', 'android.permission.RECORD_AUDIO']));
  expect(permissions).not.toContain('android.permission.FOREGROUND_SERVICE_MICROPHONE');
  expect(permissions).not.toContain('android.permission.SYSTEM_ALERT_WINDOW');
  // Imported photos come from the system picker. Captures stay in the app folder.
  expect(permissions.filter(name => name?.endsWith('_EXTERNAL_STORAGE'))).toEqual([]);
  expect(permissions.filter(name => name?.endsWith('_LOCATION'))).toEqual([]);
  for (const key of ['NSCameraUsageDescription', 'NSPhotoLibraryUsageDescription', 'NSMicrophoneUsageDescription']) {
    expect(ios.infoPlist[key]).toEqual(expect.stringMatching(/\S/));
  }
  expect(ios.infoPlist.UIBackgroundModes ?? []).not.toContain('audio');
}, 35_000);
