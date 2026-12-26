import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { getAdminSecret, getBackendUrl } from '@/utils/backend';
import { normalizeBookSearch } from '@/utils/librarySearch';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { ArrowLeft, BookmarkPlus, Check, CheckCircle2, ChevronDown, type LucideIcon, Loader2, Megaphone, Pencil, Plus, Send, Trash2, Trophy, Upload, X } from 'lucide-react';
import {
  Avatar, BoardRow, CATEGORIES, CATEGORY_META, Empty, Identity, OfficialBadge, PostText, SearchField, ThreadRow, YouBadge,
  byActivity, count, timeAgo, type BoardInfo, type Category, type Comment, type ShareInfo, type Thread,
} from './forum/parts';

type View = 'list' | 'thread' | 'new' | 'rankings' | 'requests' | 'board';

interface ForumModalProps {
  open: boolean;
  onClose: () => void;
  /** Deep-link entry point: open straight into a view (e.g. from /rankings). */
  initialView?: 'list' | 'rankings' | 'requests';
}

/* Book-request sharing: when a reader uploads the requested EPUB, the share
   flow posts a marker comment in the request thread. The first marker wins —
   it tells both the list and the thread that the request was fulfilled, and
   who to thank. */
const SHARE_MARKER = '📚 SHARED';
function shareFromComment(c: { body: string; author_name: string; created_at: string }): ShareInfo | null {
  if (!c.body || !c.body.startsWith(SHARE_MARKER)) return null;
  return { by: c.author_name, at: c.created_at };
}

/* Top Rankings: novels the community ranks by marking them Read / Will Read. */
interface RankedNovel {
  id: string;
  title: string;
  author: string | null;
  category: string;
  added_by: string;
  created_at: string;
}
interface NovelMark {
  novel_id: string;
  user_name: string;
  mark: 'read' | 'will_read';
}

/* Rankings are split by GENRE (Xianxia, Wuxia, …), not by origin/language. */
const GENRE_SUGGESTIONS = [
  'Xianxia',
  'Xuanhuan',
  'Wuxia',
  'Fantasy',
  'Modern Fantasy',
  'Sci-Fi',
  'Game / LitRPG',
  'Kingdom Building',
  'Time Loop',
  'Apocalypse',
  'Supernatural',
  'Superhero',
  'Comedy',
  'Romance',
  'Horror',
  'Mystery',
];

const TOKENS_KEY = 'forum-edit-tokens';
const PROFILE_KEY = 'forum-profile';

function getTokens(): Record<string, string> {
  try { return JSON.parse(localStorage.getItem(TOKENS_KEY) || '{}'); } catch { return {}; }
}
function saveToken(id: string, token: string) {
  const t = getTokens();
  t[id] = token;
  localStorage.setItem(TOKENS_KEY, JSON.stringify(t));
}
function removeToken(id: string) {
  const t = getTokens();
  delete t[id];
  localStorage.setItem(TOKENS_KEY, JSON.stringify(t));
}
function getProfile(): { name: string; avatar_url: string } {
  try { return JSON.parse(localStorage.getItem(PROFILE_KEY) || '{}'); } catch { return { name: '', avatar_url: '' }; }
}
function saveProfile(name: string, avatar_url: string) {
  localStorage.setItem(PROFILE_KEY, JSON.stringify({ name, avatar_url }));
}

// A nameless visitor gets one random name, saved at once so it sticks
// across visits. It only changes when the user edits it themselves.
function randomReaderName() {
  return `Reader${1000 + Math.floor(Math.random() * 9000)}`;
}
function getOrCreateProfile(): { name: string; avatar_url: string } {
  const p = getProfile();
  if (p.name) return p;
  const name = randomReaderName();
  saveProfile(name, p.avatar_url || '');
  return { name, avatar_url: p.avatar_url || '' };
}
function newToken() { return crypto.randomUUID(); }

