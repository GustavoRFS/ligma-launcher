import { useState } from 'react';
import { FlatList, Image, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import type { AppInfo } from '../devicePolicy';

type Props = {
  title?: string;
  visible: boolean;
  apps: AppInfo[];
  selectedPackages: string[];
  onCancel: () => void;
  onSave: (selectedPackages: string[]) => void;
};

export default function AppMultiSelectModal({ title = 'Aplicativos do grupo', visible, apps, selectedPackages, onCancel, onSave }: Props) {
  const [selected, setSelected] = useState(() => new Set(selectedPackages));

  const toggle = (packageName: string) => {
    setSelected(current => {
      const next = new Set(current);
      if (next.has(packageName)) next.delete(packageName);
      else next.add(packageName);
      return next;
    });
  };

  return <Modal visible={visible} transparent animationType="slide" onRequestClose={onCancel} statusBarTranslucent>
    <View style={styles.backdrop}>
      <View style={styles.sheet}>
        <View style={styles.header}>
          <View style={styles.headerCopy}>
            <Text style={styles.title}>{title}</Text>
            <Text style={styles.subtitle}>{selected.size} selecionado{selected.size === 1 ? '' : 's'}</Text>
          </View>
          <Pressable onPress={onCancel} hitSlop={10} accessibilityRole="button" accessibilityLabel="Fechar seleção">
            <Text style={styles.close}>×</Text>
          </Pressable>
        </View>
        <FlatList
          data={apps}
          keyExtractor={item => item.packageName}
          extraData={selected}
          contentContainerStyle={styles.list}
          keyboardShouldPersistTaps="handled"
          renderItem={({ item }) => {
            const isSelected = selected.has(item.packageName);
            return <Pressable
              onPress={() => toggle(item.packageName)}
              style={[styles.appRow, isSelected ? styles.appRowSelected : styles.appRowUnselected]}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: isSelected }}
            >
              <Image source={{ uri: item.icon }} style={styles.icon} />
              <Text numberOfLines={1} style={styles.appName}>{item.label}</Text>
              <View style={[styles.check, isSelected && styles.checkSelected]}>
                {isSelected ? <Text style={styles.checkText}>✓</Text> : null}
              </View>
            </Pressable>;
          }}
          ListEmptyComponent={<Text style={styles.empty}>Nenhum aplicativo disponível.</Text>}
        />
        <View style={styles.actions}>
          <Pressable onPress={onCancel} style={styles.cancelButton}><Text style={styles.cancelText}>Cancelar</Text></Pressable>
          <Pressable onPress={() => onSave(apps.filter(app => selected.has(app.packageName)).map(app => app.packageName))} style={styles.saveButton}>
            <Text style={styles.saveText}>Salvar lista</Text>
          </Pressable>
        </View>
      </View>
    </View>
  </Modal>;
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.68)', justifyContent: 'flex-end' },
  sheet: { height: '86%', backgroundColor: '#151a16', borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingTop: 10 },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: '#303a33' },
  headerCopy: { flex: 1 },
  title: { color: '#e6eee7', fontSize: 18, fontWeight: '700' },
  subtitle: { color: '#9aa69c', fontSize: 12, marginTop: 3 },
  close: { color: '#cbd5cd', fontSize: 30, lineHeight: 34, paddingHorizontal: 4 },
  list: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 16, gap: 8 },
  appRow: { minHeight: 64, borderRadius: 13, borderWidth: 1.5, paddingHorizontal: 11, flexDirection: 'row', alignItems: 'center', gap: 12 },
  appRowSelected: { borderColor: '#a5c7ae', backgroundColor: '#202c23' },
  appRowUnselected: { borderColor: '#354038', backgroundColor: '#1a201c' },
  icon: { width: 40, height: 40, borderRadius: 11 },
  appName: { color: '#e2eae3', fontSize: 14, fontWeight: '500', flex: 1 },
  check: { width: 22, height: 22, borderRadius: 11, borderWidth: 1, borderColor: '#59655b', alignItems: 'center', justifyContent: 'center' },
  checkSelected: { backgroundColor: '#a5c7ae', borderColor: '#a5c7ae' },
  checkText: { color: '#152019', fontSize: 14, fontWeight: '800', lineHeight: 18 },
  empty: { color: '#9aa69c', fontSize: 13, textAlign: 'center', padding: 24 },
  actions: { flexDirection: 'row', gap: 10, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 22, borderTopWidth: StyleSheet.hairlineWidth, borderColor: '#303a33' },
  cancelButton: { flex: 1, minHeight: 46, borderRadius: 12, borderWidth: 1, borderColor: '#465149', alignItems: 'center', justifyContent: 'center' },
  cancelText: { color: '#d6dfd8', fontWeight: '600' },
  saveButton: { flex: 1, minHeight: 46, borderRadius: 12, backgroundColor: '#a5c7ae', alignItems: 'center', justifyContent: 'center' },
  saveText: { color: '#152019', fontWeight: '700' },
});
