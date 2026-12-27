import { useMemo, useState, useEffect, useRef } from 'react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { ChapterItem } from '@/hooks/useEpubConverter';
import { BookPart, slowSiteEstimate, suggestedParts } from '@/utils/slowSites';
import {
  ArrowUp,
  ArrowDown,
  Trash2,
  FlipVertical,
  CheckSquare,
  Square,
  ListFilter,
  BookOpen,
  Loader2,
} from 'lucide-react';

interface ChapterManagerProps {
  chapters: ChapterItem[];
  onChange: (chapters: ChapterItem[]) => void;
  /** `part` is set when exactly one suggested part of a long book is selected. */
  onGenerate: (selected: ChapterItem[], part?: BookPart) => void;
  isGenerating: boolean;
  /** True while chapters are still streaming in from the TOC fetch. */
  isStreaming?: boolean;
}

export default function ChapterManager({
  chapters,
  onChange,
  onGenerate,
  isGenerating,
  isStreaming = false,
}: ChapterManagerProps) {
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(chapters.map(c => c.id))
  );
  const [rangeStart, setRangeStart] = useState(1);
  const [rangeEnd, setRangeEnd] = useState(chapters.length);
  // Text the user is typing in the From/To boxes, kept separate from the
  // numeric range. The old `parseInt(v) || fallback` reset an emptied box
  // to 1 / the last chapter on every keystroke, so clearing a box to type
  // a fresh number snapped it straight back — a new value could never be
  // typed. Now typing is free; the number is committed on blur / apply.
  const [rangeStartText, setRangeStartText] = useState("1");
  const [rangeEndText, setRangeEndText] = useState(String(chapters.length));
  // When loading finishes, snap "To" to the full list — unless the user
  // already typed a custom value. The component mounts on the first batch
  // (e.g. 100 chapters), so without this the "To" box sticks at 100 even
  // after all 1,178 have loaded. (An earlier attempt synced it on every
  // batch, but startTransition batches the streamed updates, so the
  // per-batch effect never saw the intermediate lengths — correcting
  // once, when streaming ends, is the reliable point.) A typed value is
  // untouched: it only follows when the user hasn't typed in the boxes.
  const rangeTouchedRef = useRef(false);
  useEffect(() => {
    if (!isStreaming && chapters.length > 0 && !rangeTouchedRef.current) {
      setRangeEnd(chapters.length);
      setRangeEndText(String(chapters.length));
    }
  }, [isStreaming, chapters.length]);
  const cardRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Only draw the rows in view; thousands of rows at once freeze the page.
  const ROW_H = 57;
  const [scrollTop, setScrollTop] = useState(0);
  const handleListScroll = () => {
    const el = listRef.current;
    if (el) setScrollTop(el.scrollTop);
  };

  // No auto-scroll of the page when chapters appear. The old mount effect
  // scrolled the window to the ChapterManager card every time the list
  // (re)mounted — including on Refetch, where the reader is already at
  // the chapter section, so the page jumped away (to the FAQ/footer when
  // the layout was still shifting). The reader scrolls where they want;
  // nothing here moves the page.

  // No auto-scroll while chapters stream in. The list used to jump to the
  // bottom on every new batch: the follow flag started true, so the very
  // first batch yanked a reader sitting at chapter 1 down to the end, and
  // the finished list was left near the last chapter instead of chapter 1.
  // That snap-back is what looked like the list refetching while scrolling.
  // New chapters now just appear below; the count and "fetching…" indicator
  // show progress, and the reader scrolls down when they choose to.
  // (A new fetch clears the chapter list first, so this component remounts
  // fresh at the top for each book — no reset needed here.)

  // Keep newly streamed chapters selected by default.
  useEffect(() => {
    setSelected(prev => {
      const next = new Set(prev);
      chapters.forEach(c => { if (!next.has(c.id)) next.add(c.id); });
      return next;
    });
  }, [chapters]);

  // Keep selected in sync when chapters change externally
  const syncSelected = (next: ChapterItem[], keep: Set<string>) => {
    const ids = new Set(next.map(c => c.id));
    const filtered = new Set<string>();
    keep.forEach(id => ids.has(id) && filtered.add(id));
    return filtered;
  };

  const update = (next: ChapterItem[], nextSel?: Set<string>) => {
    const sel = nextSel ?? syncSelected(next, selected);
    setSelected(sel);
    onChange(next);
    if (rangeEnd > next.length) {
      setRangeEnd(next.length);
      setRangeEndText(String(next.length));
    }
  };

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (!next.delete(id)) next.add(id);
    setSelected(next);
  };

  const selectAll = () => setSelected(new Set(chapters.map(c => c.id)));
  const selectNone = () => setSelected(new Set());
  const invertSelection = () => {
    const next = new Set<string>();
    chapters.forEach(c => !selected.has(c.id) && next.add(c.id));
    setSelected(next);
  };

  // Commit the typed From/To text into the numeric range, clamping to the
  // list. An empty or unparseable box falls back to 1 / the last chapter.
  const commitRangeText = () => {
    rangeTouchedRef.current = true;
    const s = Math.max(1, Math.min(parseInt(rangeStartText, 10) || 1, chapters.length));
    const e = Math.max(s, Math.min(parseInt(rangeEndText, 10) || chapters.length, chapters.length));
    setRangeStart(s);
    setRangeEnd(e);
    setRangeStartText(String(s));
    setRangeEndText(String(e));
    return { s, e };
  };

  const applyRange = () => {
    const { s, e } = commitRangeText();
    const next = new Set<string>();
    chapters.slice(s - 1, e).forEach(c => next.add(c.id));
    setSelected(next);
  };

  const deleteChapter = (id: string) => {
    update(chapters.filter(c => c.id !== id));
  };

  const deleteUnselected = () => {
    update(chapters.filter(c => selected.has(c.id)));
  };

  const moveUp = (idx: number) => {
    if (idx <= 0) return;
    const next = chapters.slice();
    [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
    update(next);
  };

  const moveDown = (idx: number) => {
    if (idx >= chapters.length - 1) return;
    const next = chapters.slice();
    [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
    update(next);
  };

  const reverseAll = () => {
    update(chapters.slice().reverse());
  };

  const selectedList = useMemo(
    () => chapters.filter(c => selected.has(c.id)),
    [chapters, selected]
  );

  // Slow sites: say how long it takes and offer parts of about half an hour.
  const firstUrl = chapters[0]?.url || '';
  const estimate = isStreaming ? null : slowSiteEstimate(firstUrl, selectedList.length || chapters.length);
  const parts = isStreaming ? [] : suggestedParts(firstUrl, chapters.length);
  const activePart = parts.find(
    p => selectedList.length === p.end - p.start + 1 &&
      selectedList[0] === chapters[p.start - 1] &&
      selectedList[selectedList.length - 1] === chapters[p.end - 1]
  );
  const selectPart = (p: BookPart) => {
    rangeTouchedRef.current = true;
    setRangeStart(p.start);
    setRangeEnd(p.end);
    setRangeStartText(String(p.start));
    setRangeEndText(String(p.end));
    setSelected(new Set(chapters.slice(p.start - 1, p.end).map(c => c.id)));
  };

  return (
    <Card ref={cardRef} className="w-full max-w-2xl mx-auto p-4 sm:p-6 bg-gradient-card shadow-card border-0 space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div>
          <h2 className="text-lg font-semibold flex items-center gap-2">
            <BookOpen className="w-5 h-5 text-primary" />
            Chapters ({selectedList.length}/{chapters.length} selected)
            {isStreaming && (
              <span className="inline-flex items-center gap-1 text-xs font-medium text-primary animate-pulse">
                <span className="w-2 h-2 rounded-full bg-primary inline-block" />
                fetching…
              </span>
            )}
          </h2>
          <p className="text-xs text-muted-foreground">
            {isStreaming
              ? 'Chapters are loading live — more may still appear below.'
              : 'Reorder, remove or reverse before generating.'}
          </p>
        </div>
        <Button
          onClick={() => onGenerate(selectedList, activePart)}
          disabled={isGenerating || isStreaming || selectedList.length === 0}
          className="bg-gradient-primary hover:shadow-glow transition-smooth"
        >
          {isGenerating ? (
            <><Loader2 className="w-4 h-4 mr-1 animate-spin" /> Generating…</>
          ) : isStreaming ? (
            <><Loader2 className="w-4 h-4 mr-1 animate-spin" /> Fetching chapters…</>
          ) : (
            `Generate EPUB (${selectedList.length})`
          )}
        </Button>
      </div>

      {estimate && (
        <div className="p-3 bg-muted/40 rounded-lg space-y-2 text-sm">
          <p>
            {estimate.host} limits how fast chapters can be downloaded.{' '}
            {(selectedList.length || chapters.length).toLocaleString()} chapters take about{' '}
            <strong>{estimate.time}</strong>, or longer when others are using the same site.
            You can close this page while the server works.
          </p>
          {parts.length > 0 && (
            <>
              <p>For a quicker first book, download one part at a time:</p>
              <div className="flex flex-wrap gap-2 max-h-32 overflow-y-auto">
                {parts.map(p => (
                  <Button
                    key={p.start}
                    type="button"
                    size="sm"
                    variant={activePart === p ? 'default' : 'outline'}
                    aria-pressed={activePart === p}
                    onClick={() => selectPart(p)}
                  >
                    {p.start.toLocaleString()}–{p.end.toLocaleString()}
                  </Button>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* Bulk actions */}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" onClick={selectAll}>
          <CheckSquare className="w-4 h-4 mr-1" /> All
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={selectNone}>
          <Square className="w-4 h-4 mr-1" /> None
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={invertSelection}>
          Invert
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={reverseAll}>
          <FlipVertical className="w-4 h-4 mr-1" /> Reverse order
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={deleteUnselected}
          disabled={selected.size === chapters.length}
        >
          <Trash2 className="w-4 h-4 mr-1" /> Remove unselected
        </Button>
      </div>

      {/* Range apply */}
      <div className="flex flex-wrap items-end gap-2 p-3 bg-muted/40 rounded-lg">
        <ListFilter className="w-4 h-4 text-muted-foreground mb-2" />
        <div className="space-y-1">
          <Label htmlFor="range-start" className="text-xs">From</Label>
          <Input
            id="range-start"
            type="number"
            min={1}
            max={chapters.length}
            value={rangeStartText}
            onChange={e => { rangeTouchedRef.current = true; setRangeStartText(e.target.value); }}
            onBlur={commitRangeText}
            className="w-24 h-8"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="range-end" className="text-xs">To</Label>
          <Input
            id="range-end"
            type="number"
            min={1}
            max={chapters.length}
            value={rangeEndText}
            onChange={e => { rangeTouchedRef.current = true; setRangeEndText(e.target.value); }}
            onBlur={commitRangeText}
            className="w-24 h-8"
          />
        </div>
        <Button type="button" size="sm" variant="secondary" onClick={applyRange}>
          Select range
        </Button>
      </div>

      {/* List */}
      <div
        ref={listRef}
        onScroll={handleListScroll}
        className="max-h-[420px] overflow-y-auto rounded-lg border border-border/60 divide-y divide-border/40"
      >
        {(() => {
          const first = Math.max(0, Math.floor(scrollTop / ROW_H) - 15);
          const last = Math.min(chapters.length, first + Math.ceil(420 / ROW_H) + 30);
          return (<>
        <div style={{ height: first * ROW_H }} />
        {chapters.slice(first, last).map((c, i) => {
          const idx = first + i;
          const isSelected = selected.has(c.id);
          return (
            <div
              key={c.id}
              style={{ height: ROW_H }}
              className={`flex items-center gap-2 px-3 text-sm transition-colors box-border ${
                isSelected ? 'bg-background' : 'bg-muted/30 opacity-60'
              }`}
            >
              <Checkbox
                checked={isSelected}
                onCheckedChange={() => toggle(c.id)}
                aria-label={`Select chapter ${idx + 1}`}
              />
              <span className="w-10 text-xs text-muted-foreground tabular-nums">
                {idx + 1}
              </span>
              <div className="flex-1 min-w-0">
                <div className="truncate font-medium">{c.title}</div>
                <div className="truncate text-xs text-muted-foreground">{c.url}</div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7"
                  onClick={() => moveUp(idx)}
                  disabled={idx === 0}
                  aria-label="Move up"
                >
                  <ArrowUp className="w-4 h-4" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7"
                  onClick={() => moveDown(idx)}
                  disabled={idx === chapters.length - 1}
                  aria-label="Move down"
                >
                  <ArrowDown className="w-4 h-4" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 text-destructive"
                  onClick={() => deleteChapter(c.id)}
                  aria-label="Delete chapter"
                >
                  <Trash2 className="w-4 h-4" />
                </Button>
              </div>
            </div>
          );
        })}
        <div style={{ height: (chapters.length - last) * ROW_H }} />
          </>);
        })()}
      </div>
    </Card>
  );
}
