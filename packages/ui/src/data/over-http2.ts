/** Whether the latest request to `/api/` this page made went over HTTP/2 or later. */
export function overHttp2(): boolean {
  if (typeof performance === 'undefined' || typeof location === 'undefined') return false;
  const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (!entry) continue;
    let url: URL;
    try {
      url = new URL(entry.name);
    } catch {
      continue;
    }
    if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) continue;
    // The service worker may answer without saying: look further back.
    if (entry.nextHopProtocol === '') continue;
    return entry.nextHopProtocol === 'h2' || entry.nextHopProtocol === 'h3';
  }
  return false;
}
