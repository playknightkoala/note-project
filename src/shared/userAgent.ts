// A readable name for a browser's User-Agent string, for the list of bound devices. A label and a hint that a
// different browser has used a device's sign-in: a client chooses its own User-Agent, so nothing is decided by it.

const SYSTEMS: [RegExp, string][] = [
  [/iPhone|iPod/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Windows/, 'Windows'], [/CrOS/, 'ChromeOS'],
  [/Macintosh|Mac OS X/, 'Mac'], [/Linux|X11/, 'Linux'],
];
// Order matters: Edge and Opera also say "Chrome", and every Chromium browser also says "Safari".
const BROWSERS: [RegExp, string][] = [
  [/Edg(e|A|iOS)?\//, 'Edge'], [/OPR\/|Opera/, 'Opera'], [/SamsungBrowser\//, 'Samsung Internet'], [/Firefox\/|FxiOS\//, 'Firefox'],
  [/Chrome\/|CriOS\//, 'Chrome'], [/Safari\//, 'Safari'],
];

const first = (list: [RegExp, string][], value: string): string => list.find(([pattern]) => pattern.test(value))?.[1] ?? '';

/**
 * "Mac/Chrome": the system and the browser family, without versions, so that a browser updating itself is still the
 * same browser. Either half is empty when it is not recognised. This is what the server stores.
 */
export function userAgentKey(userAgent: string | null | undefined): string {
  const value = userAgent ?? '';
  return `${first(SYSTEMS, value)}/${first(BROWSERS, value)}`;
}

/** "Mac 上的 Chrome" for the key "Mac/Chrome"; whichever half is known when the other is not; "未知的裝置" for neither. */
export function describeAgentKey(key: string): string {
  const [system = '', browser = ''] = key.split('/');
  if (system && browser) return `${system} 上的 ${browser}`;
  return system || browser || '未知的裝置';
}

export const describeUserAgent = (userAgent: string | null | undefined): string => describeAgentKey(userAgentKey(userAgent));
