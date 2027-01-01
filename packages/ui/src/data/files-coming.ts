import { desktop } from '../desktop';
import { overHttp2 } from './over-http2';

/**
 * Tells the browser's other tabs that a file is coming here. Over HTTP/1.1
 * they share this tab's six connections to the server, so its images may hold
 * their requests back, and the browser doesn't say so (#1849). The parts that
 * come show that the server answers. The desktop app has one window.
 */
const CHANNEL = 'wikistow-files-coming';
// The most often the other tabs are told: well within what a read waits.
const TELL_MS = 2_000;

let channel: BroadcastChannel | null = null;
let toldAt = -Infinity;

/** Hears of the other tabs' files (`come`) from now on, and tells them of this one's. */
export function followFiles(come: () => void): void {
  if (channel || desktop || typeof BroadcastChannel === 'undefined') return;
  toldAt = -Infinity;
  channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = come;
}

/** Neither hears of files nor tells of them any more. */
export function unfollowFiles(): void {
  channel?.close();
  channel = null;
}

/** A part of a file came here from the server. */
export function fileCame(): void {
  const now = performance.now();
  if (!channel || now - toldAt < TELL_MS || overHttp2()) return;
  toldAt = now;
  channel.postMessage(null);
}
