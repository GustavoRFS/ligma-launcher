import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Camera, CircleHelp, Monitor, Settings, WifiOff, X } from 'lucide-react-native';
import { createMMKV } from 'react-native-mmkv';
import ScrcpyBridge from '../../modules/scrcpy-bridge/src/ScrcpyBridgeModule';
import ScrcpyStreamView from '../../modules/scrcpy-bridge/src/ScrcpyStreamView';
import type { StreamError, StreamInfo, StreamState } from '../../modules/scrcpy-bridge/src/ScrcpyBridge.types';

const DEFAULT_R5_HOST = '100.67.231.43';
const DEFAULT_ADB_PORT = '5555';
const preferences = createMMKV({ id: 'ligma-r5-scrcpy' });

type Props = { tailscaleActive: boolean };

export default function R5ScrcpyTab({ tailscaleActive }: Props) {
  const [host, setHost] = useState(() => preferences.getString('host') ?? DEFAULT_R5_HOST);
  const [adbPort, setAdbPort] = useState(() => preferences.getString('adbPort') ?? DEFAULT_ADB_PORT);
  const [pairingPort, setPairingPort] = useState('');
  const [pairingCode, setPairingCode] = useState('');
  const [showConnectionSettings, setShowConnectionSettings] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [streamInfo, setStreamInfo] = useState<StreamInfo | null>(null);
  const [streamState, setStreamState] = useState<'idle' | 'starting' | 'streaming' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);
  const autoConnectAttempted = useRef(false);

  const disconnect = useCallback(async () => {
    setBusy(true);
    try {
      await ScrcpyBridge.disconnect();
    } finally {
      setSessionId(null);
      setStreamInfo(null);
      setStreamState('idle');
      setError(null);
      setBusy(false);
    }
  }, []);

  const connect = useCallback(async (pairing: boolean) => {
    if (!tailscaleActive) {
      setError('Ative o Tailscale neste aparelho antes de conectar ao R5.');
      return;
    }
    const cleanHost = host.trim();
    const port = Number(adbPort.trim() || DEFAULT_ADB_PORT);
    const pairPort = Number(pairingPort.trim());
    const code = pairingCode.trim();
    if (!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(cleanHost)) {
      setError('Informe o IP Tailscale do R5.');
      return;
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      setError('A porta de conexão ADB deve estar entre 1 e 65535.');
      return;
    }
    if (pairing && (!Number.isInteger(pairPort) || pairPort < 1 || pairPort > 65535 || !/^\d{6}$/.test(code))) {
      setError('Informe a porta de pareamento e o código temporário de seis dígitos mostrados no R5.');
      setShowConnectionSettings(true);
      return;
    }

    setBusy(true);
    setError(null);
    setStreamState('starting');
    try {
      if (pairing) {
        await ScrcpyBridge.pairTarget(cleanHost, pairPort, code);
        setPairingCode('');
        setPairingPort('');
      }
      preferences.set('host', cleanHost);
      preferences.set('adbPort', String(port));
      await ScrcpyBridge.connectTarget(cleanHost, port);
      const started = await ScrcpyBridge.startSession();
      setSessionId(started.sessionId);
      setShowConnectionSettings(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setStreamState('error');
      await ScrcpyBridge.disconnect().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  }, [adbPort, host, pairingCode, pairingPort, tailscaleActive]);

  useEffect(() => () => { void ScrcpyBridge.disconnect(); }, []);

  useEffect(() => {
    if (!tailscaleActive || autoConnectAttempted.current) return;
    autoConnectAttempted.current = true;
    const task = setTimeout(() => { void connect(false); }, 0);
    return () => clearTimeout(task);
  }, [connect, tailscaleActive]);

  const handleStreamInfo = (event: { nativeEvent: StreamInfo }) => {
    setStreamInfo(event.nativeEvent);
    setStreamState('streaming');
    setError(null);
  };
  const handleStreamError = (event: { nativeEvent: StreamError }) => {
    setError(event.nativeEvent.message);
    setStreamState('error');
  };
  const handleStreamState = (event: { nativeEvent: StreamState }) => {
    setStreamState(event.nativeEvent.state === 'disconnected' ? 'idle' : event.nativeEvent.state);
  };

  const startPairing = () => {
    void connect(true);
  };
  const statusText = streamState === 'streaming' ? 'AO VIVO' : busy || streamState === 'starting' ? 'CONECTANDO' : streamState === 'error' ? 'ERRO' : 'DESCONECTADO';

  return <View style={styles.root}>
    <View style={styles.header}>
      <View style={styles.headingCopy}>
        <Text style={styles.heading}>R5</Text>
        <Text style={styles.subheading}>{streamInfo?.deviceName ?? 'Visualização scrcpy'}</Text>
      </View>
      <View style={[styles.status, streamState === 'streaming' && styles.statusLive, streamState === 'error' && styles.statusError]}>
        <View style={[styles.statusDot, streamState === 'streaming' && styles.statusDotLive, streamState === 'error' && styles.statusDotError]} />
        <Text style={styles.statusText}>{statusText}</Text>
      </View>
      {sessionId ? <Pressable onPress={() => { void disconnect(); }} style={styles.headerAction} accessibilityLabel="Desconectar do R5"><X size={19} color="#dce7de" /></Pressable> : <Pressable onPress={() => setShowConnectionSettings(value => !value)} style={styles.headerAction} accessibilityLabel="Configurar conexão"><Settings size={19} color="#dce7de" /></Pressable>}
    </View>

    <View style={styles.cameraNotice}>
      <Camera size={18} color="#e5c58b" />
      <View style={styles.noticeCopy}>
        <Text style={styles.noticeTitle}>Câmera do R5 indisponível via scrcpy</Text>
        <Text style={styles.noticeText}>O R5 usa Android 11. O modo câmera do scrcpy exige Android 12 ou superior. A tela do aparelho pode ser exibida abaixo.</Text>
      </View>
    </View>

    <View style={styles.streamContainer}>
      {sessionId ? <ScrcpyStreamView
        key={sessionId}
        sessionId={sessionId}
        style={styles.stream}
        onStreamInfo={handleStreamInfo}
        onStreamError={handleStreamError}
        onStreamStateChange={handleStreamState}
      /> : <View style={styles.emptyStream}>
        {busy ? <ActivityIndicator size="large" color="#a5c7ae" /> : !tailscaleActive ? <WifiOff size={28} color="#7e8980" /> : <Monitor size={28} color="#7e8980" />}
        <Text style={styles.emptyTitle}>{busy ? 'Conectando ao R5' : !tailscaleActive ? 'Tailscale desligado' : 'Tela do R5'}</Text>
        <Text style={styles.emptyText}>{error ?? (!tailscaleActive ? 'Ligue o Tailscale para alcançar o endereço do R5.' : 'Conexão ADB por Depuração sem fio necessária. Configure uma vez; depois o acesso abre ao entrar nesta aba.')}</Text>
        {!busy && tailscaleActive && <Pressable style={styles.connectButton} onPress={() => { void connect(false); }}><Text style={styles.connectButtonText}>Conectar à tela</Text></Pressable>}
      </View>}
    </View>

    {sessionId && <View style={styles.streamFooter}>
      <Text style={styles.streamFooterText}>{streamInfo ? `${streamInfo.width} × ${streamInfo.height} · H.264` : 'Iniciando fluxo scrcpy…'}</Text>
      <Pressable onPress={() => setShowConnectionSettings(value => !value)}><Settings size={18} color="#a5c7ae" /></Pressable>
    </View>}

    {showConnectionSettings && <View style={styles.settingsCard}>
      <View style={styles.settingsHeader}>
        <View style={styles.settingsTitleRow}><CircleHelp size={16} color="#a5c7ae" /><Text style={styles.settingsTitle}>Conexão ADB</Text></View>
        <Pressable onPress={() => setShowConnectionSettings(false)} accessibilityLabel="Fechar configuração"><X size={18} color="#a4aea6" /></Pressable>
      </View>
      <Text style={styles.settingsHint}>No R5, ative Opções do desenvolvedor → Depuração sem fio. O código de pareamento é usado só uma vez.</Text>
      <View style={styles.fieldsRow}>
        <TextInput value={host} onChangeText={setHost} placeholder="IP Tailscale" placeholderTextColor="#78847a" autoCapitalize="none" keyboardType="numbers-and-punctuation" style={[styles.field, styles.hostField]} />
        <TextInput value={adbPort} onChangeText={setAdbPort} placeholder="Porta ADB" placeholderTextColor="#78847a" keyboardType="number-pad" style={[styles.field, styles.portField]} />
      </View>
      <View style={styles.fieldsRow}>
        <TextInput value={pairingPort} onChangeText={setPairingPort} placeholder="Porta de pareamento" placeholderTextColor="#78847a" keyboardType="number-pad" style={[styles.field, styles.hostField]} />
        <TextInput value={pairingCode} onChangeText={setPairingCode} placeholder="Código (6 dígitos)" placeholderTextColor="#78847a" keyboardType="number-pad" maxLength={6} secureTextEntry style={[styles.field, styles.portField]} />
      </View>
      <Pressable style={[styles.pairButton, busy && styles.disabled]} onPress={startPairing} disabled={busy || !tailscaleActive}><Text style={styles.pairButtonText}>Parear e conectar</Text></Pressable>
    </View>}
  </View>;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#101310', paddingHorizontal: 15, paddingTop: 8, paddingBottom: 10 },
  header: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 10 },
  headingCopy: { flex: 1 }, heading: { color: '#e6eee7', fontSize: 18, fontWeight: '700' }, subheading: { color: '#98a49a', fontSize: 11, marginTop: 1 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 9, paddingVertical: 6, borderRadius: 14, backgroundColor: '#252d27' }, statusLive: { backgroundColor: '#2d4132' }, statusError: { backgroundColor: '#3a2523' }, statusDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: '#78847a' }, statusDotLive: { backgroundColor: '#a5c7ae' }, statusDotError: { backgroundColor: '#f0a49c' }, statusText: { color: '#dce7de', fontSize: 9, fontWeight: '700', letterSpacing: 0.6 }, headerAction: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: 18, backgroundColor: '#202722' },
  cameraNotice: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, padding: 11, marginTop: 5, borderRadius: 12, backgroundColor: '#27251e', borderWidth: 1, borderColor: '#514735' }, noticeCopy: { flex: 1, gap: 3 }, noticeTitle: { color: '#efdfbe', fontSize: 12, fontWeight: '700' }, noticeText: { color: '#b8ae98', fontSize: 11, lineHeight: 16 },
  streamContainer: { flex: 1, minHeight: 180, marginTop: 10, borderRadius: 14, overflow: 'hidden', backgroundColor: '#050705', borderWidth: 1, borderColor: '#29322b' }, stream: { flex: 1 }, emptyStream: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 20, gap: 10 }, emptyTitle: { color: '#e2eae3', fontSize: 15, fontWeight: '600', textAlign: 'center' }, emptyText: { color: '#9aa69c', fontSize: 12, lineHeight: 17, textAlign: 'center', maxWidth: 350 }, connectButton: { minHeight: 40, marginTop: 6, paddingHorizontal: 18, alignItems: 'center', justifyContent: 'center', borderRadius: 20, backgroundColor: '#a5c7ae' }, connectButtonText: { color: '#152019', fontSize: 12, fontWeight: '700' },
  streamFooter: { minHeight: 32, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 4 }, streamFooterText: { color: '#89958b', fontSize: 10 },
  settingsCard: { padding: 13, marginTop: 8, borderRadius: 13, backgroundColor: '#1a201c', borderWidth: 1, borderColor: '#303a33', gap: 8 }, settingsHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }, settingsTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 7 }, settingsTitle: { color: '#e2eae3', fontSize: 12, fontWeight: '700' }, settingsHint: { color: '#9aa69c', fontSize: 10, lineHeight: 15 }, fieldsRow: { flexDirection: 'row', gap: 8 }, field: { minHeight: 38, paddingHorizontal: 10, borderRadius: 9, borderWidth: 1, borderColor: '#354038', backgroundColor: '#101310', color: '#e5ece6', fontSize: 11 }, hostField: { flex: 1 }, portField: { width: 125 }, pairButton: { minHeight: 39, marginTop: 2, alignItems: 'center', justifyContent: 'center', borderRadius: 9, backgroundColor: '#2d4132' }, pairButtonText: { color: '#cfe6d3', fontSize: 11, fontWeight: '700' }, disabled: { opacity: 0.55 },
});
