"use client";

import { useEffect, useRef, useState } from "react";
import { OFFERED_V2_FRAMES } from "@/config/frames/v2";
import { FONT_STACK, createDomCanvas, get2d } from "@/lib/canvas";
import { frameAssetSources, loadImageAsset, type AssetLoader } from "@/lib/compositor/assets";
import type { ComposeImage } from "@/lib/compositor/types";
import { loadFrameFonts } from "@/lib/compositor/fonts";
import { KIOSK_COPY, localizedLabel, type KioskLang } from "@/lib/kiosk/copy";
import { FULLSCREEN_COPY } from "./fullscreen";

/**
 * The local booth works with the network gone (D155): once `data-offline-ready` is on the booth's
 * root, a guest can shoot and save without another file. Most files are in hand anyway; three
 * kinds are asked for only when a screen first needs them, so they are fetched ahead here.
 */

const GRAIN = "/studio/grain-ink.png";
/** Page pictures of the screens after the cover (both spellings: the iPad mini 4 uses the JPEG). */
const PAGE_PICTURES = {
  modern: ["/studio/kiosk-edge-spine.png", "/studio/shutter-button.png"],
  legacy: ["/studio/kiosk-edge-spine.jpg", GRAIN, "/studio/shutter-button.png"],
} as const;

/**
 * The iPad mini 4's paper grain is a file named in the stylesheet, and every new screen's paper
 * names it again: now and then the browser asked for it anew, with the network gone. The booth's
 * root carries the picture itself from here on, as the frame art is kept (`ArtAhead`).
 */
function keepGrain(img: HTMLImageElement) {
  if (img.naturalWidth === 0) return;
  const canvas = createDomCanvas(img.naturalWidth, img.naturalHeight) as HTMLCanvasElement;
  get2d(canvas).drawImage(img, 0, 0);
  const url = canvas.toDataURL("image/png");
  canvas.width = canvas.height = 0;
  document
    .querySelector<HTMLElement>(".kiosk-root")
    ?.style.setProperty("--grain-ink", `url("${url}")`);
}

/** Every string of the booth's copy in one language, functions called with a number. */
function copyText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "function")
    return String((value as (...n: number[]) => string)(1234567890, 0));
  if (value && typeof value === "object") return Object.values(value).map(copyText).join("");
  return "";
}

/**
 * Frame art on the iPad mini 4 budget is decoded only for the frame a guest chooses (memory).
 * This keeps the pictures' files, still compressed, as data: addresses (about 5 MB of text), and
 * decodes from them: opening one reads no Blob, which WebKit in CI did not do with the network
 * gone. The SVGs (logos, handwriting, tape) are a few KB of paths, so they are opened at once.
 */
export class ArtAhead {
  private readonly files = new Map<string, string>();
  private readonly drawings = new Map<string, ComposeImage>();

  constructor(private readonly fetchImpl: (src: string) => Promise<string> = fetchAsDataUrl) {}

  async fetchAll(sources: readonly string[]): Promise<boolean> {
    const has = (src: string) => this.files.has(src) || this.drawings.has(src);
    await Promise.all(
      sources
        .filter((src) => !has(src))
        .map((src) =>
          (src.endsWith(".svg")
            ? loadImageAsset(src).then((drawing) => void this.drawings.set(src, drawing))
            : this.fetchImpl(src).then((file) => void this.files.set(src, file))
          ).catch(() => undefined),
        ),
    );
    return sources.every(has);
  }

  load: AssetLoader = async (src) => {
    return this.drawings.get(src) ?? loadImageAsset(this.files.get(src) ?? src);
  };
}

function dataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

async function fetchAsDataUrl(src: string): Promise<string> {
  const response = await fetch(src);
  if (!response.ok) throw new Error(`${src}: HTTP ${response.status}`);
  return dataUrl(await response.blob());
}

export function useOfflineReady({
  enabled,
  legacy,
  lang,
  art,
  loaded,
}: {
  enabled: boolean;
  legacy: boolean;
  lang: KioskLang;
  /** The iPad mini 4 budget's art, or null where every frame is loaded at the start anyway. */
  art: { ahead: ArtAhead; sources: readonly string[] } | null;
  /** The booth's own loading is done: samples, frame art (or the ready-made cards), looks. */
  loaded: boolean;
}): boolean {
  const [ahead, setAhead] = useState(false);
  const [fontsFor, setFontsFor] = useState<KioskLang | null>(null);
  const pictures = useRef<HTMLImageElement[]>([]);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Held for as long as the page lives: the browser then reuses them without asking again.
    pictures.current = PAGE_PICTURES[legacy ? "legacy" : "modern"].map((src) => {
      const img = new Image();
      img.src = src;
      return img;
    });
    const settled = pictures.current.map((img) =>
      img.decode().then(
        () => {
          if (live && img.src.endsWith(GRAIN)) keepGrain(img);
          return true;
        },
        () => true, // decoration only
      ),
    );
    const attempt = async () => {
      const all = await Promise.all([
        ...settled,
        art ? art.ahead.fetchAll(art.sources) : true,
        loadFrameFonts(OFFERED_V2_FRAMES),
      ]);
      if (!live) return;
      if (all.every(Boolean)) setAhead(true);
      // A file lost to a network moment: ask again, for as long as the page is open.
      else timer = setTimeout(() => void attempt(), 10_000);
    };
    void attempt();
    return () => {
      live = false;
      clearTimeout(timer);
      pictures.current = [];
    };
  }, [enabled, legacy, art]);
  // The booth's Korean and Chinese faces come in many small files, fetched per character.
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const family = lang === "zh" ? `"Noto Sans SC Variable"` : FONT_STACK;
    // The cover's own words come along: the next guest starts in Korean. "←" and "·" are drawn by
    // the components themselves.
    const text =
      "←·…" +
      copyText(KIOSK_COPY[lang]) +
      copyText(KIOSK_COPY.ko.attract) +
      copyText(FULLSCREEN_COPY[lang]) +
      OFFERED_V2_FRAMES.map((frame) => localizedLabel(frame, lang)).join("");
    void (document.fonts?.load(`400 16px ${family}`, text) ?? Promise.resolve([])).then(
      () => live && setFontsFor(lang),
      () => live && setFontsFor(lang),
    );
    return () => {
      live = false;
    };
  }, [enabled, lang]);
  return enabled && loaded && ahead && fontsFor === lang;
}

/** What the iPad mini 4 budget draws, as its files are named there. */
export function offeredArt(nameOf: (src: string) => string): string[] {
  return frameAssetSources(OFFERED_V2_FRAMES).map(nameOf);
}
