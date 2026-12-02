import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, Image, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { File, Paths } from 'expo-file-system';
import * as IntentLauncher from 'expo-intent-launcher';
import { focusManager, useQuery, useQueryClient } from '@tanstack/react-query';
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import Constants from 'expo-constants';
import * as Updates from 'expo-updates';
import DevicePolicy, { AppInfo, Group, LauncherConfig } from './src/devicePolicy';
import AppMultiSelectModal from './src/components/AppMultiSelectModal';
import { useHomeHandler } from './src/hooks/useHomeHandler';
import { queryCacheMaxAge, queryClient, queryPersister } from './src/queryCache';
import { ApkRelease, findNewApkRelease } from './src/githubRelease';

const emptyConfig: LauncherConfig = { favorites: [], groups: [], appLimits: {}, appSchedules: {} };
type Tab = 'home' | 'apps' | 'settings';

export default function App() {
  return <PersistQueryClientProvider client={queryClient} persistOptions={{ persister: queryPersister, maxAge: queryCacheMaxAge }}>
    <SafeAreaProvider><LauncherApp /></SafeAreaProvider>
  </PersistQueryClientProvider>;
}

function LauncherApp() {
  const query = useQueryClient();
  const [todayKey, setTodayKey] = useState(() => localDateKey(new Date()));
  const configQuery = useQuery({
    queryKey: ['launcherConfig'],
    queryFn: async () => (await DevicePolicy.loadConfig()) ?? emptyConfig,
    staleTime: Infinity,
  });
  const appsQuery = useQuery({
    queryKey: ['launcherApps'],
    queryFn: () => DevicePolicy.listApps(),
    staleTime: 10 * 60 * 1000,
  });
  const usageQuery = useQuery({
    queryKey: ['usageToday', todayKey],
    queryFn: () => DevicePolicy.getTodayUsage(),
    staleTime: 10 * 1000,
    refetchInterval: 20 * 1000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
  });
  const config = configQuery.data ?? emptyConfig;
  const apps = appsQuery.data ?? [];
  const usage = usageQuery.data ?? {};
  const [tab, setTab] = useState<Tab>('home');
  const [settingsTab, setSettingsTab] = useState<'groups' | 'rules'>('groups');
  const [groupName, setGroupName] = useState('');
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [editingGroupApps, setEditingGroupApps] = useState<string[]>([]);
  const [updatesBusy, setUpdatesBusy] = useState(false);
  const [apkRelease, setApkRelease] = useState<ApkRelease | null>(null);
  const [apkDownloadBusy, setApkDownloadBusy] = useState(false);
  const [apkDownloadProgress, setApkDownloadProgress] = useState(0);
  const updateCheckInProgress = useRef(false);
  const lastAutomaticUpdateCheck = useRef(0);
  const [search, setSearch] = useState('');
  const [now, setNow] = useState(() => new Date());
  const [isHomeApp, setIsHomeApp] = useState(() => DevicePolicy.isHomeApp());

  useHomeHandler(event => {
    if (event.source === 'back' && event.isHome) event.cancel();
  }, { isHome: tab === 'home', onHome: () => setTab('home') });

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

  const runUpdateCheck = useCallback(async (silent: boolean) => {
    if (!Updates.isEnabled) {
      if (!silent) Alert.alert('Atualizações indisponíveis', 'A verificação OTA está disponível em builds de preview ou produção, não no modo de desenvolvimento.');
      return;
    }
    if (updateCheckInProgress.current) return;
    if (silent && Date.now() - lastAutomaticUpdateCheck.current < 60 * 60 * 1000) return;

    updateCheckInProgress.current = true;
    lastAutomaticUpdateCheck.current = Date.now();
    setUpdatesBusy(true);
    try {
      const result = await Updates.checkForUpdateAsync();
      if (!result.isAvailable) {
        if (!silent) Alert.alert('App atualizado', 'Não há atualizações disponíveis para este canal.');
        return;
      }
      const download = await Updates.fetchUpdateAsync();
      if (download.isNew) {
        await Updates.reloadAsync();
        return;
      }
      if (!silent) Alert.alert('Não foi possível instalar', 'A atualização não foi baixada. Tente novamente mais tarde.');
    } catch (error) {
      if (silent) console.warn('Falha ao verificar atualizações OTA:', error);
      else Alert.alert('Falha ao atualizar', String(error));
    } finally {
      updateCheckInProgress.current = false;
      setUpdatesBusy(false);
    }
  }, []);

  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      focusManager.setFocused(state === 'active');
      if (state === 'active') {
        const nextDay = localDateKey(new Date());
        setTodayKey(nextDay);
        setIsHomeApp(DevicePolicy.isHomeApp());
        void runUpdateCheck(true);
      }
    });
    focusManager.setFocused(AppState.currentState === 'active');
    return () => sub.remove();
  }, [runUpdateCheck]);
  useEffect(() => {
    const startupCheck = setTimeout(() => { void runUpdateCheck(true); }, 12_000);
    const hourlyCheck = setInterval(() => {
      if (AppState.currentState === 'active') void runUpdateCheck(true);
    }, 60 * 60 * 1000);
    return () => {
      clearTimeout(startupCheck);
      clearInterval(hourlyCheck);
    };
  }, [runUpdateCheck]);
  useEffect(() => {
    void DevicePolicy.startMonitoring().catch(error => Alert.alert('Não foi possível iniciar o monitoramento', String(error)));
    let cancelled = false;
    void (async () => {
      try {
        let homeApp = DevicePolicy.isHomeApp();
        if (!homeApp) homeApp = await DevicePolicy.requestHomeRole(false);
        if (!cancelled) setIsHomeApp(homeApp);
      } catch (error) {
        if (!cancelled) Alert.alert('Não foi possível verificar o launcher padrão', String(error));
      }
    })();
    return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    if (configQuery.data && usageQuery.data) void enforce(configQuery.data, usageQuery.data);
  }, [configQuery.data, usageQuery.data, enforce]);
  useEffect(() => {
    const interval = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(interval);
  }, []);

  const save = async (next: LauncherConfig) => {
    query.setQueryData(['launcherConfig'], next);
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
  const checkAndInstallUpdate = async () => {
    if (updatesBusy) return;
    setUpdatesBusy(true);
    let release: ApkRelease | null;
    try {
      release = await findNewApkRelease(Constants.expoConfig?.version ?? '0.0.0');
    } catch (error) {
      Alert.alert('Falha ao verificar releases', String(error));
      return;
    } finally {
      setUpdatesBusy(false);
    }
    if (release) {
      setApkRelease(release);
      return;
    }
    void runUpdateCheck(false);
  };
  const downloadAndOpenApk = async () => {
    if (!apkRelease || apkDownloadBusy) return;
    if (!DevicePolicy.canInstallPackages()) {
      await IntentLauncher.startActivityAsync(IntentLauncher.ActivityAction.MANAGE_UNKNOWN_APP_SOURCES, {
        data: `package:${Constants.expoConfig?.android?.package ?? 'com.ligmalauncher.ligma_launcher'}`,
      });
      return;
    }
    setApkDownloadBusy(true);
    setApkDownloadProgress(0);
    try {
      const file = new File(Paths.cache, `ligma-launcher-${apkRelease.version}.apk`);
      const downloaded = await File.downloadFileAsync(apkRelease.apkUrl, file, {
        idempotent: true,
        onProgress: ({ bytesWritten, totalBytes }) => {
          if (totalBytes > 0) setApkDownloadProgress(Math.min(100, Math.floor(bytesWritten / totalBytes * 100)));
        },
      });
      if (!downloaded.exists || !downloaded.contentUri) throw new Error('O arquivo APK não foi baixado corretamente.');
      await IntentLauncher.startActivityAsync('android.intent.action.VIEW', {
        data: downloaded.contentUri,
        type: 'application/vnd.android.package-archive',
        flags: 1,
      });
    } catch (error) {
      Alert.alert('Falha ao abrir o APK', String(error));
    } finally {
      setApkDownloadBusy(false);
    }
  };
  const refresh = () => query.invalidateQueries();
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

  if (configQuery.isPending || appsQuery.isPending || usageQuery.isPending) return <SafeAreaView style={styles.safe} edges={['top', 'right', 'bottom', 'left']}><View style={styles.loading}><ActivityIndicator color="#a5c7ae" /><StatusBar style="light" /></View></SafeAreaView>;

  return <SafeAreaView style={styles.safe} edges={['top', 'right', 'bottom', 'left']}>
    <StatusBar style="light" />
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
      <Pressable style={[styles.updateButton, updatesBusy && styles.updateButtonBusy]} onPress={() => { void checkAndInstallUpdate(); }} disabled={updatesBusy} accessibilityRole="button">
        {updatesBusy ? <ActivityIndicator size="small" color="#152019" /> : null}
        <Text style={styles.updateButtonText}>{updatesBusy ? 'Verificando e instalando…' : 'Verificar atualizações'}</Text>
      </Pressable>
      <View style={styles.versionCard}>
        <View style={styles.versionRow}>
          <Text style={styles.versionLabel}>Versão do app</Text>
          <Text style={styles.versionValue}>{Constants.expoConfig?.version ?? Updates.runtimeVersion ?? '—'}</Text>
        </View>
        <View style={styles.versionDivider} />
        <View style={styles.versionRow}>
          <Text style={styles.versionLabel}>Bundle JS</Text>
          <View style={styles.bundleDetails}>
            <Text style={styles.versionValue} selectable>{Updates.updateId ?? '—'}</Text>
            <Text style={styles.versionNote}>{Updates.isEnabled ? (Updates.isEmbeddedLaunch ? 'Incluído no APK' : 'EAS Update') : 'Updates desativado'}</Text>
          </View>
        </View>
        <Text style={styles.runtimeNote}>Runtime {Updates.runtimeVersion ?? '—'} · Canal {Updates.channel ?? '—'}</Text>
      </View>
      {!DevicePolicy.isUsageAccessGranted() ? <Pressable style={styles.permissionButton} onPress={() => DevicePolicy.openUsageAccessSettings()}><Text style={styles.permissionText}>Ativar acesso ao uso</Text></Pressable> : null}
      {DevicePolicy.isDeviceOwner() ? <Pressable style={styles.permissionButton} onPress={() => Alert.alert('Desativar administração?', 'Isso libera os apps suspensos e remove o Device Owner deste aparelho.', [{ text: 'Cancelar', style: 'cancel' }, { text: 'Desativar', style: 'destructive', onPress: () => { void DevicePolicy.releaseDeviceOwner().then(refresh); } }])}><Text style={styles.permissionText}>Desativar Device Owner</Text></Pressable> : null}
      {settingsTab === 'groups' && <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.newGroup}><TextInput style={[styles.input, styles.newGroupInput]} placeholder="Nome do grupo" value={groupName} onChangeText={setGroupName} /><Pressable style={styles.addButton} onPress={addGroup}><Text style={styles.addText}>Criar</Text></Pressable></View>
        {config.groups.map(group => <View key={group.id} style={styles.card}>
          <View style={styles.groupHeader}>
            <View style={styles.groupHeaderCopy}><Text style={styles.groupTitle}>{group.name}</Text><Text style={styles.muted}>Uso hoje: {formatTime(group.apps.reduce((sum, pkg) => sum + (usage[pkg] ?? 0), 0))}</Text></View>
            <Pressable style={styles.editAppsButton} onPress={() => { setEditingGroupId(group.id); setEditingGroupApps(group.apps); }} accessibilityRole="button"><Text style={styles.editAppsText}>Editar lista</Text></Pressable>
          </View>
          <View style={styles.groupAppsList}>
            {apps.filter(app => group.apps.includes(app.packageName)).map(app => <View key={app.packageName} style={styles.groupAppRow}>
              <Image source={{ uri: app.icon }} style={styles.groupAppIcon} />
              <Text style={styles.groupAppName} numberOfLines={1}>{app.label}</Text>
              <TextInput style={styles.groupLimitInput} keyboardType="number-pad" placeholder="min/dia" placeholderTextColor="#89958b" value={String(group.appLimits?.[app.packageName] || '')} onChangeText={value => setGroupAppLimit(group, app.packageName, value)} accessibilityLabel={`Limite diário para ${app.label}`} />
            </View>)}
            {group.apps.length === 0 ? <Text style={styles.muted}>Nenhum app neste grupo.</Text> : null}
          </View>
          <Text style={styles.label}>Limite do grupo (min/dia)</Text>
          <TextInput style={styles.input} keyboardType="number-pad" value={String(group.limitMinutes || '')} placeholder="Sem limite" onChangeText={value => updateGroup(group.id, { limitMinutes: Number(value) || 0 })} />
          <Text style={styles.label}>Horário proibido</Text>
          <View style={styles.timeRow}>
            <TextInput style={styles.timeInput} defaultValue={group.blockedTimes[0]?.start ?? ''} placeholder="08:00" onEndEditing={event => { const window = { start: event.nativeEvent.text || '08:00', end: group.blockedTimes[0]?.end ?? '16:00' }; updateGroup(group.id, { blockedTimes: [window] }); }} />
            <Text style={styles.muted}>até</Text>
            <TextInput style={styles.timeInput} defaultValue={group.blockedTimes[0]?.end ?? ''} placeholder="16:00" onEndEditing={event => { const window = { start: group.blockedTimes[0]?.start ?? '08:00', end: event.nativeEvent.text || '16:00' }; updateGroup(group.id, { blockedTimes: [window] }); }} />
          </View>
          <Pressable onPress={() => { void save({ ...config, groups: config.groups.filter(item => item.id !== group.id) }); }}><Text style={styles.delete}>Excluir grupo</Text></Pressable>
        </View>)}
      </ScrollView>}
      {settingsTab === 'rules' && <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">{apps.filter(app => config.favorites.includes(app.packageName) || Object.hasOwn(config.appLimits, app.packageName) || Object.hasOwn(config.appSchedules, app.packageName)).map(app => <View key={app.packageName} style={styles.ruleCard}><View style={styles.ruleRow}><View style={styles.ruleApp}><Text style={styles.appName}>{app.label}</Text><Text style={styles.muted}>Hoje: {formatTime(usage[app.packageName] ?? 0)}</Text></View><TextInput style={styles.limitInput} keyboardType="number-pad" placeholder="min/dia" value={String(config.appLimits[app.packageName] || '')} onChangeText={value => setAppLimit(app.packageName, value)} /></View><Text style={styles.label}>Horário proibido</Text><View style={styles.timeRow}><TextInput style={styles.timeInput} defaultValue={config.appSchedules[app.packageName]?.[0]?.start ?? ''} placeholder="08:00" onEndEditing={event => setAppSchedule(app.packageName, 'start', event.nativeEvent.text || '08:00')} /><Text style={styles.muted}>até</Text><TextInput style={styles.timeInput} defaultValue={config.appSchedules[app.packageName]?.[0]?.end ?? ''} placeholder="16:00" onEndEditing={event => setAppSchedule(app.packageName, 'end', event.nativeEvent.text || '16:00')} /><Pressable onPress={() => { void save({ ...config, appSchedules: { ...config.appSchedules, [app.packageName]: [] } }); }}><Text style={styles.delete}>Limpar</Text></Pressable></View></View>)}</ScrollView>}
      <AppMultiSelectModal
        key={editingGroupId ?? 'closed'}
        visible={tab === 'settings' && editingGroupId !== null}
        apps={apps}
        selectedPackages={editingGroupApps}
        onCancel={() => setEditingGroupId(null)}
        onSave={selectedPackages => {
          const group = config.groups.find(item => item.id === editingGroupId);
          if (group) {
            const selected = new Set(selectedPackages);
            const appLimits = Object.fromEntries(Object.entries(group.appLimits ?? {}).filter(([pkg]) => selected.has(pkg)));
            void updateGroup(group.id, { apps: selectedPackages, appLimits });
          }
          setEditingGroupId(null);
        }}
      />
    </View>}
    <Modal visible={apkRelease !== null} transparent animationType="fade" onRequestClose={() => setApkRelease(null)}>
      <View style={styles.modalBackdrop}>
        <View style={styles.updateModal}>
          <Text style={styles.modalTitle}>Atualização via APK</Text>
          <Text style={styles.modalVersion}>{apkRelease?.name} · {apkRelease?.tag}</Text>
          <Text style={styles.modalCopy}>Esta versão precisa ser baixada como APK. Ao continuar, o Android abrirá o instalador para você confirmar a atualização.</Text>
          {apkDownloadBusy ? <Text style={styles.downloadProgress}>{apkDownloadProgress > 0 ? `Baixando… ${apkDownloadProgress}%` : 'Iniciando download…'}</Text> : null}
          <Pressable style={[styles.installButton, apkDownloadBusy && styles.installButtonBusy]} onPress={() => { void downloadAndOpenApk(); }} disabled={apkDownloadBusy}>
            <Text style={styles.installButtonText}>{apkDownloadBusy ? 'Baixando APK…' : DevicePolicy.canInstallPackages() ? 'Atualizar' : 'Permitir instalação'}</Text>
          </Pressable>
          <Pressable style={styles.modalCancel} onPress={() => setApkRelease(null)} disabled={apkDownloadBusy}>
            <Text style={styles.modalCancelText}>Agora não</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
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
function localDateKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

