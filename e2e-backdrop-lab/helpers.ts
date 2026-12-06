import { expect, type Page } from "@playwright/test";

export const HAS_INPUTS = !!process.env.LAB_INPUT_DIR;
export const HOST = `http://127.0.0.1:${process.env.BACKDROP_LAB_PORT ?? 8787}`;

export interface LabState {
  sessionId: string;
  generation: number;
  captureId: string | null;
  orientedBy: string | null;
  runs: {
    jobId: string;
    sessionId: string;
    captureId: string;
    adapterId: string;
    state: string;
    errorCode: string;
    errorDetail: string;
    outputId: string | null;
    outputSha256: string | null;
    retriesUsed: number;
    backdropId: string;
    matteFromCache: boolean | null;
  }[];
  inferenceCalls: Record<string, number>;
  inferenceBusy: boolean;
  heldBytes: Record<string, number>;
  blobUrls: number;
  liveCanvases: number;
  panes: {
    key: string;
    state: string;
    error: string;
    outputId: string | null;
    sha256: string | null;
    readings: { id: string; role: string; verdict: string; value: number | null }[];
  }[];
}
interface Hook {
  state(): LabState;
  corners(): string[] | null;
  hold(): void;
  release(): void;
  issue(outputId: string): { mockId?: string; refused?: string };
  read(mockId: string): Promise<{
    sha256?: string;
    bytesSha256?: string;
    sessionId?: string;
    outputId?: string;
    length?: number;
    refused?: string;
  }>;
  exportJson(): unknown;
  exportCsv(): string;
}
declare global {
  interface Window {
    __backdropLab: Hook;
  }
}

/** Every request the page makes, for the "nothing leaves" check. */
export function watchRequests(page: Page): string[] {
  const seen: string[] = [];
  page.on("request", (r) => seen.push(`${r.method()} ${r.url()}`));
  return seen;
}

export async function openLab(page: Page, query = ""): Promise<void> {
  await page.goto(`/backdrop-lab${query}`);
  await page.waitForSelector('#backdrop-lab[data-ready="1"]', { timeout: 30_000 });
}

export const state = (page: Page) => page.evaluate(() => window.__backdropLab.state());

export async function chooseModels(page: Page, ids: string[]): Promise<void> {
  for (const id of ["modnet", "selfie", "synthetic", "synthetic-residual"]) {
    await page.getByTestId(`bl-model-${id}`).setChecked(ids.includes(id));
  }
}

export async function loadFixture(page: Page, value: string): Promise<string> {
  const before = (await state(page)).captureId;
  await page.getByTestId("bl-fixture").selectOption(value);
  await page.getByTestId("bl-load").click();
  await page.waitForFunction((b) => {
    const id = window.__backdropLab.state().captureId;
    return !!id && id !== b;
  }, before);
  return (await state(page)).captureId!;
}

/** Presses 실행 and waits until every pane has settled. */
export async function run(page: Page): Promise<LabState> {
  await page.getByTestId("bl-run").click();
  await settled(page);
  return state(page);
}

export async function settled(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const s = window.__backdropLab.state();
      return (
        s.panes.length > 0 && s.panes.every((p) => p.state === "verified" || p.state === "failed")
      );
    },
    null,
    { timeout: 120_000 },
  );
}

export function onlyAllowed(requests: string[], baseURL: string): string[] {
  const ok = [
    `${baseURL}/backdrop-lab`,
    `${baseURL}/backdrop-lab-assets/`,
    `${baseURL}/retouch/mediapipe/`,
    `${baseURL}/favicon.ico`,
    `${HOST}/`,
    "blob:",
    "data:",
  ];
  return requests.filter((line) => {
    const url = line.slice(line.indexOf(" ") + 1);
    return !ok.some((prefix) => url.startsWith(prefix));
  });
}

export async function expectNothingStored(page: Page): Promise<void> {
  const stored = await page.evaluate(async () => ({
    local: window.localStorage.length,
    session: window.sessionStorage.length,
    cookies: document.cookie,
    databases: "databases" in indexedDB ? (await indexedDB.databases()).length : 0,
    caches: "caches" in window ? (await caches.keys()).length : 0,
    workers:
      "serviceWorker" in navigator ? (await navigator.serviceWorker.getRegistrations()).length : 0,
  }));
  expect(stored).toEqual({
    local: 0,
    session: 0,
    cookies: "",
    databases: 0,
    caches: 0,
    workers: 0,
  });
}
