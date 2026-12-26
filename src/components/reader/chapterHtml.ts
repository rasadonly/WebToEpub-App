// Turns a chapter's HTML into the blocks the Live Reader shows and reads aloud.

export interface Block {
  html: string;
  /** Empty for pictures and lines, which read-aloud skips. */
  text: string;
}

const clean = (s: string | null) => (s || '').replace(/\s+/g, ' ').trim();

// Whole words only: "read-content" and "thread-body" are not adverts.
const CLUTTER = /(^|[\s_-])(ad|ads|advert|adverts|advertisement|adsbygoogle|banner|share|sharing)(?=$|[\s_-])/i;

function sanitize(root: Element) {
  root.querySelectorAll('script,style,iframe,object,embed,input,button,select,textarea,noscript,link,meta,base')
    .forEach((el) => el.remove());
  const total = clean(root.textContent).length;
  root.querySelectorAll('form,nav,header,footer,[class],[id]').forEach((el) => {
    const boxed = el.matches('form,nav,header,footer');
    if (!boxed && !CLUTTER.test(`${el.getAttribute('class') || ''} ${el.id}`)) return;
    // Never take out the box that holds the story itself.
    if (clean(el.textContent).length > total / 4) {
      if (boxed) el.replaceWith(...Array.from(el.childNodes));
    } else el.remove();
  });
  root.querySelectorAll('*').forEach((el) => {
    for (const { name: raw, value } of Array.from(el.attributes)) {
      const name = raw.toLowerCase();
      // Site styling goes too: its colours could hide the text in our themes.
      const drop = name === 'style' || name === 'class' || name === 'id' || name === 'color' || name === 'bgcolor' ||
        name.startsWith('on') || name.startsWith('x-') || name.startsWith('v-') ||
        name.startsWith('@') || name.includes(':') || name === 'srcdoc' ||
        // eslint-disable-next-line no-control-regex
        (/^(href|src|action|formaction)$/.test(name) && /^(javascript|data|vbscript):/i.test(value.replace(/[\s\x00-\x1f]/g, '')));
      if (drop) el.removeAttribute(raw);
    }
    if (el.tagName === 'A') {
      el.setAttribute('target', '_blank');
      el.setAttribute('rel', 'noopener noreferrer nofollow');
    }
  });
}

const BLOCK = 'p,div,section,article,main,aside,center,h1,h2,h3,h4,h5,h6,blockquote,ul,ol,dl,table,pre,figure,hr';
const WHOLE = 'ul,ol,dl,table,pre,figure,hr';

/** Every piece of the chapter in order; nothing is dropped, repeated lines included. */
export function chapterBlocks(html: string, title: string): Block[] {
  const root = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html').body;
  sanitize(root);
  const blocks: Block[] = [];
  let run = document.createElement('p');
  const push = (el: Element) => {
    const text = clean(el.textContent);
    if (text || el.matches('hr') || el.querySelector('img,hr')) blocks.push({ html: el.outerHTML, text });
  };
  const flush = () => {
    push(run);
    run = document.createElement('p');
  };
  const walk = (parent: Element) => {
    for (const node of Array.from(parent.childNodes)) {
      if (node.nodeType === Node.TEXT_NODE) run.append(node.cloneNode());
      else if (node instanceof Element || node.nodeType === Node.ELEMENT_NODE) {
        const el = node as Element;
        if (el.tagName === 'BR') flush();
        else if (el.matches(WHOLE)) { flush(); push(el); }
        else if (el.querySelector(BLOCK)) { flush(); walk(el); flush(); }
        else if (el.matches('p,h1,h2,h3,h4,h5,h6,blockquote')) { flush(); push(el); }
        else if (el.matches(BLOCK) || el.querySelector('br')) { flush(); walk(el); flush(); }
        else run.append(el.cloneNode(true));
      }
    }
  };
  walk(root);
  flush();
  // The reader prints the title itself; skip the same heading in the text.
  if (blocks.length > 1 && /^<h[1-6]/i.test(blocks[0].html) && blocks[0].text.toLowerCase() === clean(title).toLowerCase()) blocks.shift();
  return blocks;
}
