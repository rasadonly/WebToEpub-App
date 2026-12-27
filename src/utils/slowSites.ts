// Sites that only allow a few requests at a time. The server keeps to the
// same limits (server/src/fetch/paced.js); change both together.
const SLOW_SITES = [
  { host: 'noveli.to', max: 6, windowMs: 10_500, partSize: 1000 },
  { host: 'novelphoenix.com', max: 13, windowMs: 10_200, partSize: 2000 },
];

export interface BookPart {
  start: number;
  end: number;
}

function slowSite(url: string) {
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  return SLOW_SITES.find(s => host === s.host || host.endsWith(`.${s.host}`)) || null;
}

function duration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** Shortest download time for this many chapters, or null when the site is not slow. */
export function slowSiteEstimate(url: string, chapters: number): { host: string; time: string } | null {
  const site = slowSite(url);
  if (!site || chapters < 1) return null;
  return { host: site.host, time: duration(Math.ceil(chapters / site.max) * site.windowMs) };
}

/** Parts of about half an hour each; empty when the book is short enough for one go. */
export function suggestedParts(url: string, chapters: number): BookPart[] {
  const site = slowSite(url);
  if (!site || chapters <= site.partSize) return [];
  const parts: BookPart[] = [];
  for (let start = 1; start <= chapters; start += site.partSize) {
    parts.push({ start, end: Math.min(chapters, start + site.partSize - 1) });
  }
  return parts;
}

/** Each part needs its own title: books are stored by title, so parts would replace each other. */
export function partTitle(title: string, part: BookPart): string {
  return `${title} (Chapters ${part.start}-${part.end})`;
}
