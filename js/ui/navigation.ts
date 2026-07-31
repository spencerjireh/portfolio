export function initNavigation(): () => void {
  const menuTrigger = document.querySelector<HTMLButtonElement>('[data-menu-trigger]');
  const dropdownMenu = document.querySelector<HTMLElement>('[data-dropdown-menu]');
  const dropdownLinks = dropdownMenu?.querySelectorAll<HTMLAnchorElement>('.dropdown-link');
  const indexLinks = document.querySelectorAll<HTMLElement>('[data-void-index] .void-index-link[data-region]');

  if (!menuTrigger || !dropdownMenu) return () => {};

  const ac = new AbortController();

  const openMenu = () => {
    dropdownMenu.classList.add('active');
    dropdownMenu.setAttribute('aria-hidden', 'false');
    menuTrigger.classList.add('active');
  };

  const closeMenu = () => {
    dropdownMenu.classList.remove('active');
    dropdownMenu.setAttribute('aria-hidden', 'true');
    menuTrigger.classList.remove('active');
  };

  menuTrigger.addEventListener(
    'click',
    (e: Event) => {
      e.stopPropagation();
      const isActive = dropdownMenu.classList.contains('active');
      if (isActive) {
        closeMenu();
      } else {
        openMenu();
      }
    },
    { signal: ac.signal },
  );

  dropdownLinks?.forEach((link) => {
    link.addEventListener(
      'click',
      () => {
        closeMenu();
      },
      { signal: ac.signal },
    );
  });

  // Printed index: mark the section the viewport is in (regions from section-observer)
  window.addEventListener(
    'sectionchange',
    (e: Event) => {
      const region = (e as CustomEvent<{ region: string }>).detail.region;
      indexLinks.forEach((link) => {
        link.classList.toggle('is-active', link.dataset.region === region);
      });
    },
    { signal: ac.signal },
  );

  const escapeHandler = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && dropdownMenu.classList.contains('active')) {
      closeMenu();
    }
  };
  document.addEventListener('keydown', escapeHandler, { signal: ac.signal });

  const clickOutsideHandler = (e: Event) => {
    if (!dropdownMenu.classList.contains('active')) return;

    const target = e.target as HTMLElement;
    const isInsideMenu = dropdownMenu.contains(target);
    const isTrigger = menuTrigger.contains(target);

    if (!isInsideMenu && !isTrigger) {
      closeMenu();
    }
  };
  document.addEventListener('click', clickOutsideHandler, { signal: ac.signal });

  return () => ac.abort();
}
