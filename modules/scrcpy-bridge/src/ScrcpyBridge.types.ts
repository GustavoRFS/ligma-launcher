import type { StyleProp, ViewStyle } from 'react-native';

export type ScrcpyBridgeModuleEvents = Record<string, never>;

export type TargetInfo = {
  model: string;
};

export type BridgeErrorCode =
  | 'INVALID_ENDPOINT'
  | 'PAIRING_REJECTED'
  | 'PAIRING_TIMEOUT'
  | 'ADB_CONNECT_FAILED'
  | 'TARGET_UNREACHABLE'
  | 'CONNECTION_ACTIVE'
  | 'APP_CONTEXT_UNAVAILABLE'
  | 'IDENTITY_STORE_FAILED'
  | 'SESSION_ACTIVE'
  | 'SCRCPY_START_FAILED'
  | 'SCRCPY_PROTOCOL_ERROR'
  | 'SCRCPY_DECODE_ERROR'
  | 'SCRCPY_STREAM_CLOSED';

export type StreamInfo = {
  width: number;
  height: number;
  rotation: number;
  deviceName: string;
};

export type StreamError = {
  code: BridgeErrorCode | string;
  message: string;
};

export type StreamState = {
  state: 'starting' | 'streaming' | 'error' | 'disconnected';
};

export type ScrcpyStreamViewProps = {
  sessionId: string;
  onStreamInfo?: (event: { nativeEvent: StreamInfo }) => void;
  onStreamError?: (event: { nativeEvent: StreamError }) => void;
  onStreamStateChange?: (event: { nativeEvent: StreamState }) => void;
  style?: StyleProp<ViewStyle>;
};
