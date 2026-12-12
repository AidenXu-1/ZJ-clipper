import { useMemo } from 'react';
import { Marked } from 'marked';
import DOMPurify from 'dompurify';
import type { ExtractedPage } from '@/utils/types';

const markdown = new Marked({ gfm: true, breaks: false });
markdown.use({ extensions: [{
  name: 'highlight', level: 'inline', start: (src: string) => src.indexOf('=='),
  tokenizer(src: string) {
    const m = /^==([^=\n]+)==/.exec(src);
    if (m) return { type: 'highlight', raw: m[0], tokens: this.lexer.inlineTokens(m[1]) };
  },
  renderer(token) { return `<mark>${this.parser.parseInline(token.tokens!)}</mark>`; },
}] });

// Display only. The editor and save operation always retain the original Markdown.
export function renderReading(body: string, baseUrl: string, inlineImages: ExtractedPage['inlineImages'] = [], title = ''): string {
  const safe = DOMPurify.sanitize(markdown.parse(body, { async: false }), {
    USE_PROFILES: { html: true }, SANITIZE_NAMED_PROPS: true,
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'iframe', 'video', 'audio'],
    FORBID_ATTR: ['srcset', 'formaction', 'autofocus', 'contenteditable'],
    RETURN_DOM_FRAGMENT: true,
  });
  const heading = safe.firstElementChild;
  if (title && heading?.tagName === 'H1' && heading.textContent?.replace(/\s/g, '') === title.replace(/\s/g, '')) heading.remove();
  for (const el of safe.querySelectorAll<HTMLElement>('[style]')) {
    const style = el.style;
    const allowed = ['width', 'height', 'max-width', 'min-width', 'text-align', 'vertical-align', 'display', 'flex', 'flex-wrap', 'gap', 'font-size', 'line-height', 'margin-top', 'font-weight', 'font-style', 'text-decoration', 'color', 'background-color', 'border-collapse'];
    const entries = allowed.map(k => [k, style.getPropertyValue(k)]).filter(([, v]) => v && !/url|expression|var\(|[<>]/i.test(v));
    el.removeAttribute('style');
    for (const [k, v] of entries) el.style.setProperty(k, v);
  }
  for (const a of safe.querySelectorAll('a')) {
    try {
      const url = new URL(a.getAttribute('href') || '', baseUrl);
      if (!/^https?:$/.test(url.protocol)) throw new Error();
      a.href = url.href; a.target = '_blank'; a.rel = 'noopener noreferrer';
    } catch { a.removeAttribute('href'); }
  }
  for (const img of safe.querySelectorAll('img')) {
    const width = img.alt.match(/\|(\d+)$/);
    if (width) { img.style.width = `${Math.min(Number(width[1]), 2000)}px`; img.alt = img.alt.replace(/\|\d+$/, ''); }
    const raw = img.getAttribute('src') || '';
    const embedded = inlineImages.find(x => x.url === raw);
    let src = embedded && /^image\/(png|jpe?g|gif|webp|avif)$/i.test(embedded.mime)
      ? `data:${embedded.mime};base64,${embedded.base64}` : raw;
    try {
      if (!/^data:image\/(png|jpe?g|gif|webp|avif);base64,[a-z\d+/=\s]+$/i.test(src)) {
        const url = new URL(src, baseUrl);
        if (!/^https?:$/.test(url.protocol)) throw new Error();
        src = url.href;
      }
      img.src = src; img.loading = 'lazy'; img.referrerPolicy = 'no-referrer';
    } catch { img.removeAttribute('src'); img.alt ||= '图片需在原页面查看'; }
  }
  for (const paragraph of safe.querySelectorAll('p')) {
    const images = [...paragraph.children].filter(el => el.tagName === 'IMG');
    if (images.length < 2 || [...paragraph.childNodes].some(node => node.nodeType === 3 ? !!node.textContent?.trim() : (node as Element).tagName !== 'IMG')) continue;
    const captions = paragraph.nextElementSibling;
    const labels = captions?.tagName === 'P' && [...captions.children].every(el => el.tagName === 'EM') ? [...captions.children] : [];
    const row = document.createElement('div'); row.className = 'reading-image-row';
    for (let i = 0; i < images.length; i++) {
      const figure = document.createElement('figure'); figure.append(images[i]);
      if (labels[i]) { const label = document.createElement('figcaption'); label.textContent = labels[i].textContent; figure.append(label); }
      row.append(figure);
    }
    paragraph.replaceWith(row);
    if (labels.length) captions?.remove();
  }
  for (const quote of safe.querySelectorAll('blockquote')) {
    const first = quote.querySelector('p');
    if (first?.textContent?.match(/^\[!(NOTE|TIP|INFO|WARNING|DANGER|QUOTE|EXAMPLE|ABSTRACT|SUCCESS|QUESTION|FAILURE|BUG)\]/i)) {
      quote.classList.add('callout');
      const text = first.firstChild;
      if (text?.nodeType === Node.TEXT_NODE) text.textContent = text.textContent?.replace(/^\[![A-Z]+\]\s*/i, '') || '';
    }
  }
  const container = document.createElement('div'); container.append(safe);
  return container.innerHTML;
}

export function Reader({ body, page, title }: { body: string; page: ExtractedPage; title: string }) {
  const html = useMemo(() => renderReading(body, page.url, page.inlineImages, title), [body, page.url, page.inlineImages, title]);
  return <article className="reader" aria-label="正文阅读预览" dangerouslySetInnerHTML={{ __html: html }} onError={e => {
    const img = e.target as HTMLImageElement;
    if (img.tagName === 'IMG') { img.classList.add('image-unavailable'); img.alt ||= '图片暂时无法预览，保存时将按图片选项处理'; }
  }} />;
}
