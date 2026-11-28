import DOMPurify from 'dompurify';

const ALLOWED_TAGS = [
  'p',
  'br',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'ul',
  'ol',
  'li',
  'sup',
  'sub',
  'span',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'img',
  'blockquote',
];

const ALLOWED_ATTR = [
  'style',
  'class',
  'src',
  'alt',
  'colspan',
  'rowspan',
  'data-fraction',
];

/** Strictly sanitize Tiptap HTML output and allow only safe image URIs (data:image/* or https:) */
export function sanitizeRichHtml(html: string): string {
  if (!html) return '';
  const clean = DOMPurify.sanitize(html, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOWED_URI_REGEXP: /^(?:https:\/\/|data:image\/(?:png|jpeg|jpg|gif|webp);base64,)/i,
  });
  return clean.normalize('NFC');
}

/** Convert plain text into clean paragraph HTML for initializing Tiptap */
export function plainTextToRichHtml(text: string): string {
  if (!text) return '<p></p>';
  const normalized = text.normalize('NFC');
  const escaped = normalized
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return escaped
    .split(/\n+/)
    .map((line) => `<p>${line}</p>`)
    .join('');
}

/** Extract clean NFC plain text from rich HTML for speech reading, search, and PDF summary */
export function richHtmlToPlainText(html: string): string {
  if (!html) return '';
  if (typeof document === 'undefined') {
    return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().normalize('NFC');
  }
  const div = document.createElement('div');
  div.innerHTML = sanitizeRichHtml(html);
  return (div.textContent || div.innerText || '').replace(/\s+/g, ' ').trim().normalize('NFC');
}
