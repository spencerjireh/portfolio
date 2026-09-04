/**
 * The record — one markup, two presentations.
 *
 * Every row on the leaf opens into this one block. On the table (>= 1024px) it
 * is the PLATE LEGEND: the rose is lifted off the press table and the record is
 * set in bone type where the plate stood. Below that breakpoint there is no
 * table to print on — the leaf covers it and there is no hover — so the same
 * markup stays the second sheet it has always been, a full bone leaf from the
 * foot behaving as a modal.
 *
 * Both are driven from here, and deliberately so: they carry the same fields
 * from the same store, so a second module would be the same code with a
 * different stylesheet and one more place for the two to drift apart. What
 * actually differs between them is three custom properties and some geometry,
 * and that lives in css/layout.css.
 *
 * The legend carries no plate line of its own. The rose's caption names the
 * specimen while the specimen is on the table; once a record replaces it there
 * is no specimen out there to name, so both the caption and the botanical
 * apparatus go with it and the record gets the void to itself.
 *
 * The rose is told what is on the table through a `recordchange` event rather
 * than a direct call. Everything three.js is behind a dynamic import, and the
 * legend has to set whether or not that import ever lands.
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
import { escUrl, inlineNodes, TABLE_QUERY } from '../utils';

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
 * What the plate reports to the rose, so the specimen can be restruck for the
 * record on the table. Dispatched on window rather than wired directly:
 * everything three.js is behind a dynamic import, and the legend must set with
 * or without it. See js/webgl/boot.ts.
 */
export type RecordState = 'preview' | 'pinned' | 'closed';

export interface RecordChangeDetail {
  kind: DetailKind | null;
  index: number | null;
  state: RecordState;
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
  const desktopMq = window.matchMedia(TABLE_QUERY);
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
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
  /**
   * A row clicked before its record had landed. The register is bound against
   * the static markup before the baked bundle is parsed, so a click in that
   * window has nothing to fill the sheet with; it is honoured on the
   * `contentrendered` that brings the record in rather than dropped.
   */
  let pendingOpen: Located | null = null;
  /** The record the running dissolve will land on; see dissolveTo. */
  let pendingRecord: Located | null = null;
  /**
   * What is actually printed on the sheet right now. Distinct from `shown`,
   * which is what the sheet is *heading for* — during a dissolve they differ,
   * and the gap between them is what tells the re-form whether it is finished
   * or whether another record arrived while it was running.
   */
  let sheetRecord: Located | null = null;
  /** True while the running erode is a departure rather than a swap. */
  let closingAfterErode = false;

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

