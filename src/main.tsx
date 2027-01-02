import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import './index.css'
import { reloadOnceForChunkError } from './lib/chunkReload'
import { releaseStaleScrollLocks } from './lib/scrollLock'

// A lazily-loaded chunk (Forum, Library, pages) can fail when the browser
// holds a cached build from before a new deploy — the chunk file it asks
// for no longer exists. Reload once onto the fresh build instead of
// leaving the user looking at a white screen.
if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    reloadOnceForChunkError();
  });
}

releaseStaleScrollLocks();

createRoot(document.getElementById("root")!).render(<App />);

// Warm the Community Library list in the background so the tab opens instantly.
const warmLibrary = () => {
  import('./utils/webtoepub/bridge').then((m) => m.prefetchCommunityLibrary()).catch(() => {});
};
const idleWindow = window as Window & {
  requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
};
if (idleWindow.requestIdleCallback) {
  idleWindow.requestIdleCallback(warmLibrary, { timeout: 1500 });
} else {
  window.setTimeout(warmLibrary, 800);
}
