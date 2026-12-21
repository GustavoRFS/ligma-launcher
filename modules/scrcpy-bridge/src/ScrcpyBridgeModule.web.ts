import { registerWebModule, NativeModule } from 'expo';

import { ScrcpyBridgeModuleEvents } from './ScrcpyBridge.types';

// ScrcpyBridgeModule is not available on the web platform.
class ScrcpyBridgeModule extends NativeModule<ScrcpyBridgeModuleEvents> {}

export default registerWebModule(ScrcpyBridgeModule, 'ScrcpyBridgeModule');
