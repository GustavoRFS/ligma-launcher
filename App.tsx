import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, AppState, Image, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import DevicePolicy, { AppInfo, Group, LauncherConfig } from './src/devicePolicy';

const emptyConfig: LauncherConfig = { favorites: [], groups: [], appLimits: {}, appSchedules: {} };
type Tab = 'home' | 'apps' | 'settings';

export default function App() {
  return <SafeAreaProvider><LauncherApp /></SafeAreaProvider>;
}

function LauncherApp() {
  const [config, setConfig] = useState<LauncherConfig>(emptyConfig);
  const [apps, setApps] = useState<AppInfo[]>([]);
  const [usage, setUsage] = useState<Record<string, number>>({});
  const [tab, setTab] = useState<Tab>('home');
  const [settingsTab, setSettingsTab] = useState<'groups' | 'rules'>('groups');
  const [loading, setLoading] = useState(true);
  const [groupName, setGroupName] = useState('');
  const [search, setSearch] = useState('');
  const [now, setNow] = useState(() => new Date());
  const [isHomeApp, setIsHomeApp] = useState(() => DevicePolicy.isHomeApp());

  const appMap = useMemo(() => new Map(apps.map(app => [app.packageName, app])), [apps]);
  const filteredApps = useMemo(() => apps.filter(app => app.label.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())), [apps, search]);

  const enforce = useCallback(async (rules: LauncherConfig, today: Record<string, number>) => {
    if (!DevicePolicy.isDeviceOwner()) return;
    const blocked = new Set<string>();
    for (const [pkg, minutes] of Object.entries(rules.appLimits)) {
      if (minutes > 0 && (today[pkg] ?? 0) >= minutes * 60_000) blocked.add(pkg);
    }
    const date = new Date();
    const minuteOfDay = date.getHours() * 60 + date.getMinutes();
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
      if (group.limitMinutes > 0 && group.apps.reduce((sum, pkg) => sum + (today[pkg] ?? 0), 0) >= group.limitMinutes * 60_000) {
        group.apps.forEach(pkg => blocked.add(pkg));
      }
      if (group.blockedTimes.some(window => isInSchedule(window.start, window.end))) group.apps.forEach(pkg => blocked.add(pkg));
    }
    for (const [pkg, windows] of Object.entries(rules.appSchedules)) {
      if (windows.some(window => isInSchedule(window.start, window.end))) blocked.add(pkg);
    }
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
      let homeApp = DevicePolicy.isHomeApp();
      if (!homeApp) {
        homeApp = await DevicePolicy.requestHomeRole(false);
      }
      setIsHomeApp(homeApp);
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
    const sub = AppState.addEventListener('change', state => { if (state === 'active') void refresh(); });
    return () => sub.remove();
  }, [refresh]);
  useEffect(() => {
    const interval = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(interval);
  }, []);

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
      Alert.alert('App bloqueado', 'Este app atingiu um limite ou está em um horário proibido.');
      return;
    }
    await DevicePolicy.launchApp(pkg);
  };
  const requestDefaultLauncher = async () => {
    try {
      setIsHomeApp(await DevicePolicy.requestHomeRole(true));
    } catch (error) {
      Alert.alert('Não foi possível definir o launcher', String(error));
    }
  };
  const addGroup = () => {
    const name = groupName.trim();
    if (!name) return;
    const group: Group = { id: `${Date.now()}`, name, apps: [], appLimits: {}, limitMinutes: 0, blockedTimes: [] };
    setGroupName('');
    void save({ ...config, groups: [...config.groups, group] });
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
  const updateGroup = (id: string, update: Partial<Group>) => save({ ...config, groups: config.groups.map(group => group.id === id ? { ...group, ...update } : group) });
  const setGroupAppLimit = (group: Group, pkg: string, raw: string) => updateGroup(group.id, { appLimits: { ...group.appLimits, [pkg]: Math.max(0, Number(raw) || 0) } });

  if (loading) return <SafeAreaView style={styles.safe} edges={['top', 'right', 'bottom', 'left']}><View style={styles.loading}><ActivityIndicator color="#273b32" /><StatusBar style="dark" /></View></SafeAreaView>;

  return <SafeAreaView style={styles.safe} edges={['top', 'right', 'bottom', 'left']}>
    <StatusBar style="dark" />
    {tab === 'home' && <View style={styles.homeScreen}>
      <Text style={styles.clock}>{now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</Text>
      <ScrollView contentContainerStyle={styles.homeApps}>
        <View style={styles.appGrid}>{config.favorites.map(pkg => <HomeAppIcon key={pkg} app={appMap.get(pkg)} onOpen={() => { void openApp(pkg); }} />)}</View>
      </ScrollView>
      <View style={styles.dock}>
        {!isHomeApp && <Pressable style={styles.setHomeButton} onPress={() => { void requestDefaultLauncher(); }}><Text style={styles.setHomeText}>Definir como launcher padrão</Text></Pressable>}
        <Pressable style={styles.drawerButton} onPress={() => setTab('apps')} accessibilityRole="button" accessibilityLabel="Abrir todos os apps">
          <Text style={styles.drawerButtonIcon}>⠿</Text>
        </Pressable>
      </View>
    </View>}

    {tab === 'apps' && <View style={styles.flex}>
      <View style={styles.pageBar}>
        <Pressable onPress={() => setTab('home')} style={styles.pageAction} accessibilityLabel="Voltar para tela inicial"><Text style={styles.pageActionText}>‹</Text></Pressable>
        <Text style={styles.pageTitle}>Apps</Text>
        <Pressable onPress={() => { setSettingsTab('groups'); setTab('settings'); }} style={styles.pageAction} accessibilityLabel="Configurações"><Text style={styles.settingsIcon}>⚙</Text></Pressable>
      </View>
      <View style={styles.inputSearch}><TextInput value={search} onChangeText={setSearch} placeholder="Buscar" placeholderTextColor="#858d86" style={styles.searchInput} autoCapitalize="none" autoCorrect={false} /></View>
      <ScrollView contentContainerStyle={styles.drawerGrid} keyboardShouldPersistTaps="handled"><View style={styles.appGrid}>{filteredApps.map(app => <LauncherTile key={app.packageName} app={app} millis={usage[app.packageName] ?? 0} onOpen={() => { void openApp(app.packageName); }} starred={config.favorites.includes(app.packageName)} onStar={() => toggleFavorite(app.packageName)} />)}</View></ScrollView>
    </View>}

    {tab === 'settings' && <View style={styles.flex}>
      <View style={styles.pageBar}><Pressable onPress={() => setTab('apps')} style={styles.pageAction} accessibilityLabel="Voltar"><Text style={styles.pageActionText}>‹</Text></Pressable><Text style={styles.pageTitle}>Configurações</Text><View style={styles.pageAction} /></View>
      <View style={styles.settingsTabs}>{(['groups', 'rules'] as const).map((item, index) => <Pressable key={item} onPress={() => setSettingsTab(item)} style={[styles.settingsTab, settingsTab === item && styles.settingsTabSelected]}><Text style={[styles.settingsTabText, settingsTab === item && styles.settingsTabTextSelected]}>{index === 0 ? 'Grupos' : 'Limites'}</Text></Pressable>)}</View>
      {!DevicePolicy.isUsageAccessGranted() ? <Pressable style={styles.permissionButton} onPress={() => DevicePolicy.openUsageAccessSettings()}><Text style={styles.permissionText}>Ativar acesso ao uso</Text></Pressable> : null}
      {DevicePolicy.isDeviceOwner() ? <Pressable style={styles.permissionButton} onPress={() => Alert.alert('Desativar administração?', 'Isso libera os apps suspensos e remove o Device Owner deste aparelho.', [{ text: 'Cancelar', style: 'cancel' }, { text: 'Desativar', style: 'destructive', onPress: () => { void DevicePolicy.releaseDeviceOwner().then(refresh); } }])}><Text style={styles.permissionText}>Desativar Device Owner</Text></Pressable> : null}
      {settingsTab === 'groups' && <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.newGroup}><TextInput style={[styles.input, styles.newGroupInput]} placeholder="Nome do grupo" value={groupName} onChangeText={setGroupName} /><Pressable style={styles.addButton} onPress={addGroup}><Text style={styles.addText}>Criar</Text></Pressable></View>
        {config.groups.map(group => <View key={group.id} style={styles.card}><Text style={styles.groupTitle}>{group.name}</Text><Text style={styles.muted}>Uso hoje: {formatTime(group.apps.reduce((sum, pkg) => sum + (usage[pkg] ?? 0), 0))}</Text><Text style={styles.label}>Limite do grupo (min/dia)</Text><TextInput style={styles.input} keyboardType="number-pad" value={String(group.limitMinutes || '')} placeholder="Sem limite" onChangeText={value => updateGroup(group.id, { limitMinutes: Number(value) || 0 })} /><Text style={styles.label}>Apps · limite individual opcional</Text>{apps.map(app => { const selected = group.apps.includes(app.packageName); return <View key={app.packageName} style={styles.pickRow}><Pressable style={styles.groupAppSelect} onPress={() => { const members = selected ? group.apps.filter(pkg => pkg !== app.packageName) : [...group.apps, app.packageName]; updateGroup(group.id, { apps: members }); }}><Text style={styles.pickCheck}>{selected ? '●' : '○'}</Text><Text style={styles.appName}>{app.label}</Text></Pressable>{selected ? <TextInput style={styles.groupLimitInput} keyboardType="number-pad" placeholder="min/dia" value={String(group.appLimits?.[app.packageName] || '')} onChangeText={value => setGroupAppLimit(group, app.packageName, value)} /> : null}</View>; })}<Text style={styles.label}>Horário proibido</Text><View style={styles.timeRow}><TextInput style={styles.timeInput} defaultValue={group.blockedTimes[0]?.start ?? ''} placeholder="08:00" onEndEditing={event => { const window = { start: event.nativeEvent.text || '08:00', end: group.blockedTimes[0]?.end ?? '16:00' }; updateGroup(group.id, { blockedTimes: [window] }); }} /><Text style={styles.muted}>até</Text><TextInput style={styles.timeInput} defaultValue={group.blockedTimes[0]?.end ?? ''} placeholder="16:00" onEndEditing={event => { const window = { start: group.blockedTimes[0]?.start ?? '08:00', end: event.nativeEvent.text || '16:00' }; updateGroup(group.id, { blockedTimes: [window] }); }} /></View><Pressable onPress={() => { void save({ ...config, groups: config.groups.filter(item => item.id !== group.id) }); }}><Text style={styles.delete}>Excluir grupo</Text></Pressable></View>)}
      </ScrollView>}
      {settingsTab === 'rules' && <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">{apps.filter(app => config.favorites.includes(app.packageName) || Object.hasOwn(config.appLimits, app.packageName) || Object.hasOwn(config.appSchedules, app.packageName)).map(app => <View key={app.packageName} style={styles.ruleCard}><View style={styles.ruleRow}><View style={styles.ruleApp}><Text style={styles.appName}>{app.label}</Text><Text style={styles.muted}>Hoje: {formatTime(usage[app.packageName] ?? 0)}</Text></View><TextInput style={styles.limitInput} keyboardType="number-pad" placeholder="min/dia" value={String(config.appLimits[app.packageName] || '')} onChangeText={value => setAppLimit(app.packageName, value)} /></View><Text style={styles.label}>Horário proibido</Text><View style={styles.timeRow}><TextInput style={styles.timeInput} defaultValue={config.appSchedules[app.packageName]?.[0]?.start ?? ''} placeholder="08:00" onEndEditing={event => setAppSchedule(app.packageName, 'start', event.nativeEvent.text || '08:00')} /><Text style={styles.muted}>até</Text><TextInput style={styles.timeInput} defaultValue={config.appSchedules[app.packageName]?.[0]?.end ?? ''} placeholder="16:00" onEndEditing={event => setAppSchedule(app.packageName, 'end', event.nativeEvent.text || '16:00')} /><Pressable onPress={() => { void save({ ...config, appSchedules: { ...config.appSchedules, [app.packageName]: [] } }); }}><Text style={styles.delete}>Limpar</Text></Pressable></View></View>)}</ScrollView>}
    </View>}
  </SafeAreaView>;
}

function HomeAppIcon({ app, onOpen }: { app?: AppInfo; onOpen: () => void }) {
  if (!app) return null;
  return <Pressable style={styles.homeApp} onPress={onOpen} accessibilityRole="button" accessibilityLabel={`Abrir ${app.label}`}>
    <Image source={{ uri: app.icon }} style={styles.homeAppImage} />
    <Text style={styles.homeAppLabel} numberOfLines={1}>{app.label}</Text>
  </Pressable>;
}

function LauncherTile({ app, millis, starred, onStar, onOpen }: { app?: AppInfo; millis: number; starred: boolean; onStar: () => void; onOpen: () => void }) {
  if (!app) return null;
  return <View style={styles.tile}>
    <Pressable style={styles.tileOpen} onPress={onOpen} accessibilityRole="button" accessibilityLabel={`Abrir ${app.label}`}>
      <Image source={{ uri: app.icon }} style={styles.appIcon} />
      <Text style={styles.tileName} numberOfLines={1}>{app.label}</Text>
      <Text style={styles.tileUsage}>{formatTime(millis)}</Text>
    </Pressable>
    <Pressable style={styles.tileStar} onPress={onStar} hitSlop={10} accessibilityLabel={starred ? 'Remover dos favoritos' : 'Adicionar aos favoritos'}><Text style={styles.star}>{starred ? '★' : '☆'}</Text></Pressable>
  </View>;
}

function formatTime(ms: number) { const minutes = Math.floor(ms / 60_000); return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)}h ${minutes % 60}min`; }

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#f7f8f6' }, flex: { flex: 1 }, loading: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  homeScreen: { flex: 1, backgroundColor: '#f7f8f6', alignItems: 'center' }, clock: { color: '#17221b', fontSize: 62, fontWeight: '300', letterSpacing: -2, fontVariant: ['tabular-nums'], marginTop: 48 }, homeApps: { flexGrow: 1, width: '100%', paddingHorizontal: 14, paddingTop: 50, paddingBottom: 16 }, appGrid: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 18 }, homeApp: { width: '25%', alignItems: 'center', paddingVertical: 8 }, homeAppImage: { width: 58, height: 58, borderRadius: 17 }, homeAppLabel: { maxWidth: '94%', marginTop: 5, color: '#26302a', fontSize: 11, textAlign: 'center' },
  dock: { minHeight: 74, width: '100%', flexDirection: 'row', justifyContent: 'center', alignItems: 'center', paddingHorizontal: 22, paddingBottom: 5, gap: 20 }, setHomeButton: { borderRadius: 20, paddingHorizontal: 16, paddingVertical: 10, backgroundColor: '#e8ebe7' }, setHomeText: { color: '#344239', fontSize: 12, fontWeight: '600' }, drawerButton: { width: 54, height: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center', backgroundColor: '#e7ebe6' }, drawerButtonIcon: { color: '#344239', fontSize: 30, lineHeight: 34 },
  pageBar: { minHeight: 54, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 14 }, pageTitle: { color: '#25352b', fontSize: 18, fontWeight: '600' }, pageAction: { width: 42, height: 42, alignItems: 'center', justifyContent: 'center' }, pageActionText: { color: '#344239', fontSize: 34, lineHeight: 38 }, settingsIcon: { color: '#344239', fontSize: 20 }, inputSearch: { height: 44, backgroundColor: '#e9ece8', borderRadius: 12, marginHorizontal: 18, marginTop: 6, paddingHorizontal: 14 }, searchInput: { flex: 1, color: '#25352b', fontSize: 14, paddingVertical: 8 }, drawerGrid: { paddingHorizontal: 10, paddingTop: 18, paddingBottom: 24 },
  tile: { width: '25%', minHeight: 98, alignItems: 'center', position: 'relative', paddingTop: 3 }, tileOpen: { alignItems: 'center', width: '100%' }, appIcon: { width: 54, height: 54, borderRadius: 16 }, tileName: { maxWidth: '94%', marginTop: 6, color: '#28362d', fontSize: 11, fontWeight: '600', textAlign: 'center' }, tileUsage: { color: '#909891', fontSize: 9, marginTop: 2 }, tileStar: { position: 'absolute', top: -3, right: 6, width: 24, height: 24, alignItems: 'center', justifyContent: 'center' }, star: { fontSize: 17, color: '#55705e' },
  settingsTabs: { flexDirection: 'row', justifyContent: 'center', gap: 8, paddingVertical: 8 }, settingsTab: { paddingHorizontal: 18, paddingVertical: 8, borderRadius: 20, backgroundColor: '#ebede9' }, settingsTabSelected: { backgroundColor: '#dce6dd' }, settingsTabText: { color: '#69736c', fontSize: 12 }, settingsTabTextSelected: { color: '#274531', fontWeight: '700' }, permissionButton: { marginHorizontal: 18, marginTop: 6, paddingHorizontal: 13, paddingVertical: 11, borderRadius: 10, backgroundColor: '#e8ece7' }, permissionText: { color: '#35473b', fontSize: 12, fontWeight: '600' },
  content: { paddingHorizontal: 18, paddingTop: 12, paddingBottom: 24 }, newGroup: { flexDirection: 'row', gap: 8, marginBottom: 14 }, input: { minHeight: 42, paddingHorizontal: 12, borderWidth: 1, borderColor: '#e3e6e0', borderRadius: 10, color: '#24332a', backgroundColor: '#fff' }, newGroupInput: { flex: 1 }, addButton: { backgroundColor: '#26382d', borderRadius: 10, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 }, addText: { color: '#fff', fontWeight: '600' }, card: { backgroundColor: '#fff', borderRadius: 14, padding: 14, marginBottom: 14, borderWidth: 1, borderColor: '#eceee9' }, label: { color: '#67736a', fontSize: 12, fontWeight: '600', marginTop: 14, marginBottom: 6 }, pickRow: { flexDirection: 'row', alignItems: 'center', gap: 9, paddingVertical: 6 }, groupAppSelect: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 9 }, groupLimitInput: { width: 78, minHeight: 36, textAlign: 'center', borderWidth: 1, borderColor: '#e3e6e0', borderRadius: 9, color: '#24332a', fontSize: 11 }, pickCheck: { color: '#668070', fontSize: 18 }, timeRow: { flexDirection: 'row', alignItems: 'center', gap: 8 }, timeInput: { width: 84, minHeight: 40, textAlign: 'center', borderWidth: 1, borderColor: '#e3e6e0', borderRadius: 10, color: '#24332a' }, delete: { color: '#a15d56', fontSize: 12, marginTop: 14 }, ruleCard: { backgroundColor: '#fff', borderRadius: 12, padding: 12, marginTop: 10 }, ruleRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: '#e3e5e0' }, ruleApp: { flex: 1 }, appName: { color: '#27332c', fontSize: 13, fontWeight: '600' }, muted: { color: '#858e87', fontSize: 12, lineHeight: 18 }, groupTitle: { fontSize: 15, fontWeight: '700', color: '#27372d', marginBottom: 2 }, limitInput: { width: 82, textAlign: 'center', minHeight: 40, borderWidth: 1, borderColor: '#e3e6e0', borderRadius: 9, color: '#24332a' },
});
