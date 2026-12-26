export type ReaderTheme = 'light' | 'dark' | 'sepia';

export interface ReaderTextLook {
  fontCss: string;
  lineHeight: number;
  /** Scrolling pages keep lines to a readable width; turned pages have their own columns. */
  scroll: boolean;
}

const MERRIWEATHER = 'https://fonts.googleapis.com/css2?family=Merriweather:wght@300;400;700&display=swap';

// EPUB documents have their own CSS cascade, so copy the app's semantic tokens
// into each chapter and update the same stylesheet whenever the theme changes.
export function applyReaderDocumentTheme(doc: Document, theme: ReaderTheme, look: ReaderTextLook) {
  const tokens = getComputedStyle(document.documentElement);
  const token = (role: string) => tokens.getPropertyValue(`--reader-${theme}-${role}`).trim();
  let style = doc.getElementById('epub-reader-theme');
  if (!style) {
    style = doc.createElement('style');
    style.id = 'epub-reader-theme';
    doc.head.appendChild(style);
  }
  // A chapter is its own document, so web fonts must be loaded inside it.
  style.textContent = `${look.fontCss.startsWith('Merriweather') ? `@import url("${MERRIWEATHER}");` : ''}
    :root {
      --reader-background: hsl(${token('background')});
      --reader-foreground: hsl(${token('foreground')});
      --reader-link: hsl(${token('link')});
    }
    html, body { background: var(--reader-background) !important; color: var(--reader-foreground) !important; }
    body * { color: var(--reader-foreground) !important; -webkit-text-fill-color: currentColor !important; background-color: transparent !important; }
    body a, body a * { color: var(--reader-link) !important; }
    body, body * { font-family: ${look.fontCss} !important; }
    body { line-height: ${look.lineHeight} !important; overflow-wrap: anywhere; }
    body :is(p, div, li, blockquote, span) { line-height: inherit !important; }
    body img { max-width: 100% !important; }
    ${look.scroll ? 'body { padding-left: max(20px, calc(50% - 22rem)) !important; padding-right: max(20px, calc(50% - 22rem)) !important; }' : ''}
    .tts-current {
      background: hsl(${tokens.getPropertyValue('--reader-highlight').trim()} / 0.16) !important;
      box-shadow: -4px 0 0 hsl(${tokens.getPropertyValue('--reader-highlight').trim()} / 0.8) !important;
      padding-left: 8px !important;
      border-radius: 3px;
      transition: background 0.25s ease;
    }
  `;
  // Inline !important declarations outrank even the reader stylesheet.
  for (const el of Array.from(doc.querySelectorAll<HTMLElement>('[style]'))) {
    for (const property of ['color', 'background', 'background-color', '-webkit-text-fill-color']) {
      el.style.removeProperty(property);
    }
  }
  const iframe = doc.defaultView?.frameElement as HTMLElement | null;
  if (iframe) iframe.style.background = `hsl(${token('background')})`;
}