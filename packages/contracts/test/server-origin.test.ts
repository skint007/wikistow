import { describe, expect, it } from 'vite-plus/test';
import { serverOrigin } from '../src/server-origin.ts';

describe('serverOrigin', () => {
  it('keeps only the origin of an https address', () => {
    expect(serverOrigin('https://wiki.example.com')).toBe('https://wiki.example.com');
    expect(serverOrigin('https://wiki.example.com/')).toBe('https://wiki.example.com');
    expect(serverOrigin('https://Wiki.Example.com:8443/s/abc?x=1#y')).toBe(
      'https://wiki.example.com:8443',
    );
    expect(serverOrigin('  https://wiki.example.com  ')).toBe('https://wiki.example.com');
  });

  it('allows plain http only to this machine', () => {
    expect(serverOrigin('http://localhost:3000')).toBe('http://localhost:3000');
    expect(serverOrigin('http://127.0.0.1:3000')).toBe('http://127.0.0.1:3000');
    expect(serverOrigin('http://[::1]:3000')).toBe('http://[::1]:3000');
    expect(serverOrigin('http://wiki.example.com')).toBeNull();
    expect(serverOrigin('http://192.168.1.2')).toBeNull();
    expect(serverOrigin('http://localhost.example.com')).toBeNull();
  });

  it('refuses a user name or password in the address', () => {
    expect(serverOrigin('https://user:pass@wiki.example.com')).toBeNull();
    expect(serverOrigin('https://user@wiki.example.com')).toBeNull();
    expect(serverOrigin('https://:pass@wiki.example.com')).toBeNull();
    expect(serverOrigin('http://user:pass@localhost:3000')).toBeNull();
  });

  it('refuses anything that is not a web origin', () => {
    expect(serverOrigin('')).toBeNull();
    expect(serverOrigin('wiki.example.com')).toBeNull();
    expect(serverOrigin('/relative')).toBeNull();
    expect(serverOrigin('ftp://wiki.example.com')).toBeNull();
    expect(serverOrigin('file:///etc/passwd')).toBeNull();
    expect(serverOrigin('wikistow://signed-in')).toBeNull();
    expect(serverOrigin('ws://localhost:3000')).toBeNull();
    expect(serverOrigin('javascript:alert(1)')).toBeNull();
  });
});
