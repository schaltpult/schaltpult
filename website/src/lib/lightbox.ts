// One lightbox for every screenshot figure and gallery: the paired image is
// shown for the current site theme and the dialog closes on the backdrop.
export interface LightboxItem {
  readonly dark: string;
  readonly light: string;
  readonly title: string;
  readonly caption?: string;
}

export interface LightboxOptions {
  readonly items: readonly LightboxItem[];
  /** Show prev/next buttons and handle ArrowLeft/ArrowRight. */
  readonly navigable?: boolean;
  /** Heading text; defaults to the item title. */
  readonly heading?: (item: LightboxItem, index: number, total: number) => string;
  /** Fill the dialog's caption element. */
  readonly caption?: boolean;
}

export interface Lightbox {
  show(index: number): void;
  open(index?: number): void;
}

export function createLightbox(dialog: HTMLDialogElement, options: LightboxOptions): Lightbox {
  const { items, navigable = false, caption = false } = options;
  const img = dialog.querySelector<HTMLImageElement>('[data-shot-img]');
  if (img === null || items.length === 0) {
    return { show() {}, open() {} };
  }
  const heading = dialog.querySelector<HTMLElement>('[data-shot-heading]');
  const captionEl = caption ? dialog.querySelector<HTMLElement>('[data-shot-caption]') : null;
  let index = 0;

  const isLight = () => document.documentElement.dataset.theme === 'light';

  const show = (next: number) => {
    index = (next + items.length) % items.length;
    const item = items[index]!;
    img.src = (isLight() ? item.light : item.dark) ?? '';
    img.alt = item.title;
    if (heading !== null) {
      heading.textContent = options.heading
        ? options.heading(item, index, items.length)
        : item.title;
    }
    if (captionEl !== null) captionEl.textContent = item.caption ?? '';
  };

  if (navigable) {
    dialog.querySelector('[data-shot-prev]')?.addEventListener('click', () => show(index - 1));
    dialog.querySelector('[data-shot-next]')?.addEventListener('click', () => show(index + 1));
    dialog.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowLeft') { event.preventDefault(); show(index - 1); }
      else if (event.key === 'ArrowRight') { event.preventDefault(); show(index + 1); }
    });
  }
  // Click on the backdrop closes the dialog.
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener('close', () => { img.removeAttribute('src'); });

  return {
    show,
    open(next = index) {
      show(next);
      dialog.showModal();
    },
  };
}
