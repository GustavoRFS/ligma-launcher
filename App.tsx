import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, AppState, Pressable, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import DevicePolicy, { AppInfo, Group, LauncherConfig } from './src/devicePolicy';

const emptyConfig: LauncherConfig = { favorites: [], groups: [], appLimits: {}, appSchedules: {} };
type Tab = 'home' | 'groups' | 'rules';

export default function App() {
  const [config, setConfig] = useState<LauncherConfig>(emptyConfig);
  const [apps, setApps] = useState<AppInfo[]>([]);
  const [usage, setUsage] = useState<Record<string, number>>({});
  const [tab, setTab] = useState<Tab>('home');
  const [loading, setLoading] = useState(true);
  const [groupName, setGroupName] = useState('');

  const appMap = useMemo(() => new Map(apps.map(app => [app.packageName, app])), [apps]);
  const enforce = useCallback(async (rules: LauncherConfig, today: Record<string, number>) => {
    if (!DevicePolicy.isDeviceOwner()) return;
    const blocked = new Set<string>();
    for (const [pkg, minutes] of Object.entries(rules.appLimits)) {
      if (minutes > 0 && (today[pkg] ?? 0) >= minutes * 60_000) blocked.add(pkg);
    }
    const now = new Date();
    const minuteOfDay = now.getHours() * 60 + now.getMinutes();
    const isInSchedule = (start: string, end: string) => {
      const parse = (value: string) => { const [h, m] = value.split(':').map(Number); return h * 60 + m; };
      const a = parse(start); const b = parse(end);
      return a <= b ? minuteOfDay >= a && minuteOfDay < b : minuteOfDay >= a || minuteOfDay < b;
    };
    for (const group of rules.groups) {
      for (const pkg of group.apps) {
        const minutes = group.appLimits?.[pkg] ?? 0;
        if (minutes > 0 && (today[pkg] ?? 0) >= minutes * 60_000) blocked.add(pkg);
      }
      if (group.limitMinutes && group.limitMinutes > 0) {
        const total = group.apps.reduce((sum, pkg) => sum + (today[pkg] ?? 0), 0);
        if (total >= group.limitMinutes * 60_000) group.apps.forEach(pkg => blocked.add(pkg));
      }
      if (group.blockedTimes.some(window => isInSchedule(window.start, window.end))) group.apps.forEach(pkg => blocked.add(pkg));
    }
    for (const [pkg, windows] of Object.entries(rules.appSchedules)) {
      if (windows.some(window => isInSchedule(window.start, window.end))) blocked.add(pkg);
    }
    // The system suspends packages, so the rule also applies to notifications and deep links.
    await DevicePolicy.setSuspendedPackages([...blocked]);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const [saved, installed, today] = await Promise.all([
        DevicePolicy.loadConfig(), DevicePolicy.listApps(), DevicePolicy.getTodayUsage(),
      ]);
      setConfig(saved ?? emptyConfig);
      setApps(installed);
      setUsage(today);
      await DevicePolicy.startMonitoring();
      await enforce(saved ?? emptyConfig, today);
    } catch (error) {
      Alert.alert('Não foi possível atualizar', String(error));
    } finally { setLoading(false); }
  }, [enforce]);

  useEffect(() => {
    const handle = setTimeout(() => { void refresh(); }, 0);
    return () => clearTimeout(handle);
  }, [refresh]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => { if (state === 'active') refresh(); });
    return () => sub.remove();
  }, [refresh]);

  const save = async (next: LauncherConfig) => {
    setConfig(next);
    await DevicePolicy.saveConfig(next);
    await enforce(next, usage);
  };
  const toggleFavorite = (pkg: string) => {
    const favorites = config.favorites.includes(pkg) ? config.favorites.filter(x => x !== pkg) : [...config.favorites, pkg];
    void save({ ...config, favorites });
  };
  const openApp = async (pkg: string) => {
    if (await DevicePolicy.isSuspended(pkg)) {
      Alert.alert('App bloqueado', 'Este app atingiu um limite ou está em um horário proibido.'); return;
    }
    await DevicePolicy.launchApp(pkg);
  };
  const addGroup = () => {
    const name = groupName.trim(); if (!name) return;
    const group: Group = { id: `${Date.now()}`, name, apps: [], appLimits: {}, limitMinutes: 0, blockedTimes: [] };
    setGroupName(''); void save({ ...config, groups: [...config.groups, group] });
  };
  const setAppLimit = (pkg: string, raw: string) => {
    const value = Math.max(0, Number(raw) || 0);
    void save({ ...config, appLimits: { ...config.appLimits, [pkg]: value } });
  };
  const setAppSchedule = (pkg: string, field: 'start' | 'end', value: string) => {
    const current = config.appSchedules[pkg]?.[0];
    const start = field === 'start' ? value : current?.start ?? '08:00';
    const end = field === 'end' ? value : current?.end ?? '16:00';
    void save({ ...config, appSchedules: { ...config.appSchedules, [pkg]: value ? [{ start, end }] : [] } });
  };
  const updateGroup = (id: string, update: Partial<Group>) => save({ ...config, groups: config.groups.map(g => g.id === id ? { ...g, ...update } : g) });
  const setGroupAppLimit = (group: Group, pkg: string, raw: string) => updateGroup(group.id, { appLimits: { ...group.appLimits, [pkg]: Math.max(0, Number(raw) || 0) } });

  if (loading) return <SafeAreaView style={styles.center}><ActivityIndicator color="#252525" /><StatusBar style="dark" /></SafeAreaView>;
  return <SafeAreaView style={styles.screen}>
    <StatusBar style="dark" />
    <View style={styles.header}><Text style={styles.brand}>Ligma Launcher</Text><Text style={styles.subtitle}>seu espaço, no seu ritmo</Text></View>
    {!DevicePolicy.isUsageAccessGranted() ? <Pressable style={styles.notice} onPress={() => DevicePolicy.openUsageAccessSettings()}><Text style={styles.noticeText}>Ative o acesso ao uso para contar seu tempo ↗</Text></Pressable> : null}
    {!DevicePolicy.isDeviceOwner() ? <View style={styles.notice}><Text style={styles.noticeText}>Instale como Device Owner para bloquear apps de verdade. Consulte SETUP.md.</Text></View> : null}
    {DevicePolicy.isDeviceOwner() ? <Pressable style={styles.ownerNotice} onPress={() => Alert.alert('Desativar Device Owner?', 'Isso remove a administração e libera os apps suspensos. Será necessário provisionar novamente por ADB para reativar.', [{ text: 'Cancelar', style: 'cancel' }, { text: 'Desativar', style: 'destructive', onPress: () => { void DevicePolicy.releaseDeviceOwner().then(refresh); } }])}><Text style={styles.ownerText}>Device Owner ativo · toque para desativar</Text></Pressable> : null}
    <View style={styles.tabs}>{(['home', 'groups', 'rules'] as Tab[]).map((item, i) => <Pressable key={item} onPress={() => setTab(item)} style={[styles.tab, tab === item && styles.tabSelected]}><Text style={[styles.tabText, tab === item && styles.tabTextSelected]}>{['Favoritos', 'Grupos', 'Limites'][i]}</Text></Pressable>)}</View>
    {tab === 'home' && <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.sectionTitle}>Seus favoritos</Text>
      {config.favorites.length === 0 && <Text style={styles.muted}>Toque na estrela de um app para adicioná-lo.</Text>}
      {config.favorites.map(pkg => <AppRow key={pkg} app={appMap.get(pkg)} millis={usage[pkg] ?? 0} starred onStar={() => toggleFavorite(pkg)} onOpen={() => openApp(pkg)} />)}
      <Text style={[styles.sectionTitle, { marginTop: 24 }]}>Todos os apps</Text>
      {apps.map(app => <AppRow key={app.packageName} app={app} millis={usage[app.packageName] ?? 0} starred={config.favorites.includes(app.packageName)} onStar={() => toggleFavorite(app.packageName)} onOpen={() => openApp(app.packageName)} />)}
    </ScrollView>}
    {tab === 'groups' && <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.sectionTitle}>Grupos de apps</Text>
      <View style={styles.newGroup}><TextInput style={[styles.input, styles.newGroupInput]} placeholder="Nome do grupo" value={groupName} onChangeText={setGroupName} /><Pressable style={styles.addButton} onPress={addGroup}><Text style={styles.addText}>Criar</Text></Pressable></View>
      {config.groups.map(group => <View key={group.id} style={styles.card}><Text style={styles.groupTitle}>{group.name}</Text><Text style={styles.muted}>Uso combinado hoje: {formatTime(group.apps.reduce((sum, pkg) => sum + (usage[pkg] ?? 0), 0))}</Text><Text style={styles.label}>Limite total do grupo (min/dia)</Text><TextInput style={styles.input} keyboardType="number-pad" value={String(group.limitMinutes || '')} placeholder="Sem limite" onChangeText={v => updateGroup(group.id, { limitMinutes: Number(v) || 0 })} /><Text style={styles.label}>Apps do grupo · limite individual opcional</Text>{apps.map(app => { const selected = group.apps.includes(app.packageName); return <View key={app.packageName} style={styles.pickRow}><Pressable style={styles.groupAppSelect} onPress={() => { const list = selected ? group.apps.filter(p => p !== app.packageName) : [...group.apps, app.packageName]; updateGroup(group.id, { apps: list }); }}><Text style={styles.pickCheck}>{selected ? '●' : '○'}</Text><Text style={styles.appName}>{app.label}</Text></Pressable>{selected ? <TextInput style={styles.groupLimitInput} keyboardType="number-pad" placeholder="min/dia" value={String(group.appLimits?.[app.packageName] || '')} onChangeText={v => setGroupAppLimit(group, app.packageName, v)} /> : null}</View>; })}<Text style={styles.label}>Horário proibido (início e fim)</Text><View style={styles.timeRow}><TextInput style={styles.timeInput} defaultValue={group.blockedTimes[0]?.start ?? ''} placeholder="08:00" onEndEditing={e => { const window = { start: e.nativeEvent.text || '08:00', end: group.blockedTimes[0]?.end ?? '16:00' }; updateGroup(group.id, { blockedTimes: [window] }); }} /><Text style={styles.muted}>até</Text><TextInput style={styles.timeInput} defaultValue={group.blockedTimes[0]?.end ?? ''} placeholder="16:00" onEndEditing={e => { const window = { start: group.blockedTimes[0]?.start ?? '08:00', end: e.nativeEvent.text || '16:00' }; updateGroup(group.id, { blockedTimes: [window] }); }} /></View><Pressable onPress={() => save({ ...config, groups: config.groups.filter(g => g.id !== group.id) })}><Text style={styles.delete}>Excluir grupo</Text></Pressable></View>)}
    </ScrollView>}
    {tab === 'rules' && <ScrollView contentContainerStyle={styles.content}><Text style={styles.sectionTitle}>Limites por app</Text><Text style={styles.muted}>Minutos por dia. O bloqueio é aplicado pelo Android ao alcançar o limite.</Text>{apps.filter(a => config.favorites.includes(a.packageName) || Object.hasOwn(config.appLimits, a.packageName) || Object.hasOwn(config.appSchedules, a.packageName)).map(app => <View key={app.packageName} style={styles.ruleCard}><View style={styles.ruleRow}><View style={{ flex: 1 }}><Text style={styles.appName}>{app.label}</Text><Text style={styles.muted}>Hoje: {formatTime(usage[app.packageName] ?? 0)}</Text></View><TextInput style={styles.limitInput} keyboardType="number-pad" placeholder="min/dia" value={String(config.appLimits[app.packageName] || '')} onChangeText={v => setAppLimit(app.packageName, v)} /></View><Text style={styles.label}>Horário proibido</Text><View style={styles.timeRow}><TextInput style={styles.timeInput} defaultValue={config.appSchedules[app.packageName]?.[0]?.start ?? ''} placeholder="08:00" onEndEditing={e => setAppSchedule(app.packageName, 'start', e.nativeEvent.text || '08:00')} /><Text style={styles.muted}>até</Text><TextInput style={styles.timeInput} defaultValue={config.appSchedules[app.packageName]?.[0]?.end ?? ''} placeholder="16:00" onEndEditing={e => setAppSchedule(app.packageName, 'end', e.nativeEvent.text || '16:00')} /><Pressable onPress={() => save({ ...config, appSchedules: { ...config.appSchedules, [app.packageName]: [] } })}><Text style={styles.delete}>Limpar</Text></Pressable></View></View>)}</ScrollView>}
    <View style={styles.footer}><Text style={styles.footerText}>Uso hoje · {formatTime(Object.values(usage).reduce((a, b) => a + b, 0))}</Text><Pressable onPress={refresh}><Text style={styles.refresh}>Atualizar</Text></Pressable></View>
  </SafeAreaView>;
}