    // A link row with a label but no destination (a draft entry) would print as
    // a live link that opens this page again in a new tab, and take a tab stop
    // in the focus trap for it. Only set the ones that go somewhere.
    const links = data.links
      .map((link) => ({ ...link, url: link.url?.trim() ?? '' }))
      .filter((link) => link.url && escUrl(link.url) !== '#');
    panelProjectLinks?.replaceChildren(
      ...links.map((link) => {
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

  /** The typed record behind a row, or undefined while the CMS is still landing. */
  const recordAt = ({ kind, index }: Located): ExperienceData | ProjectData | undefined =>
    kind === 'experience' ? getExperience(index) : getProject(index);

  /** Fills the sheet; false when the record has not loaded, leaving the row inert. */
  const fill = (at: Located): boolean => {
    const data = recordAt(at);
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

  /**
   * Tell the table which record is up, so the plate can be lifted and the
   * specimen restruck for it. Fires on every state change including the close,
   * where a null record means "put the plate back".
   */
  const announce = (at: Located | null, state: RecordState): void => {
    window.dispatchEvent(
      new CustomEvent<RecordChangeDetail>('recordchange', {
        detail: { kind: at?.kind ?? null, index: at?.index ?? null, state },
      }),
    );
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

  /**
   * Set the record on the sheet, at whatever moment the caller has chosen.
   * Everything that has to happen together — the fields, the scroll position,
   * the fold measurement — happens here, so a dissolve can defer the whole
   * group to its trough rather than letting the fill and the measure drift
   * apart by a phase.
   */
  const applyRecord = (at: Located): void => {
    fill(at);
    sheetRecord = at;
    // Returning to the pinned record returns to where the reader left it;
    // anything else opens at the top.
    if (content) content.scrollTop = same(at, pinned) ? pinnedScrollTop : 0;
    // Two frames: the sheet has to be laid out before the fold can be measured.
    requestAnimationFrame(() => requestAnimationFrame(updateCatchword));
  };

  /**
   * Take the record out through the screen and bring the next one back.
   *
   * Coalescing, not queueing: a record arriving mid-dissolve replaces the
   * pending one and lets the running animation finish. Restarting instead
   * would mean a reader dragging down the register sets off a train of
   * dissolves that outlives the pointer, each one re-eroding type that is
   * already eroded.
   */
  const startErode = (): void => {
    // Already on its way down: the trough will pick up whatever the newest
    // target is. Already coming back up: let it land, and the re-form's own end
    // will start the next cycle — cutting back to eroding mid-re-form would
    // restart the animation from ink 1 and flash the type to full strength.
    if (panel.classList.contains('is-dissolving')) return;
    panel.classList.add('is-dissolving', 'is-eroding');
  };

  /** Cancel a close that has not finished eroding, so a record can claim it. */
  const cancelClosing = (): void => {
    closingAfterErode = false;
    panel.classList.remove('is-closing');
  };

  const dissolveTo = (at: Located): void => {
    cancelClosing();
    pendingRecord = at;
    startErode();
  };

  /** Raising the legend: it arrives as dots and resolves. No fade, no slide. */
  const dissolveIn = (): void => {
    cancelClosing();
    panel.classList.add('is-dissolving', 'is-reforming');
  };

  /** Put the type back to crisp, whatever stage the dissolve had reached. */
  const resetDissolve = (): void => {
    pendingRecord = null;
    closingAfterErode = false;
    panel.classList.remove('is-dissolving', 'is-eroding', 'is-reforming', 'is-closing');
  };

  panel.addEventListener(
    'animationend',
    (e: AnimationEvent) => {
      if (e.target !== panel) return;

      if (e.animationName === 'legend-erode') {
        // The trough of a CLOSE: there is no record coming back, so the sheet
        // goes down here rather than re-forming.
        if (closingAfterErode) {
          hideNow();
          return;
        }

        // The trough. Swap to whatever the newest target is, not the one that
        // started the dissolve.
        const target = pendingRecord;
        pendingRecord = null;
        if (target) applyRecord(target);
        panel.classList.remove('is-eroding');
        panel.classList.add('is-reforming');
        return;
      }

      if (e.animationName === 'legend-reform') {
        // A close issued mid-re-form: dismiss() could not start the erode over
        // a running dissolve, so the finished re-form turns into the departure
        // here, and the erode's own end takes the sheet down.
        if (closingAfterErode) {
          panel.classList.remove('is-reforming');
          panel.classList.add('is-eroding');
          return;
        }

        // A record that arrived while this one was re-forming would otherwise
        // be dropped here: resetDissolve clears the pending target, and `shown`
        // was already advanced to it, so the sheet would sit on the wrong
        // record with no event left to correct it. Go round again instead.
        if (shown && !same(shown, sheetRecord)) {
          pendingRecord = shown;
          panel.classList.remove('is-reforming');
          panel.classList.add('is-eroding');
          return;
        }
        resetDissolve();
      }
    },
    { signal: ac.signal },
  );

  /** Put a record on the sheet. Returns false if it has not loaded. */
  const show = (at: Located): boolean => {
    // A reader coming back mid-close claims the sheet before it can go down.
    // This has to precede the `same` check: on the way out `shown` is still the
    // record, so returning to that very row would otherwise report success and
    // then let the close finish underneath it.
    cancelClosing();

    if (same(shown, at)) return true;
    // Checked before committing, because a dissolve defers the fill and cannot
    // report back that the record was never there.
    if (!recordAt(at)) return false;

    stashPinnedScroll();
    const wasVisible = panel.classList.contains('is-visible');
    shown = at;

    // On the table every arrival and departure goes through the screen — the
    // legend is type printed there, and print neither slides nor fades in. It
    // is set. Below the desktop breakpoint the record is a modal sheet on
    // paper, so it keeps the sheet's own rise.
    const screened = isDesktop && !reducedMotion.matches;

    if (screened && wasVisible) {
      dissolveTo(at);
    } else {
      resetDissolve();
      applyRecord(at);
    }

    panel.classList.add('is-visible');
    panel.setAttribute('aria-hidden', 'false');

    // Raising it: the record resolves out of the screen. Started after
    // is-visible so the animation runs on a painted element.
    if (screened && !wasVisible) dissolveIn();
    return true;
  };

  /** The sheet actually going down. Everything visual is already finished. */
  const hideNow = (): void => {
    shown = null;
    // A dissolve interrupted by a close would otherwise leave the type masked
    // and half-transparent, waiting for an animationend that is never coming.
    resetDissolve();
    panel.classList.remove('is-visible', 'is-pinned', 'has-catchword');
    panel.setAttribute('aria-hidden', 'true');
    panel.removeAttribute('aria-modal');
    document.body.classList.remove('is-sheet-open');
  };

  /**
   * Put the sheet down. On the table it erodes through the screen first, and
   * the plate is told to come back at the START of that rather than the end —
   * so the ink returning to the rose and the ink leaving the type are one
   * exchange rather than two events with a dead beat between them.
   */
  const dismiss = (): void => {
    announce(null, 'closed');

    if (isDesktop && !reducedMotion.matches && panel.classList.contains('is-visible')) {
      pendingRecord = null;
      closingAfterErode = true;
      panel.classList.add('is-closing');
      startErode();
      return;
    }

    hideNow();
  };

  /**
   * What happens when the pointer leaves both the register and the sheet:
   * back to the reader's place if they have one, otherwise the sheet goes down.
   */
  const settle = (): void => {
    if (pinned) {
      if (show(pinned)) {
        announce(pinned, 'pinned');
      } else {
        // The pin points at a record that is no longer in the store (the live
        // CMS shrank the register under it). Returning silently would leave
        // the previewed record up and the plate lifted with nothing to bring
        // it back; put the sheet down and let go of the place.
        closePanel(false);
      }
    } else {
      dismiss();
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
    if (!show(at)) {
      // Not loaded yet, rather than not there: hold the click until the
      // bundle lands. A record that never arrives is let go of on close.
      if (!recordAt(at)) pendingOpen = at;
      return;
    }
    pendingOpen = null;

    // A new place opens at its head. Returning to the same place keeps the
    // offset show() just stashed; reading scrollTop here would capture the
    // PREVIOUS record's, since on the table applyRecord is deferred to the
    // dissolve's trough.
    if (!same(pinned, at)) pinnedScrollTop = 0;
    pinned = at;
    markRow(at);
    panel.classList.add('is-pinned');
    announce(at, 'pinned');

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
    pendingOpen = null;

    // The trigger that opened the sheet may have been replaced since: the live
    // CMS re-sets every register row, and focus() on a detached node is a
    // silent no-op that drops the keyboard reader onto <body>. Resolve the
    // pinned row's current trigger before the pin is let go of.
    const focusTarget = restoreFocusTo?.isConnected
      ? restoreFocusTo
      : pinned
        ? (rowAt(pinned)?.querySelector<HTMLElement>('.register-trigger') ?? null)
        : null;

    markRow(null);
    pinned = null;
    pinnedScrollTop = 0;
    dismiss();

    if (returnFocus) focusTarget?.focus({ preventScroll: true });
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

        // Hovering back onto the pinned row is not a peek at it — the reader is
        // already there, so the table is told to hold rather than to preview.
        const preview = (): void => {
          if (show(at)) announce(at, same(at, pinned) ? 'pinned' : 'preview');
        };

        // Hover always previews, pinned or not — otherwise the leaf goes inert
        // the moment anything is pinned. Once the sheet is up, swapping between
        // rows is immediate; raising it in the first place waits out the
        // pointer, so crossing five rows to reach the sixth sets only the sixth.
        if (panel.classList.contains('is-visible')) {
          preview();
        } else {
          hoverTimeout = setTimeout(preview, HOVER_OPEN_DELAY);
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

  // Moving onto the record cancels the settle, so a peek can be read; leaving
  // it starts the settle again and the reader lands back at their place.
  //
  // mouseenter/mouseleave would be the natural pair and were what this used to
  // use, but they fire on the panel's BOX -- and on the table that box spans
  // the whole void while being pointer-transparent, so only the type inside it
  // takes events at all. mouseover/mouseout bubble up from that type, which is
  // exactly the region that should hold the reader's place. Bare table is not.
  panel.addEventListener(
    'mouseover',
    () => {
      if (isDesktop) cancelSettle();
    },
    { signal: ac.signal },
  );
  panel.addEventListener(
    'mouseout',
    (e: MouseEvent) => {
      if (!isDesktop) return;
      // Crossing between two elements inside the legend is not leaving it.
      // relatedTarget is null when the pointer leaves the window entirely,
      // which is a leave.
      if (panel.contains(e.relatedTarget as Node | null)) return;
      scheduleSettle();
    },
    { signal: ac.signal },
  );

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

  // The store was re-set under the sheet: the register's rows are new elements
  // and the records behind them may have changed shape or count. The old
  // hovered row is let go of, a held click is honoured, a pin whose record is
  // gone is released (plate back, manicule off), and whatever is on the sheet
  // is re-set from the new store so the body, the arrows and the running head
  // index the same list.
  window.addEventListener(
    'contentrendered',
    () => {
      hoveredRow = null;

      if (pendingOpen && recordAt(pendingOpen)) {
        const at = pendingOpen;
        pendingOpen = null;
        open(at, true);
        return;
      }

      if (pinned && !recordAt(pinned)) {
        closePanel(false);
        return;
      }

      markRow(pinned);
      if (restoreFocusTo && pinned) {
        restoreFocusTo = rowAt(pinned)?.querySelector<HTMLElement>('.register-trigger') ?? restoreFocusTo;
      }

      if (!panel.classList.contains('is-visible')) return;

      if (shown && recordAt(shown)) {
        // Same record, possibly a new body: re-set it in place. Not while a
        // dissolve is running -- its trough fills from the store anyway.
        if (!panel.classList.contains('is-dissolving')) {
          fill(shown);
          sheetRecord = shown;
          requestAnimationFrame(() => requestAnimationFrame(updateCatchword));
        }
      } else if (pinned) {
        // The previewed row is gone; fall back to the reader's place.
        shown = null;
        if (show(pinned)) announce(pinned, 'pinned');
      } else {
        dismiss();
      }
    },
    { signal: ac.signal },
  );

  return () => ac.abort();
}
