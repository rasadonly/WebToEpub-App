// The window, buttons and panels shared by the Live Reader and the EPUB Reader.
import { ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check, ChevronDown, Coffee, Columns2, Minimize2, Minus, Moon, Pause, Play, Plus, ScrollText, Search,
  SkipBack, SkipForward, Square, Sun, Volume2, X, type LucideIcon,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import type { ReaderTheme } from '@/utils/epubReaderTheme';
import { FONTS, LINE_HEIGHTS, SIZE, type ReaderPrefs, type SetPrefs, type ViewMode } from './prefs';

interface ShellProps {
  label: string;
  theme: ReaderTheme;
  /** Escape always arrives; other keys only when no field is in use. */
  onKey: (key: string) => void;
  onDropFile?: (file: File) => void;
  children: ReactNode;
}

export function ReaderShell({ label, theme, onKey, onDropFile, children }: ShellProps) {
  const ref = useRef<HTMLDivElement>(null);
  const onKeyRef = useRef(onKey);
  onKeyRef.current = onKey;

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    if (!ref.current?.contains(before)) ref.current?.focus();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const listen = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key !== 'Escape' && (e.target as HTMLElement | null)?.closest?.('input,select,textarea')) return;
      onKeyRef.current(e.key);
    };
    window.addEventListener('keydown', listen);
    return () => {
      window.removeEventListener('keydown', listen);
      document.body.style.overflow = overflow;
      before?.focus?.();
    };
  }, []);

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-label={label}
      tabIndex={-1}
      data-reader-theme={theme}
      className="reader-shell fixed inset-0 z-[100] flex flex-col bg-background text-foreground outline-none animate-in fade-in duration-200"
      onDragOver={onDropFile && ((e) => e.preventDefault())}
      onDrop={onDropFile && ((e) => {
        e.preventDefault();
        const file = e.dataTransfer.files?.[0];
        if (file) onDropFile(file);
      })}
    >
      {children}
    </div>,
    document.body,
  );
}

interface HeaderProps {
  lead?: ReactNode;
  title: string;
  note?: string;
  /** 0–100, shown as a thin line; left out when nothing is being read. */
  progress?: number;
  children: ReactNode;
}

export function ReaderHeader({ lead, title, note, progress, children }: HeaderProps) {
  return (
    <header className="relative z-40 flex h-14 shrink-0 items-center gap-2 border-b border-border bg-card px-2 sm:px-4">
      {lead}
      <div className="min-w-0 flex-1 px-1">
        <h2 className="truncate text-sm font-semibold leading-tight">{title}</h2>
        {note && <p className="truncate text-xs text-muted-foreground tabular-nums">{note}</p>}
      </div>
      <div className="flex shrink-0 items-center">{children}</div>
      {progress !== undefined && (
        <div role="progressbar" aria-label="Reading progress" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}
          className="absolute -bottom-px left-0 h-0.5 bg-primary transition-[width] duration-300" style={{ width: `${progress}%` }} />
      )}
    </header>
  );
}

interface IconButtonProps {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
  active?: boolean;
  className?: string;
}

export function IconButton({ icon: Icon, label, onClick, active, className }: IconButtonProps) {
  return (
    <Button type="button" variant="ghost" size="icon" title={label} aria-label={label} aria-pressed={active} onClick={onClick}
      className={cn('h-10 w-9 sm:w-10', active && 'bg-accent text-primary hover:text-primary', className)}>
      <Icon />
    </Button>
  );
}

