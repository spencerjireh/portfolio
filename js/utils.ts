export function detectMobile(): boolean {
  return /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || window.innerWidth < 768;
}

export function escUrl(url: string): string {
  try {
    const u = new URL(url, location.origin);
    if (u.protocol === 'https:' || u.protocol === 'http:' || u.protocol === 'mailto:') return url;
  } catch {
    /* invalid URL */
  }
  return '#';
}

/**
 * CMS strings carry a little inline markup: <strong> and <em> in the bio,
 * <sup> for the asterisk that ties a link to its footnote.
 *
 * Parsed to a detached document and rebuilt from an allowlist, so anything
 * outside that set survives as its own literal text. Nothing here is ever
 * assigned to innerHTML, and DOMParser neither runs scripts nor fetches.
 */
const INLINE_ALLOWED = new Set(['STRONG', 'EM', 'SUP', 'BR', 'A']);

export function inlineNodes(markup: string): Node[] {
  const parsed = new DOMParser().parseFromString(markup, 'text/html');

  const rebuild = (source: Node): Node | null => {
    if (source.nodeType === Node.TEXT_NODE) {
      return document.createTextNode(source.textContent ?? '');
    }
    if (!(source instanceof Element) || !INLINE_ALLOWED.has(source.tagName)) return null;

    const node = document.createElement(source.tagName.toLowerCase());
    if (node instanceof HTMLAnchorElement && source instanceof HTMLAnchorElement) {
      node.href = escUrl(source.getAttribute('href') ?? '');
      node.target = '_blank';
      node.rel = 'noopener noreferrer';
    }
    for (const child of Array.from(source.childNodes)) {
      const rebuilt = rebuild(child);
      if (rebuilt) node.append(rebuilt);
    }
    return node;
  };

  const out: Node[] = [];
  for (const child of Array.from(parsed.body.childNodes)) {
    const rebuilt = rebuild(child);
    // A disallowed tag keeps its text rather than vanishing silently
    out.push(rebuilt ?? document.createTextNode(child.textContent ?? ''));
  }
  return out;
}

/**
 * The table breakpoint. Above it the record is a legend set in the void; below
 * it, a second sheet. Mirrors the `@media (min-width: 1024px)` rules in css/;
 * every TypeScript reading of the breakpoint goes through this one string.
 */
export const TABLE_QUERY = '(min-width: 1024px)';
