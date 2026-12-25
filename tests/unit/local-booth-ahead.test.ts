import { afterEach, expect, test, vi } from "vitest";
import { ArtAhead } from "@/components/kiosk/offline-ready";

afterEach(() => vi.unstubAllGlobals());

/** Pictures that open at once and say which address they were opened from. */
function stubImages() {
  const opened: string[] = [];
  vi.stubGlobal(
    "Image",
    class {
      naturalWidth = 1;
      naturalHeight = 1;
      set src(value: string) {
        opened.push(value);
      }
      decode = async () => undefined;
    },
  );
  return opened;
}

test("once everything is ahead, no picture is opened from the network again", async () => {
  const opened = stubImages();
  const ahead = new ArtAhead(async (src) => `data:image/png;base64,${src}`);
  expect(await ahead.fetchAll(["/a.png", "/b.svg"])).toBe(true);
  // The drawing is opened while there is a network; the photograph only when it is asked for.
  expect(opened).toEqual(["/b.svg"]);
  opened.length = 0;
  await ahead.load("/b.svg");
  await ahead.load("/a.png");
  expect(opened).toEqual(["data:image/png;base64,/a.png"]);
});

test("a file that did not come is not called ready, and only it is asked for again", async () => {
  stubImages();
  const asked: string[] = [];
  let online = false;
  const ahead = new ArtAhead(async (src) => {
    asked.push(src);
    if (src === "/late.png" && !online) throw new Error("offline");
    return "data:,";
  });
  expect(await ahead.fetchAll(["/a.png", "/late.png"])).toBe(false);
  online = true;
  expect(await ahead.fetchAll(["/a.png", "/late.png"])).toBe(true);
  expect(asked).toEqual(["/a.png", "/late.png", "/late.png"]);
});
