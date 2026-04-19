import { escUrl } from '../utils';

type DetailKind = 'experience' | 'project';

export function initDetailPanel(): () => void {
  const panel = document.querySelector<HTMLElement>('[data-detail-panel]');
  const closeBtn = document.querySelector<HTMLButtonElement>('[data-panel-close]');
  const experienceList = document.querySelector<HTMLElement>('.experience-list');
  const columnWrap = document.querySelector<HTMLElement>('.column-wrap');

  if (!panel) return () => {};

  const ac = new AbortController();

  // Experience block fields
  const panelTitle = panel.querySelector<HTMLElement>('[data-panel-title]');
  const panelCompany = panel.querySelector<HTMLElement>('[data-panel-company]');
  const panelDuration = panel.querySelector<HTMLElement>('[data-panel-duration]');
  const panelDescription = panel.querySelector<HTMLElement>('[data-panel-description]');
  const panelResponsibilities = panel.querySelector<HTMLUListElement>(
    '[data-panel-responsibilities]',
  );
  const panelTech = panel.querySelector<HTMLElement>('[data-panel-tech]');
  const panelLink = panel.querySelector<HTMLAnchorElement>('[data-panel-link]');

  // Project block fields
  const panelProjectNum = panel.querySelector<HTMLElement>('[data-panel-project-num]');
  const panelProjectTitle = panel.querySelector<HTMLElement>('[data-panel-project-title]');
  const panelProjectTags = panel.querySelector<HTMLElement>('[data-panel-project-tags]');
  const panelProjectDescriptions = panel.querySelector<HTMLElement>(
    '[data-panel-project-descriptions]',
  );
  const panelProjectHighlightsTitle = panel.querySelector<HTMLElement>(
    '[data-panel-project-highlights-title]',
  );
  const panelProjectHighlights = panel.querySelector<HTMLUListElement>(
    '[data-panel-project-highlights]',
  );
  const panelProjectTech = panel.querySelector<HTMLUListElement>('[data-panel-project-tech]');
  const panelProjectExtra = panel.querySelector<HTMLElement>('[data-panel-project-extra]');
  const panelProjectLinks = panel.querySelector<HTMLElement>('[data-panel-project-links]');
  const panelProjectNote = panel.querySelector<HTMLElement>('[data-panel-project-note]');

  let pinnedItem: HTMLElement | null = null;
  let hoveredItem: HTMLElement | null = null;
  const desktopMq = window.matchMedia('(min-width: 1024px)');
  let isDesktop = desktopMq.matches;
  let hideTimeout: ReturnType<typeof setTimeout> | null = null;

  const PANEL_LINGER_DURATION = 1000;

  const clearHideTimeout = (): void => {
    if (hideTimeout) {
      clearTimeout(hideTimeout);
      hideTimeout = null;
    }
  };

  const updateExperiencePanel = (item: HTMLElement): void => {
    const detail = item.querySelector('.experience-detail-content');
    if (!detail) return;

    const title = detail.querySelector('[data-title]')?.textContent || '';
    const company = detail.querySelector('[data-company]')?.textContent || '';
    const duration = detail.querySelector('[data-duration]')?.textContent || '';
    const description = detail.querySelector('[data-description]')?.textContent || '';
    const website = detail.querySelector('[data-website]')?.textContent || '';
    const tech = detail.querySelector('[data-tech]')?.textContent || '';
    const responsibilities = detail.querySelector('[data-responsibilities]');

    if (panelTitle) panelTitle.textContent = title;
    if (panelCompany) panelCompany.textContent = company;
    if (panelDuration) panelDuration.textContent = duration;
    if (panelDescription) panelDescription.textContent = description;
    if (panelTech) panelTech.textContent = tech;

    if (panelLink) {
      panelLink.href = escUrl(website);
      panelLink.style.display = website ? 'inline-flex' : 'none';
    }

    if (panelResponsibilities && responsibilities) {
      panelResponsibilities.innerHTML = responsibilities.innerHTML;
    }
  };

  const updateProjectPanel = (article: HTMLElement): void => {
    const section = article.closest<HTMLElement>('.section-project');
    if (!section) return;

    const num = article.querySelector('.project-num')?.textContent || '';
    const title = article.querySelector('.project-title')?.textContent || '';
    const tagsHtml = article.querySelector('.project-tags')?.innerHTML || '';

    const descriptions = Array.from(article.querySelectorAll<HTMLElement>('.project-description'))
      .map((el) => `<p>${el.innerHTML}</p>`)
      .join('');

    const highlightsTitle =
      article.querySelector('.project-highlights-title')?.textContent || 'Key Highlights';
    const highlightsHtml = article.querySelector('.project-highlights-list')?.innerHTML || '';

    // Tech stack from the hidden .project-meta sidebar
    const techItems = section.querySelectorAll<HTMLElement>('.project-tech-list li');
    const techHtml = Array.from(techItems)
      .map((li) => `<li>${li.textContent}</li>`)
      .join('');

    // Links: collected from both sidebar and mobile meta (desktop sidebar is hidden via CSS but still in DOM)
    const linkEls = section.querySelectorAll<HTMLAnchorElement>('.project-meta-links .project-link');
    const linksHtml = Array.from(linkEls)
      .map((a) => a.outerHTML)
      .join('');

    const note = section.querySelector('.project-meta-note')?.textContent || '';

    // Extra meta: any .project-meta-section whose label isn't "Tech Stack"
    const extraSections = Array.from(
      section.querySelectorAll<HTMLElement>('.project-meta-section'),
    ).filter((el) => {
      const label = el.querySelector('.project-meta-label')?.textContent?.trim().toLowerCase();
      return label && label !== 'tech stack';
    });
    const extraHtml = extraSections
      .map(
        (el) =>
          `<div class="panel-project-extra-section">${el.innerHTML}</div>`,
      )
      .join('');

    if (panelProjectNum) panelProjectNum.textContent = num;
    if (panelProjectTitle) panelProjectTitle.textContent = title;
    if (panelProjectTags) panelProjectTags.innerHTML = tagsHtml;
    if (panelProjectDescriptions) panelProjectDescriptions.innerHTML = descriptions;
    if (panelProjectHighlightsTitle) panelProjectHighlightsTitle.textContent = highlightsTitle;
    if (panelProjectHighlights) panelProjectHighlights.innerHTML = highlightsHtml;
    if (panelProjectTech) panelProjectTech.innerHTML = techHtml;
    if (panelProjectExtra) panelProjectExtra.innerHTML = extraHtml;
    if (panelProjectLinks) panelProjectLinks.innerHTML = linksHtml;
    if (panelProjectNote) panelProjectNote.textContent = note;
  };

  const showPanel = (item: HTMLElement, kind: DetailKind): void => {
    clearHideTimeout();
    panel.setAttribute('data-detail-kind', kind);
    if (kind === 'experience') {
      updateExperiencePanel(item);
    } else {
      updateProjectPanel(item);
    }
    panel.classList.add('is-visible');
    panel.setAttribute('aria-hidden', 'false');
  };

  const scheduleHidePanel = (): void => {
    if (pinnedItem || hoveredItem) return;
    clearHideTimeout();
    hideTimeout = setTimeout(() => {
      if (!pinnedItem && !hoveredItem) {
        panel.classList.remove('is-visible');
        panel.setAttribute('aria-hidden', 'true');
      }
    }, PANEL_LINGER_DURATION);
  };

  const pinPanel = (item: HTMLElement, kind: DetailKind): void => {
    clearHideTimeout();

    if (pinnedItem && pinnedItem !== item) {
      pinnedItem.classList.remove('is-active');
    }

    if (pinnedItem === item) {
      pinnedItem.classList.remove('is-active');
      pinnedItem = null;
      panel.classList.remove('is-pinned');
      scheduleHidePanel();
    } else {
      pinnedItem = item;
      item.classList.add('is-active');
      panel.classList.add('is-pinned');
      showPanel(item, kind);
    }
  };

  const closePanel = (): void => {
    clearHideTimeout();
    if (pinnedItem) {
      pinnedItem.classList.remove('is-active');
      pinnedItem = null;
    }
    panel.classList.remove('is-visible', 'is-pinned');
    panel.setAttribute('aria-hidden', 'true');
  };

  // Build accordion sections with DOM APIs so text with <, >, or & stays literal.
  // responsibilities.innerHTML is a live subtree (already renderer-escaped <li>s), not
  // a text round-trip, so copying it is safe.
  const generateAccordion = (item: HTMLElement): HTMLElement | null => {
    const detail = item.querySelector('.experience-detail-content');
    if (!detail) return null;

    const description = detail.querySelector('[data-description]')?.textContent || '';
    const website = detail.querySelector('[data-website]')?.textContent || '';
    const tech = detail.querySelector('[data-tech]')?.textContent || '';
    const responsibilities = detail.querySelector('[data-responsibilities]');

    const accordion = document.createElement('div');
    accordion.className = 'experience-accordion';

    const makeSection = (): HTMLDivElement => {
      const s = document.createElement('div');
      s.className = 'experience-accordion-section';
      return s;
    };

    if (description) {
      const s = makeSection();
      const p = document.createElement('p');
      p.className = 'experience-accordion-description';
      p.textContent = description;
      s.append(p);
      accordion.append(s);
    }

    {
      const s = makeSection();
      const h = document.createElement('h4');
      h.className = 'experience-accordion-title';
      h.textContent = 'Responsibilities';
      const ul = document.createElement('ul');
      ul.className = 'experience-accordion-list';
      if (responsibilities) ul.innerHTML = responsibilities.innerHTML;
      s.append(h, ul);
      accordion.append(s);
    }

    {
      const s = makeSection();
      const h = document.createElement('h4');
      h.className = 'experience-accordion-title';
      h.textContent = 'Tech Stack';
      const p = document.createElement('p');
      p.className = 'experience-accordion-content';
      p.textContent = tech;
      s.append(h, p);
      accordion.append(s);
    }

    if (website) {
      const s = makeSection();
      const a = document.createElement('a');
      a.href = escUrl(website);
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.className = 'experience-accordion-link';
      a.append(document.createTextNode('Visit Company '));
      a.insertAdjacentHTML(
        'beforeend',
        '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6M15 3h6v6M10 14L21 3"/></svg>',
      );
      s.append(a);
      accordion.append(s);
    }

    return accordion;
  };

  const toggleAccordion = (item: HTMLElement): void => {
    if (!experienceList) return;
    const isExpanded = item.classList.contains('is-expanded');

    experienceList.querySelectorAll<HTMLElement>('[data-experience]').forEach((other) => {
      if (other !== item && other.classList.contains('is-expanded')) {
        other.classList.remove('is-expanded');
        other.querySelector('.experience-accordion')?.remove();
      }
    });

    if (isExpanded) {
      item.classList.remove('is-expanded');
      item.querySelector('.experience-accordion')?.remove();
    } else {
      item.classList.add('is-expanded');
      if (!item.querySelector('.experience-accordion')) {
        const acc = generateAccordion(item);
        if (acc) item.appendChild(acc);
      }
    }
  };

  // ── Experience triggers ──
  if (experienceList) {
    const onExpMouseover = (e: MouseEvent): void => {
      if (!isDesktop) return;
      const item = (e.target as HTMLElement).closest<HTMLElement>('[data-experience]');
      if (item === hoveredItem) return;
      hoveredItem = item;
      if (item) {
        clearHideTimeout();
        if (!pinnedItem) showPanel(item, 'experience');
      }
    };

    const onExpMouseleave = (): void => {
      if (!isDesktop) return;
      hoveredItem = null;
      scheduleHidePanel();
    };

    const onExpClick = (e: MouseEvent): void => {
      const item = (e.target as HTMLElement).closest<HTMLElement>('[data-experience]');
      if (!item) return;
      if (isDesktop) {
        pinPanel(item, 'experience');
      } else {
        toggleAccordion(item);
      }
    };

    experienceList.addEventListener('mouseover', onExpMouseover, { signal: ac.signal });
    experienceList.addEventListener('mouseleave', onExpMouseleave, { signal: ac.signal });
    experienceList.addEventListener('click', onExpClick, { signal: ac.signal });
  }

  // ── Project triggers (desktop click-only; mobile keeps its accordion) ──
  if (columnWrap) {
    const onProjClick = (e: MouseEvent): void => {
      if (!isDesktop) return;
      const target = e.target as HTMLElement;
      if (target.closest('a')) return; // let links in the summary breathe if added later
      const article = target.closest<HTMLElement>('.project-article');
      if (!article) return;
      pinPanel(article, 'project');
    };

    columnWrap.addEventListener('click', onProjClick, { signal: ac.signal });
  }

  // ── Panel hover keeps it open ──
  const onPanelEnter = (): void => {
    if (isDesktop) clearHideTimeout();
  };
  const onPanelLeave = (): void => {
    if (isDesktop && !pinnedItem) scheduleHidePanel();
  };
  panel.addEventListener('mouseenter', onPanelEnter, { signal: ac.signal });
  panel.addEventListener('mouseleave', onPanelLeave, { signal: ac.signal });

  closeBtn?.addEventListener(
    'click',
    (e) => {
      e.stopPropagation();
      closePanel();
    },
    { signal: ac.signal },
  );

  // ── Outside-click dismiss ──
  // Click on empty painting/plate (not a trigger, not the panel itself) closes.
  const onDocumentClick = (e: MouseEvent): void => {
    if (!isDesktop) return;
    if (!panel.classList.contains('is-visible') && !panel.classList.contains('is-pinned')) return;

    const target = e.target as HTMLElement;
    if (target.closest('.detail-panel')) return; // clicks inside the panel
    if (target.closest('[data-experience]')) return; // triggers swap, not close
    if (target.closest('.section-project .project-article')) return; // project triggers swap
    if (target.closest('.menu-trigger')) return; // menu stays interactive
    if (target.closest('.chat-fab, .chat-panel')) return; // chat stays interactive

    closePanel();
  };
  document.addEventListener('click', onDocumentClick, { signal: ac.signal });

  // ── Escape to close ──
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && (panel.classList.contains('is-visible') || panel.classList.contains('is-pinned'))) {
      closePanel();
    }
  };
  document.addEventListener('keydown', onKeyDown, { signal: ac.signal });

  // ── Region-based auto-dismiss ──
  // When the user scrolls into a different region than the pinned item's
  // region, close the panel. Projects collapse into one logical region.
  const regionFor = (el: Element): string | null => {
    const section = el.closest<HTMLElement>('section[id]');
    if (!section) return null;
    const id = section.id;
    if (id.startsWith('project-') || id === 'projects') return 'projects';
    return id; // 'hero', 'experience', 'skills', 'contact'
  };

  let activeRegion: string | null = null;

  const regionSections: HTMLElement[] = [
    ...Array.from(document.querySelectorAll<HTMLElement>('#hero, #experience, #skills, #projects, #contact')),
    ...Array.from(document.querySelectorAll<HTMLElement>('[id^="project-"]')),
  ];

  const regionObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const section = entry.target as HTMLElement;
        const next = section.id.startsWith('project-') ? 'projects' : section.id;
        if (next === activeRegion) continue;
        activeRegion = next;

        if (pinnedItem) {
          const pinnedRegion = regionFor(pinnedItem);
          if (pinnedRegion && pinnedRegion !== activeRegion) {
            closePanel();
          }
        }
      }
    },
    { root: null, rootMargin: '-50% 0px -50% 0px', threshold: 0 },
  );

  for (const section of regionSections) regionObserver.observe(section);

  const onBreakpointChange = (e: MediaQueryListEvent): void => {
    isDesktop = e.matches;
    clearHideTimeout();
    hoveredItem = null;
    closePanel();
    experienceList
      ?.querySelectorAll<HTMLElement>('[data-experience]')
      .forEach((item) => {
        item.classList.remove('is-expanded', 'is-active');
        item.querySelector('.experience-accordion')?.remove();
      });
  };

  desktopMq.addEventListener('change', onBreakpointChange, { signal: ac.signal });

  return () => {
    ac.abort();
    regionObserver.disconnect();
  };
}
