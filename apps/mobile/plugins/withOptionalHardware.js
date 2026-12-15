const { withAndroidManifest } = require('expo/config-plugins');

// Camera, audio and network permissions can imply required hardware in
// Google Play. Phones without it can still type, pick photos and use data.
module.exports = function withOptionalHardware(config) {
  return withAndroidManifest(config, android => {
    const features = android.modResults.manifest['uses-feature'] ??= [];
    for (const hardware of ['camera', 'camera.autofocus', 'microphone', 'wifi']) {
      const name = 'android.hardware.' + hardware;
      const feature = features.find(item => item.$['android:name'] === name);
      if (feature) feature.$['android:required'] = 'false';
      else features.push({ $: { 'android:name': name, 'android:required': 'false' } });
    }
    return android;
  });
};
