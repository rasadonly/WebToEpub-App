import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { SUPPORTED_SITE_COUNT } from '@/utils/supportedHosts';
import { trackPageView } from '@/utils/analytics';
import { Check, X, Shield, Smartphone, Cloud, ArrowRight, Sparkles } from 'lucide-react';
import ConversionForm from '@/components/ConversionForm';
import ProgressLog from '@/components/ProgressLog';
import ChapterManager from '@/components/ChapterManager';
import { useEpubConverter } from '@/hooks/useEpubConverter';

export default function AlternativesPage() {
  const {
    progress,
    logs,
    chapterList,
    setChapterList,
    fetchChapters,
    generateFromChapters,
    stopConversion,
    isConverting,
    isGenerating,
    isFetchingToc,
    serverJob,
    downloadServerJob,
  } = useEpubConverter();

  const bookmarkletRef = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    // React strips javascript: hrefs; set it directly for the draggable bookmarklet.
    bookmarkletRef.current?.setAttribute('href', "javascript:window.open('https://linktoepub.com/#/?url='+encodeURIComponent(location.href),'_blank')");
  }, []);

  useEffect(() => {
    document.title = 'WebToEpub Alternative — Free Online Browser & Mobile Converter | LinkToEpub';
    trackPageView('/alternatives');

    // Add JSON-LD Structured Data
    const script = document.createElement('script');
    script.type = 'application/ld+json';
    script.id = 'alternatives-jsonld';
    script.text = JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'SoftwareApplication',
      'name': 'LinkToEpub - WebToEpub Alternative',
      'applicationCategory': 'UtilitiesApplication',
      'operatingSystem': 'Web Browser (iOS, Android, Windows, Mac, Linux)',
      'offers': { '@type': 'Offer', 'price': '0', 'priceCurrency': 'USD' },
      'description': 'The top online WebToEpub alternative. Works on mobile phones (iPhone, Android) and desktop without installing Chrome extensions.'
    });
    document.head.appendChild(script);

    return () => {
      document.getElementById('alternatives-jsonld')?.remove();
    };
  }, []);

  return (
    <div className="min-h-screen bg-background text-foreground py-8 px-4">
      <main className="container mx-auto max-w-4xl space-y-12">

        {/* Hero Section with Live Form */}
        <section className="space-y-6">
          <div className="text-center space-y-4">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-primary/10 text-primary text-xs font-semibold">
              <Sparkles className="w-3.5 h-3.5" /> WebToEpub Extension Alternative
            </div>
            <h1 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-foreground">
              The #1 <span className="text-primary">WebToEpub Alternative</span> That Works on Mobile
            </h1>
            <p className="text-muted-foreground text-base sm:text-lg max-w-2xl mx-auto">
              Convert web novels directly on iPhone, Android, iPad, and desktop without installing browser extensions.
            </p>
          </div>

          {/* Interactive Conversion Form */}
          <ConversionForm
            showHeading={false}
            onSubmit={fetchChapters}
            isConverting={isConverting}
            hasFetchedChapters={!!(chapterList && chapterList.length > 0)}
          />
          {chapterList && chapterList.length > 0 && (
            <ChapterManager
              chapters={chapterList}
              onChange={setChapterList}
              onGenerate={generateFromChapters}
              isGenerating={isGenerating}
              isStreaming={isFetchingToc}
            />
          )}
          <ProgressLog
            progress={progress}
            logs={logs}
            onStop={stopConversion}
            serverJob={serverJob}
            onDownload={downloadServerJob}
          />
        </section>

        {/* Why Switch Section */}
        <section className="bg-card border border-border rounded-xl p-6 sm:p-8 space-y-6">
          <h2 className="text-2xl font-bold text-foreground">Why Readers Are Switching to LinkToEpub</h2>
          <p className="text-muted-foreground leading-relaxed">
            The classic <em>WebToEpub Chrome extension</em> is legendary, but browser extensions don't run on iPhones, iPads, or standard mobile Chrome/Safari. 
            <strong>LinkToEpub</strong> supports {SUPPORTED_SITE_COUNT} sites in a web app you can open on any device.
          </p>

          <div className="grid sm:grid-cols-3 gap-4 pt-2">
            <div className="p-4 bg-background/50 border border-border/50 rounded-lg space-y-2">
              <Smartphone className="w-6 h-6 text-primary" />
              <h3 className="font-bold text-foreground">iOS &amp; Android Friendly</h3>
              <p className="text-xs text-muted-foreground">Convert web novels directly on your mobile browser and send them to Kindle or Apple Books in seconds.</p>
            </div>
            <div className="p-4 bg-background/50 border border-border/50 rounded-lg space-y-2">
              <Cloud className="w-6 h-6 text-primary" />
              <h3 className="font-bold text-foreground">Background Cloud Dyno</h3>
              <p className="text-xs text-muted-foreground">Generating a 3,000-chapter epic? Start the job, close your tab, and come back hours later to download.</p>
            </div>
            <div className="p-4 bg-background/50 border border-border/50 rounded-lg space-y-2">
              <Shield className="w-6 h-6 text-primary" />
              <h3 className="font-bold text-foreground">Zero Extension Install</h3>
              <p className="text-xs text-muted-foreground">No suspicious extension permissions or browser updates required. Works instant in any browser.</p>
            </div>
          </div>
        </section>

        {/* Detailed Comparison */}
        <section className="bg-card border border-border rounded-xl p-6 space-y-4">
          <h2 className="text-2xl font-bold text-foreground">WebToEpub Extension vs. LinkToEpub Web App</h2>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[40rem] text-sm text-left text-muted-foreground">
              <thead className="bg-background text-foreground text-xs uppercase border-b border-border">
                <tr>
                  <th className="py-3 px-4">Capability</th>
                  <th className="py-3 px-4 text-primary font-bold">LinkToEpub (Web App)</th>
                  <th className="py-3 px-4">WebToEpub (Chrome Extension)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                <tr>
                  <td className="py-3 px-4 font-medium text-foreground">Mobile Phone Support (iOS/Android)</td>
                  <td className="py-3 px-4 text-primary font-bold"><Check className="inline w-4 h-4 mr-1 align-text-bottom text-green-500" /> Yes (100% Mobile Ready)</td>
                  <td className="py-3 px-4 text-red-600"><X className="inline w-4 h-4 mr-1 align-text-bottom" /> No (Desktop Only)</td>
                </tr>
                <tr>
                  <td className="py-3 px-4 font-medium text-foreground">Installation Required</td>
                  <td className="py-3 px-4 text-primary font-bold"><Check className="inline w-4 h-4 mr-1 align-text-bottom text-green-500" /> None (Instant Web Link)</td>
                  <td className="py-3 px-4 text-amber-700">Requires Chrome/Firefox Ext</td>
                </tr>
                <tr>
                  <td className="py-3 px-4 font-medium text-foreground">Close Tab While Converting</td>
                  <td className="py-3 px-4 text-primary font-bold"><Check className="inline w-4 h-4 mr-1 align-text-bottom text-green-500" /> Yes (Server Processing)</td>
                  <td className="py-3 px-4 text-red-600"><X className="inline w-4 h-4 mr-1 align-text-bottom" /> No (Must Keep Browser Open)</td>
                </tr>
                <tr>
                  <td className="py-3 px-4 font-medium text-foreground">Community Library &amp; Saved Books</td>
                  <td className="py-3 px-4 text-primary font-bold"><Check className="inline w-4 h-4 mr-1 align-text-bottom text-green-500" /> Shared library, 6-hour downloads</td>
                  <td className="py-3 px-4 text-red-600"><X className="inline w-4 h-4 mr-1 align-text-bottom" /> Local File Save Only</td>
                </tr>
                <tr>
                  <td className="py-3 px-4 font-medium text-foreground">Works From Inside the Novel Page</td>
                  <td className="py-3 px-4">Bookmarklet (below) sends the page here</td>
                  <td className="py-3 px-4 text-primary font-bold"><Check className="inline w-4 h-4 mr-1 align-text-bottom text-green-500" /> Yes — extension advantage</td>
                </tr>
                <tr>
                  <td className="py-3 px-4 font-medium text-foreground">Conversion Runs Locally / Private</td>
                  <td className="py-3 px-4">Server-assisted for large books</td>
                  <td className="py-3 px-4 text-primary font-bold"><Check className="inline w-4 h-4 mr-1 align-text-bottom text-green-500" /> Yes — extension advantage</td>
                </tr>
                <tr>
                  <td className="py-3 px-4 font-medium text-foreground">Supported Site Parsers</td>
                  <td className="py-3 px-4 text-primary font-bold">{SUPPORTED_SITE_COUNT} Pre-Configured Sites</td>
                  <td className="py-3 px-4">Its own parser list</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        {/* Migration for displaced extension users */}
        <section className="bg-card border border-border rounded-xl p-6 sm:p-8 space-y-5">
          <h2 className="text-2xl font-bold text-foreground">WebToEpub not working? Migrate in one minute</h2>
          <p className="text-muted-foreground leading-relaxed">
            If the WebToEpub extension disappeared from your browser, stopped loading, or never worked on your phone,
            you do not need to install anything here. LinkToEpub is a separate free web app — not the extension and not
            affiliated with its authors — built for the same job: turning a web novel's chapter list into one clean EPUB.
          </p>
          <ol className="list-decimal pl-6 space-y-2 text-muted-foreground">
            <li>Open the novel's table-of-contents page on the source site.</li>
            <li>Copy its link, or use the bookmarklet below from that page.</li>
            <li>Paste it above, pick all chapters or a range, and generate your EPUB.</li>
            <li>Download it and send it to Kindle, Apple Books, or any EPUB reader.</li>
          </ol>
          <div className="rounded-lg border border-border/60 bg-background/50 p-4 space-y-2">
            <h3 className="font-bold text-foreground">One-click bookmarklet</h3>
            <p className="text-sm text-muted-foreground">
              Drag this button to your bookmarks bar. On any novel page, click it and LinkToEpub opens with that page
              already filled in — the closest thing to the extension button, with no install.
            </p>
            <a ref={bookmarkletRef} href="https://linktoepub.com/#/" className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-bold text-primary-foreground">
              Send to LinkToEpub
            </a>
            <p className="text-xs text-muted-foreground">On mobile, bookmark this page instead and paste the novel link — extensions cannot run there anyway.</p>
          </div>
        </section>

        <section className="bg-card border border-border rounded-xl p-6 sm:p-8 space-y-5">
          <h2 className="text-2xl font-bold text-foreground">Common questions from WebToEpub users</h2>
          <div className="space-y-4 text-muted-foreground leading-relaxed">
            <div>
              <h3 className="font-bold text-foreground">What is the best WebToEpub alternative?</h3>
              <p>For most readers, a no-install web converter that supports your source site. LinkToEpub covers {SUPPORTED_SITE_COUNT} sites, works on mobile, and converts in the background — but if you need fully local, in-page conversion, a working desktop extension still wins on privacy and convenience.</p>
            </div>
            <div>
              <h3 className="font-bold text-foreground">How do I use WebToEpub on mobile?</h3>
              <p>You generally cannot: Chrome and Safari on phones do not run desktop extensions. Open LinkToEpub in your mobile browser instead, paste the novel link, and download the EPUB directly on the phone.</p>
            </div>
            <div>
              <h3 className="font-bold text-foreground">Why did WebToEpub stop working?</h3>
              <p>Extensions break when browsers change extension rules, stores remove listings, or source sites change their pages. A server-updated web app can fix parsers centrally, so one fix reaches every user without an update.</p>
            </div>
            <div>
              <h3 className="font-bold text-foreground">Is LinkToEpub the same as WebToEpub?</h3>
              <p>No. LinkToEpub is an independent alternative inspired by the same workflow. It only converts free, publicly readable chapters and does not bypass paywalls or logins.</p>
            </div>
          </div>
        </section>

        {/* Internal Linking Footer */}
        <section className="border-t border-border/50 pt-8 text-center space-y-4">
          <p className="text-xs text-muted-foreground">Related EPUB conversion tools:</p>
          <div className="flex flex-wrap justify-center gap-4 text-xs font-medium">
            <Link to="/" className="text-primary hover:underline">Link to EPUB Homepage</Link>
            <span>·</span>
            <Link to="/converter" className="text-primary hover:underline">Best EPUB Converter</Link>
            <span>·</span>
            <Link to="/web-to-epub" className="text-primary hover:underline">Web to EPUB Tool</Link>
            <span>·</span>
            <Link to="/sites" className="text-primary hover:underline">{SUPPORTED_SITE_COUNT} Supported Sites</Link>
            <span>·</span>
            <Link to="/guide" className="text-primary hover:underline">EPUB Conversion Guide</Link>
          </div>
        </section>

      </main>
    </div>
  );
}
