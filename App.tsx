import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, Image, Modal, PanResponder, Pressable, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { File, Paths } from 'expo-file-system';
import * as IntentLauncher from 'expo-intent-launcher';
import { focusManager, useQuery, useQueryClient } from '@tanstack/react-query';
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import { createNavigationContainerRef, NavigationContainer } from '@react-navigation/native';
import { createMaterialTopTabNavigator } from '@react-navigation/material-top-tabs';
import Constants from 'expo-constants';
import * as Updates from 'expo-updates';
import * as Linking from 'expo-linking';
import { ChevronDown, ChevronLeft, CirclePower, Computer, Grid3X3, MessageCircle, Phone, Settings, Shield } from 'lucide-react-native';
import DevicePolicy, { AppInfo, Group, LauncherConfig } from './src/devicePolicy';
import AppMultiSelectModal from './src/components/AppMultiSelectModal';
import DevicesTab from './src/components/DevicesTab';
import { useHomeHandler } from './src/hooks/useHomeHandler';
import { getBlockedPackages } from './src/enforcement';
import Animated, { Easing, interpolate, runOnJS, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { queryCacheMaxAge, queryClient, queryPersister } from './src/queryCache';
import { ApkRelease, findNewApkRelease } from './src/githubRelease';
import { LauncherDevice } from './src/deviceList';

const DEFAULT_LIGMA_POST_URL = 'http://192.168.3.144/api/pulsegpio4';
const DEFAULT_LIGMA_PING_IP = '192.168.3.140';
async function probeLigmaState(ip: string, timeoutMs: number): Promise<boolean | null> {
  const answers: Array<boolean | null> = [];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    answers.push(await DevicePolicy.pingHost(ip, timeoutMs));
    if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 250));
  }
  if (answers.every(answer => answer === true)) return true;
  // A failed probe cannot prove that the machine is powered off; treating it
  // as off could send a physical toggle pulse to a running host.
  return null;
}
const emptyConfig: LauncherConfig = {
  favorites: [], groups: [], appLimits: {}, appSchedules: {},
  ligmaPostUrl: DEFAULT_LIGMA_POST_URL, ligmaPingIp: DEFAULT_LIGMA_PING_IP,
};
type Tab = 'home' | 'apps' | 'settings';
type HomePagerRoutes = { Devices: undefined; Home: undefined };
const HomePager = createMaterialTopTabNavigator<HomePagerRoutes>();
const homePagerRef = createNavigationContainerRef<HomePagerRoutes>();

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
  const vpnQuery = useQuery({
    queryKey: ['vpnActive'],
    queryFn: () => DevicePolicy.isVpnActive(),
    staleTime: 0,
    refetchInterval: 5_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
  });
  const config = configQuery.data ?? emptyConfig;
  const ligmaPostUrl = config.ligmaPostUrl ?? DEFAULT_LIGMA_POST_URL;
  const ligmaPingIp = config.ligmaPingIp ?? DEFAULT_LIGMA_PING_IP;
  const ligmaPingQuery = useQuery({
    queryKey: ['ligmaPing', ligmaPingIp],
    queryFn: () => probeLigmaState(ligmaPingIp, 800),
    enabled: Boolean(ligmaPingIp),
    staleTime: 0,
    retry: false,
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
  });
  const [ligmaOptimisticState, setLigmaOptimisticState] = useState<boolean | null>(null);
  const ligmaOverrideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ligmaPingOnline = ligmaPingQuery.isFetchedAfterMount && !ligmaPingQuery.isError && Date.now() - ligmaPingQuery.dataUpdatedAt <= 20_000 && ligmaPingQuery.data === true;
  const ligmaOnline = ligmaOptimisticState ?? ligmaPingOnline;
  const apps = appsQuery.data ?? [];
  const usage = usageQuery.data ?? {};
  const [tab, setTab] = useState<Tab>('home');
  const [settingsTab, setSettingsTab] = useState<'favorites' | 'groups' | 'rules'>('groups');
  const [groupName, setGroupName] = useState('');
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [editingGroupApps, setEditingGroupApps] = useState<string[]>([]);
  const [editingFavorites, setEditingFavorites] = useState(false);
  const [updatesBusy, setUpdatesBusy] = useState(false);
  const [apkRelease, setApkRelease] = useState<ApkRelease | null>(null);
  const [apkDownloadBusy, setApkDownloadBusy] = useState(false);
  const [apkDownloadProgress, setApkDownloadProgress] = useState(0);
  const [vpnActionBusy, setVpnActionBusy] = useState(false);
  const [ligmaActionBusy, setLigmaActionBusy] = useState(false);
  const [ligmaSettingsVisible, setLigmaSettingsVisible] = useState(false);
  const [ligmaPostUrlDraft, setLigmaPostUrlDraft] = useState(DEFAULT_LIGMA_POST_URL);
  const [ligmaPingIpDraft, setLigmaPingIpDraft] = useState(DEFAULT_LIGMA_PING_IP);
  const [tailscaleIcon, setTailscaleIcon] = useState<string | null>(null);
  const [selectedApp, setSelectedApp] = useState<AppInfo | null>(null);
  const updateCheckInProgress = useRef(false);
  const lastAutomaticUpdateCheck = useRef(0);
  const [search, setSearch] = useState('');
  const [now, setNow] = useState(() => new Date());
  const [isHomeApp, setIsHomeApp] = useState(() => DevicePolicy.isHomeApp());
  const [enforcementStatus, setEnforcementStatus] = useState('');
  const { height: screenHeight } = useWindowDimensions();
  const drawerProgress = useSharedValue(0);
  const [pagerIndex, setPagerIndex] = useState(1);
  const appsScrollOffset = useRef(0);

  const closeDrawer = useCallback(() => {
    drawerProgress.value = withTiming(0, { duration: 230, easing: Easing.out(Easing.cubic) }, finished => {
      if (finished) runOnJS(setTab)('home');
    });
  }, [drawerProgress]);

  useEffect(() => {
    if (tab === 'apps') {
      drawerProgress.value = 0;
      drawerProgress.value = withTiming(1, { duration: 320, easing: Easing.out(Easing.cubic) });
    }
  }, [drawerProgress, tab]);

  const drawerAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: interpolate(drawerProgress.value, [0, 1], [screenHeight, 0]) }],
  }), [screenHeight]);
  const scrimAnimatedStyle = useAnimatedStyle(() => ({
    opacity: interpolate(drawerProgress.value, [0, 1], [0, 0.52]),
  }));
  const homeUnderlayStyle = useAnimatedStyle(() => ({
    transform: [{ scale: interpolate(drawerProgress.value, [0, 1], [1, 0.96]) }],
    opacity: interpolate(drawerProgress.value, [0, 1], [1, 0.66]),
  }));
  const finishDrawerGesture = useCallback((distance: number, velocity: number) => {
    if (distance > Math.min(130, screenHeight * 0.22) || velocity > 0.65) {
      closeDrawer();
    } else {
      drawerProgress.value = withTiming(1, { duration: 200, easing: Easing.out(Easing.cubic) });
    }
  }, [closeDrawer, drawerProgress, screenHeight]);

  const headerPanResponder = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_event, gesture) => gesture.dy > 10 && gesture.dy > Math.abs(gesture.dx) * 1.15,
    onPanResponderMove: (_event, gesture) => { drawerProgress.value = Math.max(0, 1 + gesture.dy / screenHeight); },
    onPanResponderRelease: (_event, gesture) => finishDrawerGesture(gesture.dy, gesture.vy),
    onPanResponderTerminate: (_event, gesture) => finishDrawerGesture(gesture.dy, gesture.vy),
  }), [drawerProgress, finishDrawerGesture, screenHeight]);

  const listPanResponder = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_event, gesture) => appsScrollOffset.current <= 1 && gesture.dy > 10 && gesture.dy > Math.abs(gesture.dx) * 1.15,
    onPanResponderMove: (_event, gesture) => { drawerProgress.value = Math.max(0, 1 + gesture.dy / screenHeight); },
    onPanResponderRelease: (_event, gesture) => finishDrawerGesture(gesture.dy, gesture.vy),
    onPanResponderTerminate: (_event, gesture) => finishDrawerGesture(gesture.dy, gesture.vy),
  }), [drawerProgress, finishDrawerGesture, screenHeight]);

  const homePanResponder = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_event, gesture) => gesture.dy < -28 && Math.abs(gesture.dy) > Math.abs(gesture.dx) * 1.15,
    onPanResponderTerminationRequest: () => false,
    onPanResponderRelease: (_event, gesture) => { if (gesture.dy < -70) setTab('apps'); },
  }), []);

  useHomeHandler(event => {
    if (event.source === 'back' && event.isHome) event.cancel();
  }, {
    isHome: tab === 'home',
    onHome: () => {
      if (tab === 'apps') closeDrawer();
      else if (tab === 'home' && pagerIndex === 0 && homePagerRef.isReady()) homePagerRef.navigate('Home');
      else setTab('home');
    },
  });

  const appMap = useMemo(() => new Map(apps.map(app => [app.packageName, app])), [apps]);
  const filteredApps = useMemo(() => apps.filter(app => app.label.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())), [apps, search]);

  const enforce = useCallback(async (rules: LauncherConfig, today: Record<string, number>) => {
    const blocked = getBlockedPackages(rules, today);
    if (!DevicePolicy.isDeviceOwner()) {
      setEnforcementStatus('Device Owner ausente: o launcher barra toques feitos por aqui, mas o Android não bloqueia aberturas por outros caminhos.');
      return blocked;
    }
    try {
      const failed = await DevicePolicy.setSuspendedPackages([...blocked]);
      setEnforcementStatus(failed.length
        ? `O Android recusou suspender ${failed.length} app(s). Confira o Device Owner e se algum app é o launcher ativo.`
        : 'Proteção do Android ativa.');
    } catch (error) {
      setEnforcementStatus(`Falha ao aplicar bloqueios do Android: ${String(error)}`);
    }
    return blocked;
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
    let cancelled = false;
    void IntentLauncher.getApplicationIconAsync('com.tailscale.ipn')
      .then(icon => { if (!cancelled && icon) setTailscaleIcon(icon); })
      .catch(error => console.warn('Não foi possível carregar o ícone do Tailscale:', error));
    return () => { cancelled = true; };
  }, []);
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
  const openApp = async (pkg: string) => {
    const hasQuota = (config.appLimits[pkg] ?? 0) > 0 || config.groups.some(group => group.apps.includes(pkg) && ((group.appLimits?.[pkg] ?? 0) > 0 || group.limitMinutes > 0));
    if (hasQuota && !DevicePolicy.isUsageAccessGranted()) {
      Alert.alert('Acesso ao uso necessário', 'Ative o acesso ao uso nas Configurações para que o launcher possa conferir esta quota.');
      return;
    }
    const latestUsage = await DevicePolicy.getTodayUsage().catch(() => usage);
    const blockedByRules = getBlockedPackages(config, latestUsage);
    await enforce(config, latestUsage);
    if (blockedByRules.has(pkg)) {
      Alert.alert('App bloqueado', 'Este app atingiu um limite ou está em um horário proibido.');
      return;
    }
    try {
      if (await DevicePolicy.isSuspended(pkg)) {
        Alert.alert('App bloqueado', 'Este app atingiu um limite ou está em um horário proibido.');
        return;
      }
      if (!await DevicePolicy.launchApp(pkg)) Alert.alert('Não foi possível abrir o app', 'O Android não iniciou este aplicativo.');
    } catch (error) {
      Alert.alert('Não foi possível validar o bloqueio', String(error));
    }
  };
  const openSystemAppInfo = async () => {
    if (!selectedApp) return;
    const packageName = selectedApp.packageName;
    setSelectedApp(null);
    try {
      await IntentLauncher.startActivityAsync('android.settings.APPLICATION_DETAILS_SETTINGS', { data: `package:${packageName}` });
      await query.invalidateQueries({ queryKey: ['launcherApps'] });
    } catch (error) {
      Alert.alert('Não foi possível abrir as informações do app', String(error));
    }
  };
  const uninstallSelectedApp = async () => {
    if (!selectedApp) return;
    const packageName = selectedApp.packageName;
    setSelectedApp(null);
    try {
      await IntentLauncher.startActivityAsync('android.intent.action.UNINSTALL_PACKAGE', {
        data: `package:${packageName}`,
        extra: { 'android.intent.extra.RETURN_RESULT': true },
      });
      await query.invalidateQueries({ queryKey: ['launcherApps'] });
    } catch (error) {
      Alert.alert('Não foi possível desinstalar o app', String(error));
    }
  };
  const openPhone = async () => {
    try {
      await IntentLauncher.startActivityAsync('android.intent.action.DIAL');
    } catch (error) {
      Alert.alert('Não foi possível abrir o telefone', String(error));
    }
  };
  const openMessages = async () => {
    try {
      await IntentLauncher.startActivityAsync('android.intent.action.SENDTO', { data: 'smsto:' });
    } catch (error) {
      Alert.alert('Não foi possível abrir as mensagens', String(error));
    }
  };
  const openScrcpyDevice = (device: LauncherDevice) => {
    const url = Linking.createURL('connect', {
      scheme: 'scrcpyandroid',
      queryParams: {
        name: device.name,
        host: device.host,
        port: String(device.port),
      },
    });
    void Linking.openURL(url).catch(error => {
      Alert.alert('Scrcpy Android indisponível', 'Instale ou atualize o app Scrcpy Android no dispositivo para abrir esta conexão.');
    });
  };
  const toggleVpn = async () => {
    if (vpnActionBusy) return;
    setVpnActionBusy(true);
    try {
      const vpnActive = await DevicePolicy.isVpnActive();
      const launched = await DevicePolicy.setTailscaleVpn(!vpnActive);
      if (!launched) {
        Alert.alert('Tailscale não encontrado', 'Instale o app Tailscale para controlar a VPN pelo launcher.');
        return;
      }
      await query.invalidateQueries({ queryKey: ['vpnActive'] });
    } catch (error) {
      Alert.alert('Não foi possível alternar a VPN', String(error));
    } finally {
      setVpnActionBusy(false);
    }
  };
  const openLigmaSettings = () => {
    setLigmaPostUrlDraft(ligmaPostUrl);
    setLigmaPingIpDraft(ligmaPingIp);
    setLigmaSettingsVisible(true);
  };
  const saveLigmaSettings = async () => {
    const url = ligmaPostUrlDraft.trim();
    const ip = ligmaPingIpDraft.trim();
    if (!/^https?:\/\/\S+$/i.test(url)) {
      Alert.alert('URL inválida', 'Informe uma URL HTTP ou HTTPS válida para o POST.');
      return;
    }
    if (!/^[a-zA-Z0-9.-]+$/.test(ip)) {
      Alert.alert('IP inválido', 'Informe um endereço IPv4, IPv6 ou nome de host sem espaços.');
      return;
    }
    try {
      await save({ ...config, ligmaPostUrl: url, ligmaPingIp: ip });
      setLigmaSettingsVisible(false);
      await query.invalidateQueries({ queryKey: ['ligmaPing'] });
    } catch (error) {
      Alert.alert('Não foi possível salvar', String(error));
    }
  };
  const toggleLigma = async () => {
    if (ligmaActionBusy || !vpnQuery.data) return;
    const wasOnline = ligmaOnline;
    setLigmaActionBusy(true);
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10_000);
      try {
        const response = await fetch(ligmaPostUrl, { method: 'POST', signal: controller.signal });
        if (response.status !== 200) throw new Error(`O endpoint respondeu HTTP ${response.status}; era necessário HTTP 200.`);
      } finally {
        clearTimeout(timeout);
      }
      // Treat the acknowledged physical toggle as the expected next state,
      // then fall back to the ping result after a short confirmation window.
      setLigmaOptimisticState(!wasOnline);
      if (ligmaOverrideTimer.current) clearTimeout(ligmaOverrideTimer.current);
      ligmaOverrideTimer.current = setTimeout(() => {
        setLigmaOptimisticState(null);
        void query.invalidateQueries({ queryKey: ['ligmaPing', ligmaPingIp] });
      }, 20_000);
      await query.invalidateQueries({ queryKey: ['ligmaPing', ligmaPingIp] });
    } catch (error) {
      setLigmaOptimisticState(false);
      if (ligmaOverrideTimer.current) clearTimeout(ligmaOverrideTimer.current);
      ligmaOverrideTimer.current = setTimeout(() => {
        setLigmaOptimisticState(null);
        void query.invalidateQueries({ queryKey: ['ligmaPing', ligmaPingIp] });
      }, 20_000);
      Alert.alert('Não foi possível alternar o Ligma', String(error));
    } finally {
      setLigmaActionBusy(false);
    }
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
    {(tab === 'home' || tab === 'apps') && <View style={styles.pagerShell}>
    <NavigationContainer
      ref={homePagerRef}
      onReady={() => setPagerIndex(homePagerRef.getRootState()?.index ?? 1)}
      onStateChange={state => setPagerIndex(state?.index ?? 1)}
    >
    <HomePager.Navigator initialRouteName="Home" tabBar={() => null} screenOptions={{ swipeEnabled: true, animationEnabled: true, lazy: false }}>
    <HomePager.Screen name="Devices">{() => <DevicesTab onSelect={openScrcpyDevice} />}</HomePager.Screen>
    <HomePager.Screen name="Home">{() => <Animated.View style={[styles.homeScreen, homeUnderlayStyle]} {...homePanResponder.panHandlers}>
      <View style={styles.topControls}>
        <Pressable style={[styles.vpnShortcut, vpnQuery.data && styles.vpnConnected, vpnActionBusy && styles.vpnBusy]} onPress={() => { void toggleVpn(); }} disabled={vpnActionBusy} accessibilityRole="switch" accessibilityLabel={vpnQuery.data ? 'Desconectar Tailscale VPN' : 'Conectar Tailscale VPN'} accessibilityState={{ checked: vpnQuery.data ?? false, disabled: vpnActionBusy }}>
          {tailscaleIcon ? <Image source={{ uri: tailscaleIcon }} style={styles.vpnIcon} /> : <Shield size={21} color={vpnQuery.data ? '#a5c7ae' : '#dce7de'} strokeWidth={2} />}
        </Pressable>
        {vpnQuery.data && <TouchableOpacity activeOpacity={0.55} style={[styles.ligmaShortcut, ligmaOnline && styles.vpnConnected, ligmaActionBusy && styles.vpnBusy]} onPress={() => { void toggleLigma(); }} onLongPress={openLigmaSettings} delayLongPress={450} disabled={ligmaActionBusy} accessibilityRole="switch" accessibilityLabel={ligmaOnline ? 'Desligar Ligma' : 'Ligar Ligma'} accessibilityHint="Mantenha pressionado para configurar o endereço de ping e a URL de controle." accessibilityState={{ checked: ligmaOnline, disabled: ligmaActionBusy }}>
          {ligmaActionBusy ? <ActivityIndicator size="small" color="#dce7de" /> : <View style={styles.ligmaIcon}><Computer size={20} color={ligmaOnline ? '#a5c7ae' : '#dce7de'} strokeWidth={2} /><CirclePower size={11} color={ligmaOnline ? '#a5c7ae' : '#dce7de'} strokeWidth={2.2} style={styles.ligmaPowerBadge} /></View>}
        </TouchableOpacity>}
      </View>
      <Text style={styles.clock}>{now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</Text>
      <ScrollView contentContainerStyle={styles.homeApps} showsVerticalScrollIndicator={false}>
        <View style={styles.homeFavorites}>{config.favorites.map(pkg => <HomeFavorite key={pkg} app={appMap.get(pkg)} onOpen={() => { void openApp(pkg); }} />)}</View>
      </ScrollView>
      <View style={styles.dock}>
        <View style={styles.dockActions}>
          <Pressable style={styles.dockShortcut} onPress={() => { void openPhone(); }} accessibilityRole="button" accessibilityLabel="Abrir telefone"><Phone size={24} color="#dce7de" strokeWidth={2} /></Pressable>
          <Pressable style={styles.drawerButton} onPress={() => setTab('apps')} accessibilityRole="button" accessibilityLabel="Abrir todos os apps"><Grid3X3 size={24} color="#dce7de" strokeWidth={2} /></Pressable>
          <Pressable style={styles.dockShortcut} onPress={() => { void openMessages(); }} accessibilityRole="button" accessibilityLabel="Abrir mensagens"><MessageCircle size={24} color="#dce7de" strokeWidth={2} /></Pressable>
        </View>
        {!isHomeApp && <Pressable style={styles.setHomeButton} onPress={() => { void requestDefaultLauncher(); }}><Text style={styles.setHomeText}>Definir como launcher padrão</Text></Pressable>}
      </View>
    </Animated.View>}</HomePager.Screen>
    </HomePager.Navigator>
    </NavigationContainer>
    <View style={styles.pageDots} accessibilityRole="progressbar" accessibilityLabel={`Página ${pagerIndex + 1} de 2`}>
      {[0, 1].map(index => <View key={index} style={[styles.pageDot, pagerIndex === index ? styles.pageDotActive : styles.pageDotInactive]} />)}
    </View>
    </View>}

    {tab === 'apps' && <View pointerEvents="box-none" style={styles.drawerOverlay}>
      <Animated.View pointerEvents="none" style={[styles.drawerScrim, scrimAnimatedStyle]} />
      <Pressable accessibilityRole="button" accessibilityLabel="Fechar lista de apps" onPress={closeDrawer} style={StyleSheet.absoluteFill} />
      <Animated.View style={[styles.drawerSheet, drawerAnimatedStyle]}>
        <View style={styles.drawerHandleArea} {...headerPanResponder.panHandlers}>
          <View style={styles.drawerHandle} />
          <View style={styles.pageBar}>
            <Pressable onPress={closeDrawer} style={styles.pageAction} accessibilityLabel="Voltar para tela inicial"><ChevronDown size={24} color="#dce7de" strokeWidth={2} /></Pressable>
            <Text style={styles.pageTitle}>Apps</Text>
            <Pressable onPress={() => { setSettingsTab('groups'); setTab('settings'); }} style={styles.pageAction} accessibilityLabel="Configurações"><Settings size={20} color="#dce7de" strokeWidth={2} /></Pressable>
          </View>
          <View style={styles.inputSearch}><TextInput value={search} onChangeText={setSearch} placeholder="Buscar" placeholderTextColor="#858d86" style={styles.searchInput} autoCapitalize="none" autoCorrect={false} /></View>
        </View>
        <View style={styles.drawerListGestureArea} {...listPanResponder.panHandlers}>
          <ScrollView contentContainerStyle={styles.drawerGrid} keyboardShouldPersistTaps="handled" onScroll={event => { appsScrollOffset.current = event.nativeEvent.contentOffset.y; }} scrollEventThrottle={16}>
            <View style={styles.appGrid}>{filteredApps.map(app => <LauncherTile key={app.packageName} app={app} millis={usage[app.packageName] ?? 0} onOpen={() => { void openApp(app.packageName); }} onLongPress={() => setSelectedApp(app)} />)}</View>
          </ScrollView>
        </View>
      </Animated.View>
    </View>}

    {tab === 'settings' && <View style={styles.flex}>
      <View style={styles.pageBar}><Pressable onPress={() => setTab('apps')} style={styles.pageAction} accessibilityLabel="Voltar"><ChevronLeft size={24} color="#dce7de" strokeWidth={2} /></Pressable><Text style={styles.pageTitle}>Configurações</Text><View style={styles.pageAction} /></View>
      <View style={styles.settingsTabs}>{(['favorites', 'groups', 'rules'] as const).map(item => <Pressable key={item} onPress={() => setSettingsTab(item)} style={[styles.settingsTab, settingsTab === item && styles.settingsTabSelected]}><Text style={[styles.settingsTabText, settingsTab === item && styles.settingsTabTextSelected]}>{item === 'favorites' ? 'Favoritos' : item === 'groups' ? 'Grupos' : 'Limites'}</Text></Pressable>)}</View>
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
      <View style={styles.enforcementCard}>
        <Text style={styles.enforcementTitle}>{DevicePolicy.isDeviceOwner() ? 'Bloqueio de apps' : 'Bloqueio do Android indisponível'}</Text>
        <Text style={styles.enforcementCopy}>{DevicePolicy.isDeviceOwner()
          ? enforcementStatus || 'Aplicando limites e horários configurados.'
          : 'Sem Device Owner, o launcher barra a abertura pelos favoritos e pela lista de apps, mas não consegue bloquear acessos por outros caminhos.'}</Text>
        {!DevicePolicy.isUsageAccessGranted() ? <Text style={styles.enforcementCopy}>Ative Acesso ao uso para aplicar quotas de tempo.</Text> : null}
      </View>
      {!DevicePolicy.isUsageAccessGranted() ? <Pressable style={styles.permissionButton} onPress={() => DevicePolicy.openUsageAccessSettings()}><Text style={styles.permissionText}>Ativar acesso ao uso</Text></Pressable> : null}
      {DevicePolicy.isDeviceOwner() ? <Pressable style={styles.permissionButton} onPress={() => Alert.alert('Desativar administração?', 'Isso libera os apps suspensos e remove o Device Owner deste aparelho.', [{ text: 'Cancelar', style: 'cancel' }, { text: 'Desativar', style: 'destructive', onPress: () => { void DevicePolicy.releaseDeviceOwner().then(refresh); } }])}><Text style={styles.permissionText}>Desativar Device Owner</Text></Pressable> : null}
      {settingsTab === 'favorites' && <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.groupHeader}>
          <View style={styles.groupHeaderCopy}><Text style={styles.groupTitle}>Apps favoritos</Text><Text style={styles.muted}>{config.favorites.length} selecionado{config.favorites.length === 1 ? '' : 's'}</Text></View>
          <Pressable style={styles.editAppsButton} onPress={() => setEditingFavorites(true)} accessibilityRole="button"><Text style={styles.editAppsText}>Editar lista</Text></Pressable>
        </View>
        <View style={styles.groupAppsList}>
          {config.favorites.map((pkg, index) => {
            const app = appMap.get(pkg);
            if (!app) return null;
            return <View key={pkg} style={styles.groupAppRow}>
              <Image source={{ uri: app.icon }} style={styles.groupAppIcon} />
              <Text style={styles.groupAppName} numberOfLines={1}>{app.label}</Text>
              <Text style={styles.favoriteOrder}>{index + 1}</Text>
            </View>;
          })}
          {config.favorites.length === 0 ? <Text style={styles.muted}>Nenhum favorito selecionado.</Text> : null}
        </View>
      </ScrollView>}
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
      <AppMultiSelectModal
        key={editingFavorites ? 'favorites-open' : 'favorites-closed'}
        title="Apps favoritos"
        visible={tab === 'settings' && editingFavorites}
        apps={apps}
        selectedPackages={config.favorites}
        onCancel={() => setEditingFavorites(false)}
        onSave={selectedPackages => {
          void save({ ...config, favorites: selectedPackages });
          setEditingFavorites(false);
        }}
      />
    </View>}
    <Modal visible={ligmaSettingsVisible} transparent animationType="fade" onRequestClose={() => setLigmaSettingsVisible(false)}>
      <View style={styles.modalBackdrop}>
        <View style={styles.updateModal}>
          <Text style={styles.modalTitle}>Controle do Ligma</Text>
          <Text style={styles.ligmaFieldLabel}>URL para enviar POST</Text>
          <TextInput value={ligmaPostUrlDraft} onChangeText={setLigmaPostUrlDraft} autoCapitalize="none" autoCorrect={false} keyboardType="url" placeholder="http://192.168.3.144/api/pulsegpio4" placeholderTextColor="#79857b" style={styles.ligmaInput} />
          <Text style={styles.ligmaFieldLabel}>IP para ping</Text>
          <TextInput value={ligmaPingIpDraft} onChangeText={setLigmaPingIpDraft} autoCapitalize="none" autoCorrect={false} keyboardType="numbers-and-punctuation" placeholder="192.168.3.140" placeholderTextColor="#79857b" style={styles.ligmaInput} />
          <Pressable style={styles.installButton} onPress={() => { void saveLigmaSettings(); }}><Text style={styles.installButtonText}>Salvar</Text></Pressable>
          <Pressable style={styles.modalCancel} onPress={() => setLigmaSettingsVisible(false)}><Text style={styles.modalCancelText}>Cancelar</Text></Pressable>
        </View>
      </View>
    </Modal>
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
    <Modal visible={selectedApp !== null} transparent animationType="fade" onRequestClose={() => setSelectedApp(null)}>
      <View style={styles.modalBackdrop}>
        <View style={styles.appActionModal}>
          <View style={styles.appActionHeader}>
            {selectedApp && <Image source={{ uri: selectedApp.icon }} style={styles.appActionIcon} />}
            <View style={styles.appActionTitleWrap}>
              <Text style={styles.modalTitle} numberOfLines={1}>{selectedApp?.label}</Text>
              <Text style={styles.appActionUsage}>Uso hoje: {selectedApp ? formatTime(usage[selectedApp.packageName] ?? 0) : '0 min'}</Text>
            </View>
          </View>
          <Text style={styles.appActionPackage} selectable>{selectedApp?.packageName}</Text>
          <Pressable style={styles.appActionButton} onPress={() => { void openSystemAppInfo(); }} accessibilityRole="button">
            <Text style={styles.appActionButtonText}>Informações do app</Text>
          </Pressable>
          <Pressable style={styles.appUninstallButton} onPress={() => { void uninstallSelectedApp(); }} accessibilityRole="button">
            <Text style={styles.appUninstallText}>Desinstalar</Text>
          </Pressable>
          <Pressable style={styles.modalCancel} onPress={() => setSelectedApp(null)}>
            <Text style={styles.modalCancelText}>Cancelar</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  </SafeAreaView>;
}

