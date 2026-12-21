import { requireNativeView } from 'expo';
import * as React from 'react';

import type { ScrcpyStreamViewProps } from './ScrcpyBridge.types';

const NativeView: React.ComponentType<ScrcpyStreamViewProps> = requireNativeView('ScrcpyBridge');

export default function ScrcpyStreamView(props: ScrcpyStreamViewProps) {
  return <NativeView {...props} />;
}
