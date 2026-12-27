import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { trackPageView } from '@/utils/analytics';

export default function PrivacyPage() {
  useEffect(() => {
    document.title = 'Privacy Policy | LinkToEpub';
    trackPageView('/privacy');
  }, []);

  return (
    <div className="min-h-screen bg-gradient-hero">
      <div className="container mx-auto px-4 py-8 max-w-2xl">
        <nav className="text-sm text-muted-foreground mb-6 flex items-center gap-2">
          <Link to="/" className="hover:text-foreground transition-colors">Home</Link>
          <span>/</span>
          <span>Privacy</span>
        </nav>

        <h1 className="text-3xl font-bold mb-2">Privacy</h1>
        <p className="text-sm text-muted-foreground mb-8">Last updated December 2026</p>

        <div className="space-y-8 text-sm leading-relaxed">

          <section>
            <h2 className="font-semibold text-base mb-2">What actually happens when you use LinkToEpub</h2>
            <ul className="space-y-2 text-muted-foreground">
              <li>
                <strong className="text-foreground">The link you paste</strong> — sent to our server to fetch the chapters.
              </li>
              <li>
                <strong className="text-foreground">The job record</strong> — the link, book title, chapter list and progress of a conversion, kept so it can continue after a server restart.
                It is saved in the same public storage as the library, so others could see which book was converted, but not your name or email.
                We remove it when the job expires; the storage's change history may keep older copies.
              </li>
              <li>
                <strong className="text-foreground">The finished book</strong> — added to the public Community Library, where anyone can find and download it. It stays there after your own download expires.
              </li>
              <li>
                <strong className="text-foreground">Your download</strong> — kept on our server for 6 hours, then deleted.
              </li>
              <li>
                <strong className="text-foreground">No account required</strong> — we don't ask for your name or email. Your browser keeps a random ID, used to count people online and to let you stop your own jobs.
              </li>
            </ul>
          </section>

          <section>
            <h2 className="font-semibold text-base mb-2">Analytics</h2>
            <p className="text-muted-foreground">
              We use Google Analytics 4 to see how many people visit and which pages they open.
              We don't send it the novel or link you used. Google may set cookies. You can opt out with the{' '}
              <a href="https://tools.google.com/dlpage/gaoptout" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
                GA opt-out add-on
              </a>.
            </p>
          </section>

          <section>
            <h2 className="font-semibold text-base mb-2">Third-party services used</h2>
            <ul className="space-y-1 text-muted-foreground">
              <li><strong className="text-foreground">Google Analytics</strong> — visitor statistics</li>
              <li><strong className="text-foreground">Hugging Face</strong> — stores the Community Library and job records</li>
              <li><strong className="text-foreground">Supabase</strong> — hosts the forum and the AI helper</li>
              <li><strong className="text-foreground">NVIDIA</strong> — the AI helper, used only when a page cannot be read normally; it receives a trimmed copy of that web page</li>
              <li><strong className="text-foreground">Proxy services</strong> — fetch pages from sites that block us; they see the address of the page</li>
              <li><strong className="text-foreground">Advertising network</strong> — shows the banner on the home page and may set its own cookies</li>
            </ul>
          </section>

          <section>
            <h2 className="font-semibold text-base mb-2">Copyright</h2>
            <p className="text-muted-foreground">
              LinkToEpub fetches content that's publicly accessible. It doesn't bypass paywalls or DRM.
              It's your responsibility to make sure you're allowed to save what you're downloading.
            </p>
          </section>

          <section>
            <h2 className="font-semibold text-base mb-2">Questions</h2>
            <p className="text-muted-foreground">
              Open an issue on{' '}
              <a href="https://github.com/chatuser129-oss/epub-novel-forge-2c8fbc2b" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
                GitHub
              </a>.
            </p>
          </section>
        </div>

        <div className="mt-10">
          <Link to="/" className="text-sm text-muted-foreground hover:text-foreground transition-colors">
            ← Back to converter
          </Link>
        </div>
      </div>
    </div>
  );
}
