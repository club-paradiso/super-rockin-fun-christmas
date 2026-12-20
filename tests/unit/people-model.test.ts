// @vitest-environment node
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { ALL_FRAMES } from "@/config/frames";
import { PEOPLE_CONFIG } from "@/config/people";
import { prepareStoredPhotoShots } from "@/lib/moderation/image";
import { YuNetCounter } from "@/lib/people/detector";
import { peopleOfPhoto } from "@/lib/people/decode";

/**
 * The real face counter on the lab's public-domain samples (public/retouch/samples; never a
 * guest's photo). Numbers are what this model gives on this machine; they pin the behaviour.
 */
const SAMPLES = path.join(process.cwd(), "public/retouch/samples");
const sample = (f: string) => new Uint8Array(readFileSync(path.join(SAMPLES, f)));
const counter = new YuNetCounter();

describe("「촬영 인원」 model (D150)", () => {
  it("is the file the config names, by SHA-256", () => {
    const bytes = readFileSync(path.join(process.cwd(), PEOPLE_CONFIG.model.path));
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(PEOPLE_CONFIG.model.sha256);
  });

  it("counts one face in each single portrait", async () => {
    for (const f of [
      "dark-woman.jpg",
      "dark-man.jpg",
      "east-asian-fringe.jpg",
      "east-asian-man.jpg",
      "elderly-glasses.jpg",
      "glasses-man.jpg",
      "light-woman.jpg",
      "older-woman.jpg",
      "outdoor-man.jpg",
      "child-1942.jpg",
      "backlit-sim.jpg",
      "dim-indoor-sim.jpg",
    ])
      expect(await counter.countShot(sample(f)), f).toBe(1);
  }, 60_000);

  it("counts a group: seven small faces, and the three people of a group with one behind", async () => {
    expect(await counter.countShot(sample("group-7.jpg"))).toBe(7);
    // Three seated, one more standing behind them: he is in the photo, so he counts.
    expect(await counter.countShot(sample("elderly-group.jpg"))).toBe(4);
  }, 60_000);

  it("finds a face that fills the shot (the second, smaller look)", async () => {
    // Leaning into the camera: at the model's own scale YuNet scores this face 0.78 (< 0.8);
    // looked at again at half size it is found.
    for (const crop of [
      { left: 330, top: 330, width: 940, height: 705 },
      { left: 430, top: 420, width: 700, height: 525 },
    ]) {
      const close = await sharp(sample("glasses-man.jpg"))
        .extract(crop)
        .resize(1024, 768)
        .jpeg()
        .toBuffer();
      expect(await counter.countShot(new Uint8Array(close)), JSON.stringify(crop)).toBe(1);
    }
  }, 30_000);

  it("a picture with no person counts 0", async () => {
    const plain = await sharp({
      create: { width: 640, height: 480, channels: 3, background: "#7a6a58" },
    })
      .jpeg()
      .toBuffer();
    expect(await counter.countShot(new Uint8Array(plain))).toBe(0);
  }, 30_000);

  it("a composed four-cut strip: cut with the frame's slots, the fullest shot is the photo", async () => {
    const frame = ALL_FRAMES.find((f) => f.id === "film4-cream")!;
    expect(frame.slots).toHaveLength(4);
    const shots = ["group-7.jpg", "elderly-group.jpg", "dark-man.jpg", "light-woman.jpg"];
    const layers = await Promise.all(
      frame.slots.map(async (slot, i) => ({
        input: await sharp(sample(shots[i]!))
          .resize(Math.round(slot.width), Math.round(slot.height), { fit: "cover" })
          .toBuffer(),
        left: Math.round(slot.x),
        top: Math.round(slot.y),
      })),
    );
    const strip = await sharp({
      create: {
        width: frame.outputWidth,
        height: frame.outputHeight,
        channels: 3,
        background: "#f4ecdf",
      },
    })
      .composite(layers)
      .jpeg({ quality: 90 })
      .toBuffer();
    const cut = await prepareStoredPhotoShots(
      new Uint8Array(strip),
      "image/jpeg",
      frame.id,
      ALL_FRAMES,
    );
    expect(cut).toHaveLength(4);
    const counts = [];
    for (const s of cut!) counts.push(await counter.countShot(s.data));
    expect(counts[2]).toBe(1);
    expect(counts[3]).toBe(1);
    expect(peopleOfPhoto(counts)).toBeGreaterThanOrEqual(6);
  }, 60_000);
});