function AppRow({ app, millis, starred, onStar, onOpen }: { app?: AppInfo; millis: number; starred: boolean; onStar: () => void; onOpen: () => void }) {
  if (!app) return null;
  return <View style={styles.appRow}><Pressable style={styles.appMain} onPress={onOpen}><View style={styles.appIcon}><Text style={styles.iconLetter}>{app.label.slice(0, 1).toUpperCase()}</Text></View><View><Text style={styles.appName}>{app.label}</Text><Text style={styles.muted}>{formatTime(millis)}</Text></View></Pressable><Pressable onPress={onStar} hitSlop={12}><Text style={styles.star}>{starred ? '★' : '☆'}</Text></Pressable></View>;
}
function formatTime(ms: number) { const min = Math.floor(ms / 60_000); return min < 60 ? `${min} min` : `${Math.floor(min / 60)}h ${min % 60}min`; }

const styles = StyleSheet.create({ screen: { flex: 1, backgroundColor: '#f7f7f4' }, center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#f7f7f4' }, header: { paddingHorizontal: 22, paddingTop: 18, paddingBottom: 16 }, brand: { color: '#18241f', fontSize: 32, fontWeight: '700', letterSpacing: -1.5 }, subtitle: { color: '#788079', marginTop: 2, fontSize: 13 }, notice: { marginHorizontal: 18, marginBottom: 8, padding: 12, borderRadius: 12, backgroundColor: '#e7ece7' }, noticeText: { color: '#38473e', fontSize: 12, lineHeight: 18 }, ownerNotice: { marginHorizontal: 18, marginBottom: 8, padding: 10, borderRadius: 12, backgroundColor: '#e2e9df' }, ownerText: { color: '#405a46', fontSize: 12, fontWeight: '600' }, tabs: { flexDirection: 'row', marginHorizontal: 18, padding: 4, borderRadius: 13, backgroundColor: '#ebede9' }, tab: { flex: 1, alignItems: 'center', paddingVertical: 10, borderRadius: 10 }, tabSelected: { backgroundColor: '#fff' }, tabText: { color: '#7a817c', fontSize: 12, fontWeight: '600' }, tabTextSelected: { color: '#1d2a23' }, content: { paddingHorizontal: 18, paddingTop: 20, paddingBottom: 32 }, sectionTitle: { color: '#24332a', fontSize: 17, fontWeight: '700', marginBottom: 12 }, muted: { color: '#8a918c', fontSize: 12, lineHeight: 18 }, appRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 9, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: '#e3e5e0' }, appMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12 }, appIcon: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: 11, backgroundColor: '#e4e9e4' }, iconLetter: { fontWeight: '700', color: '#486052' }, appName: { color: '#27332c', fontSize: 14, fontWeight: '600' }, star: { fontSize: 23, color: '#687e6d', paddingHorizontal: 6 }, newGroup: { flexDirection: 'row', gap: 8, marginBottom: 16 }, input: { minHeight: 42, paddingHorizontal: 12, borderWidth: 1, borderColor: '#e3e6e0', borderRadius: 10, color: '#24332a', backgroundColor: '#fff' }, newGroupInput: { flex: 1 }, addButton: { backgroundColor: '#26382d', borderRadius: 10, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 }, addText: { color: '#fff', fontWeight: '600' }, card: { backgroundColor: '#fff', borderRadius: 14, padding: 14, marginBottom: 14 }, ruleCard: { backgroundColor: '#fff', borderRadius: 12, padding: 12, marginTop: 10 }, groupTitle: { fontSize: 16, fontWeight: '700', color: '#24332a', marginBottom: 3 }, label: { color: '#67736a', fontSize: 12, fontWeight: '600', marginTop: 14, marginBottom: 6 }, pickRow: { flexDirection: 'row', alignItems: 'center', gap: 9, paddingVertical: 6 }, groupAppSelect: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 9 }, groupLimitInput: { width: 78, minHeight: 36, textAlign: 'center', borderWidth: 1, borderColor: '#e3e6e0', borderRadius: 9, color: '#24332a', fontSize: 11 }, pickCheck: { color: '#668070', fontSize: 18 }, timeRow: { flexDirection: 'row', alignItems: 'center', gap: 8 }, timeInput: { width: 90, minHeight: 40, textAlign: 'center', borderWidth: 1, borderColor: '#e3e6e0', borderRadius: 10, color: '#24332a' }, delete: { color: '#a15d56', fontSize: 12, marginTop: 14 }, ruleRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 11, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: '#e3e5e0' }, limitInput: { width: 82, textAlign: 'center', minHeight: 40, borderWidth: 1, borderColor: '#e3e6e0', borderRadius: 10, color: '#24332a' }, footer: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 22, paddingVertical: 13, borderTopWidth: 1, borderColor: '#eaebe7' }, footerText: { fontSize: 12, color: '#788079' }, refresh: { fontSize: 12, fontWeight: '600', color: '#415c4a' } });