function HomeFavorite({ app, onOpen }: { app?: AppInfo; onOpen: () => void }) {
  if (!app) return null;
  return <Pressable style={styles.homeFavorite} onPress={onOpen} accessibilityRole="button" accessibilityLabel={`Abrir ${app.label}`}>
    <Text style={styles.homeFavoriteLabel} numberOfLines={1}>{app.label}</Text>
  </Pressable>;
}

function LauncherTile({ app, millis, onOpen, onLongPress }: { app?: AppInfo; millis: number; onOpen: () => void; onLongPress: () => void }) {
  if (!app) return null;
  return <View style={styles.tile}>
    <TouchableOpacity style={styles.tileOpen} activeOpacity={0.75} onPress={onOpen} onLongPress={onLongPress} delayLongPress={450} accessibilityRole="button" accessibilityLabel={`Abrir ${app.label}`} accessibilityHint="Mantenha pressionado para ver informações ou desinstalar.">
      <Image source={{ uri: app.icon }} style={styles.appIcon} />
      <Text style={styles.tileName} numberOfLines={1}>{app.label}</Text>
      <Text style={styles.tileUsage}>{formatTime(millis)}</Text>
    </TouchableOpacity>
  </View>;
}

function formatTime(ms: number) { const minutes = Math.floor(ms / 60_000); return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)}h ${minutes % 60}min`; }
function localDateKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

const styles = StyleSheet.create({
  modalBackdrop: { flex: 1, justifyContent: 'center', padding: 24, backgroundColor: 'rgba(0,0,0,0.68)' }, updateModal: { padding: 20, borderRadius: 18, backgroundColor: '#1a201c', borderWidth: 1, borderColor: '#38443b' }, modalTitle: { color: '#e6eee7', fontSize: 19, fontWeight: '700' }, modalVersion: { marginTop: 8, color: '#a5c7ae', fontSize: 13, fontWeight: '600' }, modalCopy: { marginTop: 12, color: '#b8c2ba', fontSize: 13, lineHeight: 20 }, downloadProgress: { marginTop: 14, color: '#a5c7ae', fontSize: 12 }, installButton: { minHeight: 46, marginTop: 20, borderRadius: 11, backgroundColor: '#a5c7ae', alignItems: 'center', justifyContent: 'center' }, installButtonBusy: { opacity: 0.7 }, installButtonText: { color: '#152019', fontSize: 14, fontWeight: '700' }, modalCancel: { minHeight: 42, marginTop: 6, alignItems: 'center', justifyContent: 'center' }, modalCancelText: { color: '#b8c2ba', fontSize: 13, fontWeight: '600' }, ligmaFieldLabel: { color: '#b8c2ba', fontSize: 12, fontWeight: '600', marginTop: 16, marginBottom: 6 }, ligmaInput: { minHeight: 44, paddingHorizontal: 12, borderWidth: 1, borderColor: '#354038', borderRadius: 10, color: '#e5ece6', backgroundColor: '#101310', fontSize: 13 },
  appActionModal: { padding: 20, borderRadius: 18, backgroundColor: '#1a201c', borderWidth: 1, borderColor: '#38443b' }, appActionHeader: { flexDirection: 'row', alignItems: 'center', gap: 13 }, appActionIcon: { width: 48, height: 48, borderRadius: 13 }, appActionTitleWrap: { flex: 1 }, appActionUsage: { marginTop: 4, color: '#9aa69c', fontSize: 12 }, appActionPackage: { marginTop: 15, color: '#9aa69c', fontSize: 11 }, appActionButton: { minHeight: 44, marginTop: 18, borderRadius: 10, backgroundColor: '#252d27', alignItems: 'center', justifyContent: 'center' }, appActionButtonText: { color: '#dce7de', fontSize: 13, fontWeight: '600' }, appUninstallButton: { minHeight: 44, marginTop: 9, borderRadius: 10, backgroundColor: '#3a2523', alignItems: 'center', justifyContent: 'center' }, appUninstallText: { color: '#f0a49c', fontSize: 13, fontWeight: '700' },
  safe: { flex: 1, backgroundColor: '#101310' }, flex: { flex: 1 }, loading: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  pagerShell: { flex: 1, backgroundColor: '#101310' }, pageDots: { height: 20, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7 }, pageDot: { width: 5, height: 5, borderRadius: 3 }, pageDotActive: { backgroundColor: '#a5c7ae' }, pageDotInactive: { backgroundColor: '#3b453d' }, homeScreen: { flex: 1, backgroundColor: '#101310', alignItems: 'center' }, topControls: { position: 'absolute', zIndex: 2, top: 8, right: 16, flexDirection: 'row', gap: 8 }, vpnShortcut: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: '#252d27' }, ligmaShortcut: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: '#252d27' }, ligmaIcon: { width: 22, height: 22, alignItems: 'center', justifyContent: 'center' }, ligmaPowerBadge: { position: 'absolute', right: -2, bottom: -1, backgroundColor: '#252d27', borderRadius: 6 }, vpnIcon: { width: 22, height: 22, resizeMode: 'contain' }, drawerOverlay: { ...StyleSheet.absoluteFill, overflow: 'hidden', zIndex: 5 }, drawerScrim: { ...StyleSheet.absoluteFill, backgroundColor: '#000000' }, drawerSheet: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: '#101310', borderTopLeftRadius: 24, borderTopRightRadius: 24, overflow: 'hidden' }, drawerHandleArea: { paddingTop: 8, paddingBottom: 8, backgroundColor: '#101310' }, drawerHandle: { alignSelf: 'center', width: 38, height: 4, borderRadius: 2, backgroundColor: '#59645b', marginBottom: 2 }, drawerListGestureArea: { flex: 1 }, clock: { color: '#edf2ed', fontSize: 62, fontWeight: '300', letterSpacing: -2, fontVariant: ['tabular-nums'], marginTop: 48 }, homeApps: { flexGrow: 1, width: '100%', paddingHorizontal: 24, paddingTop: 36, paddingBottom: 16 }, homeFavorites: { width: '100%', gap: 2 }, homeFavorite: { minHeight: 52, justifyContent: 'center', paddingHorizontal: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#303a33' }, homeFavoriteLabel: { color: '#e2eae3', fontSize: 16, fontWeight: '500' }, appGrid: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 18 }, favoriteOrder: { width: 24, color: '#8d998f', fontSize: 12, textAlign: 'right' },
  dock: { minHeight: 78, width: '100%', alignItems: 'center', justifyContent: 'flex-end', paddingHorizontal: 22, paddingBottom: 5, gap: 4 }, dockActions: { minHeight: 62, width: '100%', flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 14 }, dockShortcut: { width: 54, height: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center', backgroundColor: '#252d27' }, vpnConnected: { backgroundColor: '#2d4132' }, vpnBusy: { opacity: 0.55 }, setHomeButton: { borderRadius: 20, paddingHorizontal: 16, paddingVertical: 8, backgroundColor: '#252d27' }, setHomeText: { color: '#dce7de', fontSize: 12, fontWeight: '600' }, drawerButton: { width: 54, height: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center', backgroundColor: '#252d27' },
  pageBar: { minHeight: 54, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 14 }, pageTitle: { color: '#e6eee7', fontSize: 18, fontWeight: '600' }, pageAction: { width: 42, height: 42, alignItems: 'center', justifyContent: 'center' }, inputSearch: { height: 44, backgroundColor: '#202722', borderRadius: 12, marginHorizontal: 18, marginTop: 6, paddingHorizontal: 14 }, searchInput: { flex: 1, color: '#e6eee7', fontSize: 14, paddingVertical: 8 }, drawerGrid: { paddingHorizontal: 10, paddingTop: 18, paddingBottom: 24 },
  tile: { width: '25%', minHeight: 98, alignItems: 'center', position: 'relative', paddingTop: 3 }, tileOpen: { alignItems: 'center', width: '100%' }, appIcon: { width: 54, height: 54, borderRadius: 16 }, tileName: { maxWidth: '94%', marginTop: 6, color: '#e1e9e2', fontSize: 11, fontWeight: '600', textAlign: 'center' }, tileUsage: { color: '#9aa69c', fontSize: 9, marginTop: 2 },
  settingsTabs: { flexDirection: 'row', justifyContent: 'center', gap: 8, paddingVertical: 8 }, settingsTab: { paddingHorizontal: 18, paddingVertical: 8, borderRadius: 20, backgroundColor: '#202722' }, settingsTabSelected: { backgroundColor: '#2d4132' }, settingsTabText: { color: '#a4aea6', fontSize: 12 }, settingsTabTextSelected: { color: '#d8ecdc', fontWeight: '700' }, updateButton: { minHeight: 44, marginHorizontal: 18, marginTop: 4, marginBottom: 6, borderRadius: 11, backgroundColor: '#a5c7ae', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9 }, updateButtonBusy: { opacity: 0.75 }, updateButtonText: { color: '#152019', fontSize: 13, fontWeight: '700' }, versionCard: { marginHorizontal: 18, marginBottom: 4, paddingHorizontal: 13, paddingVertical: 11, backgroundColor: '#1a201c', borderWidth: 1, borderColor: '#303a33', borderRadius: 11 }, enforcementCard: { marginHorizontal: 18, marginTop: 6, paddingHorizontal: 13, paddingVertical: 10, borderRadius: 11, backgroundColor: '#1a201c', borderWidth: 1, borderColor: '#303a33', gap: 4 }, enforcementTitle: { color: '#dce7de', fontSize: 12, fontWeight: '700' }, enforcementCopy: { color: '#a4aea6', fontSize: 11, lineHeight: 16 }, versionRow: { minHeight: 27, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }, versionLabel: { color: '#9aa69c', fontSize: 12 }, versionValue: { color: '#e2eae3', fontSize: 12, fontWeight: '600', flexShrink: 1, textAlign: 'right' }, bundleDetails: { flex: 1, alignItems: 'flex-end', gap: 2 }, versionNote: { color: '#9aa69c', fontSize: 10 }, versionDivider: { height: StyleSheet.hairlineWidth, backgroundColor: '#303a33', marginVertical: 5 }, runtimeNote: { marginTop: 7, color: '#89958b', fontSize: 10 }, permissionButton: { marginHorizontal: 18, marginTop: 6, paddingHorizontal: 13, paddingVertical: 11, borderRadius: 10, backgroundColor: '#252d27' }, permissionText: { color: '#dce7de', fontSize: 12, fontWeight: '600' },
  content: { paddingHorizontal: 18, paddingTop: 12, paddingBottom: 24 }, newGroup: { flexDirection: 'row', gap: 8, marginBottom: 14 }, input: { minHeight: 42, paddingHorizontal: 12, borderWidth: 1, borderColor: '#354038', borderRadius: 10, color: '#e5ece6', backgroundColor: '#1a201c' }, newGroupInput: { flex: 1 }, addButton: { backgroundColor: '#a5c7ae', borderRadius: 10, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 }, addText: { color: '#152019', fontWeight: '600' }, card: { backgroundColor: '#1a201c', borderRadius: 14, padding: 14, marginBottom: 14, borderWidth: 1, borderColor: '#303a33' }, groupHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 }, groupHeaderCopy: { flex: 1 }, editAppsButton: { borderWidth: 1, borderColor: '#536658', borderRadius: 9, paddingHorizontal: 11, paddingVertical: 8 }, editAppsText: { color: '#b9d9c1', fontSize: 12, fontWeight: '600' }, groupAppsList: { gap: 8, marginTop: 14 }, groupAppRow: { flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 42 }, groupAppIcon: { width: 32, height: 32, borderRadius: 9 }, groupAppName: { flex: 1, color: '#e2eae3', fontSize: 12, fontWeight: '500' }, groupLimitInput: { width: 78, minHeight: 36, textAlign: 'center', borderWidth: 1, borderColor: '#354038', borderRadius: 9, color: '#e5ece6', fontSize: 11 }, label: { color: '#a4aea6', fontSize: 12, fontWeight: '600', marginTop: 14, marginBottom: 6 }, timeRow: { flexDirection: 'row', alignItems: 'center', gap: 8 }, timeInput: { width: 84, minHeight: 40, textAlign: 'center', borderWidth: 1, borderColor: '#354038', borderRadius: 10, color: '#e5ece6' }, delete: { color: '#e08e86', fontSize: 12, marginTop: 14 }, ruleCard: { backgroundColor: '#1a201c', borderRadius: 12, padding: 12, marginTop: 10 }, ruleRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: '#303a33' }, ruleApp: { flex: 1 }, appName: { color: '#e2eae3', fontSize: 13, fontWeight: '600' }, muted: { color: '#9aa69c', fontSize: 12, lineHeight: 18 }, groupTitle: { fontSize: 15, fontWeight: '700', color: '#e2eae3', marginBottom: 2 }, limitInput: { width: 82, textAlign: 'center', minHeight: 40, borderWidth: 1, borderColor: '#354038', borderRadius: 9, color: '#e5ece6' },
});
