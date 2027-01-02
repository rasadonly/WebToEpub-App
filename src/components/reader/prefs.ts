// Reading settings shared by the Live Reader and the EPUB Reader, kept in this browser.
import { useCallback, useState } from 'react';
import type { ReaderTheme } from '@/utils/epubReaderTheme';

export type ViewMode = 'single' | 'double' | 'scroll';

export const FONTS = [
  { id: 'serif', label: 'Serif', css: 'Georgia, "Times New Roman", serif' },
  { id: 'sans', label: 'Sans', css: 'Inter, system-ui, sans-serif' },
  { id: 'reader', label: 'Merriweather', css: 'Merriweather, Georgia, serif' },
  { id: 'mono', label: 'Mono', css: 'ui-monospace, SFMono-Regular, Menlo, monospace' },
];
export const fontCss = (id: string) => (FONTS.find((f) => f.id === id) || FONTS[0]).css;

export const SIZE = { min: 70, max: 200, step: 10 };
export const LINE_HEIGHTS = [
  { value: 1.4, label: 'Tight' },
  { value: 1.7, label: 'Normal' },
  { value: 2, label: 'Loose' },
];

export interface ReaderPrefs {
  theme: ReaderTheme;
  font: string;
  /** Percent of the normal text size. */
  size: number;
  lineHeight: number;
  viewMode: ViewMode;
  autoAdvance: boolean;
  /** 'browser' = device voices, 'ttsb' = TTS-b neural voice. */
  engine: 'browser' | 'ttsb';
  voiceURI: string;
  rate: number;
  pitch: number;
}

const DEFAULTS: ReaderPrefs = {
  theme: 'dark', font: 'serif', size: 110, lineHeight: 1.7, viewMode: 'scroll',
  autoAdvance: true, engine: 'browser', voiceURI: '', rate: 1, pitch: 1,
};
const KEY = 'reader-prefs';

function load(): ReaderPrefs {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    const p = { ...DEFAULTS };
    const between = (v: unknown, min: number, max: number): v is number =>
      typeof v === 'number' && v >= min && v <= max;
    if (['light', 'dark', 'sepia'].includes(saved.theme)) p.theme = saved.theme;
    if (FONTS.some((f) => f.id === saved.font)) p.font = saved.font;
    if (between(saved.size, SIZE.min, SIZE.max)) p.size = saved.size;
    if (LINE_HEIGHTS.some((l) => l.value === saved.lineHeight)) p.lineHeight = saved.lineHeight;
    if (['single', 'double', 'scroll'].includes(saved.viewMode)) p.viewMode = saved.viewMode;
    if (typeof saved.autoAdvance === 'boolean') p.autoAdvance = saved.autoAdvance;
    if (saved.engine === 'ttsb' || saved.engine === 'browser') p.engine = saved.engine;
    if (typeof saved.voiceURI === 'string') p.voiceURI = saved.voiceURI;
    if (between(saved.rate, 0.5, 2)) p.rate = saved.rate;
    if (between(saved.pitch, 0.5, 2)) p.pitch = saved.pitch;
    return p;
  } catch {
    return { ...DEFAULTS };
  }
}

export type SetPrefs = (change: Partial<ReaderPrefs>) => void;

export function useReaderPrefs(): [ReaderPrefs, SetPrefs] {
  const [prefs, setPrefs] = useState(load);
  const update = useCallback<SetPrefs>((change) => {
    setPrefs((old) => {
      const next = { ...old, ...change };
      try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* private mode */ }
      return next;
    });
  }, []);
  return [prefs, update];
}
