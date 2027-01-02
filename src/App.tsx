import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { HashRouter, Routes, Route, Link, useLocation, useNavigate } from "react-router-dom";
import { lazy, Suspense } from "react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Activity, CircleHelp, Globe, BookOpenCheck, Settings, Library as LibraryIcon, BookMarked, MessagesSquare, MoreVertical } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LiveStats } from "@/components/LiveStats";
import { GlobalModals } from "@/components/GlobalModals";
import { ChunkBoundary } from "@/components/ChunkBoundary";
import { Footer } from "@/components/Footer";
import Index from "./pages/Index";
import NotFound from "./pages/NotFound";

// Lazy-load secondary pages so homepage bundle stays small
const SitesPage = lazy(() => import("./pages/SitesPage"));
const GuidePage = lazy(() => import("./pages/GuidePage"));
const PrivacyPage = lazy(() => import("./pages/PrivacyPage"));
const ConverterPage = lazy(() => import("./pages/ConverterPage"));
const WebToEpubPage = lazy(() => import("./pages/WebToEpubPage"));
const AlternativesPage = lazy(() => import("./pages/AlternativesPage"));

/** Dispatch a custom event that ConversionForm listens for */
const openModal = (name: string) =>
  window.dispatchEvent(new CustomEvent("open-modal", { detail: name }));
const preloadModal = (name: string) =>
  window.dispatchEvent(new CustomEvent("preload-modal", { detail: name }));

function NavBar() {
  const loc = useLocation();
  const navigate = useNavigate();
  const linkClass = (path: string) =>
    `text-sm transition-colors hover:text-primary ${loc.pathname === path ? "text-primary font-medium" : "text-muted-foreground"}`;

  return (
    <header className="sticky top-0 z-40 w-full border-b border-border/50 bg-background/80 backdrop-blur-sm">
      <div className="container mx-auto px-4 flex items-center justify-between h-14 max-w-6xl gap-2 sm:gap-8">
        {/* Brand */}
        <Link to="/" className="font-bold text-base tracking-tight hover:opacity-90 transition-opacity shrink-0">
          Link<span className="text-primary">To</span>Epub<span className="text-primary">.</span>
        </Link>

        {/* Page nav - Hidden on mobile, visible on sm and up */}
        <nav className="hidden sm:flex items-center gap-5">
          <Link to="/" className={linkClass("/")}>Home</Link>
          <Link to="/sites" className={linkClass("/sites")}>Sites</Link>
          <button type="button" onClick={() => openModal("library")} onMouseEnter={() => preloadModal("library")} onTouchStart={() => preloadModal("library")} className={linkClass("/library")}>Library</button>
          <button type="button" onClick={() => openModal("forum")} className={linkClass("/forum")}>Forum</button>
          <Link to="/guide" className={linkClass("/guide")}>Guide</Link>
        </nav>

        {/* Mobile quick nav */}
        <nav className="flex sm:hidden items-center gap-1.5">
          <button type="button" onClick={() => openModal("library")} onTouchStart={() => preloadModal("library")} className="text-xs px-2 py-1 bg-secondary rounded-md text-secondary-foreground hover:bg-secondary/80 transition-colors font-medium">Library</button>
          <button type="button" onClick={() => openModal("forum")} className="text-xs px-2 py-1 bg-secondary rounded-md text-secondary-foreground hover:bg-secondary/80 transition-colors font-medium">Forum</button>
        </nav>

        {/* Right side: live stats + action menu */}
        <div className="flex items-center gap-2 ml-auto">
          <LiveStats />

          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="More options"
                className="h-8 w-8 rounded-full border border-border bg-card hover:bg-muted hover:text-foreground transition-colors"
              >
                <MoreVertical className="w-4 h-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" sideOffset={8} className="w-52">
              {/* The top bar has no room for these two on phones. */}
              <DropdownMenuItem className="sm:hidden" onSelect={() => navigate("/sites")}>
                <Globe className="w-4 h-4 mr-2" /> Supported Sites
              </DropdownMenuItem>
              <DropdownMenuItem className="sm:hidden" onSelect={() => navigate("/guide")}>
                <CircleHelp className="w-4 h-4 mr-2" /> Guide
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => openModal("supported-sites")}>
                <Activity className="w-4 h-4 mr-2" /> Site Status
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => openModal("live-reader")}>
                <BookOpenCheck className="w-4 h-4 mr-2" /> Live Reader
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => openModal("library")}>
                <LibraryIcon className="w-4 h-4 mr-2" /> Library
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => openModal("epub-reader")}>
                <BookMarked className="w-4 h-4 mr-2" /> EPUB Reader
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => openModal("forum")}>
                <MessagesSquare className="w-4 h-4 mr-2" /> Community Forum
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => openModal("admin")}>
                <Settings className="w-4 h-4 mr-2" /> Admin
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </header>
  );
}

const App = () => (
  <TooltipProvider>
    <Toaster />
    <Sonner />
    <HashRouter>
      <NavBar />
      <GlobalModals />
      <ChunkBoundary>
      <Suspense fallback={
        <div className="flex items-center justify-center min-h-[60vh]">
          <div className="w-6 h-6 rounded-full border-2 border-primary border-t-transparent animate-spin" />
        </div>
      }>
        <Routes>
          <Route path="/" element={<Index />} />
          <Route path="/converter" element={<ConverterPage />} />
          <Route path="/web-to-epub" element={<WebToEpubPage />} />
          <Route path="/alternatives" element={<AlternativesPage />} />
          <Route path="/sites" element={<SitesPage />} />
          <Route path="/guide" element={<GuidePage />} />
          <Route path="/privacy" element={<PrivacyPage />} />
          {/* Deep links: the forum modal auto-opens at the right board (see GlobalModals) */}
          <Route path="/rankings" element={<Index />} />
          <Route path="/requests" element={<Index />} />
          {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
          <Route path="*" element={<NotFound />} />
        </Routes>
      </Suspense>
      </ChunkBoundary>
      <Footer />
    </HashRouter>
  </TooltipProvider>
);

export default App;