function Choice<V extends string | number>({ label, value, options, onChange }: {
  label: string;
  value: V;
  options: { value: V; label: string; icon?: LucideIcon }[];
  onChange: (value: V) => void;
}) {
  return (
    <div role="group" aria-label={label} className="space-y-1.5">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <div className="flex gap-1 rounded-lg border border-border bg-background p-1">
        {options.map(({ value: v, label: text, icon: Icon }) => (
          <button key={v} type="button" title={text} aria-pressed={v === value} onClick={() => onChange(v)}
            className={cn(
              'flex h-9 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md px-1 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
              v === value ? 'bg-accent text-primary' : 'text-muted-foreground hover:text-foreground',
            )}>
            {Icon && <Icon className="h-4 w-4 shrink-0" />}
            <span className="truncate">{text}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

const THEME_OPTIONS: { value: ReaderTheme; label: string; icon: LucideIcon }[] = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'sepia', label: 'Sepia', icon: Coffee },
  { value: 'dark', label: 'Dark', icon: Moon },
];
const VIEW_OPTIONS: { value: ViewMode; label: string; icon: LucideIcon }[] = [
  { value: 'scroll', label: 'Scroll', icon: ScrollText },
  { value: 'single', label: 'One page', icon: Square },
  { value: 'double', label: 'Two pages', icon: Columns2 },
];

interface SettingsProps {
  prefs: ReaderPrefs;
  setPrefs: SetPrefs;
  onClose: () => void;
  onViewMode?: (mode: ViewMode) => void;
  children?: ReactNode;
}

export function SettingsPanel({ prefs, setPrefs, onClose, onViewMode, children }: SettingsProps) {
  // Two columns are too narrow to read on a phone.
  const views = VIEW_OPTIONS.filter((v) => v.value !== 'double' || prefs.viewMode === 'double' || window.innerWidth >= 640);
  const resize = (by: number) => setPrefs({ size: Math.min(SIZE.max, Math.max(SIZE.min, prefs.size + by)) });
  return (
    <>
      <div className="absolute inset-0 z-20" onClick={onClose} />
      <section aria-label="Reading settings"
        className="absolute right-2 top-2 z-30 max-h-[calc(100%-1rem)] w-80 max-w-[calc(100%-1rem)] space-y-4 overflow-y-auto rounded-xl border border-border bg-popover p-4 shadow-xl">
        <Choice label="Colours" value={prefs.theme} options={THEME_OPTIONS} onChange={(theme) => setPrefs({ theme })} />
        <div className="flex items-end gap-3">
          <label className="min-w-0 flex-1 space-y-1.5">
            <span className="block text-xs font-medium text-muted-foreground">Font</span>
            <select value={prefs.font} onChange={(e) => setPrefs({ font: e.target.value })}
              className="h-10 w-full rounded-lg border border-border bg-background px-2 text-sm text-foreground">
              {FONTS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
            </select>
          </label>
          <div role="group" aria-label="Text size" className="space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground">Text size</p>
            <div className="flex h-10 items-center rounded-lg border border-border bg-background">
              <IconButton icon={Minus} label="Smaller text" onClick={() => resize(-SIZE.step)} className="h-9 w-9 sm:w-9" />
              <span className="w-11 text-center text-xs tabular-nums">{prefs.size}%</span>
              <IconButton icon={Plus} label="Larger text" onClick={() => resize(SIZE.step)} className="h-9 w-9 sm:w-9" />
            </div>
          </div>
        </div>
        <Choice label="Line spacing" value={prefs.lineHeight} options={LINE_HEIGHTS} onChange={(lineHeight) => setPrefs({ lineHeight })} />
        {onViewMode && <Choice label="Pages" value={prefs.viewMode} options={views} onChange={onViewMode} />}
        {children}
      </section>
    </>
  );
}

export interface ChapterItem {
  key: string;
  label: string;
  depth?: number;
}

/** A chapter list with a filter; marks the current chapter and starts there. */
export function ChapterList({ items, current, onPick, className }: {
  items: ChapterItem[];
  current: number;
  onPick: (index: number) => void;
  className?: string;
}) {
  const [filter, setFilter] = useState('');
  const currentRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  // Move only the list; scrollIntoView would also scroll the page around it.
  useEffect(() => {
    const list = listRef.current;
    const row = currentRef.current;
    if (!list || !row) return;
    list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - list.clientHeight / 2;
  }, []);
  const shown = useMemo(() => {
    const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
    return items
      .map((item, i) => ({ item, i }))
      .filter(({ item, i }) => {
        const text = `${i + 1} ${item.label}`.toLowerCase();
        return words.every((w) => text.includes(w));
      });
  }, [items, filter]);

  return (
    <div className={cn('flex min-h-0 flex-col', className)}>
      {items.length > 15 && (
        <div className="relative shrink-0 border-b border-border p-2">
          <Search className="pointer-events-none absolute left-5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find a chapter" aria-label="Find a chapter"
            className="h-10 bg-background pl-9" />
        </div>
      )}
      <ol ref={listRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-1">
        {shown.map(({ item, i }) => (
          // Rows off screen are not drawn, so books with thousands of chapters stay quick.
          <li key={item.key} style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 44px' }}>
            <button ref={i === current ? currentRef : undefined} type="button" title={item.label} onClick={() => onPick(i)}
              aria-current={i === current || undefined}
              className={cn(
                'flex min-h-11 w-full items-center gap-3 px-4 py-2 text-left text-sm outline-none transition-colors hover:bg-accent focus-visible:bg-accent',
                i === current && 'bg-accent font-semibold text-primary',
              )}
              style={item.depth ? { paddingLeft: 16 + item.depth * 16 } : undefined}>
              <span className="w-9 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{i + 1}</span>
              <span className="line-clamp-2 min-w-0 break-words">{item.label}</span>
            </button>
          </li>
        ))}
        {!shown.length && <li className="px-4 py-6 text-center text-sm text-muted-foreground">
          {items.length ? 'No chapter matches.' : 'This book has no chapter list.'}
        </li>}
      </ol>
    </div>
  );
}

/** The chapter list as a side panel over the page, so the text never reflows. */
export function ChapterDrawer({ onClose, ...list }: {
  items: ChapterItem[];
  current: number;
  onPick: (index: number) => void;
  onClose: () => void;
}) {
  return (
    <>
      <div className="absolute inset-0 z-20 bg-black/40" onClick={onClose} />
      <aside aria-label="Chapters"
        className="absolute inset-y-0 left-0 z-30 flex w-80 max-w-[85%] flex-col border-r border-border bg-card shadow-xl animate-in slide-in-from-left duration-200">
        <ChapterList {...list} className="flex-1" />
      </aside>
    </>
  );
}

function langLabel(lang: string): string {
  try {
    const name = new Intl.DisplayNames(['en'], { type: 'language' }).of(lang);
    return name && name !== lang ? `${name} · ${lang}` : lang;
  } catch {
    return lang;
  }
}

/**
 * Voice choice as a sheet, not native selects: on a phone the two selects
 * plus the speed slider squeezed the voice select to an empty-looking box,
 * and the system list gave no search, preview or clear selected row.
 */
function VoicePicker({ voices, prefs, setPrefs, playing, children }: {
  voices: SpeechSynthesisVoice[];
  prefs: ReaderPrefs;
  setPrefs: SetPrefs;
  playing: boolean;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const [previewing, setPreviewing] = useState('');
  const previewingRef = useRef('');
  const listRef = useRef<HTMLDivElement>(null);
  const selectedRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const selected = voices.find((v) => v.voiceURI === prefs.voiceURI) || voices[0];
  const neural = prefs.engine === 'ttsb';

  const stopPreview = () => {
    if (!previewingRef.current) return;
    previewingRef.current = '';
    setPreviewing('');
    window.speechSynthesis?.cancel();
  };
  const close = () => { stopPreview(); setOpen(false); };
  useEffect(() => () => { if (previewingRef.current) window.speechSynthesis?.cancel(); }, []);

  // Start at the selected voice, and only pop the keyboard up where a
  // keyboard is likely (it would cover half the sheet on a phone).
  useEffect(() => {
    if (!open) return;
    const list = listRef.current;
    const row = selectedRef.current;
    if (list && row) list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - list.clientHeight / 2;
    if (window.matchMedia?.('(pointer: fine)').matches) searchRef.current?.focus();
  }, [open]);

  const preview = (voice: SpeechSynthesisVoice) => {
    if (playing || !('speechSynthesis' in window)) return;
    if (previewingRef.current === voice.voiceURI) return stopPreview();
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance('Hello, this is how I will read your book.');
    utterance.voice = voice;
    utterance.lang = voice.lang;
    utterance.rate = prefs.rate;
    utterance.pitch = prefs.pitch;
    const done = () => {
      if (previewingRef.current === voice.voiceURI) { previewingRef.current = ''; setPreviewing(''); }
    };
    utterance.onend = done;
    utterance.onerror = done;
    previewingRef.current = voice.voiceURI;
    setPreviewing(voice.voiceURI);
    window.speechSynthesis.speak(utterance);
  };

  const shown = useMemo(() => {
    const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return voices;
    return voices.filter((v) => {
      const text = `${v.name} ${v.lang} ${langLabel(v.lang)}`.toLowerCase();
      return words.every((w) => text.includes(w));
    });
  }, [voices, filter]);

  return (
    <>
      <button type="button" aria-haspopup="dialog" aria-expanded={open} aria-label="Choose a voice"
        onClick={() => (open ? close() : setOpen(true))}
        className="flex h-11 min-w-0 flex-1 items-center gap-2.5 rounded-lg border border-border bg-background px-3 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring sm:max-w-72">
        <Volume2 className="h-4 w-4 shrink-0 text-primary" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium leading-tight">
            {neural ? 'TTS-b neural voice' : selected?.name || 'Browser voice'}
          </span>
          <span className="block truncate text-[11px] leading-tight text-muted-foreground">
            {neural ? 'Tap to change voice' : selected ? langLabel(selected.lang) : 'Tap to choose a voice'}
          </span>
        </span>
        <ChevronDown className={cn('h-4 w-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-20" onClick={close} />
          <section role="dialog" aria-label="Choose a voice"
            className="absolute inset-x-2 bottom-full z-30 mb-2 flex max-h-[min(72dvh,36rem)] flex-col rounded-2xl border border-border bg-popover shadow-2xl animate-in fade-in slide-in-from-bottom-2 duration-200 sm:inset-x-auto sm:right-4 sm:w-96">
            <div className="flex shrink-0 items-center justify-between px-4 pb-1 pt-3">
              <h3 className="text-sm font-semibold">Voice</h3>
              <IconButton icon={X} label="Close voice picker" onClick={close} className="h-8 w-8 sm:w-8" />
            </div>
            <div role="group" aria-label="Voice engine" className="mx-3 flex shrink-0 gap-1 rounded-lg border border-border bg-background p-1">
              {([['browser', 'Browser voices'], ['ttsb', 'TTS-b neural']] as const).map(([engine, text]) => (
                <button key={engine} type="button" aria-pressed={prefs.engine === engine}
                  onClick={() => { stopPreview(); setPrefs({ engine }); }}
                  className={cn(
                    'h-9 min-w-0 flex-1 rounded-md px-1 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
                    prefs.engine === engine ? 'bg-accent text-primary' : 'text-muted-foreground hover:text-foreground',
                  )}>
                  {text}
                </button>
              ))}
            </div>
            {neural ? (
              <p className="px-4 py-4 text-sm text-muted-foreground">
                One neural voice, generated as you listen. Pick Browser voices to choose from this device's voices.
              </p>
            ) : (
              <>
                <div className="relative mx-3 mb-1 mt-3 shrink-0">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input ref={searchRef} value={filter} onChange={(e) => setFilter(e.target.value)}
                    placeholder={`Search ${voices.length} voices or languages`} aria-label="Search voices"
                    className="h-11 bg-background pl-9" />
                </div>
                {playing && <p className="shrink-0 px-4 pb-1 text-xs text-muted-foreground">Pause reading to preview a voice.</p>}
                <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-2">
                  {shown.map((voice) => {
                    const isSelected = voice.voiceURI === selected?.voiceURI;
                    return (
                      <div key={voice.voiceURI} ref={isSelected ? selectedRef : undefined}
                        className={cn('flex items-center gap-1 rounded-xl', isSelected && 'bg-accent')}>
                        <button type="button" aria-pressed={isSelected}
                          onClick={() => setPrefs({ voiceURI: voice.voiceURI })}
                          className="flex min-h-12 min-w-0 flex-1 items-center gap-2.5 rounded-xl px-2 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
                          <span className="flex h-5 w-5 shrink-0 items-center justify-center">
                            {isSelected && <Check className="h-5 w-5 text-primary" />}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className={cn('block truncate text-sm leading-snug', isSelected && 'font-semibold text-primary')}>
                              {voice.name}
                            </span>
                            <span className="block truncate text-xs leading-snug text-muted-foreground">
                              {langLabel(voice.lang)}{voice.default ? ' · Default' : ''}{voice.localService ? '' : ' · Online'}
                            </span>
                          </span>
                        </button>
                        <button type="button" disabled={playing}
                          aria-label={`Preview ${voice.name}`} title={playing ? 'Pause reading to preview' : `Preview ${voice.name}`}
                          onClick={() => preview(voice)}
                          className={cn(
                            'flex h-11 w-11 shrink-0 items-center justify-center rounded-full outline-none transition-colors hover:bg-background focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-35',
                            previewing === voice.voiceURI ? 'animate-pulse text-primary' : 'text-muted-foreground',
                          )}>
                          {previewing === voice.voiceURI ? <Square className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                        </button>
                      </div>
                    );
                  })}
                  {!shown.length && (
                    <p className="px-3 py-6 text-center text-sm text-muted-foreground">
                      {voices.length
                        ? 'No voice matches that search.'
                        : 'No browser voices loaded yet. Some phones load them late — close this, tap Play once, then reopen.'}
                    </p>
                  )}
                </div>
                {children}
              </>
            )}
          </section>
        </>
      )}
    </>
  );
}

interface ListenBarProps {
  status: 'idle' | 'playing' | 'paused';
  index: number;
  total: number;
  voices: SpeechSynthesisVoice[];
  notice?: string;
  prefs: ReaderPrefs;
  setPrefs: SetPrefs;
  onToggle: () => void;
  onSkip: (step: number) => void;
  onStop: () => void;
  onClose: () => void;
}

export function ListenBar({ status, index, total, voices, notice, prefs, setPrefs, onToggle, onSkip, onStop, onClose }: ListenBarProps) {
  const playing = status === 'playing';
  const slider = (name: 'rate' | 'pitch', text: string, min: number) => (
    <label className="flex items-center gap-2 text-xs text-muted-foreground">
      <span className="whitespace-nowrap tabular-nums">{text} {prefs[name].toFixed(1)}</span>
      <input type="range" min={min} max={2} step={0.1} value={prefs[name]} className="w-20 cursor-pointer accent-primary sm:w-24"
        onChange={(e) => setPrefs({ [name]: parseFloat(e.target.value) })} />
    </label>
  );
  return (
    <section aria-label="Read aloud"
      className="relative z-10 flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-border bg-card px-2 py-2 sm:px-4">
      <div className="flex w-full items-center sm:w-auto">
        <IconButton icon={SkipBack} label="Previous paragraph" onClick={() => onSkip(-1)} />
        <Button type="button" size="sm" onClick={onToggle} title={playing ? 'Pause' : 'Play'} className="mx-1 w-24">
          {playing ? <Pause /> : <Play />} {playing ? 'Pause' : status === 'paused' ? 'Resume' : 'Play'}
        </Button>
        <IconButton icon={SkipForward} label="Next paragraph" onClick={() => onSkip(1)} />
        {status !== 'idle' && <IconButton icon={Square} label="Stop" onClick={onStop} />}
        <span className="ml-2 text-xs text-muted-foreground tabular-nums">
          {index >= 0 && total > 0 ? `${index + 1} of ${total}` : ''}
        </span>
        {notice && <span className="ml-2 text-xs text-muted-foreground">{notice}</span>}
        <IconButton icon={X} label="Close read aloud" onClick={onClose} className="ml-auto sm:hidden" />
      </div>
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <VoicePicker voices={voices} prefs={prefs} setPrefs={setPrefs} playing={playing}>
          <div className="flex shrink-0 justify-end border-t border-border px-4 py-2.5">
            {slider('pitch', 'Pitch', 0.5)}
          </div>
        </VoicePicker>
        {slider('rate', 'Speed', 0.5)}
        <IconButton icon={X} label="Close read aloud" onClick={onClose} className="ml-auto hidden sm:inline-flex" />
      </div>
    </section>
  );
}

export function ExitFullPage({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} title="Show the controls" aria-label="Show the controls"
      className="absolute right-4 top-3 z-10 rounded-full border border-border bg-card p-2.5 opacity-60 transition-opacity hover:opacity-100 focus-visible:opacity-100">
      <Minimize2 className="h-4 w-4" />
    </button>
  );
}
