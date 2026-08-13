/**
 * Copy email
 *
 * Delegated, so the foot can be re-set from the CMS without rebinding. The
 * button confirms in place: it holds the address, then says what it did.
 */

const CONFIRM_DURATION = 1600;

export function initCopyEmail(): () => void {
  const ac = new AbortController();

  document.addEventListener(
    'click',
    async (e: MouseEvent) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-copy-email]');
      const email = btn?.getAttribute('data-copy-email');
      if (!btn || !email || btn.classList.contains('is-copied')) return;

      try {
        await navigator.clipboard.writeText(email);
      } catch {
        return; // clipboard blocked — leave the address on screen to select
      }

      btn.classList.add('is-copied');
      btn.textContent = 'copied';

      setTimeout(() => {
        btn.classList.remove('is-copied');
        btn.textContent = email;
      }, CONFIRM_DURATION);
    },
    { signal: ac.signal },
  );

  return () => ac.abort();
}
