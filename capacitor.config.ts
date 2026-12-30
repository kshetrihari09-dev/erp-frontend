import type { CapacitorConfig } from '@capacitor/cli';

/**
 * By default the app ships its own bundled copy of the site (webDir) and its WebView origin is https://localhost,
 * which the backend's CORS_ORIGIN must list.
 *
 * To bind the app to your live website instead, sync with the site address:
 *   CAP_SERVER_URL=https://my-site.com npx cap sync android
 * The WebView then loads that site, so API calls come from an origin the backend already allows. The app needs
 * internet to start, and updates to the site reach the app without a new APK.
 */
const serverUrl = process.env.CAP_SERVER_URL?.trim();
if (serverUrl && !/^https:\/\/[^/\s]+/i.test(serverUrl)) {
  throw new Error('CAP_SERVER_URL must be an https:// address, e.g. https://my-site.com');
}

const config: CapacitorConfig = {
  appId: 'com.zerthix.app',
  appName: '\x16Zerthix',
  webDir: 'dist',
  ...(serverUrl && {
    server: {
      url: serverUrl.replace(/\/+$/, ''),
      cleartext: false,
    },
  }),
};

export default config;
