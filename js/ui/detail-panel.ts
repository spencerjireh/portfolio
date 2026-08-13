/**
 * Detail panel — the second sheet.
 *
 * Every row on the leaf opens into this one sheet: it is the only depth
 * mechanism on the site, at every breakpoint. Desktop lays it over the leaf's
 * right edge; below that it comes up as a full sheet and only opens on a tap.
 *
 * On a pointer the sheet has two states, and the distinction is the whole
 * interaction: hovering a row *shows* it, clicking a row *keeps* it.
 *
 * Hover always previews, whether or not something is pinned — the earlier
 * version stopped previewing once anything was pinned, which left the entire
 * leaf inert after a reader's first click. So the pin does not decide whether
 * hovering works; it decides where the reader lands when they stop. Peek at a
 * row and the sheet shows it; move away and the sheet returns to the pinned
 * record, at the scroll position it was left at. The manicule stays on the
 * pinned row the whole time, because it marks the reader's place rather than
 * whatever is currently on the sheet.
 *
 * Three things beyond showing a record:
 *
 * - A running head locates the sheet in its register, so it is visible that
 *   siblings exist at all.
 * - The arrows (and the arrow keys) leaf through those siblings without
 *   returning to the leaf.
 * - A catchword sits at the foot whenever the sheet continues below the fold.
 *   Early printers set the next page's first word at the foot of the current
 *   one so a reader knew what followed; here it names the next section still
 *   out of sight. It is the honest fix for a scroll region with no scrollbar —
 *   overlay scrollbars render at zero width, and a gradient fade would break
 *   the two-tone rule the rest of the sheet keeps.
 */

import { countOf, type DetailKind, getExperience, getProject } from '../api/store';
import type { ExperienceData, ProjectData } from '../api/types';
import { escUrl, inlineNodes } from '../utils';

const PANEL_LINGER_DURATION = 1000;
const HOVER_OPEN_DELAY = 120;

const REGISTER: Record<DetailKind, { label: string; attr: string }> = {
  experience: { label: 'Chronology', attr: 'data-experience' },
  project: { label: 'Projects', attr: 'data-project' },
};

interface Located {
  kind: DetailKind;
  index: number;
}

/**
 * What the catchword may name: a section heading, or any single unit of text.
 * A heading is the better catchword when one falls next, because it says what
 * the reader is about to get rather than merely where they stopped.
 */
const CATCH_UNITS = '.panel-section-title, .panel-main p, .panel-main li, .panel-side li, .panel-project-note';
const CATCH_WORDS = 3;

function catchwordFor(el: HTMLElement | undefined): string {
  const text = el?.textContent?.trim();
  if (!text) return 'continued';
  if (el?.classList.contains('panel-section-title')) return text;

  const words = text.split(/\s+/);
  return words.length > CATCH_WORDS ? `${words.slice(0, CATCH_WORDS).join(' ')}…` : text;
}

