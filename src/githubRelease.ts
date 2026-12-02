const owner = 'GustavoRFS';
const repository = 'ligma-launcher';
const latestReleaseUrl = `https://api.github.com/repos/${owner}/${repository}/releases/latest`;

export type ApkRelease = {
  tag: string;
  version: string;
  name: string;
  notes: string;
  apkUrl: string;
  apkName: string;
  apkSize: number;
};

type GitHubReleaseResponse = {
  tag_name: string;
  name: string | null;
  body: string | null;
  html_url: string;
  assets: {
    name: string;
    browser_download_url: string;
    size: number;
  }[];
};

export async function findNewApkRelease(currentVersion: string): Promise<ApkRelease | null> {
  const response = await fetch(latestReleaseUrl, {
    headers: { Accept: 'application/vnd.github+json' },
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GitHub respondeu ${response.status} ao consultar releases.`);

  const release = await response.json() as GitHubReleaseResponse;
  const version = release.tag_name.replace(/^v/i, '');
  if (compareVersions(version, currentVersion) <= 0) return null;

  const apk = release.assets.find(asset => asset.name.toLowerCase().endsWith('.apk'));
  if (!apk) return null;
  const apkUrl = new URL(apk.browser_download_url);
  if (apkUrl.protocol !== 'https:' || apkUrl.hostname !== 'github.com') {
    throw new Error('O link do APK da release não é um link seguro do GitHub.');
  }

  return {
    tag: release.tag_name,
    version,
    name: release.name || `Ligma Launcher ${version}`,
    notes: release.body ?? '',
    apkUrl: apkUrl.href,
    apkName: apk.name,
    apkSize: apk.size,
  };
}

function compareVersions(left: string, right: string) {
  const leftParts = parseVersion(left);
  const rightParts = parseVersion(right);
  if (!leftParts || !rightParts) return 0;
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index += 1) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}

function parseVersion(version: string) {
  const match = version.match(/^(\d+(?:\.\d+){1,3})/);
  return match?.[1].split('.').map(Number) ?? null;
}
