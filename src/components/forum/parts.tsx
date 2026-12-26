// The forum's building blocks: rows, avatars, badges and small fields.
import { ReactNode, useState } from 'react';
import { BookMarked, Bug, CheckCircle2, ChevronRight, Clock, Globe, type LucideIcon, MessageSquare, MessagesSquare, Search, ShieldCheck, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export type Category = 'report_error' | 'new_site' | 'general' | 'book_request';

export interface Thread {
  id: string;
  title: string;
  body: string;
  category: Category;
  author_name: string;
  avatar_url: string | null;
  is_pinned: boolean;
  comment_count: number;
  created_at: string;
  updated_at: string;
}

export interface Comment {
  id: string;
  thread_id: string;
  body: string;
  author_name: string;
  avatar_url: string | null;
  created_at: string;
}

export interface ShareInfo {
  by: string;
  at: string;
}

export interface BoardInfo {
  key: string;
  label: string;
  icon: LucideIcon;
  look: string;
  posts: number;
  latest: Thread | null;
  filter: 'pinned' | Category;
}

interface CategoryMeta {
  label: string;
  icon: LucideIcon;
  bg: string;
  color: string;
  /** What to write, shown on the New post form. */
  hint: string;
  titleExample: string;
}

export const CATEGORY_META: Record<Category, CategoryMeta> = {
  report_error: {
    label: 'Site Errors', icon: Bug, bg: 'bg-red-500/10', color: 'text-red-600',
    hint: 'Include the link you tried and the exact error message.',
    titleExample: 'e.g. Chapters missing on example.com',
  },
  new_site: {
    label: 'New Site Requests', icon: Globe, bg: 'bg-blue-500/10', color: 'text-blue-600',
    hint: 'Include the link to the site and to one book on it.',
    titleExample: 'e.g. Please add example.com',
  },
  book_request: {
    label: 'Book Requests', icon: BookMarked, bg: 'bg-violet-500/10', color: 'text-violet-600',
    hint: 'Use the book’s exact title. Any reader who has the EPUB can upload it from your post; it then goes into the Community Library.',
    titleExample: 'The book’s exact title',
  },
  general: {
    label: 'General Chat', icon: MessagesSquare, bg: 'bg-emerald-500/10', color: 'text-emerald-700',
    hint: 'Anything about novels, reading or this site.',
    titleExample: 'What do you want to talk about?',
  },
};
export const CATEGORIES = Object.keys(CATEGORY_META) as Category[];

export function timeAgo(iso: string) {
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400)}d ago`;
  if (diff < 86400 * 365) return `${Math.floor(diff / (86400 * 30))}mo ago`;
  return `${Math.floor(diff / (86400 * 365))}y ago`;
}

export const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const byActivity = (list: Thread[]) => [...list].sort((a, b) => +new Date(b.updated_at) - +new Date(a.updated_at));

export function Avatar({ name, url, className = 'w-8 h-8' }: { name: string; url?: string | null; className?: string }) {
  const [broken, setBroken] = useState('');
  if (url && broken !== url) {
    return <img src={url} alt="" className={`${className} shrink-0 rounded-full border border-border/50 bg-muted object-cover`} onError={() => setBroken(url)} />;
  }
  const letter = (name || '?').trim().charAt(0).toUpperCase() || '?';
  // From the whole name: most readers are "Reader1234", so the first letter
  // alone gave everyone the same colour. 137 degrees keeps neighbours apart.
  const hue = ([...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 9973, 7) * 137) % 360;
  return (
    <span
      aria-hidden="true"
      className={`${className} grid shrink-0 place-items-center rounded-full text-[0.7rem] font-bold text-white`}
      style={{ background: `hsl(${hue}, 55%, 38%)` }}
    >
      {letter}
    </span>
  );
}

/* Official posts are the ones the team pins (pinning requires the admin
   password server-side). Badges never come from a display name: anyone can
   type any name, so a name-based "admin" badge would be trivially fakeable. */
function Badge({ icon: Icon, look, children }: { icon: LucideIcon; look: string; children: ReactNode }) {
  return (
    <span className={`inline-flex max-w-full items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold ${look}`}>
      <Icon className="h-3 w-3 shrink-0" />
      <span className="truncate">{children}</span>
    </span>
  );
}
export const OfficialBadge = () => <Badge icon={ShieldCheck} look="bg-primary text-primary-foreground">Official</Badge>;
export const YouBadge = () => <span className="rounded-md bg-primary/10 px-1.5 py-0.5 text-[11px] font-semibold text-primary">You</span>;

/** One post in a list. `showBoard` names its board, for lists that mix them. */
export function ThreadRow({ t, mine, share, showBoard = false, onOpen }: {
  t: Thread; mine: boolean; share?: ShareInfo | null; showBoard?: boolean; onOpen: () => void;
}) {
  return (
    <button type="button" onClick={onOpen} className="flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/50">
      <Avatar name={t.author_name} url={t.avatar_url} className="mt-0.5 h-8 w-8" />
      <span className="min-w-0 flex-1 space-y-1">
        <span className="line-clamp-2 text-sm font-semibold leading-snug text-foreground [overflow-wrap:anywhere]">{t.title}</span>
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          {t.is_pinned && <OfficialBadge />}
          {mine && <YouBadge />}
          {t.category === 'book_request' && (share
            ? <Badge icon={CheckCircle2} look="bg-emerald-500/10 text-emerald-700">Shared by {share.by}</Badge>
            : <Badge icon={Clock} look="bg-amber-500/10 text-amber-700">Looking for it</Badge>)}
          <span className="max-w-[10rem] truncate">{t.author_name}</span>
          {showBoard && <span className={CATEGORY_META[t.category].color}>{CATEGORY_META[t.category].label}</span>}
          <span>{timeAgo(t.updated_at)}</span>
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-1 pt-0.5 text-xs font-medium text-muted-foreground" title={count(t.comment_count, 'reply', 'replies')}>
        <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
        {t.comment_count}
        <span className="sr-only">{t.comment_count === 1 ? 'reply' : 'replies'}</span>
      </span>
    </button>
  );
}

/** A board on the forum's front page, with its latest post underneath. */
export function BoardRow({ icon: Icon, look, label, note, right, onOpen }: {
  icon: LucideIcon; look: string; label: string; note: string; right?: string; onOpen: () => void;
}) {
  return (
    <button type="button" onClick={onOpen} className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition-colors hover:bg-muted/50">
      <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-lg ${look}`}><Icon className="h-5 w-5" /></span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-semibold text-foreground">{label}</span>
        <span className="block truncate text-xs text-muted-foreground">{note}</span>
      </span>
      {right && <span className="shrink-0 text-xs text-muted-foreground">{right}</span>}
      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </button>
  );
}

