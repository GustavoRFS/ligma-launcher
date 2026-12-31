import { createMMKV } from 'react-native-mmkv';

export type LauncherDevice = {
  id: string;
  name: string;
  host: string;
  port: number;
};

const preferences = createMMKV({ id: 'ligma-r5-scrcpy' });
const defaultHost = '100.67.231.43';
const defaultPort = 5555;

export function loadDevices(): LauncherDevice[] {
  const saved = preferences.getString('devices');
  if (saved) {
    try {
      const devices: unknown = JSON.parse(saved);
      if (Array.isArray(devices)) {
        return devices.filter((device): device is LauncherDevice =>
          Boolean(device) && typeof device.id === 'string' && typeof device.name === 'string' &&
          typeof device.host === 'string' && Number.isInteger(device.port) && device.port > 0 && device.port <= 65535
        );
      }
    } catch {
      // Rebuild a usable default list if persisted data is malformed.
    }
  }
  return [{
    id: 'r5',
    name: 'R5',
    host: preferences.getString('host') ?? defaultHost,
    port: Number(preferences.getString('adbPort') ?? defaultPort) || defaultPort,
  }];
}

export function saveDevices(devices: LauncherDevice[]) {
  preferences.set('devices', JSON.stringify(devices));
}