export function initDetailPanel(): () => void {
  const panel = document.querySelector<HTMLElement>('[data-detail-panel]');
  if (!panel) return () => {};

  const content = panel.querySelector<HTMLElement>('[data-panel-scroll]');
  const catchword = panel.querySelector<HTMLElement>('[data-panel-catchword]');
  const runningHead = panel.querySelector<HTMLElement>('[data-panel-running-head]');
  const closeBtn = panel.querySelector<HTMLButtonElement>('[data-panel-close]');
  const prevBtn = panel.querySelector<HTMLButtonElement>('[data-panel-prev]');
  const nextBtn = panel.querySelector<HTMLButtonElement>('[data-panel-next]');

  const ac = new AbortController();
  const desktopMq = window.matchMedia('(min-width: 1024px)');
  let isDesktop = desktopMq.matches;

  const field = <T extends HTMLElement>(name: string): T | null => panel.querySelector<T>(`[${name}]`);

  // Experience block
  const panelTitle = field('data-panel-title');
  const panelCompany = field('data-panel-company');
  const panelDuration = field('data-panel-duration');
  const panelDescription = field('data-panel-description');
  const panelResponsibilities = field<HTMLUListElement>('data-panel-responsibilities');
  const panelTech = field<HTMLUListElement>('data-panel-tech');
  const panelLink = field<HTMLAnchorElement>('data-panel-link');

  // Project block
  const panelProjectNum = field('data-panel-project-num');
  const panelProjectTitle = field('data-panel-project-title');
  const panelProjectTags = field('data-panel-project-tags');
  const panelProjectDescriptions = field('data-panel-project-descriptions');
  const panelProjectHighlightsTitle = field('data-panel-project-highlights-title');
  const panelProjectHighlights = field<HTMLUListElement>('data-panel-project-highlights');
  const panelProjectTech = field<HTMLUListElement>('data-panel-project-tech');
  const panelProjectExtra = field('data-panel-project-extra');
  const panelProjectLinks = field('data-panel-project-links');
  const panelProjectNote = field('data-panel-project-note');

  /**
   * `shown` is the record on the sheet right now; `pinned` is the reader's
   * place. They differ while the pointer is peeking at another row — the
   * manicule stays on the pinned row throughout, because it marks the place,
   * not the view.
   */
  let shown: Located | null = null;
  let pinned: Located | null = null;
  let pinnedScrollTop = 0;
  let hoveredRow: HTMLElement | null = null;
  let settleTimeout: ReturnType<typeof setTimeout> | null = null;
  let hoverTimeout: ReturnType<typeof setTimeout> | null = null;
  let restoreFocusTo: HTMLElement | null = null;

  const same = (a: Located | null, b: Located | null): boolean =>
    !!a && !!b && a.kind === b.kind && a.index === b.index;

  const make = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    text?: string,
    className?: string,
  ): HTMLElementTagNameMap[K] => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  };

  const listItems = (target: HTMLUListElement | null, items: string[]): void => {
    target?.replaceChildren(...items.map((text) => make('li', text)));
  };

  const rowAt = ({ kind, index }: Located): HTMLElement | null =>
    document.querySelector<HTMLElement>(`[${REGISTER[kind].attr}="${index}"]`);

  const cancelSettle = (): void => {
    if (settleTimeout) {
      clearTimeout(settleTimeout);
      settleTimeout = null;
    }
  };

  const cancelHoverOpen = (): void => {
    if (hoverTimeout) {
      clearTimeout(hoverTimeout);
      hoverTimeout = null;
    }
  };

  // ── Filling the sheet ──

  const fillExperience = (data: ExperienceData): void => {
    if (panelTitle) panelTitle.textContent = data.title;
    if (panelCompany) panelCompany.textContent = data.company;
    if (panelDuration) panelDuration.textContent = data.duration;
    if (panelDescription) panelDescription.textContent = data.description;
    listItems(panelResponsibilities, data.responsibilities);

    // The CMS stores this as one comma-separated string; projects store an
    // array. Both set as the same ruled list so the two sheets read alike.
    listItems(
      panelTech,
      data.tech
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean),
    );

    if (panelLink) {
      panelLink.href = escUrl(data.website);
      panelLink.style.display = data.website ? 'inline-block' : 'none';
    }
  };

  const fillProject = (data: ProjectData): void => {
    if (panelProjectNum) panelProjectNum.textContent = `Fig. ${data.num}`;
    if (panelProjectTitle) panelProjectTitle.textContent = data.title;

    panelProjectTags?.replaceChildren(...data.tags.map((t) => make('span', t, 'project-tag')));
    panelProjectDescriptions?.replaceChildren(...data.descriptions.map((d) => make('p', d)));

    if (panelProjectHighlightsTitle) panelProjectHighlightsTitle.textContent = data.highlightsTitle;
    listItems(panelProjectHighlights, data.highlights);
    listItems(panelProjectTech, data.techStack);

    panelProjectExtra?.replaceChildren(
      ...(data.extraMeta ?? []).map((meta) => {
        const section = make('div', undefined, 'panel-project-extra-section');
        section.append(make('h4', meta.label, 'project-meta-label'), make('p', meta.value, 'project-meta-value'));
        return section;
      }),
    );

    panelProjectLinks?.replaceChildren(
      ...data.links.map((link) => {
        const a = make('a', undefined, 'panel-link');
        a.href = escUrl(link.url);
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.append(...inlineNodes(link.label));
        return a;
      }),
    );

    panelProjectNote?.replaceChildren(...(data.metaNote ? inlineNodes(data.metaNote) : []));
  };

  /** `Projects · Fig. 02 of 06` — the sheet's place in its register. */
  const setRunningHead = ({ kind, index }: Located): void => {
    const total = countOf(kind);

    if (runningHead) {
      const locator =
        kind === 'project'
          ? `Fig. ${getProject(index)?.num ?? String(index + 1).padStart(2, '0')} of ${String(total).padStart(2, '0')}`
          : `No. ${index + 1} of ${total}`;

      // The locator is one unit. On a narrow sheet the head wraps after the
      // register name rather than splitting "Fig. 02" from "of 06".
      const locatorEl = make('span', locator, 'running-locator');
      runningHead.replaceChildren(document.createTextNode(`${REGISTER[kind].label} · `), locatorEl);
    }

    if (prevBtn) prevBtn.disabled = index <= 0;
    if (nextBtn) nextBtn.disabled = index >= total - 1;
  };

  /** Fills the sheet; false when the record has not loaded, leaving the row inert. */
  const fill = (at: Located): boolean => {
    const data = at.kind === 'experience' ? getExperience(at.index) : getProject(at.index);
    if (!data) return false;

    if (at.kind === 'experience') {
      fillExperience(data as ExperienceData);
    } else {
      fillProject(data as ProjectData);
    }
    panel.setAttribute('data-detail-kind', at.kind);
    setRunningHead(at);
    return true;
  };

  // ── The catchword ──

  const updateCatchword = (): void => {
    if (!catchword || !content) return;

    const remaining = content.scrollHeight - content.scrollTop - content.clientHeight;
    if (remaining <= 4) {
      catchword.textContent = '';
      panel.classList.remove('has-catchword');
      return;
    }

    const fold = content.getBoundingClientRect().bottom;
    const kind = panel.getAttribute('data-detail-kind') === 'project' ? 'project' : 'experience';
    const block = panel.querySelector<HTMLElement>(`.panel-block-${kind}`);

    // Sorted by position, not document order: the sidebar interleaves with the
    // main column, so the next thing down the sheet is not the next thing in
    // the markup.
    const next = Array.from(block?.querySelectorAll<HTMLElement>(CATCH_UNITS) ?? [])
      .map((el) => ({ el, top: el.getBoundingClientRect().top }))
      .filter((entry) => entry.top >= fold - 8)
      .sort((a, b) => a.top - b.top)[0]?.el;

    catchword.textContent = catchwordFor(next);
    panel.classList.add('has-catchword');
  };

  // ── Opening, leafing, closing ──

  const markRow = (at: Located | null): void => {
    for (const row of document.querySelectorAll<HTMLElement>('.register-row.is-active')) {
      row.classList.remove('is-active');
    }
    if (at) rowAt(at)?.classList.add('is-active');
  };

  /** Keep the pinned sheet's place before the view moves off it. */
  const stashPinnedScroll = (): void => {
    if (content && pinned && same(shown, pinned)) pinnedScrollTop = content.scrollTop;
  };

  /** Put a record on the sheet. Returns false if it has not loaded. */
  const show = (at: Located): boolean => {
    if (same(shown, at)) return true;

    stashPinnedScroll();
    if (!fill(at)) return false;

    shown = at;
    // Returning to the pinned record returns to where the reader left it;
    // anything else opens at the top.
    if (content) content.scrollTop = same(at, pinned) ? pinnedScrollTop : 0;

    panel.classList.add('is-visible');
    panel.setAttribute('aria-hidden', 'false');
    // Two frames: the sheet has to be laid out before the fold can be measured.
    requestAnimationFrame(() => requestAnimationFrame(updateCatchword));
    return true;
  };

  const hide = (): void => {
    shown = null;
    panel.classList.remove('is-visible', 'is-pinned', 'has-catchword');
    panel.setAttribute('aria-hidden', 'true');
    panel.removeAttribute('aria-modal');
    document.body.classList.remove('is-sheet-open');
  };

  /**
   * What happens when the pointer leaves both the register and the sheet:
   * back to the reader's place if they have one, otherwise the sheet goes down.
   */
  const settle = (): void => {
    if (pinned) {
      show(pinned);
    } else {
      hide();
    }
  };

  const scheduleSettle = (): void => {
    if (hoveredRow) return;
    cancelSettle();
    settleTimeout = setTimeout(() => {
      if (!hoveredRow) settle();
    }, PANEL_LINGER_DURATION);
  };

  const open = (at: Located, moveFocus: boolean): void => {
    cancelSettle();
    cancelHoverOpen();
    if (!show(at)) return;

    pinned = at;
    pinnedScrollTop = content?.scrollTop ?? 0;
    markRow(at);
    panel.classList.add('is-pinned');

    // Below the desktop breakpoint the sheet covers the leaf, so it behaves as
    // a modal: the page stops scrolling underneath and focus stays inside.
    if (!isDesktop) {
      document.body.classList.add('is-sheet-open');
      panel.setAttribute('aria-modal', 'true');
    }

    if (moveFocus) {
      restoreFocusTo = rowAt(at)?.querySelector<HTMLElement>('.register-trigger') ?? null;
      // After a frame: the sheet is still mid-transition out of `visibility:
      // hidden` when the click handler runs, and focus() on a hidden element
      // is a silent no-op.
      requestAnimationFrame(() => panel.focus({ preventScroll: true }));
    }
  };

  const closePanel = (returnFocus = true): void => {
    cancelSettle();
    cancelHoverOpen();
    markRow(null);
    pinned = null;
    pinnedScrollTop = 0;
    hide();

    if (returnFocus) restoreFocusTo?.focus({ preventScroll: true });
    restoreFocusTo = null;
  };

  /** Leaf to a sibling sheet, staying inside the same register. */
  const leaf = (step: number): void => {
    if (!pinned) return;
    const index = pinned.index + step;
    if (index < 0 || index >= countOf(pinned.kind)) return;
    open({ kind: pinned.kind, index }, false);
  };

  // ── Row triggers, delegated so re-rendered rows keep working ──
  for (const kind of Object.keys(REGISTER) as DetailKind[]) {
    const register = document.querySelector<HTMLElement>(`[data-register="${kind}"]`);
    if (!register) continue;

    const { attr } = REGISTER[kind];
    const locate = (target: EventTarget | null): Located | null => {
      const row = (target as HTMLElement | null)?.closest<HTMLElement>(`[${attr}]`);
      if (!row) return null;
      const index = Number(row.getAttribute(attr));
      return Number.isInteger(index) ? { kind, index } : null;
    };

    register.addEventListener(
      'mouseover',
      (e: MouseEvent) => {
        if (!isDesktop) return;
        const row = (e.target as HTMLElement).closest<HTMLElement>(`[${attr}]`);
        if (row === hoveredRow) return;
        hoveredRow = row;
        if (!row) return;

        const at = locate(row);
        if (!at) return;

        cancelSettle();
        cancelHoverOpen();

        // Hover always previews, pinned or not — otherwise the leaf goes inert
        // the moment anything is pinned. Once the sheet is up, swapping between
        // rows is immediate; raising it in the first place waits out the
        // pointer, so crossing five rows to reach the sixth sets only the sixth.
        if (panel.classList.contains('is-visible')) {
          show(at);
        } else {
          hoverTimeout = setTimeout(() => show(at), HOVER_OPEN_DELAY);
        }
      },
      { signal: ac.signal },
    );

    register.addEventListener(
      'mouseleave',
      () => {
        if (!isDesktop) return;
        hoveredRow = null;
        cancelHoverOpen();
        scheduleSettle();
      },
      { signal: ac.signal },
    );

    register.addEventListener(
      'click',
      (e: MouseEvent) => {
        const at = locate(e.target);
        if (!at) return;
        if (pinned && pinned.kind === at.kind && pinned.index === at.index) {
          closePanel();
        } else {
          open(at, true);
        }
      },
      { signal: ac.signal },
    );
  }

  // ── Sheet controls ──
  content?.addEventListener(
    'scroll',
    () => {
      updateCatchword();
      stashPinnedScroll();
    },
    { passive: true, signal: ac.signal },
  );
  window.addEventListener('resize', updateCatchword, { signal: ac.signal });

  prevBtn?.addEventListener('click', () => leaf(-1), { signal: ac.signal });
  nextBtn?.addEventListener('click', () => leaf(1), { signal: ac.signal });
  closeBtn?.addEventListener(
    'click',
    (e) => {
      e.stopPropagation();
      closePanel();
    },
    { signal: ac.signal },
  );

  // Moving onto the sheet cancels the settle, so a peek can be read; leaving it
  // starts the settle again and the reader lands back at their place.
  panel.addEventListener('mouseenter', () => isDesktop && cancelSettle(), { signal: ac.signal });
  panel.addEventListener('mouseleave', () => isDesktop && scheduleSettle(), { signal: ac.signal });

  // ── Click the bare table to put the sheet down (desktop only; below that
  //    the sheet covers the table and closes by its own mark) ──
  document.addEventListener(
    'click',
    (e: MouseEvent) => {
      if (!isDesktop || !panel.classList.contains('is-visible')) return;
      const target = e.target as HTMLElement;
      if (target.closest('.detail-panel')) return;
      if (target.closest('[data-experience], [data-project]')) return; // triggers swap, not close
      if (target.closest('.chat-fab, .chat-panel')) return;
      closePanel(false);
    },
    { signal: ac.signal },
  );

  // ── Keys: escape closes, arrows leaf, tab stays inside the modal sheet ──
  document.addEventListener(
    'keydown',
    (e: KeyboardEvent) => {
      if (!panel.classList.contains('is-visible')) return;

      if (e.key === 'Escape') {
        closePanel();
        return;
      }

      if (pinned && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        // Not while the reader is typing into the chat
        if ((e.target as HTMLElement | null)?.closest('input, textarea')) return;
        e.preventDefault();
        leaf(e.key === 'ArrowLeft' ? -1 : 1);
        return;
      }

      if (e.key === 'Tab' && pinned && !isDesktop) {
        const focusable = Array.from(panel.querySelectorAll<HTMLElement>('a[href], button:not([disabled])')).filter(
          (el) => el.offsetParent !== null,
        );
        if (!focusable.length) return;

        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement as HTMLElement | null;

        if (e.shiftKey && (active === first || active === panel)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    },
    { signal: ac.signal },
  );

  desktopMq.addEventListener(
    'change',
    (e) => {
      isDesktop = e.matches;
      hoveredRow = null;
      closePanel(false);
    },
    { signal: ac.signal },
  );

  return () => ac.abort();
}
