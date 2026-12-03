import type { LauncherConfig, TimeWindow } from './devicePolicy';

function isWithinWindow(window: TimeWindow, minuteOfDay: number) {
  const toMinute = (value: string) => {
    const [hours, minutes] = value.split(':').map(Number);
    return (Number.isFinite(hours) ? hours : 0) * 60 + (Number.isFinite(minutes) ? minutes : 0);
  };
  const start = toMinute(window.start);
  const end = toMinute(window.end);
  return start <= end ? minuteOfDay >= start && minuteOfDay < end : minuteOfDay >= start || minuteOfDay < end;
}

export function getBlockedPackages(config: LauncherConfig, usage: Record<string, number>, now = new Date()) {
  const blocked = new Set<string>();
  const minuteOfDay = now.getHours() * 60 + now.getMinutes();
  const hasExceeded = (packageName: string, limitMinutes: number) =>
    limitMinutes > 0 && (usage[packageName] ?? 0) >= limitMinutes * 60_000;

  for (const [packageName, limitMinutes] of Object.entries(config.appLimits ?? {})) {
    if (hasExceeded(packageName, limitMinutes)) blocked.add(packageName);
  }

  for (const [packageName, windows] of Object.entries(config.appSchedules ?? {})) {
    if (windows.some(window => isWithinWindow(window, minuteOfDay))) blocked.add(packageName);
  }

  for (const group of config.groups ?? []) {
    for (const packageName of group.apps) {
      if (hasExceeded(packageName, group.appLimits?.[packageName] ?? 0)) blocked.add(packageName);
    }
    if (group.limitMinutes > 0 && group.apps.reduce((sum, packageName) => sum + (usage[packageName] ?? 0), 0) >= group.limitMinutes * 60_000) {
      group.apps.forEach(packageName => blocked.add(packageName));
    }
    if (group.blockedTimes.some(window => isWithinWindow(window, minuteOfDay))) {
      group.apps.forEach(packageName => blocked.add(packageName));
    }
  }

  return blocked;
}
