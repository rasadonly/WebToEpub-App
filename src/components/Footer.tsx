import { Link } from 'react-router-dom';
import { SUPPORTED_SITE_COUNT } from '@/utils/supportedHosts';

export function Footer() {
  return (
    <footer className="w-full border-t border-border/80 bg-card/40 mt-8 sm:mt-12 py-10">
      <div className="container mx-auto px-4 max-w-5xl text-center space-y-5">
        <p className="text-muted-foreground text-sm leading-relaxed max-w-2xl mx-auto">
          Works with <Link to="/sites" className="text-primary hover:underline font-semibold">{SUPPORTED_SITE_COUNT} sites</Link> — NovelFull, NovelFire, Scribble Hub and more.
          Free online web novel conversion with zero account required.
        </p>
        <div className="flex flex-wrap justify-center gap-x-6 gap-y-3 text-sm text-muted-foreground font-medium">
          <Link to="/converter" className="hover:text-primary transition-colors">Best EPUB converter for web novels</Link>
          <Link to="/web-to-epub" className="hover:text-primary transition-colors">Web to EPUB Tool</Link>
          <Link to="/alternatives" className="hover:text-primary transition-colors">WebToEpub Alternative</Link>
          <Link to="/sites" className="hover:text-primary transition-colors">Supported Sites</Link>
          <Link to="/guide" className="hover:text-primary transition-colors">How-to Guide</Link>
          <Link to="/privacy" className="hover:text-primary transition-colors">Privacy</Link>
        </div>
        <div className="pt-2 text-xs text-muted-foreground">
          © {new Date().getFullYear()} LinkToEpub. All rights reserved.
        </div>
      </div>
    </footer>
  );
}