const LINK = /(https?:\/\/[^\s<>"“”]+)/g;

/** A post's text with its links made clickable. */
export function PostText({ children }: { children: string }) {
  return (
    <p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground [overflow-wrap:anywhere] sm:text-[15px]">
      {children.split(LINK).map((part, i) => {
        if (i % 2 === 0) return part;
        const url = part.replace(/[.,;:!?'’)\]]+$/, '');
        return (
          <span key={i}>
            <a href={url} target="_blank" rel="noopener noreferrer nofollow ugc" className="text-primary underline underline-offset-2">{url}</a>
            {part.slice(url.length)}
          </span>
        );
      })}
    </p>
  );
}

export function SearchField({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return (
    <div className="relative min-w-0 flex-1">
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder={label} aria-label={label} className="h-10 bg-card px-9 text-sm" />
      {value && (
        <button type="button" onClick={() => onChange('')} aria-label="Clear search" className="absolute right-1 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center text-muted-foreground hover:text-foreground">
          <X className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="space-y-2 rounded-xl border border-dashed border-border bg-card px-4 py-10 text-center">
      <p className="text-sm font-semibold text-foreground">{title}</p>
      {children && <div className="text-sm text-muted-foreground">{children}</div>}
    </div>
  );
}

/** "Posting as …", with the name and picture fields behind "Change". */
export function Identity({ name, avatar, onName, onAvatar, onDone }: {
  name: string; avatar: string; onName: (v: string) => void; onAvatar: (v: string) => void; onDone: () => void;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Avatar name={name} url={avatar} className="h-6 w-6" />
        <span className="min-w-0 truncate">Posting as <span className="font-semibold text-foreground">{name || 'Reader'}</span></span>
        <Button
          type="button" size="sm" variant="link" className="h-7 px-1 text-xs"
          onClick={() => { if (editing) onDone(); setEditing(!editing); }}
        >
          {editing ? 'Done' : 'Change'}
        </Button>
      </div>
      {editing && (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="forum-name">Name</Label>
            <Input id="forum-name" value={name} onChange={(e) => onName(e.target.value)} maxLength={40} className="h-10 text-sm" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="forum-avatar">Picture link (optional)</Label>
            <Input id="forum-avatar" value={avatar} onChange={(e) => onAvatar(e.target.value)} maxLength={500} placeholder="https://…" className="h-10 text-sm" />
          </div>
        </div>
      )}
    </div>
  );
}
