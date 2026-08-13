/**
 * Content store
 *
 * The leaf shows a one-line entry per record; the detail sheet shows the rest.
 * Rather than stash the rest in hidden DOM and scrape it back out, the
 * renderer parks the typed records here and the panel reads them by index.
 * Register rows carry that index in data-experience / data-project.
 */

import type { ExperienceData, ProjectData } from './types';

export type DetailKind = 'experience' | 'project';

const experiences: ExperienceData[] = [];
const projects: ProjectData[] = [];

export function setExperiences(items: ExperienceData[]): void {
  experiences.length = 0;
  experiences.push(...items);
}

export function setProjects(items: ProjectData[]): void {
  projects.length = 0;
  projects.push(...items);
}

export function getExperience(index: number): ExperienceData | undefined {
  return experiences[index];
}

export function getProject(index: number): ProjectData | undefined {
  return projects[index];
}

/** How many sheets the register holds — the denominator in the running head. */
export function countOf(kind: DetailKind): number {
  return kind === 'experience' ? experiences.length : projects.length;
}
