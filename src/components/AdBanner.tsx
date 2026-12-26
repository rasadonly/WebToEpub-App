import { useEffect, useRef, useState } from 'react';

declare global {
  interface Window {
    atOptions?: Record<string, unknown>;
  }
}

const AD_KEY = 'a98cb2cfe0ee266e82b36f40647395bd';

/**
 * Single inline Adsterra 300x250 display banner, rendered below the converter.
 * The loader script does not use document.write, so it is safe to inject
 * after mount. It runs once per page load. If no ad arrives (blocked or
 * unfilled) the whole block is hidden, so it never leaves an empty gap.
 */
export default function AdBanner() {
  const hostRef = useRef<HTMLDivElement>(null);
  const [empty, setEmpty] = useState(false);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || host.dataset.loaded) return;
    host.dataset.loaded = 'true';
    window.atOptions = {
      key: AD_KEY,
      format: 'iframe',
      height: 250,
      width: 300,
      params: {},
    };
    const s = document.createElement('script');
    s.setAttribute('data-cfasync', 'false');
    s.src = `https://bauval.org/22/${AD_KEY}`;
    s.onerror = () => setEmpty(true);
    s.onload = () => {
      window.setTimeout(() => setEmpty(!host.querySelector(':scope > :not(script)')), 6000);
    };
    host.appendChild(s);
  }, []);

  return (
    <div className={empty ? 'hidden' : 'flex flex-col items-center gap-1 py-2'} aria-label="Advertisement">
      <span className="text-xs uppercase tracking-wide text-muted-foreground">Sponsored</span>
      <div ref={hostRef} className="min-h-[250px] w-[300px] max-w-full overflow-hidden" />
    </div>
  );
}
