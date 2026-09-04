/**
 * Renderers
 *
 * Sets the leaf from the content bundle. The markup in index.html is the same
 * shape and holds the last-known content, so a failed fetch leaves a complete
 * sheet standing rather than an empty one.
 */

import { escUrl, inlineNodes } from '../utils';
import { setExperiences, setProjects } from './store';
import type {
  BioData,
  ContentRow,
  EducationData,
  ExperienceData,
  LinkData,
  PortfolioBundle,
  ProjectData,
  SkillData,
} from './types';

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

// ── The head ──

function renderHead(bio: BioData, education: EducationData): void {
  const nameEl = document.querySelector('.leaf-name');
  const roleEl = document.querySelector('.leaf-role');
  const blurbEl = document.querySelector('.leaf-blurb');
  const standingEl = document.querySelector('.leaf-standing');

  if (nameEl) {
    nameEl.replaceChildren(document.createTextNode(`${bio.name} `), el('span', 'leaf-name-last', bio.lastName));
  }
  if (roleEl) roleEl.textContent = bio.title;

  // The sheet takes the opening line only. The rest of the bio is the chat's
  // to tell — on one leaf, a second paragraph costs a row of work.
  if (blurbEl && bio.blurb.length) blurbEl.replaceChildren(...inlineNodes(bio.blurb[0]));

  if (standingEl) {
    standingEl.replaceChildren(
      el('strong', undefined, education.degree),
      document.createTextNode(', '),
      el('em', undefined, education.institution),
      document.createTextNode(` (${education.year})`),
    );
  }
}

// ── The register ──

function registerRow(mark: string, title: string, sub: string, attr: string, index: number): HTMLLIElement {
  const row = el('li', 'register-row');
  row.setAttribute(attr, String(index));

  const trigger = el('button', 'register-trigger');
  trigger.type = 'button';

  const body = el('span', 'register-body');
  body.append(el('span', 'row-title', title), el('span', 'row-sub', sub));
  trigger.append(el('span', 'register-mark', mark), body);

  row.append(trigger);
  return row;
}

/**
 * The register mark is a mark, not the full span: the start year, with a
 * trailing en dash where the role is still running. The exact duration is one
 * click away in the panel, and a single line per entry keeps the chronology
 * aligned on one spine instead of wrapping into a paragraph.
 */
function chronologyMark(year: string): string {
  const start = year.match(/\d{4}/)?.[0];
  if (!start) return year;
  return /present|current/i.test(year) ? `${start}–` : start;
}

function renderChronology(items: ContentRow<ExperienceData>[]): void {
  const list = document.querySelector('[data-register="experience"]');
  if (!list) return;

  // Rows first, store second: a malformed record throws while the rows are
  // being built, and at that point neither the store nor the register has
  // moved, so the panel keeps reading the list the rows on the page came from.
  const rows = items.map(({ data }, i) =>
    registerRow(chronologyMark(data.year), data.title, data.company, 'data-experience', i),
  );
  setExperiences(items.map((i) => i.data));
  list.replaceChildren(...rows);
}

function renderProjects(items: ContentRow<ProjectData>[]): void {
  const list = document.querySelector('[data-register="project"]');
  if (!list) return;

  const rows = items.map(({ data }, i) =>
    registerRow(`Fig. ${data.num}`, data.title, data.tags.join(' · '), 'data-project', i),
  );
  setProjects(items.map((i) => i.data));
  list.replaceChildren(...rows);
}

// ── Technologies ──

/** Tier drives the order the names are set in; it is no longer a heading. */
const TIER_ORDER: SkillData['tier'][] = ['primary', 'extended', 'familiar'];

function renderTechnologies(items: ContentRow<SkillData>[]): void {
  const run = document.querySelector('[data-technologies]');
  if (!run) return;

  const ordered = [...items].sort((a, b) => TIER_ORDER.indexOf(a.data.tier) - TIER_ORDER.indexOf(b.data.tier));

  // Separators are drawn by CSS, so the run reads as a list of names rather
  // than a string of middots. The whitespace between spans is load-bearing:
  // it is the only place the run is allowed to break.
  run.replaceChildren(
    ...ordered.flatMap(({ data }, i) =>
      i === 0 ? [el('span', undefined, data.name)] : [document.createTextNode(' '), el('span', undefined, data.name)],
    ),
  );
}

// ── The foot ──

function renderFoot(links: LinkData): void {
  const foot = document.querySelector('.foot-links');
  if (!foot) return;

  const anchor = (href: string, label: string): HTMLAnchorElement => {
    const a = el('a', undefined, label);
    a.href = escUrl(href);
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    return a;
  };

  const email = el('button', 'foot-email', links.email);
  email.type = 'button';
  email.setAttribute('data-copy-email', links.email);

  const sep = (): HTMLSpanElement => el('span', 'foot-sep', '/');

  foot.replaceChildren(
    anchor(links.github, 'github'),
    sep(),
    anchor(links.linkedin, 'linkedin'),
    sep(),
    anchor(links.resumePath, 'resume'),
    sep(),
    email,
  );
}

// ── Public API ──

export function renderAllContent(bundle: PortfolioBundle): void {
  if (bundle.bio.length && bundle.education.length) {
    renderHead(bundle.bio[0].data, bundle.education[0].data);
  }
  if (bundle.link.length) renderFoot(bundle.link[0].data);
  if (bundle.experience.length) renderChronology(bundle.experience);
  if (bundle.skill.length) renderTechnologies(bundle.skill);
  if (bundle.project.length) renderProjects(bundle.project);
  // contact + hobby are chat-side content; the leaf's foot is set from `link`

  // The register's rows are new elements now; anything holding one (the
  // detail panel's manicule, its hovered row) re-finds it on this.
  window.dispatchEvent(new CustomEvent('contentrendered'));
}
