import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import spec from "@/config/backdrops.json";
import { BACKDROP_CHOICES, BACKDROP_CONFIG, BACKDROPS, NO_BACKDROP } from "@/lib/backdrop/config";
import { KIOSK_COPY } from "@/lib/kiosk/copy";

const pub = (p: string) => path.join(process.cwd(), "public", p.replace(/^\//, ""));

describe("배경 설정 assets", () => {
  it("serves the person model it says it serves (self-hosted, hash pinned)", () => {
    const bytes = readFileSync(pub(BACKDROP_CONFIG.modelPath));
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(BACKDROP_CONFIG.modelSha256);
  });

  it("serves the square person model for upright phone photos (self-hosted, hash pinned)", () => {
    const bytes = readFileSync(pub(BACKDROP_CONFIG.squareModelPath));
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(
      BACKDROP_CONFIG.squareModelSha256,
    );
    const notice = readFileSync(pub("/backdrops/NOTICE.md"), "utf8");
    expect(notice).toContain(path.basename(BACKDROP_CONFIG.squareModelPath));
    expect(notice).toContain(path.basename(BACKDROP_CONFIG.modelPath));
  });

  it("has every backdrop of the config at its size, and its chip", async () => {
    expect(BACKDROPS.map((b) => b.id)).toEqual(spec.backdrops.map((b) => b.id));
    for (const b of BACKDROPS) {
      const big = await sharp(pub(b.url)).metadata();
      expect([big.width, big.height], b.id).toEqual([spec.output.width, spec.output.height]);
      const chip = await sharp(pub(b.chipUrl)).metadata();
      expect([chip.width, chip.height], b.id).toEqual([
        spec.output.chipWidth,
        spec.output.chipHeight,
      ]);
    }
  });

  it("offers 배경 없음 first, then the backdrops", () => {
    expect(BACKDROP_CHOICES[0]).toBe(NO_BACKDROP);
    expect(BACKDROP_CHOICES.slice(1)).toEqual(BACKDROPS.map((b) => b.id));
  });

  it("names every choice in Korean, English and Chinese", () => {
    for (const lang of ["ko", "en", "zh"] as const) {
      const names = KIOSK_COPY[lang].select.backdrops as Record<string, string>;
      for (const id of BACKDROP_CHOICES) expect(names[id], `${lang} ${id}`).toBeTruthy();
    }
  });
});
