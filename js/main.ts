/**
 * Main entry point
 *
 * Order of business, and the reason for it: the sheet is already in the HTML,
 * so the page paints as soon as the CSS lands. Nothing here gates that. The
 * interactions bind against markup that is already standing, the CMS refreshes
 * the sheet in place when it arrives, and three.js is not even fetched until
 * the first frame is on screen.
 */

import '../css/main.css';

import { loadContent } from './api/content-loader';
import { renderAllContent } from './api/renderers';
import { initChatWidget } from './ui/chat-widget';
import { initCopyEmail } from './ui/copy-email';
import { initDetailPanel } from './ui/detail-panel';
import { detectMobile } from './utils';
import type { RoseHandle } from './webgl/boot';

const disposers: (() => void)[] = [];
let rose: RoseHandle | null = null;

// ── Interactions: bound against the markup already in the document ──
disposers.push(initDetailPanel(), initCopyEmail(), initChatWidget());

// ── Content: the baked bundle sets the sheet in place; a failed fetch simply
//    leaves the last-known content standing ──
loadContent(renderAllContent)
  .then((bundle) => {
    if (bundle) renderAllContent(bundle);
  })
  .catch((e) => console.warn('Content render failed, keeping printed content:', e));

// ── The rose: fetched only once the sheet is on screen ──
const startRose = (): void => {
  const staticMode = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  import('./webgl/boot')
    .then(({ bootRose }) => {
      rose = bootRose(detectMobile(), staticMode);
    })
    .catch((e) => console.warn('Rose unavailable:', e));
};

// Two frames: one to paint, one to be sure it was the sheet that painted.
requestAnimationFrame(() => requestAnimationFrame(startRose));

export function dispose(): void {
  for (const fn of disposers) fn();
  rose?.dispose();
}
