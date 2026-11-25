import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, AppState, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import DevicePolicy, { AppInfo, Group, LauncherConfig } from './src/devicePolicy';

const emptyConfig: LauncherConfig = { favorites: [], groups: [], appLimits: {}, appSchedules: {} };
type Tab = 'home' | 'apps' | 'groups' | 'rules';

export default function App() {
  return <SafeAreaProvider><LauncherApp /></SafeAreaProvider>;
}

function LauncherApp() {
  const [config, setConfig] = useState<LauncherConfig>(emptyConfig);
  const [apps, setApps] = useState<AppInfo[]>([]);
  const [usage, setUsage] = useState<Record<string, number>>({});
  const [tab, setTab] = useState<Tab>('home');
  const [loading, setLoading] = useState(true);
  const [groupName, setGroupName] = useState('');
  const [search, setSearch] = useState('');
  const [expandedGroup, setExpandedGroup] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());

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
  const openSearch = (value: string) => { setSearch(value); setTab('apps'); };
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
    <View style={styles.screen}>
      <View style={styles.topBar}>
        <View><Text style={styles.brand}>ligma</Text><Text style={styles.subtitle}>seu espaço, no seu ritmo</Text></View>
        <Pressable style={styles.refreshButton} onPress={() => { void refresh(); }} accessibilityLabel="Atualizar launcher"><Text style={styles.refreshIcon}>↻</Text></Pressable>
      </View>

      {!DevicePolicy.isUsageAccessGranted() ? <Pressable style={styles.notice} onPress={() => DevicePolicy.openUsageAccessSettings()}><Text style={styles.noticeText}>Ative o acesso ao uso para contar seu tempo ↗</Text></Pressable> : null}
      {!DevicePolicy.isDeviceOwner() ? <View style={styles.notice}><Text style={styles.noticeText}>Instale como Device Owner para bloquear apps de verdade. Consulte SETUP.md.</Text></View> : null}
      {DevicePolicy.isDeviceOwner() ? <Pressable style={styles.ownerNotice} onPress={() => Alert.alert('Desativar Device Owner?', 'Isso remove a administração e libera os apps suspensos. Será necessário provisionar novamente por ADB para reativar.', [{ text: 'Cancelar', style: 'cancel' }, { text: 'Desativar', style: 'destructive', onPress: () => { void DevicePolicy.releaseDeviceOwner().then(refresh); } }])}><Text style={styles.ownerText}>Device Owner ativo · toque para desativar</Text></Pressable> : null}

      {tab === 'home' && <ScrollView contentContainerStyle={styles.homeContent} keyboardShouldPersistTaps="handled">
        <View style={styles.clockBlock}><Text style={styles.clock}>{now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</Text><Text style={styles.date}>{now.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' })}</Text></View>
        <Pressable style={styles.searchBox} onPress={() => setTab('apps')}><Text style={styles.searchIcon}>⌕</Text><Text style={styles.searchPrompt}>Buscar apps</Text></Pressable>

        <View style={styles.sectionHeading}><Text style={styles.sectionTitle}>Favoritos</Text><Pressable onPress={() => setTab('apps')}><Text style={styles.sectionAction}>Todos os apps</Text></Pressable></View>
        {config.favorites.length === 0 ? <Pressable style={styles.emptyFavorites} onPress={() => setTab('apps')}><Text style={styles.emptyTitle}>Monte sua tela inicial</Text><Text style={styles.muted}>Toque na estrela dos apps para fixá-los aqui.</Text><Text style={styles.emptyAction}>Escolher apps →</Text></Pressable> : <View style={styles.appGrid}>
          {config.favorites.map(pkg => <LauncherTile key={pkg} app={appMap.get(pkg)} millis={usage[pkg] ?? 0} onOpen={() => { void openApp(pkg); }} onStar={() => toggleFavorite(pkg)} starred />)}
        </View>}

        {config.groups.length > 0 && <View style={styles.groupsSection}><Text style={styles.sectionTitle}>Grupos</Text>{config.groups.map(group => {
          const expanded = expandedGroup === group.id;
          const members = group.apps.map(pkg => appMap.get(pkg)).filter((app): app is AppInfo => Boolean(app));
          return <View key={group.id} style={styles.homeGroup}>
            <Pressable style={styles.homeGroupHeader} onPress={() => setExpandedGroup(expanded ? null : group.id)}>
              <View><Text style={styles.groupTitle}>{group.name}</Text><Text style={styles.muted}>{members.length} apps · {formatTime(group.apps.reduce((sum, pkg) => sum + (usage[pkg] ?? 0), 0))} hoje</Text></View>
              <Text style={styles.chevron}>{expanded ? '−' : '+'}</Text>
            </Pressable>
            {expanded && <View style={styles.appGrid}>{members.map(app => <LauncherTile key={app.packageName} app={app} millis={usage[app.packageName] ?? 0} onOpen={() => { void openApp(app.packageName); }} starred={config.favorites.includes(app.packageName)} onStar={() => toggleFavorite(app.packageName)} />)}</View>}
          </View>;
        })}</View>}
        <View style={styles.usageCard}><View><Text style={styles.usageLabel}>Uso hoje</Text><Text style={styles.usageValue}>{formatTime(Object.values(usage).reduce((sum, value) => sum + value, 0))}</Text></View><Pressable onPress={() => setTab('rules')}><Text style={styles.sectionAction}>Ver limites →</Text></Pressable></View>
      </ScrollView>}

      {tab === 'apps' && <View style={styles.flex}>
        <View style={styles.drawerHeader}><Text style={styles.sectionTitle}>Seus apps</Text><Text style={styles.muted}>{filteredApps.length} instalados</Text></View>
        <View style={styles.inputSearch}><Text style={styles.searchIcon}>⌕</Text><TextInput value={search} onChangeText={setSearch} placeholder="Buscar apps" placeholderTextColor="#858d86" style={styles.searchInput} autoCapitalize="none" autoCorrect={false} /></View>
        <ScrollView contentContainerStyle={styles.drawerGrid} keyboardShouldPersistTaps="handled"><View style={styles.appGrid}>{filteredApps.map(app => <LauncherTile key={app.packageName} app={app} millis={usage[app.packageName] ?? 0} onOpen={() => { void openApp(app.packageName); }} starred={config.favorites.includes(app.packageName)} onStar={() => toggleFavorite(app.packageName)} />)}</View></ScrollView>
      </View>}

      {tab === 'groups' && <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.sectionTitle}>Organize por grupos</Text>
        <View style={styles.newGroup}><TextInput style={[styles.input, styles.newGroupInput]} placeholder="Nome do grupo" value={groupName} onChangeText={setGroupName} /><Pressable style={styles.addButton} onPress={addGroup}><Text style={styles.addText}>Criar</Text></Pressable></View>
        {config.groups.map(group => <View key={group.id} style={styles.card}><Text style={styles.groupTitle}>{group.name}</Text><Text style={styles.muted}>Uso combinado hoje: {formatTime(group.apps.reduce((sum, pkg) => sum + (usage[pkg] ?? 0), 0))}</Text><Text style={styles.label}>Limite total do grupo (min/dia)</Text><TextInput style={styles.input} keyboardType="number-pad" value={String(group.limitMinutes || '')} placeholder="Sem limite" onChangeText={value => updateGroup(group.id, { limitMinutes: Number(value) || 0 })} /><Text style={styles.label}>Apps do grupo · limite individual opcional</Text>{apps.map(app => { const selected = group.apps.includes(app.packageName); return <View key={app.packageName} style={styles.pickRow}><Pressable style={styles.groupAppSelect} onPress={() => { const members = selected ? group.apps.filter(pkg => pkg !== app.packageName) : [...group.apps, app.packageName]; updateGroup(group.id, { apps: members }); }}><Text style={styles.pickCheck}>{selected ? '●' : '○'}</Text><Text style={styles.appName}>{app.label}</Text></Pressable>{selected ? <TextInput style={styles.groupLimitInput} keyboardType="number-pad" placeholder="min/dia" value={String(group.appLimits?.[app.packageName] || '')} onChangeText={value => setGroupAppLimit(group, app.packageName, value)} /> : null}</View>; })}<Text style={styles.label}>Horário proibido (início e fim)</Text><View style={styles.timeRow}><TextInput style={styles.timeInput} defaultValue={group.blockedTimes[0]?.start ?? ''} placeholder="08:00" onEndEditing={event => { const window = { start: event.nativeEvent.text || '08:00', end: group.blockedTimes[0]?.end ?? '16:00' }; updateGroup(group.id, { blockedTimes: [window] }); }} /><Text style={styles.muted}>até</Text><TextInput style={styles.timeInput} defaultValue={group.blockedTimes[0]?.end ?? ''} placeholder="16:00" onEndEditing={event => { const window = { start: group.blockedTimes[0]?.start ?? '08:00', end: event.nativeEvent.text || '16:00' }; updateGroup(group.id, { blockedTimes: [window] }); }} /></View><Pressable onPress={() => { void save({ ...config, groups: config.groups.filter(item => item.id !== group.id) }); }}><Text style={styles.delete}>Excluir grupo</Text></Pressable></View>)}
      </ScrollView>}

      {tab === 'rules' && <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled"><Text style={styles.sectionTitle}>Limites e horários</Text><Text style={styles.muted}>Uso diário e horários proibidos por app.</Text>{apps.filter(app => config.favorites.includes(app.packageName) || Object.hasOwn(config.appLimits, app.packageName) || Object.hasOwn(config.appSchedules, app.packageName)).map(app => <View key={app.packageName} style={styles.ruleCard}><View style={styles.ruleRow}><View style={styles.ruleApp}><Text style={styles.appName}>{app.label}</Text><Text style={styles.muted}>Hoje: {formatTime(usage[app.packageName] ?? 0)}</Text></View><TextInput style={styles.limitInput} keyboardType="number-pad" placeholder="min/dia" value={String(config.appLimits[app.packageName] || '')} onChangeText={value => setAppLimit(app.packageName, value)} /></View><Text style={styles.label}>Horário proibido</Text><View style={styles.timeRow}><TextInput style={styles.timeInput} defaultValue={config.appSchedules[app.packageName]?.[0]?.start ?? ''} placeholder="08:00" onEndEditing={event => setAppSchedule(app.packageName, 'start', event.nativeEvent.text || '08:00')} /><Text style={styles.muted}>até</Text><TextInput style={styles.timeInput} defaultValue={config.appSchedules[app.packageName]?.[0]?.end ?? ''} placeholder="16:00" onEndEditing={event => setAppSchedule(app.packageName, 'end', event.nativeEvent.text || '16:00')} /><Pressable onPress={() => { void save({ ...config, appSchedules: { ...config.appSchedules, [app.packageName]: [] } }); }}><Text style={styles.delete}>Limpar</Text></Pressable></View></View>)}</ScrollView>}

      <View style={styles.navigation}>{([
        ['home', '⌂', 'Início'], ['apps', '▦', 'Apps'], ['groups', '◫', 'Grupos'], ['rules', '◷', 'Limites'],
      ] as [Tab, string, string][]).map(([item, icon, label]) => <Pressable key={item} onPress={() => setTab(item)} style={styles.navItem} accessibilityRole="button" accessibilityState={{ selected: tab === item }}><Text style={[styles.navIcon, tab === item && styles.navSelected]}>{icon}</Text><Text style={[styles.navLabel, tab === item && styles.navSelected]}>{label}</Text></Pressable>)}</View>
    </View>
  </SafeAreaView>;
}

function LauncherTile({ app, millis, starred, onStar, onOpen }: { app?: AppInfo; millis: number; starred: boolean; onStar: () => void; onOpen: () => void }) {
  if (!app) return null;
  return <View style={styles.tile}>
    <Pressable style={styles.tileOpen} onPress={onOpen} accessibilityRole="button" accessibilityLabel={`Abrir ${app.label}`}>
      <View style={styles.appIcon}><Text style={styles.iconLetter}>{app.label.slice(0, 1).toLocaleUpperCase()}</Text></View>
      <Text style={styles.tileName} numberOfLines={1}>{app.label}</Text>
      <Text style={styles.tileUsage}>{formatTime(millis)}</Text>
    </Pressable>
    <Pressable style={styles.tileStar} onPress={onStar} hitSlop={10} accessibilityLabel={starred ? 'Remover dos favoritos' : 'Adicionar aos favoritos'}><Text style={styles.star}>{starred ? '★' : '☆'}</Text></Pressable>
  </View>;
}

function formatTime(ms: number) { const minutes = Math.floor(ms / 60_000); return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)}h ${minutes % 60}min`; }

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#f5f7f3' }, screen: { flex: 1, backgroundColor: '#f5f7f3' }, flex: { flex: 1 }, loading: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  topBar: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 22, paddingTop: 10, paddingBottom: 12 }, brand: { color: '#1c2a22', fontSize: 25, fontWeight: '800', letterSpacing: -0.8 }, subtitle: { color: '#788079', marginTop: 1, fontSize: 12 }, refreshButton: { width: 42, height: 42, borderRadius: 21, backgroundColor: '#e9ede7', alignItems: 'center', justifyContent: 'center' }, refreshIcon: { fontSize: 25, color: '#354b3d' },
  notice: { marginHorizontal: 18, marginBottom: 8, padding: 11, borderRadius: 12, backgroundColor: '#e7ece7' }, noticeText: { color: '#38473e', fontSize: 12, lineHeight: 18 }, ownerNotice: { marginHorizontal: 18, marginBottom: 8, padding: 10, borderRadius: 12, backgroundColor: '#e2e9df' }, ownerText: { color: '#405a46', fontSize: 12, fontWeight: '600' },
  homeContent: { paddingHorizontal: 20, paddingBottom: 26 }, clockBlock: { alignItems: 'center', paddingTop: 10, paddingBottom: 20 }, clock: { color: '#1d2a23', fontSize: 48, fontWeight: '300', letterSpacing: -1.5, fontVariant: ['tabular-nums'] }, date: { color: '#758078', fontSize: 13, marginTop: 2, textTransform: 'capitalize' }, searchBox: { minHeight: 48, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 15, backgroundColor: '#e8ece6', borderRadius: 15, marginBottom: 26 }, searchIcon: { fontSize: 25, color: '#617067', marginRight: 10 }, searchPrompt: { color: '#7a837d', fontSize: 14 }, sectionHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }, sectionTitle: { color: '#25352b', fontSize: 17, fontWeight: '700' }, sectionAction: { color: '#536d5b', fontSize: 12, fontWeight: '600' },
  appGrid: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 16 }, tile: { width: '25%', minHeight: 108, alignItems: 'center', position: 'relative', paddingTop: 3 }, tileOpen: { alignItems: 'center', width: '100%' }, appIcon: { width: 54, height: 54, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: '#dfe8df', borderWidth: 1, borderColor: '#d6e0d6' }, iconLetter: { fontSize: 21, fontWeight: '700', color: '#486052' }, tileName: { maxWidth: '94%', marginTop: 6, color: '#28362d', fontSize: 11, fontWeight: '600', textAlign: 'center' }, tileUsage: { color: '#909891', fontSize: 9, marginTop: 2 }, tileStar: { position: 'absolute', top: -3, right: 6, width: 24, height: 24, alignItems: 'center', justifyContent: 'center' }, star: { fontSize: 17, color: '#55705e' }, emptyFavorites: { padding: 18, backgroundColor: '#fff', borderRadius: 16, borderWidth: 1, borderColor: '#e8ebe5' }, emptyTitle: { color: '#29382e', fontSize: 14, fontWeight: '700', marginBottom: 4 }, muted: { color: '#858e87', fontSize: 12, lineHeight: 18 }, emptyAction: { color: '#536d5b', fontWeight: '700', marginTop: 12, fontSize: 12 }, groupsSection: { marginTop: 26 }, homeGroup: { marginTop: 9, backgroundColor: '#fff', borderRadius: 15, padding: 12, borderWidth: 1, borderColor: '#e9ece6' }, homeGroupHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 2 }, groupTitle: { fontSize: 15, fontWeight: '700', color: '#27372d', marginBottom: 2 }, chevron: { color: '#617468', fontSize: 22, paddingHorizontal: 5 }, usageCard: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: '#e8ece6', borderRadius: 15, marginTop: 22, paddingHorizontal: 16, paddingVertical: 13 }, usageLabel: { color: '#738077', fontSize: 11 }, usageValue: { color: '#2e4335', fontSize: 17, fontWeight: '700', marginTop: 2 },
  drawerHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', paddingHorizontal: 20, paddingTop: 14, paddingBottom: 10 }, inputSearch: { height: 45, flexDirection: 'row', alignItems: 'center', backgroundColor: '#e8ece6', borderRadius: 13, marginHorizontal: 18, paddingHorizontal: 12 }, searchInput: { flex: 1, color: '#25352b', fontSize: 14, paddingVertical: 8 }, drawerGrid: { paddingHorizontal: 10, paddingTop: 18, paddingBottom: 24 },
  navigation: { flexDirection: 'row', justifyContent: 'space-around', alignItems: 'center', minHeight: 58, paddingHorizontal: 8, backgroundColor: '#f5f7f3', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#e2e7e0' }, navItem: { alignItems: 'center', justifyContent: 'center', minWidth: 58, paddingVertical: 5 }, navIcon: { color: '#818c83', fontSize: 19, lineHeight: 22 }, navLabel: { color: '#818c83', fontSize: 10, fontWeight: '500', marginTop: 2 }, navSelected: { color: '#345340', fontWeight: '800' },
  content: { paddingHorizontal: 18, paddingTop: 18, paddingBottom: 24 }, newGroup: { flexDirection: 'row', gap: 8, marginVertical: 14 }, input: { minHeight: 42, paddingHorizontal: 12, borderWidth: 1, borderColor: '#e3e6e0', borderRadius: 10, color: '#24332a', backgroundColor: '#fff' }, newGroupInput: { flex: 1 }, addButton: { backgroundColor: '#26382d', borderRadius: 10, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 }, addText: { color: '#fff', fontWeight: '600' }, card: { backgroundColor: '#fff', borderRadius: 14, padding: 14, marginBottom: 14, borderWidth: 1, borderColor: '#eceee9' }, label: { color: '#67736a', fontSize: 12, fontWeight: '600', marginTop: 14, marginBottom: 6 }, pickRow: { flexDirection: 'row', alignItems: 'center', gap: 9, paddingVertical: 6 }, groupAppSelect: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 9 }, groupLimitInput: { width: 78, minHeight: 36, textAlign: 'center', borderWidth: 1, borderColor: '#e3e6e0', borderRadius: 9, color: '#24332a', fontSize: 11 }, pickCheck: { color: '#668070', fontSize: 18 }, timeRow: { flexDirection: 'row', alignItems: 'center', gap: 8 }, timeInput: { width: 84, minHeight: 40, textAlign: 'center', borderWidth: 1, borderColor: '#e3e6e0', borderRadius: 10, color: '#24332a' }, delete: { color: '#a15d56', fontSize: 12, marginTop: 14 }, ruleCard: { backgroundColor: '#fff', borderRadius: 12, padding: 12, marginTop: 10 }, ruleRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: '#e3e5e0' }, ruleApp: { flex: 1 }, appName: { color: '#27332c', fontSize: 13, fontWeight: '600' }, limitInput: { width: 82, textAlign: 'center', minHeight: 40, borderWidth: 1, borderColor: '#e3e6e0', borderRadius: 9, color: '#24332a' },
});
