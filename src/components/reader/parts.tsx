// The window, buttons and panels shared by the Live Reader and the EPUB Reader.
import { ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Coffee, Columns2, Minimize2, Minus, Moon, Pause, Play, Plus, ScrollText, Search,
  SkipBack, SkipForward, Square, Sun, X, type LucideIcon,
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
    <label className={cn('items-center gap-2 text-xs text-muted-foreground', name === 'pitch' ? 'hidden sm:flex' : 'flex')}>
      <span className="whitespace-nowrap tabular-nums">{text} {prefs[name].toFixed(1)}</span>
      <input type="range" min={min} max={2} step={0.1} value={prefs[name]} className="w-20 cursor-pointer accent-primary sm:w-24"
        onChange={(e) => setPrefs({ [name]: parseFloat(e.target.value) })} />
    </label>
  );
  return (
    <section aria-label="Read aloud"
      className="z-10 flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-border bg-card px-2 py-2 sm:px-4">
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
      <div className="flex min-w-0 flex-1 items-center gap-4">
        <select aria-label="Voice engine" value={prefs.engine}
          onChange={(e) => setPrefs({ engine: e.target.value as ReaderPrefs['engine'] })}
          className="h-9 shrink-0 rounded-lg border border-border bg-background px-2 text-xs text-foreground">
          <option value="browser">Browser voice</option>
          <option value="ttsb">TTS-b neural voice</option>
        </select>
        {prefs.engine === 'browser' && (
          <select aria-label="Voice" value={voices.some((v) => v.voiceURI === prefs.voiceURI) ? prefs.voiceURI : voices[0]?.voiceURI || ''}
            onChange={(e) => setPrefs({ voiceURI: e.target.value })}
            className="h-9 min-w-0 flex-1 rounded-lg border border-border bg-background px-2 text-xs text-foreground sm:max-w-60">
            {!voices.length && <option value="">Default voice</option>}
            {voices.map((v) => <option key={v.voiceURI} value={v.voiceURI}>{v.name} ({v.lang})</option>)}
          </select>
        )}
        {slider('rate', 'Speed', 0.5)}
        {prefs.engine === 'browser' && slider('pitch', 'Pitch', 0.5)}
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
