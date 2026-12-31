import { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { CirclePlus, Cpu, Smartphone } from 'lucide-react-native';
import { loadDevices, saveDevices, LauncherDevice } from '../deviceList';

type Props = { onSelect: (device: LauncherDevice) => void };

export default function DevicesTab({ onSelect }: Props) {
  const [devices, setDevices] = useState(loadDevices);
  const [addVisible, setAddVisible] = useState(false);
  const [name, setName] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('5555');
  const [error, setError] = useState('');

  const addDevice = () => {
    const cleanName = name.trim();
    const cleanHost = host.trim();
    const numericPort = Number(port.trim());
    if (!cleanName || !/^(?:\d{1,3}\.){3}\d{1,3}$/.test(cleanHost)) {
      setError('Informe um nome e um endereço IPv4.');
      return;
    }
    if (!Number.isInteger(numericPort) || numericPort < 1 || numericPort > 65535) {
      setError('A porta deve ficar entre 1 e 65535.');
      return;
    }
    const next = [...devices, { id: `${Date.now()}`, name: cleanName, host: cleanHost, port: numericPort }];
    saveDevices(next);
    setDevices(next);
    setName('');
    setHost('');
    setPort('5555');
    setError('');
    setAddVisible(false);
  };

  const removeDevice = (device: LauncherDevice) => {
    if (device.id === 'r5') return;
    const next = devices.filter(item => item.id !== device.id);
    saveDevices(next);
    setDevices(next);
  };

  return <View style={styles.root}>
    <View style={styles.header}>
      <View style={styles.headerCopy}>
        <Text style={styles.title}>Dispositivos</Text>
        <Text style={styles.subtitle}>Toque para abrir no Scrcpy Android</Text>
      </View>
      <Pressable style={styles.addButton} onPress={() => setAddVisible(true)} accessibilityRole="button" accessibilityLabel="Adicionar dispositivo">
        <CirclePlus size={23} color="#a5c7ae" strokeWidth={1.9} />
      </Pressable>
    </View>
    <ScrollView contentContainerStyle={styles.list}>
      {devices.map(device => <Pressable key={device.id} style={styles.deviceCard} onPress={() => onSelect(device)}>
        <View style={styles.deviceIcon}>{device.id === 'r5' ? <Smartphone size={22} color="#b9d7bf" /> : <Cpu size={22} color="#b9d7bf" />}</View>
        <View style={styles.deviceCopy}>
          <Text style={styles.deviceName}>{device.name}</Text>
          <Text style={styles.deviceAddress} numberOfLines={1}>{device.host}:{device.port}</Text>
        </View>
        {device.id !== 'r5' && <Pressable hitSlop={12} onPress={event => { event.stopPropagation(); removeDevice(device); }} accessibilityLabel={`Remover ${device.name}`}><Text style={styles.remove}>×</Text></Pressable>}
      </Pressable>)}
      {devices.length === 0 && <Text style={styles.empty}>Nenhum dispositivo salvo. Adicione um aparelho ou emulador por IP e porta ADB.</Text>}
    </ScrollView>

    <Modal visible={addVisible} transparent animationType="fade" onRequestClose={() => setAddVisible(false)}>
      <View style={styles.modalBackdrop}>
        <View style={styles.modalCard}>
          <Text style={styles.modalTitle}>Adicionar dispositivo</Text>
          <TextInput value={name} onChangeText={setName} placeholder="Nome (ex.: Emulador)" placeholderTextColor="#78847a" style={styles.input} />
          <TextInput value={host} onChangeText={setHost} placeholder="IP do dispositivo" placeholderTextColor="#78847a" autoCapitalize="none" keyboardType="numbers-and-punctuation" style={styles.input} />
          <TextInput value={port} onChangeText={setPort} placeholder="Porta ADB" placeholderTextColor="#78847a" keyboardType="number-pad" style={styles.input} />
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <Pressable style={styles.saveButton} onPress={addDevice}><Text style={styles.saveText}>Salvar</Text></Pressable>
          <Pressable style={styles.cancelButton} onPress={() => setAddVisible(false)}><Text style={styles.cancelText}>Cancelar</Text></Pressable>
        </View>
      </View>
    </Modal>
  </View>;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#101310', paddingHorizontal: 20, paddingTop: 24 },
  header: { flexDirection: 'row', alignItems: 'center', marginBottom: 16 },
  headerCopy: { flex: 1 },
  title: { color: '#edf2ed', fontSize: 24, fontWeight: '600' },
  subtitle: { marginTop: 4, color: '#89958b', fontSize: 12 },
  addButton: { width: 42, height: 42, alignItems: 'center', justifyContent: 'center', borderRadius: 21, backgroundColor: '#202722' },
  list: { gap: 10, paddingBottom: 24 },
  deviceCard: { minHeight: 70, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 13, borderRadius: 14, backgroundColor: '#1a201c', borderWidth: 1, borderColor: '#303a33' },
  deviceIcon: { width: 42, height: 42, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: '#26322a' },
  deviceCopy: { flex: 1 },
  deviceName: { color: '#e2eae3', fontSize: 15, fontWeight: '600' },
  deviceAddress: { marginTop: 4, color: '#89958b', fontSize: 11 },
  remove: { color: '#89958b', fontSize: 22, paddingHorizontal: 6 },
  empty: { color: '#89958b', fontSize: 13, lineHeight: 19, padding: 12 },
  modalBackdrop: { flex: 1, justifyContent: 'center', padding: 24, backgroundColor: '#0009' },
  modalCard: { gap: 10, padding: 18, borderRadius: 16, backgroundColor: '#1a201c', borderWidth: 1, borderColor: '#303a33' },
  modalTitle: { marginBottom: 4, color: '#edf2ed', fontSize: 18, fontWeight: '600' },
  input: { minHeight: 44, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: '#354038', backgroundColor: '#101310', color: '#e5ece6' },
  error: { color: '#efaaa2', fontSize: 12 },
  saveButton: { minHeight: 42, alignItems: 'center', justifyContent: 'center', borderRadius: 10, backgroundColor: '#a5c7ae' },
  saveText: { color: '#152019', fontSize: 13, fontWeight: '700' },
  cancelButton: { minHeight: 38, alignItems: 'center', justifyContent: 'center' },
  cancelText: { color: '#a9b4ab', fontSize: 13 },
});
