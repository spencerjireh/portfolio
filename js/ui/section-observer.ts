/**
 * Section Observer
 * Tracks which page region the viewport center is in and broadcasts it as a
 * 'sectionchange' CustomEvent {region}. Injected project sections collapse
 * into the single 'projects' region. Consumed by the scene controller
 * (per-section rose k) and the detail panel (region-based auto-dismiss).
 *
 * Must init after renderAllContent so injected project sections are observed.
 */

export function initSectionObserver(): () => void {
  const sections: HTMLElement[] = [
    ...Array.from(document.querySelectorAll<HTMLElement>('#hero, #experience, #skills, #projects, #contact')),
    ...Array.from(document.querySelectorAll<HTMLElement>('[id^="project-"]')),
  ];

  let activeRegion: string | null = null;

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const section = entry.target as HTMLElement;
        const next = section.id.startsWith('project-') ? 'projects' : section.id;
        if (next === activeRegion) continue;
        activeRegion = next;

        window.dispatchEvent(new CustomEvent('sectionchange', { detail: { region: next } }));
      }
    },
    { root: null, rootMargin: '-35% 0px -35% 0px', threshold: 0 },
  );

  for (const section of sections) observer.observe(section);

  return () => observer.disconnect();
}
