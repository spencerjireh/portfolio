import { getCachedBundle, setCachedBundle } from './cache';
import { fetchBundle, normalizeBundleResponse } from './client';
import type { PortfolioBundle } from './types';

/**
 * Two passes.
 *
 * The first is the bundle baked into the build (scripts/bake-content.mjs).
 * Same-origin and served off the connection the document already opened, so it
 * costs no handshake. That is what sets the sheet.
 *
 * It is deliberately not preloaded: `as="fetch"` preloads only hit if their
 * credentials mode matches the fetch exactly, and a miss costs a second
 * download — more than the few milliseconds the hint would have saved. The
 * static markup in index.html covers the first paint either way.
 *
 * The second revalidates against the live CMS off the critical path, so
 * editing content still lands without a rebuild. It only calls back when the
 * bundle actually changed — a re-render that paints the same rows is churn.
 */

const BAKED_URL = '/content.json';

async function fetchBaked(): Promise<PortfolioBundle | null> {
  try {
    const res = await fetch(BAKED_URL);
    if (!res.ok) return null;
    // Normalized like the live bundle, so the change check below compares
    // like with like: the bake writes the CMS payload verbatim, and a key-order
    // difference alone would otherwise re-set the leaf on every visit.
    return normalizeBundleResponse(await res.json());
  } catch {
    return null; // no baked bundle in this build
  }
}

async function revalidate(): Promise<PortfolioBundle | null> {
  try {
    const result = await fetchBundle();
    if (result.bundle) {
      setCachedBundle(result.bundle);
      return result.bundle;
    }
    if (result.notModified) {
      const validated = getCachedBundle(true);
      if (validated) {
        setCachedBundle(validated); // refresh TTL
        return validated;
      }
      // Orphaned ETag (cache was cleared) — retry without it
      const retry = await fetchBundle(false);
      if (retry.bundle) {
        setCachedBundle(retry.bundle);
        return retry.bundle;
      }
    }
  } catch (e) {
    console.warn('CMS revalidation failed:', e);
  }
  return null;
}

export async function loadContent(onRevalidated?: (bundle: PortfolioBundle) => void): Promise<PortfolioBundle | null> {
  const first = (await fetchBaked()) ?? getCachedBundle(true);

  if (first) {
    const printed = JSON.stringify(first);
    revalidate()
      .then((fresh) => {
        if (fresh && JSON.stringify(fresh) !== printed) onRevalidated?.(fresh);
      })
      // A live bundle the renderer cannot set is a warning, not an unhandled
      // rejection: the baked sheet is already standing.
      .catch((e) => console.warn('CMS revalidation render failed:', e));
    return first;
  }

  // No baked bundle and no cache: the API is the only source left.
  return await revalidate();
}
