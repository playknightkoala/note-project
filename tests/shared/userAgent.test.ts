import { describe, expect, it } from 'vitest';
import { describeAgentKey, describeUserAgent, userAgentKey } from '../../src/shared/userAgent.ts';

describe('describeUserAgent', () => {
  it('names the system and the browser', () => {
    const cases: [string, string][] = [
      ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36', 'Mac 上的 Chrome'],
      ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15', 'Mac 上的 Safari'],
      ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0', 'Windows 上的 Edge'],
      ['Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0', 'Windows 上的 Firefox'],
      ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1', 'iPhone 上的 Safari'],
      ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0.0.0 Mobile/15E148 Safari/604.1', 'iPhone 上的 Chrome'],
      ['Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1', 'iPad 上的 Safari'],
      ['Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36', 'Android 上的 Chrome'],
      ['Mozilla/5.0 (Linux; Android 15; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36', 'Android 上的 Samsung Internet'],
      ['Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0', 'Linux 上的 Firefox'],
      ['Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36', 'ChromeOS 上的 Chrome'],
      ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 OPR/120.0.0.0', 'Windows 上的 Opera'],
    ];
    for (const [userAgent, expected] of cases) expect(describeUserAgent(userAgent)).toBe(expected);
  });

  it('keeps a key without versions, so an updated browser is the same browser', () => {
    const chrome = (version: number) => `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version}.0.0.0 Safari/537.36`;
    expect(userAgentKey(chrome(140))).toBe('Mac/Chrome');
    expect(userAgentKey(chrome(141))).toBe(userAgentKey(chrome(140)));
    expect(userAgentKey('Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0')).toBe('Linux/Firefox');
    expect(userAgentKey('curl/8.7.1')).toBe('/');
    expect(userAgentKey(null)).toBe('/');
    expect(userAgentKey('Mozilla/5.0 (Windows NT 10.0) SomethingNew/1.0')).toBe('Windows/');
    expect(describeAgentKey('Mac/Chrome')).toBe('Mac 上的 Chrome');
    expect(describeAgentKey('Windows/')).toBe('Windows');
    expect(describeAgentKey('/Safari')).toBe('Safari');
    expect(describeAgentKey('/')).toBe('未知的裝置');
    expect(describeAgentKey('')).toBe('未知的裝置');
  });

  it('falls back to whatever it recognises', () => {
    expect(describeUserAgent('curl/8.7.1')).toBe('未知的裝置');
    expect(describeUserAgent('')).toBe('未知的裝置');
    expect(describeUserAgent(null)).toBe('未知的裝置');
    expect(describeUserAgent(undefined)).toBe('未知的裝置');
    expect(describeUserAgent('Mozilla/5.0 (Windows NT 10.0) SomethingNew/1.0')).toBe('Windows');
    expect(describeUserAgent('Mozilla/5.0 (PlayStation 5) AppleWebKit/605.1.15 Safari/605.1.15')).toBe('Safari');
  });
});
