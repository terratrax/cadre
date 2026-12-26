import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.cadrestudio.camera',
  appName: 'Cadre',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
    iosScheme: 'capacitor',
  },
  android: {
    backgroundColor: '#00000000',
  },
  ios: {
    backgroundColor: '#00000000',
    contentInset: 'never',
  },
};

export default config;
