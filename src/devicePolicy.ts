import { requireNativeModule } from 'expo-modules-core';
import { Platform } from 'react-native';

export type AppInfo = { packageName: string; label: string; icon: string };
export type TimeWindow = { start: string; end: string };
export type Group = { id: string; name: string; apps: string[]; appLimits?: Record<string, number>; limitMinutes: number; blockedTimes: TimeWindow[] };
export type LauncherConfig = {
  favorites: string[];
  groups: Group[];
  appLimits: Record<string, number>;
  appSchedules: Record<string, TimeWindow[]>;
  ligmaPostUrl?: string;
  ligmaPingIp?: string;
};

type DevicePolicyModuleType = {
  addListener?: (eventName: 'homeIntent', listener: (event: Record<string, never>) => void) => { remove(): void };
  loadConfig(): Promise<LauncherConfig | null>;
  saveConfig(config: LauncherConfig): Promise<void>;
  listApps(): Promise<AppInfo[]>;
  getTodayUsage(): Promise<Record<string, number>>;
  setSuspendedPackages(packages: string[]): Promise<string[]>;
  isSuspended(packageName: string): Promise<boolean>;
  launchApp(packageName: string): Promise<boolean>;
  pingHost(ip: string, timeoutMs: number): Promise<boolean | null>;
  isVpnActive(): boolean;
  setTailscaleVpn(connect: boolean): Promise<boolean>;
  openUsageAccessSettings(): Promise<void>;
  isUsageAccessGranted(): boolean;
  isDeviceOwner(): boolean;
  startMonitoring(): Promise<void>;
  isHomeApp(): boolean;
  canInstallPackages(): boolean;
  requestHomeRole(forcePrompt: boolean): Promise<boolean>;
  releaseDeviceOwner(): Promise<boolean>;
};

const unsupported: DevicePolicyModuleType = {
  loadConfig: async () => null,
  saveConfig: async () => undefined,
  listApps: async () => [],
  getTodayUsage: async () => ({}),
  setSuspendedPackages: async () => [],
  isSuspended: async () => false,
  launchApp: async () => false,
  pingHost: async () => null,
  isVpnActive: () => false,
  setTailscaleVpn: async () => false,
  openUsageAccessSettings: async () => undefined,
  isUsageAccessGranted: () => false,
  isDeviceOwner: () => false,
  startMonitoring: async () => undefined,
  isHomeApp: () => false,
  canInstallPackages: () => false,
  requestHomeRole: async () => false,
  releaseDeviceOwner: async () => false,
};

export default Platform.OS === 'android'
  ? requireNativeModule<DevicePolicyModuleType>('DevicePolicy')
  : unsupported;
