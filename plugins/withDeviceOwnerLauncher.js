const { withAndroidManifest } = require('@expo/config-plugins');

module.exports = function withDeviceOwnerLauncher(config) {
  return withAndroidManifest(config, config => {
    const manifest = config.modResults.manifest;
    const application = manifest.application?.[0];
    if (!application) return config;
    const main = application.activity?.find(activity => activity.$?.['android:name']?.includes('MainActivity'));
    if (!main) return config;
    main['intent-filter'] = main['intent-filter'] || [];
    const hasHome = main['intent-filter'].some(filter =>
      filter.category?.some(item => item.$?.['android:name'] === 'android.intent.category.HOME'));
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