export function ForumModal({ open, onClose, initialView }: ForumModalProps) {
  const { toast } = useToast();
  const [view, setView] = useState<View>(initialView || 'list');
  // Where Back leads from a post and from the "New post" form.
  const [threadReturnView, setThreadReturnView] = useState<View>('list');
  const [newReturnView, setNewReturnView] = useState<View>('list');
  const bodyRef = useRef<HTMLDivElement>(null);
  const replyRef = useRef<HTMLTextAreaElement>(null);
  const [query, setQuery] = useState('');
  const [loadError, setLoadError] = useState('');
  const [activeBoard, setActiveBoard] = useState<BoardInfo | null>(null);
  const [threads, setThreads] = useState<Thread[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeThread, setActiveThread] = useState<Thread | null>(null);
  const [comments, setComments] = useState<Comment[]>([]);
  const [loadingComments, setLoadingComments] = useState(false);

  // Profile
  const initialProfile = useMemo(() => getOrCreateProfile(), []);
  const [authorName, setAuthorName] = useState(initialProfile.name || '');
  const [authorAvatar, setAuthorAvatar] = useState(initialProfile.avatar_url || '');
  const [newTitle, setNewTitle] = useState('');
  const [newBody, setNewBody] = useState('');
  const [newCategory, setNewCategory] = useState<Category>('general');
  const [posting, setPosting] = useState(false);
  const [editingThread, setEditingThread] = useState(false);

  // Comment compose
  const [commentBody, setCommentBody] = useState('');
  const [postingComment, setPostingComment] = useState(false);
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editCommentBody, setEditCommentBody] = useState('');

  const [shares, setShares] = useState<Record<string, ShareInfo>>({});

  const loadShares = useCallback(async (list: Thread[]) => {
    const ids = list.filter((t) => t.category === 'book_request').map((t) => t.id);
    if (!ids.length) {
      setShares({});
      return;
    }
    const { data } = await supabase
      .from('forum_comments')
      .select('thread_id,body,author_name,created_at')
      .in('thread_id', ids)
      .order('created_at', { ascending: true });
    const map: Record<string, ShareInfo> = {};
    for (const c of (data as { thread_id: string; body: string; author_name: string; created_at: string }[]) || []) {
      if (map[c.thread_id]) continue;
      const s = shareFromComment(c);
      if (s) map[c.thread_id] = s;
    }
    setShares(map);
  }, []);

  const loadThreads = useCallback(async () => {
    setLoading(true);
    const { data, error } = await supabase
      .from('forum_threads')
      .select('id,title,body,category,author_name,avatar_url,is_pinned,comment_count,created_at,updated_at')
      .order('is_pinned', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(200);
    setLoadError(error?.message || '');
    if (error) console.warn('[forum]', error.message);
    else {
      setThreads((data as Thread[]) || []);
      void loadShares((data as Thread[]) || []);
    }
    setLoading(false);
  }, [loadShares]);

  const loadComments = useCallback(
    async (threadId: string) => {
      setLoadingComments(true);
      const { data, error } = await supabase
        .from('forum_comments')
        .select('id,thread_id,body,author_name,avatar_url,created_at')
        .eq('thread_id', threadId)
        .order('created_at', { ascending: true });
      if (error) toast({ title: 'Could not load the replies', description: error.message, variant: 'destructive' });
      else setComments((data as Comment[]) || []);
      setLoadingComments(false);
    },
    [toast]
  );

  useEffect(() => {
    if (open) void loadThreads();
  }, [open, loadThreads]);

  const goBack = useCallback(() => {
    setView(view === 'thread' ? threadReturnView : view === 'new' ? newReturnView : 'list');
  }, [view, threadReturnView, newReturnView]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      // While typing, Escape only leaves the field: it must not throw a draft away.
      const field = document.activeElement as HTMLElement | null;
      if (field?.matches('input, textarea')) field.blur();
      else if (view === 'list') onClose();
      else goBack();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, view, onClose, goBack]);

  // Every page starts at its top.
  useEffect(() => { bodyRef.current?.scrollTo(0, 0); }, [view, activeThread?.id]);

  // Lock the page behind the forum while it is open: without this, a fast
  // (momentum) scroll inside the forum chains past the forum's scroll
  // boundary and scrolls the homescreen underneath, so the homescreen has
  // moved by the time the forum closes.
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prev; };
  }, [open]);

  const openThread = async (t: Thread, returnTo: View = view) => {
    setThreadReturnView(returnTo);
    setComments([]);
    setActiveThread(t);
    setView('thread');
    setEditingThread(false);
    setNewTitle(t.title);
    setNewBody(t.body);
    setNewCategory(t.category);
    setCommentBody('');
    setEditingCommentId(null);
    await loadComments(t.id);
  };

  const isMine = (id: string) => !!getTokens()[id];
  // Readers may change their own posts; the owner, once logged in to the Admin
  // panel, may change any.
  const isAdmin = !!getAdminSecret();
  const canChange = (id: string) => isAdmin || isMine(id);

  const requireProfile = () => {
    const name = authorName.trim() || 'Reader';
    saveProfile(name, authorAvatar.trim());
    return { name, avatar_url: authorAvatar.trim() || null };
  };

  /** Run a change with this browser's edit token, or as admin: the saved panel
   *  password first, then by asking for it. */
  const runChange = async <R extends { error: { message: string } | null }>(
    id: string,
    run: (token: string, admin: string | null) => PromiseLike<R>
  ): Promise<R | null> => {
    const token = getTokens()[id];
    if (token) return run(token, null);
    const saved = await run('', getAdminSecret());
    if (!saved.error) return saved;
    const typed = window.prompt('Admin password (leave empty to cancel):')?.trim();
    return typed ? run('', typed) : null;
  };

  const startPost = (category: Category) => {
    setNewTitle('');
    setNewBody('');
    setNewCategory(category);
    setNewReturnView(view);
    setView('new');
  };

  const createThread = async () => {
    if (!newTitle.trim()) {
      toast({ title: 'Title required', variant: 'destructive' });
      return;
    }
    setPosting(true);
    const { name, avatar_url } = requireProfile();
    const token = newToken();
    const { data, error } = await supabase
      .from('forum_threads')
      .insert({
        title: newTitle.trim().slice(0, 200),
        body: (newBody.trim() || (newCategory === 'book_request' ? 'Looking for this book. If you have the EPUB, please share it here.' : '')).slice(0, 5000),
        category: newCategory,
        author_name: name,
        avatar_url,
        edit_token: token,
      })
      .select('id,title,body,category,author_name,avatar_url,is_pinned,comment_count,created_at,updated_at')
      .single();
    setPosting(false);
    if (error || !data) {
      toast({ title: 'Could not post', description: error?.message || 'Permission error', variant: 'destructive' });
      return;
    }
    saveToken(data.id, token);
    void loadThreads();
    void openThread(data as Thread, newReturnView);
    toast({ title: 'Posted' });
  };

  // --- Book Requests board --------------------------------------------------
  const [reqQuery, setReqQuery] = useState('');

  const requestBoardThreads = useMemo(() => {
    const q = reqQuery.trim().toLowerCase();
    return threads
      .filter((t) => t.category === 'book_request')
      .filter(
        (t) =>
          !q ||
          t.title.toLowerCase().includes(q) ||
          t.body.toLowerCase().includes(q) ||
          t.author_name.toLowerCase().includes(q)
      )
      .sort((a, b) => {
        // Requests still waiting for a share stay on top; newest first inside each group.
        const aw = shares[a.id] ? 1 : 0;
        const bw = shares[b.id] ? 1 : 0;
        if (aw !== bw) return aw - bw;
        return a.created_at < b.created_at ? 1 : -1;
      });
  }, [threads, reqQuery, shares]);

  const saveThreadEdit = async () => {
    if (!activeThread) return;
    const result = await runChange(activeThread.id, (token, admin) => supabase.rpc('update_forum_thread', {
      p_id: activeThread.id,
      p_token: token,
      p_title: newTitle.trim().slice(0, 200),
      p_body: newBody.trim().slice(0, 5000),
      p_category: newCategory,
      p_admin: admin ?? undefined,
    }));
    if (!result) return;
    const { data, error } = result;
    if (error) {
      toast({ title: 'Edit failed', description: error.message, variant: 'destructive' });
      return;
    }
    const updated = data as unknown as Thread;
    setActiveThread(updated);
    setEditingThread(false);
    await loadThreads();
    toast({ title: 'Post updated' });
  };

  const deleteThread = async (t: Thread) => {
    if (!confirm(`Delete “${t.title}” and its replies? This cannot be undone.`)) return;
    const result = await runChange(t.id, (token, admin) => supabase.rpc('delete_forum_thread', {
      p_id: t.id,
      p_token: token,
      p_admin: admin ?? undefined,
    }));
    if (!result) return;
    const { error } = result;
    if (error) {
      toast({ title: 'Delete failed', description: error.message, variant: 'destructive' });
      return;
    }
    removeToken(t.id);
    if (activeThread?.id === t.id) setView(threadReturnView);
    await loadThreads();
    toast({ title: 'Post deleted' });
  };

  const bumpCount = (threadId: string, delta: number) => {
    setActiveThread((prev) =>
      prev && prev.id === threadId
        ? { ...prev, comment_count: Math.max(0, prev.comment_count + delta) }
        : prev
    );
    setThreads((prev) =>
      prev.map((t) =>
        t.id === threadId ? { ...t, comment_count: Math.max(0, t.comment_count + delta) } : t
      )
    );
  };

  const postComment = async () => {
    if (!activeThread || !commentBody.trim()) return;
    setPostingComment(true);
    const { name, avatar_url } = requireProfile();
    const token = newToken();
    const { data, error } = await supabase
      .from('forum_comments')
      .insert({
        thread_id: activeThread.id,
        body: commentBody.trim().slice(0, 3000),
        author_name: name,
        avatar_url,
        edit_token: token,
      })
      .select('id,thread_id,body,author_name,avatar_url,created_at,updated_at')
      .single();
    setPostingComment(false);
    if (error || !data) {
      toast({ title: 'Could not post the reply', description: error?.message || 'Error', variant: 'destructive' });
      return;
    }
    saveToken(data.id, token);
    setCommentBody('');
    setComments((prev) => [...prev, data as Comment]);
    bumpCount(activeThread.id, 1);
  };

  // --- Book-request sharing -------------------------------------------------
  const [shareUploading, setShareUploading] = useState(false);
  const shareFileRef = useRef<HTMLInputElement>(null);

  const activeShare = useMemo(() => {
    for (const c of comments) {
      const s = shareFromComment(c);
      if (s) return s;
    }
    return activeThread ? shares[activeThread.id] || null : null;
  }, [comments, shares, activeThread]);

  const handleShareFile = async (file: File) => {
    if (!activeThread) return;
    if (!/\.epub$/i.test(file.name)) {
      toast({ title: 'Please choose an .epub file', variant: 'destructive' });
      return;
    }
    setShareUploading(true);
    const { name, avatar_url } = requireProfile();
    try {
      const resp = await fetch(`${getBackendUrl()}/api/library/share`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/epub+zip',
          'x-book-title': encodeURIComponent(activeThread.title),
          'x-shared-by': encodeURIComponent(name),
        },
        body: file,
      });
      const data = (await resp.json().catch(() => ({}))) as { error?: string; action?: string };
      if (!resp.ok) throw new Error(data.error || `Upload failed (${resp.status})`);
      const action = data.action || 'saved';

      const token = newToken();
      const libraryLine =
        action === 'duplicate'
          ? `\u201C${activeThread.title}\u201D was already in the Community Library, so no duplicate copy was saved \u2014 open the Library and search \u201C${activeThread.title}\u201D to download it.`
          : action === 'replaced'
            ? `\u201C${activeThread.title}\u201D is now in the Community Library \u2014 this copy is bigger and has more chapters, so it replaced the older edition. Open the Library and search \u201C${activeThread.title}\u201D to download it.`
            : `\u201C${activeThread.title}\u201D is now in the Community Library \u2014 open the Library and search \u201C${activeThread.title}\u201D to download it.`;
      const body = `${SHARE_MARKER} by ${name}\n\n${libraryLine}\n\nThank you, ${name}, for sharing with the community! \uD83D\uDE4F`;
      const { data: cData, error } = await supabase
        .from('forum_comments')
        .insert({ thread_id: activeThread.id, body, author_name: name, avatar_url, edit_token: token })
        .select('id,thread_id,body,author_name,avatar_url,created_at,updated_at')
        .single();
      if (error || !cData) {
        throw new Error('Posting the thank-you note failed. Please add a comment so we can credit you.');
      }
      saveToken(cData.id, token);
      setComments((prev) => [...prev, cData as Comment]);
      bumpCount(activeThread.id, 1);
      setShares((prev) => ({ ...prev, [activeThread.id]: { by: name, at: new Date().toISOString() } }));
      toast({
        title: 'Thank you for sharing! \uD83D\uDE4F',
        description:
          action === 'duplicate'
            ? 'This book was already in the Community Library, so no duplicate was saved.'
            : action === 'replaced'
              ? 'Your copy replaced the older library edition \u2014 bigger, with more chapters.'
              : 'The EPUB is now in the Community Library.',
      });
    } catch (e) {
      toast({
        title: 'Share failed',
        description: e instanceof Error ? e.message : 'Upload failed',
        variant: 'destructive',
      });
    }
    setShareUploading(false);
  };

  // --- Top Rankings ---------------------------------------------------------
  const [rankedNovels, setRankedNovels] = useState<RankedNovel[]>([]);
  const [novelMarks, setNovelMarks] = useState<NovelMark[]>([]);
  const [rankingsLoading, setRankingsLoading] = useState(false);
  const [rankCategory, setRankCategory] = useState('All');
  const [newNovelTitle, setNewNovelTitle] = useState('');
  const [newNovelAuthor, setNewNovelAuthor] = useState('');
  const [newNovelCategory, setNewNovelCategory] = useState('Xianxia');
  const [customCategory, setCustomCategory] = useState('');
  const [addingNovel, setAddingNovel] = useState(false);
  const [markBusy, setMarkBusy] = useState<string | null>(null);
  const [rankQuery, setRankQuery] = useState('');
  const [showAddNovel, setShowAddNovel] = useState(false);

  const loadRankings = useCallback(async () => {
    setRankingsLoading(true);
    const [novelsRes, marksRes] = await Promise.all([
      supabase
        .from('ranked_novels')
        .select('id,title,author,category,added_by,created_at')
        .order('created_at', { ascending: true })
        .limit(1000),
      supabase.from('novel_marks').select('novel_id,user_name,mark').limit(10000),
    ]);
    if (novelsRes.error)
      toast({ title: 'Failed to load rankings', description: novelsRes.error.message, variant: 'destructive' });
    else setRankedNovels((novelsRes.data as RankedNovel[]) || []);
    if (!marksRes.error) setNovelMarks((marksRes.data as NovelMark[]) || []);
    setRankingsLoading(false);
  }, [toast]);

  useEffect(() => {
    if (open && view === 'rankings') void loadRankings();
  }, [open, view, loadRankings]);

  const rankStats = useMemo(() => {
    const stats = new Map<string, { read: number; will: number }>();
    for (const m of novelMarks) {
      const s = stats.get(m.novel_id) || { read: 0, will: 0 };
      if (m.mark === 'read') s.read++;
      else s.will++;
      stats.set(m.novel_id, s);
    }
    return stats;
  }, [novelMarks]);

  const myMarks = useMemo(() => {
    const me = authorName.trim().toLowerCase();
    const map = new Map<string, 'read' | 'will_read'>();
    if (me) for (const m of novelMarks) if (m.user_name.toLowerCase() === me) map.set(m.novel_id, m.mark);
    return map;
  }, [novelMarks, authorName]);

  const rankCategories = useMemo(() => {
    const set = new Set<string>();
    for (const n of rankedNovels) if (n.category) set.add(n.category);
    return ['All', ...[...set].sort()];
  }, [rankedNovels]);

  const genreOptions = useMemo(() => {
    const set = new Set<string>(GENRE_SUGGESTIONS);
    for (const n of rankedNovels) if (n.category) set.add(n.category);
    return [...set].sort();
  }, [rankedNovels]);

  const rankedList = useMemo(() => {
    const q = rankQuery.trim().toLowerCase();
    // While searching, look across ALL genres — the reader hunting a title
    // should not have to guess which genre tab it sits under.
    const pool = q
      ? rankedNovels.filter(
          (n) => n.title.toLowerCase().includes(q) || (n.author || '').toLowerCase().includes(q)
        )
      : rankedNovels.filter((n) => rankCategory === 'All' || n.category === rankCategory);
    return pool
      .map((n) => ({ novel: n, ...(rankStats.get(n.id) || { read: 0, will: 0 }) }))
      .sort(
        (a, b) =>
          b.read - a.read ||
          b.will - a.will ||
          (a.novel.created_at < b.novel.created_at ? -1 : 1)
      );
  }, [rankedNovels, rankCategory, rankStats, rankQuery]);

  const getMarkToken = () => {
    let t = '';
    try {
      t = localStorage.getItem('ranking-mark-token') || '';
      if (!t) {
        t = newToken();
        localStorage.setItem('ranking-mark-token', t);
      }
    } catch {
      t = newToken();
    }
    return t;
  };

  const setMark = async (novel: RankedNovel, mark: 'read' | 'will_read' | null) => {
    const { name } = requireProfile();
    setMarkBusy(novel.id);
    if (mark === null) {
      const { data, error } = await supabase.rpc('remove_novel_mark', {
        p_novel_id: novel.id,
        p_user_name: name,
        p_token: getMarkToken(),
      });
      setMarkBusy(null);
      if (error) {
        toast({ title: 'Could not remove your mark', description: error.message, variant: 'destructive' });
        return;
      }
      if (data)
        setNovelMarks((prev) =>
          prev.filter((m) => !(m.novel_id === novel.id && m.user_name.toLowerCase() === name.toLowerCase()))
        );
      return;
    }
    const { data, error } = await supabase.rpc('set_novel_mark', {
      p_novel_id: novel.id,
      p_user_name: name,
      p_mark: mark,
      p_token: getMarkToken(),
    });
    setMarkBusy(null);
    if (error || !data) {
      toast({ title: 'Could not save your mark', description: error?.message || 'Error', variant: 'destructive' });
      return;
    }
    const row = data as unknown as NovelMark;
    if (row.mark !== mark) {
      toast({
        title: 'That name already marked this novel',
        description:
          'Marks are tied to the browser that first used this display name. Use the same browser, or a different display name.',
        variant: 'destructive',
      });
      return;
    }
    setNovelMarks((prev) => [
      ...prev.filter((m) => !(m.novel_id === novel.id && m.user_name.toLowerCase() === name.toLowerCase())),
      row,
    ]);
  };

  const addNovel = async () => {
    const title = newNovelTitle.trim();
    if (!title) {
      toast({ title: 'Novel title required', variant: 'destructive' });
      return;
    }
    const category = (newNovelCategory === '__custom' ? customCategory.trim() : newNovelCategory).slice(0, 40);
    if (!category) {
      toast({ title: 'Category required', variant: 'destructive' });
      return;
    }
    setAddingNovel(true);
    const { name } = requireProfile();
    const { data, error } = await supabase
      .from('ranked_novels')
      .insert({
        title: title.slice(0, 200),
        author: newNovelAuthor.trim().slice(0, 120) || null,
        category,
        added_by: name,
        edit_token: newToken(),
      })
      .select()
      .single();
    setAddingNovel(false);
    if (error || !data) {
      const dup = (error as { code?: string } | null)?.code === '23505';
      toast({
        title: dup ? 'Already on the list' : 'Failed to add novel',
        description: dup
          ? 'That title is already ranked — find it below and add your mark instead.'
          : error?.message || 'Error',
        variant: 'destructive',
      });
      return;
    }
    setRankedNovels((prev) => [...prev, data as RankedNovel]);
    setNewNovelTitle('');
    setNewNovelAuthor('');
    setCustomCategory('');
    setShowAddNovel(false);
    setRankCategory(category);
    toast({ title: 'Added to the rankings', description: 'Now mark it Read or Will Read to cast your vote.' });
  };

  const saveCommentEdit = async (c: Comment) => {
    const result = await runChange(c.id, (token, admin) => supabase.rpc('update_forum_comment', {
      p_id: c.id,
      p_token: token,
      p_body: editCommentBody.trim().slice(0, 3000),
      p_admin: admin ?? undefined,
    }));
    if (!result) return;
    const { data, error } = result;
    if (error) {
      toast({ title: 'Edit failed', description: error.message, variant: 'destructive' });
      return;
    }
    setComments((prev) => prev.map((x) => (x.id === c.id ? (data as unknown as Comment) : x)));
    setEditingCommentId(null);
  };

  const deleteComment = async (c: Comment) => {
    if (!confirm('Delete this reply?')) return;
    const result = await runChange(c.id, (token, admin) => supabase.rpc('delete_forum_comment', {
      p_id: c.id,
      p_token: token,
      p_admin: admin ?? undefined,
    }));
    if (!result) return;
    const { error } = result;
    if (error) {
      toast({ title: 'Delete failed', description: error.message, variant: 'destructive' });
      return;
    }
    removeToken(c.id);
    setComments((prev) => prev.filter((x) => x.id !== c.id));
    if (activeThread) bumpCount(activeThread.id, -1);
  };

  // One board per category, plus Announcements (pinned posts) when there are any.
  // Counts are posts; replies are not posts.
  const boards: BoardInfo[] = useMemo(() => {
    const board = (key: string, label: string, icon: LucideIcon, look: string, filter: BoardInfo['filter'], list: Thread[]) => ({
      key, label, icon, look, filter, posts: list.length, latest: byActivity(list)[0] ?? null,
    });
    const pinned = threads.filter((t) => t.is_pinned);
    return [
      ...(pinned.length ? [board('announcements', 'Announcements', Megaphone, 'bg-muted text-foreground', 'pinned', pinned)] : []),
      ...CATEGORIES.map((c) => {
        const meta = CATEGORY_META[c];
        return board(c, meta.label, meta.icon, `${meta.bg} ${meta.color}`, c, threads.filter((t) => t.category === c));
      }),
    ];
  }, [threads]);

  const recentActivity = useMemo(() => byActivity(threads).slice(0, 6), [threads]);

  const found = useMemo(() => {
    const q = normalizeBookSearch(query);
    return q ? byActivity(threads.filter((t) => normalizeBookSearch(`${t.title} ${t.body} ${t.author_name}`).includes(q))) : [];
  }, [threads, query]);

  // Board page: the threads belonging to the open board, newest activity first.
  const boardThreads = useMemo(() => {
    if (!activeBoard) return [];
    const list =
      activeBoard.filter === 'pinned'
        ? threads.filter((t) => t.is_pinned)
        : threads.filter((t) => t.category === activeBoard.filter);
    return byActivity(list);
  }, [threads, activeBoard]);

  const openBoard = (b: BoardInfo) => {
    // Book requests have a page of their own, with search and sharing.
    if (b.filter === 'book_request') return setView('requests');
    setActiveBoard(b);
    setView('board');
  };

  if (!open) return null;

  const identity = (
    <Identity
      name={authorName}
      avatar={authorAvatar}
      onName={setAuthorName}
      onAvatar={setAuthorAvatar}
      onDone={() => {
        const { name } = requireProfile();
        setAuthorName(name);
      }}
    />
  );
  const rows = (list: Thread[], showBoard = false) => (
    <div className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border bg-card">
      {list.map((t) => (
        <ThreadRow key={t.id} t={t} mine={isMine(t.id)} share={shares[t.id]} showBoard={showBoard} onOpen={() => openThread(t)} />
      ))}
    </div>
  );
  const categoryButtons = CATEGORIES.map((c) => {
    const { icon: Icon, label, color } = CATEGORY_META[c];
    return (
      <button
        key={c} type="button" aria-pressed={newCategory === c} onClick={() => setNewCategory(c)}
        className={`flex flex-col items-start gap-1.5 rounded-lg border p-3 text-left text-sm font-medium transition-colors ${newCategory === c ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'border-border bg-card hover:bg-muted/50'}`}
      >
        <Icon className={`h-4 w-4 ${color}`} />
        {label}
      </button>
    );
  });
  const changeButtons = (what: string, onEdit: () => void, onDelete: () => void) => (
    <div className="flex justify-end gap-1">
      <Button size="sm" variant="ghost" className="h-8 text-xs" onClick={onEdit} aria-label={`Edit ${what}`}><Pencil className="h-3.5 w-3.5" /> Edit</Button>
      <Button size="sm" variant="ghost" className="h-8 text-xs text-destructive hover:text-accent-foreground" onClick={onDelete} aria-label={`Delete ${what}`}><Trash2 className="h-3.5 w-3.5" /> Delete</Button>
    </div>
  );
  const spinner = (label: string) => (
    <div role="status" className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
      <Loader2 className="h-4 w-4 animate-spin" /> {label}
    </div>
  );
  // Shown instead of any list of posts while there is nothing to list yet.
  const notLoaded = threads.length ? null : loading ? spinner('Loading posts…') : loadError ? (
    <Empty title="The forum could not be loaded.">
      <Button variant="outline" size="sm" onClick={() => void loadThreads()}>Try again</Button>
    </Empty>
  ) : null;

  const heading: Record<View, [title: string, note: string]> = {
    list: ['Community Forum', 'Report problems, request sites and books, or just chat'],
    board: [activeBoard?.label || 'Board', count(boardThreads.length, 'post', 'posts')],
    requests: [CATEGORY_META.book_request.label, 'Ask for a book, or share one someone needs'],
    rankings: ['Top Novels', 'Ranked by what readers have read'],
    new: ['New post', 'Everyone can read and answer it'],
    thread: [activeThread ? CATEGORY_META[activeThread.category].label : 'Post', activeThread ? `Posted ${timeAgo(activeThread.created_at)}` : ''],
  };
  const postCategory: Category | null =
    view === 'list' ? 'general'
      : view === 'requests' ? 'book_request'
        : view === 'board' && activeBoard && activeBoard.filter !== 'pinned' ? activeBoard.filter : null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={heading[view][0]}
      className="fixed inset-0 z-[100] flex flex-col bg-background animate-in fade-in duration-200"
    >
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex max-w-5xl items-center gap-2 px-3 py-2.5 sm:px-6">
          {view !== 'list' && (
            <Button variant="ghost" size="icon" onClick={goBack} aria-label="Back" className="-ml-1 shrink-0">
              <ArrowLeft className="h-5 w-5" />
            </Button>
          )}
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-lg font-bold leading-tight text-foreground">{heading[view][0]}</h2>
            <p className="truncate text-xs text-muted-foreground">{heading[view][1]}</p>
          </div>
          {postCategory && (
            <Button size="sm" onClick={() => startPost(postCategory)} className="shrink-0">
              <Plus className="h-4 w-4" /> {postCategory === 'book_request' ? 'Request' : 'New post'}
            </Button>
          )}
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close forum" className="-mr-1 shrink-0">
            <X className="h-5 w-5" />
          </Button>
        </div>
      </header>

      <div ref={bodyRef} className="flex-1 overflow-y-auto overscroll-contain">
        {/* FRONT PAGE */}
        {view === 'list' && (
          <div className="mx-auto max-w-5xl space-y-5 p-4 sm:p-6">
            <SearchField value={query} onChange={setQuery} label="Search all posts" />
            {notLoaded || (query.trim() ? (
              found.length ? rows(found, true) : <Empty title={`No post matches “${query.trim()}”.`} />
            ) : (
              <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-2">
                <section className="space-y-2">
                  <h3 className="text-sm font-semibold text-muted-foreground">Boards</h3>
                  <div className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border bg-card">
                    {boards.map((b) => (
                      <BoardRow
                        key={b.key} icon={b.icon} look={b.look} label={b.label}
                        note={b.latest ? `${b.latest.title} · ${timeAgo(b.latest.updated_at)}` : 'No posts yet'}
                        right={b.posts ? count(b.posts, 'post', 'posts') : undefined}
                        onOpen={() => openBoard(b)}
                      />
                    ))}
                    <BoardRow icon={Trophy} look="bg-amber-500/10 text-amber-600" label="Top Novels" note="Vote for the novels you have read" onOpen={() => setView('rankings')} />
                  </div>
                </section>
                {recentActivity.length > 0 && (
                  <section className="space-y-2">
                    <h3 className="text-sm font-semibold text-muted-foreground">Latest activity</h3>
                    {rows(recentActivity, true)}
                  </section>
                )}
              </div>
            ))}
            <p className="text-xs leading-relaxed text-muted-foreground">
              Only posts marked <span className="font-semibold text-foreground">Official</span> come from the LinkToEpub team. Anyone
              can choose any name, and the team never asks for a password here.
            </p>
          </div>
        )}

        {/* ONE BOARD */}
        {view === 'board' && activeBoard && (
          <div className="mx-auto max-w-3xl p-4 sm:p-6">
            {notLoaded || (boardThreads.length ? rows(boardThreads) : <Empty title="No posts here yet.">Be the first to start one.</Empty>)}
          </div>
        )}

        {/* TOP NOVELS */}
        {view === 'rankings' && (
          <div className="mx-auto w-full max-w-3xl space-y-4 p-4 sm:p-6">
            <p className="text-sm text-muted-foreground">
              A novel climbs when readers mark it <span className="font-semibold text-foreground">Read</span>. Mark yours, or save one
              as <span className="font-semibold text-foreground">Will Read</span>.
            </p>
            {/* Search (spans all genres while a query is typed) */}
            <SearchField value={rankQuery} onChange={setRankQuery} label="Search novels by title or author" />
            {rankQuery.trim() && (
              <p className="text-xs text-muted-foreground">
                Searching all genres for “{rankQuery.trim()}” — {rankedList.length}{' '}
                {rankedList.length === 1 ? 'match' : 'matches'}.
              </p>
            )}

            {/* Category pills */}
            <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
              {rankCategories.map((cat) => {
                const isSelected = rankCategory === cat;
                const count =
                  cat === 'All' ? rankedNovels.length : rankedNovels.filter((n) => n.category === cat).length;
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setRankCategory(cat)}
                    className={`shrink-0 flex items-center gap-2 rounded-xl px-3.5 py-1.5 text-xs font-semibold border transition-all ${
                      isSelected
                        ? 'bg-primary text-primary-foreground border-primary shadow-xs'
                        : 'bg-card text-muted-foreground border-border/70 hover:border-primary/40 hover:bg-muted/50 hover:text-foreground'
                    }`}
                  >
                    <span>{cat === 'All' ? 'All Genres' : cat}</span>
                    <span
                      className={`text-[10px] px-1.5 py-0.5 rounded-full font-mono ${isSelected ? 'bg-primary-foreground/20 text-primary-foreground' : 'bg-muted text-muted-foreground'}`}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Add a novel (collapsed until clicked) */}
            <div className="bg-card border border-border/80 rounded-2xl p-4 shadow-sm space-y-3">
              <button
                type="button"
                onClick={() => setShowAddNovel((v) => !v)}
                aria-expanded={showAddNovel}
                className="w-full flex items-center justify-between text-left"
              >
                <span className="text-sm font-bold text-foreground flex items-center gap-2">
                  <Plus className="w-4 h-4 text-primary" /> Add a novel
                </span>
                <ChevronDown
                  className={`w-4 h-4 text-muted-foreground transition-transform duration-200 ${showAddNovel ? 'rotate-180' : ''}`}
                />
              </button>
              {showAddNovel && (
                <>
              <div className="grid sm:grid-cols-2 gap-2">
                <Input
                  value={newNovelTitle}
                  onChange={(e) => setNewNovelTitle(e.target.value)}
                  maxLength={200}
                  placeholder="Novel title (exact)"
                  aria-label="Novel title"
                  className="h-10 text-sm rounded-xl bg-background border-border/80"
                />
                <Input
                  value={newNovelAuthor}
                  onChange={(e) => setNewNovelAuthor(e.target.value)}
                  maxLength={120}
                  placeholder="Author (optional)"
                  aria-label="Author"
                  className="h-10 text-sm rounded-xl bg-background border-border/80"
                />
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <Select value={newNovelCategory} onValueChange={setNewNovelCategory}>
                  <SelectTrigger className="h-10 rounded-xl bg-background border-border/80 sm:w-56">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="z-[120]">
                    {genreOptions.map((c) => (
                      <SelectItem key={c} value={c}>
                        {c}
                      </SelectItem>
                    ))}
                    <SelectItem value="__custom">New genre…</SelectItem>
                  </SelectContent>
                </Select>
                {newNovelCategory === '__custom' && (
                  <Input
                    value={customCategory}
                    onChange={(e) => setCustomCategory(e.target.value)}
                    maxLength={40}
                    placeholder="e.g. Wuxia, Horror, Romance…"
                    className="h-10 text-sm rounded-xl bg-background border-border/80 flex-1"
                  />
                )}
                <Button
                  type="button"
                  onClick={addNovel}
                  disabled={addingNovel || !newNovelTitle.trim()}
                  className="gap-2 rounded-xl text-xs font-bold h-10"
                >
                  {addingNovel ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />} Add Novel
                </Button>
              </div>
                </>
              )}
            </div>

            {/* Ranked list */}
            {rankingsLoading ? (
              <div className="flex items-center justify-center gap-2 text-sm text-muted-foreground py-10">
                <Loader2 className="w-4 h-4 animate-spin text-primary" /> Loading rankings…
              </div>
            ) : rankedList.length === 0 ? (
              <div className="p-8 text-center border border-dashed border-border/80 rounded-2xl bg-card/40 space-y-1">
                {rankQuery.trim() ? (
                  <>
                    <p className="text-sm font-semibold text-muted-foreground">
                      No novel matches “{rankQuery.trim()}”.
                    </p>
                    <p className="text-xs text-muted-foreground/70">
                      It is not on the board yet —{' '}
                      <button
                        type="button"
                        onClick={() => setShowAddNovel(true)}
                        className="font-semibold text-primary underline underline-offset-2"
                      >
                        add it
                      </button>{' '}
                      and mark it Read.
                    </p>
                  </>
                ) : (
                  <>
                    <p className="text-sm font-semibold text-muted-foreground">No novels here yet.</p>
                    <p className="text-xs text-muted-foreground/70">Add the first one above and mark it Read.</p>
                  </>
                )}
              </div>
            ) : (
              <div className="rounded-2xl border border-border/80 bg-card divide-y divide-border/60 overflow-hidden shadow-xs">
                {rankedList.map(({ novel, read, will }, idx) => {
                  const mine = myMarks.get(novel.id);
                  const busy = markBusy === novel.id;
                  return (
                    <div key={novel.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-3">
                      <div className="flex items-start gap-3 min-w-0 sm:flex-1">
                        <span
                          className={`w-8 h-8 shrink-0 grid place-items-center rounded-lg text-sm font-extrabold border ${
                            idx === 0
                              ? 'bg-amber-500/15 text-amber-500 border-amber-500/30'
                              : idx === 1
                                ? 'bg-slate-400/15 text-slate-400 border-slate-400/30'
                                : idx === 2
                                  ? 'bg-orange-700/15 text-orange-600 border-orange-700/30'
                                  : 'bg-muted text-muted-foreground border-border/60'
                          }`}
                        >
                          {idx + 1}
                        </span>
                        <span className="flex-1 min-w-0">
                          <span className="block font-semibold text-sm text-foreground break-words">
                            {novel.title}
                          </span>
                          <span className="block text-xs text-muted-foreground break-words sm:truncate">
                            {novel.author || 'Unknown author'} · {novel.category} · added by {novel.added_by}
                          </span>
                        </span>
                      </div>
                      <span className="flex gap-1.5 shrink-0 pl-11 sm:pl-0">
                        <Button
                          type="button"
                          size="sm"
                          variant={mine === 'read' ? 'default' : 'outline'}
                          disabled={busy}
                          aria-pressed={mine === 'read'}
                          onClick={() => void setMark(novel, mine === 'read' ? null : 'read')}
                          className="h-8 rounded-lg text-xs font-bold gap-1 flex-1 sm:flex-none"
                        >
                          <Check className="w-3.5 h-3.5" /> Read · {read}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant={mine === 'will_read' ? 'default' : 'outline'}
                          disabled={busy}
                          aria-pressed={mine === 'will_read'}
                          onClick={() => void setMark(novel, mine === 'will_read' ? null : 'will_read')}
                          className="h-8 rounded-lg text-xs font-bold gap-1 flex-1 sm:flex-none"
                        >
                          <BookmarkPlus className="w-3.5 h-3.5" /> Will Read · {will}
                        </Button>
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
            <p className="text-xs text-muted-foreground leading-relaxed">
              Your marks are saved under your forum name on this browser. Tap a mark again to remove it.
            </p>
            {identity}
          </div>
        )}

        {/* BOOK REQUESTS */}
        {view === 'requests' && (
          <div className="mx-auto w-full max-w-3xl space-y-4 p-4 sm:p-6">
            <p className="text-sm text-muted-foreground">
              Have a book someone is looking for? Open the request and upload your EPUB. It goes into the Community Library and you are
              thanked by name.
            </p>
            <SearchField value={reqQuery} onChange={setReqQuery} label="Search requests" />
            {notLoaded || (requestBoardThreads.length ? rows(requestBoardThreads) : reqQuery.trim() ? (
              <Empty title={`No request matches “${reqQuery.trim()}”.`}>Be the first to ask for it.</Empty>
            ) : (
              <Empty title="No book requests yet." />
            ))}
          </div>
        )}

        {/* NEW POST */}
        {view === 'new' && (
          <form
            onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); void createThread(); }}
            className="mx-auto max-w-2xl space-y-5 p-4 sm:p-6"
          >
            <fieldset className="space-y-2">
              <legend className="mb-2 text-sm font-medium">What is it about?</legend>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{categoryButtons}</div>
              <p className="text-sm text-muted-foreground">{CATEGORY_META[newCategory].hint}</p>
            </fieldset>
            <div className="space-y-1.5">
              <Label htmlFor="forum-title">{newCategory === 'book_request' ? 'Book title' : 'Title'}</Label>
              <Input
                id="forum-title" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} maxLength={200} required
                placeholder={CATEGORY_META[newCategory].titleExample} className="h-10 bg-card text-sm"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="forum-body">Details{newCategory === 'book_request' && ' (optional)'}</Label>
              <Textarea
                id="forum-body" value={newBody} onChange={(e) => setNewBody(e.target.value)} maxLength={5000} rows={7}
                placeholder={newCategory === 'book_request' ? 'Author, language, edition or chapters you need' : undefined}
                className="resize-y bg-card text-sm"
              />
            </div>
            {identity}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={goBack} disabled={posting}>Cancel</Button>
              <Button type="submit" disabled={posting || !newTitle.trim()}>
                {posting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Post
              </Button>
            </div>
          </form>
        )}

        {/* ONE POST AND ITS REPLIES */}
        {view === 'thread' && activeThread && (
          <div className="mx-auto max-w-3xl space-y-5 p-4 sm:p-6">
            <article className="space-y-4 rounded-xl border border-border bg-card p-4 sm:p-6">
              {editingThread ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="group" aria-label="Board">{categoryButtons}</div>
                  <Input value={newTitle} onChange={(e) => setNewTitle(e.target.value)} maxLength={200} aria-label="Title" className="font-semibold" />
                  <Textarea value={newBody} onChange={(e) => setNewBody(e.target.value)} rows={6} maxLength={5000} aria-label="Details" />
                  <div className="flex justify-end gap-2">
                    <Button variant="outline" size="sm" onClick={() => setEditingThread(false)}>Cancel</Button>
                    <Button size="sm" onClick={saveThreadEdit} disabled={!newTitle.trim()}>Save</Button>
                  </div>
                </div>
              ) : (
                <>
                  <h1 className="text-xl font-bold leading-snug text-foreground [overflow-wrap:anywhere] sm:text-2xl">{activeThread.title}</h1>
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <Avatar name={activeThread.author_name} url={activeThread.avatar_url} className="h-7 w-7" />
                    <span className="font-semibold text-foreground [overflow-wrap:anywhere]">{activeThread.author_name}</span>
                    {activeThread.is_pinned && <OfficialBadge />}
                    {isMine(activeThread.id) && <YouBadge />}
                  </div>
                  {activeThread.body && <PostText>{activeThread.body}</PostText>}
                  {canChange(activeThread.id) && changeButtons('post', () => { setNewTitle(activeThread.title); setNewBody(activeThread.body); setNewCategory(activeThread.category); setEditingThread(true); }, () => deleteThread(activeThread))}
                </>
              )}
            </article>

            {activeThread.category === 'book_request' && (activeShare ? (
              <div className="flex items-start gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
                <div>
                  <p className="font-semibold text-foreground">Shared by {activeShare.by}. Thank you!</p>
                  <p className="mt-1 text-muted-foreground">
                    Open the Community Library and search “{activeThread.title}” to download it.
                  </p>
                </div>
              </div>
            ) : (
              <div className="space-y-3 rounded-xl border border-violet-500/30 bg-violet-500/5 p-4 text-sm">
                <div>
                  <p className="font-semibold text-foreground">Do you have this book as an EPUB?</p>
                  <p className="mt-1 text-muted-foreground">
                    Upload it and it goes into the Community Library for everyone, with thanks to {authorName.trim() || 'Reader'}. EPUB files
                    from 100 KB to 40 MB.
                  </p>
                </div>
                <input
                  ref={shareFileRef}
                  type="file"
                  accept=".epub,application/epub+zip"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (f) void handleShareFile(f);
                  }}
                />
                <Button type="button" size="sm" onClick={() => shareFileRef.current?.click()} disabled={shareUploading}>
                  {shareUploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                  {shareUploading ? 'Uploading…' : 'Upload EPUB'}
                </Button>
              </div>
            ))}

            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-foreground">
                  {count(loadingComments ? activeThread.comment_count : comments.length, 'reply', 'replies')}
                </h3>
                {comments.length > 2 && (
                  <Button size="sm" variant="outline" onClick={() => replyRef.current?.focus()}>Reply</Button>
                )}
              </div>
              {loadingComments ? spinner('Loading replies…') : comments.map((c) => (
                <article key={c.id} className="space-y-2 rounded-xl border border-border bg-card p-4">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <Avatar name={c.author_name} url={c.avatar_url} className="h-6 w-6" />
                    <span className="font-semibold text-foreground [overflow-wrap:anywhere]">{c.author_name}</span>
                    {isMine(c.id) && <YouBadge />}
                    <span className="text-xs text-muted-foreground">{timeAgo(c.created_at)}</span>
                  </div>
                  {editingCommentId === c.id ? (
                    <div className="space-y-2">
                      <Textarea value={editCommentBody} onChange={(e) => setEditCommentBody(e.target.value)} rows={4} maxLength={3000} aria-label="Reply" />
                      <div className="flex justify-end gap-2">
                        <Button size="sm" variant="outline" onClick={() => setEditingCommentId(null)}>Cancel</Button>
                        <Button size="sm" onClick={() => saveCommentEdit(c)} disabled={!editCommentBody.trim()}>Save</Button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <PostText>{c.body}</PostText>
                      {canChange(c.id) && changeButtons(
                        'reply',
                        () => { setEditingCommentId(c.id); setEditCommentBody(c.body); },
                        () => deleteComment(c)
                      )}
                    </>
                  )}
                </article>
              ))}
            </section>

            <form
              onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); void postComment(); }}
              className="space-y-3 rounded-xl border border-border bg-card p-4"
            >
              {identity}
              <Textarea
                ref={replyRef} value={commentBody} onChange={(e) => setCommentBody(e.target.value)} rows={3} maxLength={3000}
                placeholder="Write a reply" aria-label="Write a reply" className="resize-y text-sm"
              />
              <div className="flex items-center justify-end gap-3">
                {commentBody.length > 2500 && <span className="text-xs text-muted-foreground">{3000 - commentBody.length} letters left</span>}
                <Button type="submit" size="sm" disabled={postingComment || !commentBody.trim()}>
                  {postingComment ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Reply
                </Button>
              </div>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}
