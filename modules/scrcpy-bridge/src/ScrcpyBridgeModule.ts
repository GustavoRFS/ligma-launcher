import { NativeModule, requireNativeModule } from 'expo';

import type { ScrcpyBridgeModuleEvents, TargetInfo } from './ScrcpyBridge.types';

declare class ScrcpyBridgeModule extends NativeModule<ScrcpyBridgeModuleEvents> {
  setImmersiveMode(enabled: boolean): Promise<void>;
  pairTarget(host: string, pairingPort: number, pairingCode: string): Promise<void>;
  connectTarget(host: string, connectionPort: number): Promise<TargetInfo>;
  startSession(): Promise<{ sessionId: string }>;
  disconnect(): Promise<void>;
}

export default requireNativeModule<ScrcpyBridgeModule>('ScrcpyBridge');
