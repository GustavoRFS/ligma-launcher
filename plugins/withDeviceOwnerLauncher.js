const { withAndroidManifest } = require('@expo/config-plugins');

module.exports = function withDeviceOwnerLauncher(config) {
  return withAndroidManifest(config, config => {
    const manifest = config.modResults.manifest;
    const application = manifest.application?.[0];
    if (!application) return config;
    // User-configured local ESP32 power endpoints may use HTTP.
    application.$['android:usesCleartextTraffic'] = 'true';
    const main = application.activity?.find(activity => activity.$?.['android:name']?.includes('MainActivity'));
    if (!main) return config;
    main.$['android:exported'] = 'true';
    // Reuse the launcher Activity when Android dispatches HOME again, so the
    // native module can report the intent to React Native via onNewIntent.
    main.$['android:launchMode'] = 'singleTask';
    main['intent-filter'] = main['intent-filter'] || [];
    const hasHome = main['intent-filter'].some(filter =>
      filter.action?.some(item => item.$?.['android:name'] === 'android.intent.action.MAIN') &&
      filter.category?.some(item => item.$?.['android:name'] === 'android.intent.category.HOME') &&
      filter.category?.some(item => item.$?.['android:name'] === 'android.intent.category.DEFAULT'));
    if (!hasHome) main['intent-filter'].push({
      action: [{ $: { 'android:name': 'android.intent.action.MAIN' } }],
      category: [
        { $: { 'android:name': 'android.intent.category.HOME' } },
        { $: { 'android:name': 'android.intent.category.DEFAULT' } },
      ],
    });
    return config;
  });
};
