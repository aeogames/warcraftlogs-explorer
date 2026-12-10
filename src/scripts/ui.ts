/** Shared UI plumbing: motion preference, reveal-on-scroll, count-up, tooltip, resize. */

export const reducedMotion = (): boolean => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
export const dur = (ms: number): number => (reducedMotion() ? 0 : ms);

export function byId<T extends HTMLElement>(id: string, ctor: new () => T): T {
  const el = document.getElementById(id);
  if (!(el instanceof ctor)) throw new Error(`#${id} missing or not a ${ctor.name}`);
  return el;
}

export interface TooltipRow {
  value: string;
  label: string;
}

/** One shared tooltip. Content is set with textContent only: labels are data. */
export class Tooltip {
  readonly #el: HTMLElement;

  constructor(el: HTMLElement) {
    this.#el = el;
  }

  show(clientX: number, clientY: number, title: string, rows: TooltipRow[]): void {
    const el = this.#el;
    el.replaceChildren();
    const head = document.createElement("div");
    head.className = "tt-label";
    head.textContent = title;
    el.append(head);
    for (const row of rows) {
      const line = document.createElement("div");
      const value = document.createElement("strong");
      value.textContent = row.value;
      const label = document.createElement("span");
      label.className = "tt-label";
      label.textContent = row.label;
      line.append(value, label);
      el.append(line);
    }
    const pad = 14;
    const { width, height } = el.getBoundingClientRect();
    const x = clientX + pad + width > window.innerWidth ? clientX - pad - width : clientX + pad;
    const y = clientY + pad + height > window.innerHeight ? clientY - pad - height : clientY + pad;
    el.style.left = `${Math.max(4, x)}px`;
    el.style.top = `${Math.max(4, y)}px`;
    el.classList.add("is-on");
  }

  showAt(target: Element, title: string, rows: TooltipRow[]): void {
    const r = target.getBoundingClientRect();
    this.show(r.left + r.width / 2, r.top, title, rows);
  }

  hide(): void {
    this.#el.classList.remove("is-on");
  }
}

/** Re-runs `render` when the element's width changes (debounced). */
export function onWidthChange(el: HTMLElement, render: () => void): void {
  let last = el.clientWidth;
  let timer: number | undefined;
  new ResizeObserver(() => {
    if (el.clientWidth === last) return;
    last = el.clientWidth;
    window.clearTimeout(timer);
    timer = window.setTimeout(render, 150);
  }).observe(el);
}
