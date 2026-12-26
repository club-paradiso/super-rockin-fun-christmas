import { expect, type Page } from "@playwright/test";

/** The booth's layout rules, measured on the screen that is shown: what they are is said at the
 *  top of tablet-matrix.spec.ts. Used there and for phones (local-booth.spec.ts). */

interface LayoutReport {
  overflowX: number;
  scrollY: number;
  unreachable: string[];
  covered: string[];
  overlaps: string[];
  small: string[];
  cutLabels: string[];
  decoration: string[];
  distorted: string[];
  qr: string[];
}

/** Measured in the page. Self-contained: Playwright serialises it. */
function measureLayout(): LayoutReport {
  const de = document.documentElement;
  const vw = de.clientWidth;
  const vh = window.innerHeight;
  const dialog = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].pop() ?? null;
  const root: ParentNode = dialog ?? document;
  const scroller = document.querySelector<HTMLElement>("[data-booth-scroll]")!;
  const shown = (el: Element) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.opacity !== "0";
  };
  const name = (el: HTMLElement) =>
    (el.dataset.testid || el.getAttribute("aria-label") || el.textContent || el.tagName)
      .trim()
      .slice(0, 28);
  /** The part of an element that its scrolling ancestors leave visible. */
  const visibleBox = (el: Element) => {
    const r = el.getBoundingClientRect();
    const box = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    for (let p = el.parentElement; p && p !== de; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.overflowX === "visible" && cs.overflowY === "visible") continue;
      const pr = p.getBoundingClientRect();
      box.left = Math.max(box.left, pr.left);
      box.right = Math.min(box.right, pr.right);
      box.top = Math.max(box.top, pr.top);
      box.bottom = Math.min(box.bottom, pr.bottom);
    }
    return box;
  };
  const scrollParent = (el: Element): HTMLElement | null => {
    for (let p = el.parentElement; p && p !== de; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (/auto|scroll/.test(cs.overflowY) && p.scrollHeight > p.clientHeight + 1) return p;
    }
    return null;
  };

  const controls = [...root.querySelectorAll<HTMLElement>("button, a[href], select, input")].filter(
    (el) => shown(el) && el.dataset.testid !== "help-corner",
  );
  const out: LayoutReport = {
    overflowX: Math.max(
      de.scrollWidth - de.clientWidth,
      scroller.scrollWidth - scroller.clientWidth,
    ),
    scrollY: Math.max(
      de.scrollHeight - de.clientHeight,
      scroller.scrollHeight - scroller.clientHeight,
    ),
    unreachable: [],
    covered: [],
    overlaps: [],
    small: [],
    cutLabels: [],
    decoration: [],
    distorted: [],
    qr: [],
  };

  for (const el of controls) {
    const r = el.getBoundingClientRect();
    // A touch in the middle of a control on screen must land on that control: nothing invisible
    // (a hot corner, an overlay) may lie on top of it.
    const [cx, cy] = [r.left + r.width / 2, r.top + r.height / 2];
    if (cx >= 0 && cx <= vw && cy >= 0 && cy <= vh) {
      const hit = document.elementFromPoint(cx, cy);
      if (hit && !el.contains(hit) && !hit.contains(el))
        out.covered.push(`${name(el)} is under ${name(hit as HTMLElement)}`);
    }
    if (r.left < -0.5 || r.right > vw + 0.5) out.unreachable.push(`${name(el)}: off the side`);
    else if (r.top < -0.5 || r.bottom > vh + 0.5) {
      // Below (or above) the fold: fine only inside an area that scrolls far enough to show it.
      const area = scrollParent(el);
      const reach =
        area &&
        (area === scroller || scroller.contains(area)) &&
        r.top - area.getBoundingClientRect().top + area.scrollTop >= -0.5 &&
        r.bottom - area.getBoundingClientRect().top + area.scrollTop <= area.scrollHeight + 0.5;
      if (!reach) out.unreachable.push(`${name(el)}: off screen and not scrollable to`);
    }
    if (r.width < 47.5 || r.height < 47.5)
      out.small.push(`${name(el)} ${Math.round(r.width)}×${Math.round(r.height)}`);
    if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)
      out.cutLabels.push(name(el));
  }
  for (const label of root.querySelectorAll<HTMLElement>(".pick-tile-label, .pick-card-name")) {
    if (label.scrollWidth > label.clientWidth + 1)
      out.cutLabels.push(`tile "${label.textContent}"`);
  }
  const boxes = controls.map((el) => ({ el, box: visibleBox(el) }));
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const [a, b] = [boxes[i]!, boxes[j]!];
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const w = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
      const h = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
      if (w > 1 && h > 1) out.overlaps.push(`${name(a.el)} × ${name(b.el)}`);
    }
  }
  for (const d of root.querySelectorAll<HTMLElement>(
    ".tape, .wax-seal, .journal-spine, .journal-tab, .journal-bookmark",
  )) {
    if (!shown(d)) continue;
    const dr = d.getBoundingClientRect();
    for (const { el, box } of boxes) {
      const w = Math.min(dr.right, box.right) - Math.max(dr.left, box.left);
      const h = Math.min(dr.bottom, box.bottom) - Math.max(dr.top, box.top);
      if (w > 2 && h > 2) out.decoration.push(`${d.className} on ${name(el)}`);
    }
  }

  // Pictures. A 4:3 box that crops (cover) or a box that shows the whole frame (contain): both
  // keep the picture's shape. Anything else stretches it.
  const ratio = (el: Element) => {
    const r = el.getBoundingClientRect();
    return r.width / r.height;
  };
  // The preview window has the chosen frame's slot shape (lib/kiosk/preview-shape.ts, its
  // data-aspect); the shot inside it stays 4:3, cut by the window, never stretched.
  const preview = document.querySelector<HTMLElement>('[data-testid="camera-preview-box"]');
  const wanted = Number(preview?.dataset.aspect);
  if (preview && !(Math.abs(ratio(preview) - wanted) / wanted < 0.012))
    out.distorted.push(`camera preview ${ratio(preview).toFixed(3)} ≠ ${wanted}`);
  const view = document.querySelector('[data-testid="camera-preview-view"]');
  if (view && Math.abs(ratio(view) - 4 / 3) > 0.015)
    out.distorted.push(`camera view ${ratio(view).toFixed(3)}`);
  // Centred and covering the window: with both shapes right, the window then shows exactly the
  // centred crop composeFrame makes of each shot (tests/unit/preview-shape.test.ts).
  if (preview && view) {
    // The window's inside (its 1 px border excluded): what the view fills.
    const outer = preview.getBoundingClientRect();
    const w = {
      left: outer.left + preview.clientLeft,
      top: outer.top + preview.clientTop,
      width: preview.clientWidth,
      height: preview.clientHeight,
    };
    const v = view.getBoundingClientRect();
    const covers =
      v.left <= w.left + 1 &&
      v.top <= w.top + 1 &&
      v.right >= w.left + w.width - 1 &&
      v.bottom >= w.top + w.height - 1;
    const centred =
      Math.abs(v.left + v.width / 2 - (w.left + w.width / 2)) <= 1 &&
      Math.abs(v.top + v.height / 2 - (w.top + w.height / 2)) <= 1;
    const tight = Math.min(v.width - w.width, v.height - w.height) <= 2;
    if (!covers || !centred || !tight)
      out.distorted.push("camera view not the frame's centred crop");
  }
  const video = document.querySelector<HTMLVideoElement>('[data-testid="camera-preview"]');
  if (video && getComputedStyle(video).objectFit !== "cover")
    out.distorted.push("preview not cover");
  for (const img of root.querySelectorAll<HTMLImageElement>("main img")) {
    if (!shown(img) || img.dataset.testid === "wax-seal" || !img.naturalWidth) continue;
    const fit = getComputedStyle(img).objectFit;
    const natural = img.naturalWidth / img.naturalHeight;
    const boxed = ratio(img);
    const sameShape = Math.abs(boxed - natural) / natural < 0.03;
    if (!sameShape && fit !== "cover" && fit !== "contain")
      out.distorted.push(
        `${img.dataset.testid ?? img.alt ?? "img"} box ${boxed.toFixed(2)} ≠ ${natural.toFixed(2)}`,
      );
    // A cropped photo sits in a 4:3 box: the crop the guest saw in the preview.
    if (fit === "cover" && Math.abs(boxed - 4 / 3) > 0.03)
      out.distorted.push(`${img.alt || "photo"} cropped to ${boxed.toFixed(2)}, not 4:3`);
  }

  for (const qr of document.querySelectorAll<HTMLElement>(
    '[data-testid="qr-code"], [data-testid="mobile-qr"]',
  )) {
    const r = qr.getBoundingClientRect();
    if (r.top < 0 || r.left < 0 || r.bottom > vh || r.right > vw)
      out.qr.push("QR not fully on screen");
    if (Math.abs(r.width - r.height) > 2) out.qr.push(`QR ${r.width}×${r.height} is not square`);
    if (r.width < 180) out.qr.push(`QR only ${Math.round(r.width)} px`);
    const svg = qr.querySelector("svg");
    if (!svg || svg.getBoundingClientRect().width < 150) out.qr.push("QR drawing missing or tiny");
  }
  return out;
}

export async function expectSoundLayout(page: Page, screen: string, { fits = true } = {}) {
  // Let the last layout pass (fonts, a stream's first frame, thumbnails) settle.
  await page.waitForTimeout(250);
  const report = await page.evaluate(measureLayout);
  const { scrollY, ...faults } = report;
  expect(faults, screen).toEqual({
    overflowX: 0,
    unreachable: [],
    covered: [],
    overlaps: [],
    small: [],
    cutLabels: [],
    decoration: [],
    distorted: [],
    qr: [],
  });
  if (fits) expect(scrollY, `${screen}: fits without scrolling`).toBeLessThanOrEqual(1);
  return report;
}