const styles = StyleSheet.create({
  modalBackdrop: { flex: 1, justifyContent: 'center', padding: 24, backgroundColor: 'rgba(0,0,0,0.68)' }, updateModal: { padding: 20, borderRadius: 18, backgroundColor: '#1a201c', borderWidth: 1, borderColor: '#38443b' }, modalTitle: { color: '#e6eee7', fontSize: 19, fontWeight: '700' }, modalVersion: { marginTop: 8, color: '#a5c7ae', fontSize: 13, fontWeight: '600' }, modalCopy: { marginTop: 12, color: '#b8c2ba', fontSize: 13, lineHeight: 20 }, downloadProgress: { marginTop: 14, color: '#a5c7ae', fontSize: 12 }, installButton: { minHeight: 46, marginTop: 20, borderRadius: 11, backgroundColor: '#a5c7ae', alignItems: 'center', justifyContent: 'center' }, installButtonBusy: { opacity: 0.7 }, installButtonText: { color: '#152019', fontSize: 14, fontWeight: '700' }, modalCancel: { minHeight: 42, marginTop: 6, alignItems: 'center', justifyContent: 'center' }, modalCancelText: { color: '#b8c2ba', fontSize: 13, fontWeight: '600' },
  safe: { flex: 1, backgroundColor: '#101310' }, flex: { flex: 1 }, loading: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  homeScreen: { flex: 1, backgroundColor: '#101310', alignItems: 'center' }, clock: { color: '#edf2ed', fontSize: 62, fontWeight: '300', letterSpacing: -2, fontVariant: ['tabular-nums'], marginTop: 48 }, homeApps: { flexGrow: 1, width: '100%', paddingHorizontal: 14, paddingTop: 50, paddingBottom: 16 }, appGrid: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 18 }, homeApp: { width: '25%', alignItems: 'center', paddingVertical: 8 }, homeAppImage: { width: 58, height: 58, borderRadius: 17 }, homeAppLabel: { maxWidth: '94%', marginTop: 5, color: '#dce5de', fontSize: 11, textAlign: 'center' },
  dock: { minHeight: 74, width: '100%', flexDirection: 'row', justifyContent: 'center', alignItems: 'center', paddingHorizontal: 22, paddingBottom: 5, gap: 20 }, setHomeButton: { borderRadius: 20, paddingHorizontal: 16, paddingVertical: 10, backgroundColor: '#252d27' }, setHomeText: { color: '#dce7de', fontSize: 12, fontWeight: '600' }, drawerButton: { width: 54, height: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center', backgroundColor: '#252d27' }, drawerButtonIcon: { color: '#dce7de', fontSize: 30, lineHeight: 34 },
  pageBar: { minHeight: 54, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 14 }, pageTitle: { color: '#e6eee7', fontSize: 18, fontWeight: '600' }, pageAction: { width: 42, height: 42, alignItems: 'center', justifyContent: 'center' }, pageActionText: { color: '#dce7de', fontSize: 34, lineHeight: 38 }, settingsIcon: { color: '#dce7de', fontSize: 20 }, inputSearch: { height: 44, backgroundColor: '#202722', borderRadius: 12, marginHorizontal: 18, marginTop: 6, paddingHorizontal: 14 }, searchInput: { flex: 1, color: '#e6eee7', fontSize: 14, paddingVertical: 8 }, drawerGrid: { paddingHorizontal: 10, paddingTop: 18, paddingBottom: 24 },
  tile: { width: '25%', minHeight: 98, alignItems: 'center', position: 'relative', paddingTop: 3 }, tileOpen: { alignItems: 'center', width: '100%' }, appIcon: { width: 54, height: 54, borderRadius: 16 }, tileName: { maxWidth: '94%', marginTop: 6, color: '#e1e9e2', fontSize: 11, fontWeight: '600', textAlign: 'center' }, tileUsage: { color: '#9aa69c', fontSize: 9, marginTop: 2 }, tileStar: { position: 'absolute', top: -3, right: 6, width: 24, height: 24, alignItems: 'center', justifyContent: 'center' }, star: { fontSize: 17, color: '#a5c7ae' },
  settingsTabs: { flexDirection: 'row', justifyContent: 'center', gap: 8, paddingVertical: 8 }, settingsTab: { paddingHorizontal: 18, paddingVertical: 8, borderRadius: 20, backgroundColor: '#202722' }, settingsTabSelected: { backgroundColor: '#2d4132' }, settingsTabText: { color: '#a4aea6', fontSize: 12 }, settingsTabTextSelected: { color: '#d8ecdc', fontWeight: '700' }, updateButton: { minHeight: 44, marginHorizontal: 18, marginTop: 4, marginBottom: 6, borderRadius: 11, backgroundColor: '#a5c7ae', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9 }, updateButtonBusy: { opacity: 0.75 }, updateButtonText: { color: '#152019', fontSize: 13, fontWeight: '700' }, versionCard: { marginHorizontal: 18, marginBottom: 4, paddingHorizontal: 13, paddingVertical: 11, backgroundColor: '#1a201c', borderWidth: 1, borderColor: '#303a33', borderRadius: 11 }, versionRow: { minHeight: 27, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }, versionLabel: { color: '#9aa69c', fontSize: 12 }, versionValue: { color: '#e2eae3', fontSize: 12, fontWeight: '600', flexShrink: 1, textAlign: 'right' }, bundleDetails: { flex: 1, alignItems: 'flex-end', gap: 2 }, versionNote: { color: '#9aa69c', fontSize: 10 }, versionDivider: { height: StyleSheet.hairlineWidth, backgroundColor: '#303a33', marginVertical: 5 }, runtimeNote: { marginTop: 7, color: '#89958b', fontSize: 10 }, permissionButton: { marginHorizontal: 18, marginTop: 6, paddingHorizontal: 13, paddingVertical: 11, borderRadius: 10, backgroundColor: '#252d27' }, permissionText: { color: '#dce7de', fontSize: 12, fontWeight: '600' },
  content: { paddingHorizontal: 18, paddingTop: 12, paddingBottom: 24 }, newGroup: { flexDirection: 'row', gap: 8, marginBottom: 14 }, input: { minHeight: 42, paddingHorizontal: 12, borderWidth: 1, borderColor: '#354038', borderRadius: 10, color: '#e5ece6', backgroundColor: '#1a201c' }, newGroupInput: { flex: 1 }, addButton: { backgroundColor: '#a5c7ae', borderRadius: 10, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 }, addText: { color: '#152019', fontWeight: '600' }, card: { backgroundColor: '#1a201c', borderRadius: 14, padding: 14, marginBottom: 14, borderWidth: 1, borderColor: '#303a33' }, groupHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 }, groupHeaderCopy: { flex: 1 }, editAppsButton: { borderWidth: 1, borderColor: '#536658', borderRadius: 9, paddingHorizontal: 11, paddingVertical: 8 }, editAppsText: { color: '#b9d9c1', fontSize: 12, fontWeight: '600' }, groupAppsList: { gap: 8, marginTop: 14 }, groupAppRow: { flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 42 }, groupAppIcon: { width: 32, height: 32, borderRadius: 9 }, groupAppName: { flex: 1, color: '#e2eae3', fontSize: 12, fontWeight: '500' }, groupLimitInput: { width: 78, minHeight: 36, textAlign: 'center', borderWidth: 1, borderColor: '#354038', borderRadius: 9, color: '#e5ece6', fontSize: 11 }, label: { color: '#a4aea6', fontSize: 12, fontWeight: '600', marginTop: 14, marginBottom: 6 }, timeRow: { flexDirection: 'row', alignItems: 'center', gap: 8 }, timeInput: { width: 84, minHeight: 40, textAlign: 'center', borderWidth: 1, borderColor: '#354038', borderRadius: 10, color: '#e5ece6' }, delete: { color: '#e08e86', fontSize: 12, marginTop: 14 }, ruleCard: { backgroundColor: '#1a201c', borderRadius: 12, padding: 12, marginTop: 10 }, ruleRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: '#303a33' }, ruleApp: { flex: 1 }, appName: { color: '#e2eae3', fontSize: 13, fontWeight: '600' }, muted: { color: '#9aa69c', fontSize: 12, lineHeight: 18 }, groupTitle: { fontSize: 15, fontWeight: '700', color: '#e2eae3', marginBottom: 2 }, limitInput: { width: 82, textAlign: 'center', minHeight: 40, borderWidth: 1, borderColor: '#354038', borderRadius: 9, color: '#e5ece6' },
});
