// @vitest-environment node
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { MEDIAPIPE_NOSIMD, MEDIAPIPE_VERSION, MODELS } from "@/lib/backdrop-lab/config";
import { buildExport, runsCsv } from "@/lib/backdrop-lab/export";
import { backdropLabAccess, backdropLabBuilt, backdropLabHost } from "@/lib/backdrop-lab/gate";
import { parseManifest, pickAsset, verifyAssetBytes } from "@/lib/backdrop-lab/manifest";
import { readImageHeader, sniffKind } from "@/lib/backdrop-lab/signature";
import type { RunRecord } from "@/lib/backdrop-lab/session";
import { sha } from "../helpers/backdrop-lab";

const root = path.resolve(import.meta.dirname, "../..");

/** Every source file under a folder. */
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? files(full) : /\.(ts|tsx|mts)$/.test(name) ? [full] : [];
  });
const allFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? allFiles(full) : [full];
  });

describe("/backdrop-lab is a development tool", () => {
  it("is open only in development", () => {
    expect(backdropLabAccess({ NODE_ENV: "development" })).toBe("open");
    expect(backdropLabAccess({ NODE_ENV: "test" })).toBe("open");
  });

  it("does not exist on a production or preview deployment unless it was asked for", () => {
    expect(backdropLabAccess({ NODE_ENV: "production" })).toBe("off");
    expect(backdropLabAccess({ NODE_ENV: "production", VERCEL_ENV: "production" })).toBe("off");
    expect(backdropLabAccess({ NODE_ENV: "production", VERCEL_ENV: "preview" })).toBe("off");
    expect(backdropLabBuilt({ NODE_ENV: "production" })).toBe(false);
  });

  it("asks for a staff session wherever it was switched on outside development", () => {
    expect(backdropLabAccess({ NODE_ENV: "production", BACKDROP_LAB: "1" })).toBe("staff");
    expect(backdropLabBuilt({ NODE_ENV: "production", BACKDROP_LAB: "1" })).toBe(true);
  });

  it("can be turned off everywhere", () => {
    expect(backdropLabAccess({ NODE_ENV: "development", BACKDROP_LAB: "0" })).toBe("off");
    expect(backdropLabAccess({ NODE_ENV: "production", BACKDROP_LAB: "0" })).toBe("off");
  });

  it("talks to a loopback host, or to an https origin somebody set, and to nothing else", () => {
    expect(backdropLabHost({})).toBe("http://127.0.0.1:8787");
    expect(backdropLabHost({ BACKDROP_LAB_HOST: "http://localhost:9000/" })).toBe(
      "http://localhost:9000",
    );
    expect(backdropLabHost({ BACKDROP_LAB_HOST: "https://lab.example.org" })).toBe(
      "https://lab.example.org",
    );
    expect(backdropLabHost({ BACKDROP_LAB_HOST: "http://192.168.0.10:8787" })).toBeNull();
    expect(backdropLabHost({ BACKDROP_LAB_HOST: "http://evil.example.org" })).toBeNull();
    expect(backdropLabHost({ BACKDROP_LAB_HOST: "https://x.example.org/path?q=1" })).toBeNull();
    expect(backdropLabHost({ BACKDROP_LAB_HOST: "off" })).toBeNull();
  });
});

describe("the lab keeps to itself", () => {
  const own = [
    ...files(path.join(root, "lib/backdrop-lab")),
    ...files(path.join(root, "backdrop-lab")),
  ];
  const imports = (file: string) =>
    [
      ...readFileSync(file, "utf8").matchAll(
        /from\s+"([^"]+)"|import\(\s*"([^"]+)"\s*\)|import\s+"([^"]+)"/g,
      ),
    ].map((m) => m[1] ?? m[2] ?? m[3]!);

  it("imports nothing of the booth, the uploads, the QR, the wall, the hub or the storage", () => {
    // The whole of what the lab may share with the rest: the pure crop arithmetic.
    const allowed = new Set([
      "@/lib/compositor/geometry",
      "@mediapipe/tasks-vision",
      "vite",
      "node:url",
    ]);
    const outside: string[] = [];
    for (const file of own) {
      for (const spec of imports(file)) {
        if (spec.startsWith("./") || spec.startsWith("../")) {
          const target = path.resolve(path.dirname(file), spec);
          const inside = [
            path.join(root, "lib/backdrop-lab"),
            path.join(root, "backdrop-lab"),
          ].some((d) => target.startsWith(d));
          if (!inside) outside.push(`${path.relative(root, file)} → ${spec}`);
        } else if (spec.startsWith("@/lib/backdrop-lab/")) continue;
        else if (!allowed.has(spec)) outside.push(`${path.relative(root, file)} → ${spec}`);
      }
    }
    expect(outside).toEqual([]);
    expect(own.length).toBeGreaterThan(12);
  });

  it("names no production endpoint and no browser storage in its page", () => {
    for (const file of own) {
      const text = readFileSync(file, "utf8");
      expect(text, file).not.toMatch(/["'`]\/api\//);
      expect(text, file).not.toMatch(/\b(localStorage|sessionStorage|indexedDB|caches)\s*[.[(]/);
      expect(text, file).not.toMatch(/navigator\.serviceWorker\.register|sendBeacon/);
    }
  });

  it("is imported by nothing outside itself except its own route", () => {
    const users: string[] = [];
    for (const dir of ["app", "components", "lib", "config", "proxy.ts", "next.config.ts"]) {
      const full = path.join(root, dir);
      const list = statSync(full).isDirectory() ? files(full) : [full];
      for (const file of list) {
        if (file.includes(`${path.sep}backdrop-lab${path.sep}`)) continue;
        if (imports(file).some((s) => s.includes("backdrop-lab")))
          users.push(path.relative(root, file));
      }
    }
    expect(users).toEqual([]);
  });
});

describe("pinned models and runtime", () => {
  it("names the two candidates by the exact bytes the research measured", () => {
    expect(MODELS.modnet.weightsSha256).toBe(
      "07c308cf0fc7e6e8b2065a12ed7fc07e1de8febb7dc7839d7b7f15dd66584df9",
    );
    expect([MODELS.modnet.inputWidth, MODELS.modnet.inputHeight]).toEqual([672, 512]);
    expect(MODELS.selfie.weightsSha256).toBe(
      "490e9ea734313e0de10fa0cd9e3c6133e36ea4db2b7a49bde9ef019f72796b8e",
    );
    expect([MODELS.selfie.inputWidth, MODELS.selfie.inputHeight]).toEqual([256, 144]);
    expect(MODELS.modnet.outputKind).not.toBe(MODELS.selfie.outputKind);
  });

  it("loads MediaPipe from this server, in the version the package pins, without SIMD", () => {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(pkg.dependencies["@mediapipe/tasks-vision"]).toBe(MEDIAPIPE_VERSION);
    for (const url of Object.values(MEDIAPIPE_NOSIMD)) {
      expect(url).toMatch(/^\/retouch\/mediapipe\/vision_wasm_nosimd_internal\./);
      expect(statSync(path.join(root, "public", url)).size).toBeGreaterThan(1000);
    }
  });

  it("carries no model weights and no backdrop in the repository", () => {
    const tracked = allFiles(path.join(root, "lib/backdrop-lab")).concat(
      allFiles(path.join(root, "backdrop-lab")),
    );
    expect(tracked.some((f) => /\.(onnx|tflite|webp|jpe?g|png|task|wasm)$/.test(f))).toBe(false);
  });
});

describe("files are what their bytes say", () => {
  it("reads type and stored size from JPEG, PNG and WebP, and the EXIF orientation of a JPEG", async () => {
    const base = sharp({ create: { width: 40, height: 24, channels: 3, background: "#369" } });
    const jpeg = new Uint8Array(
      await base.clone().jpeg().withMetadata({ orientation: 6 }).toBuffer(),
    );
    const png = new Uint8Array(await base.clone().png().toBuffer());
    const webp = new Uint8Array(await base.clone().webp().toBuffer());
    const lossless = new Uint8Array(await base.clone().webp({ lossless: true }).toBuffer());
    expect(readImageHeader(jpeg)).toEqual({
      kind: "jpeg",
      mime: "image/jpeg",
      width: 40,
      height: 24,
      orientation: 6,
    });
    expect(readImageHeader(png)).toMatchObject({
      kind: "png",
      width: 40,
      height: 24,
      orientation: 1,
    });
    expect(readImageHeader(webp)).toMatchObject({ kind: "webp", width: 40, height: 24 });
    expect(readImageHeader(lossless)).toMatchObject({ kind: "webp", width: 40, height: 24 });
    for (let o = 1; o <= 8; o++) {
      const file = new Uint8Array(
        await base.clone().jpeg().withMetadata({ orientation: o }).toBuffer(),
      );
      expect(readImageHeader(file)?.orientation).toBe(o);
    }
    expect(readImageHeader(new Uint8Array(await base.clone().jpeg().toBuffer()))?.orientation).toBe(
      1,
    );
  });

  it("refuses what is not a picture, whatever it is called", () => {
    expect(
      sniffKind(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>")),
    ).toBeNull();
    expect(readImageHeader(new TextEncoder().encode("GIF89a........................"))).toBeNull();
    expect(readImageHeader(new Uint8Array([0xff, 0xd8, 0xff]))).toBeNull();
  });

  const entry = async () => {
    const make = async (w: number, h: number, format: "webp" | "jpeg") => {
      const bytes = new Uint8Array(
        await sharp({ create: { width: w, height: h, channels: 3, background: "#eed" } })
          [format]()
          .toBuffer(),
      );
      return {
        bytes,
        row: {
          tier: "t",
          assetPath: `kiosk/x/01-test.${format === "webp" ? "webp" : "jpg"}`,
          mimeType: `image/${format}`,
          width: w,
          height: h,
          sha256: sha(bytes),
          fileSizeBytes: bytes.byteLength,
        },
      };
    };
    const standard = await make(1440, 1080, "webp");
    const legacy = await make(960, 720, "webp");
    const fallback = await make(960, 720, "jpeg");
    const thumb = await make(400, 300, "webp");
    const thumbJpeg = await make(400, 300, "jpeg");
    const row = (id: string) => ({
      id,
      slug: "t",
      displayName: "T",
      releaseStatus: "RELEASE PENDING",
      assets: {
        standardKiosk: standard.row,
        legacyKiosk: legacy.row,
        fallback: fallback.row,
        thumbnail: thumb.row,
        thumbnailFallback: thumbJpeg.row,
      },
    });
    const manifest = { schemaVersion: 1, backdrops: ["01", "02", "04", "12", "14", "15"].map(row) };
    return { manifest, standard, legacy, fallback };
  };

  it("reads the manifest strictly and keeps RELEASE PENDING as it is", async () => {
    const { manifest } = await entry();
    const entries = parseManifest(manifest);
    expect(entries.map((e) => e.id)).toEqual(["01", "02", "04", "12", "14", "15"]);
    expect(new Set(entries.map((e) => e.releaseStatus))).toEqual(new Set(["RELEASE PENDING"]));
    expect(() => parseManifest({ schemaVersion: 2, backdrops: [] })).toThrow(/manifest_shape/);
    expect(() =>
      parseManifest({ schemaVersion: 1, backdrops: manifest.backdrops.slice(1) }),
    ).toThrow(/manifest_missing_01/);
    const escape = structuredClone(manifest);
    escape.backdrops[0]!.assets.legacyKiosk.assetPath = "../secret.webp";
    expect(() => parseManifest(escape)).toThrow(/manifest_asset/);
  });

  it("says when the JPEG stand-in is not the profile's size", async () => {
    const { manifest } = await entry();
    const [first] = parseManifest(manifest);
    expect(pickAsset(first!, "standard", "webp")).toMatchObject({ exactSize: true });
    expect(pickAsset(first!, "legacy", "jpeg")).toMatchObject({ exactSize: true });
    const jpegOnStandard = pickAsset(first!, "standard", "jpeg");
    expect(jpegOnStandard.exactSize).toBe(false);
    expect([jpegOnStandard.asset.width, jpegOnStandard.asset.height]).toEqual([960, 720]);
  });

  it("uses a backdrop only when hash, type and size are the manifest's", async () => {
    const { manifest, legacy, fallback } = await entry();
    const [first] = parseManifest(manifest);
    expect(() => verifyAssetBytes(first!.legacy, legacy.bytes, sha(legacy.bytes))).not.toThrow();
    expect(() => verifyAssetBytes(first!.legacy, legacy.bytes, "0".repeat(64))).toThrow(/sha256/);
    const cut = legacy.bytes.slice(0, legacy.bytes.length - 1);
    expect(() => verifyAssetBytes(first!.legacy, cut, sha(cut))).toThrow(/bytes/);
    // A JPEG served under the WebP's row, even with "its" hash and length declared, is refused.
    const lying = {
      ...first!.legacy,
      sha256: sha(fallback.bytes),
      fileSizeBytes: fallback.bytes.byteLength,
    };
    expect(() => verifyAssetBytes(lying, fallback.bytes, sha(fallback.bytes))).toThrow(/mime/);
    const wrongSize = { ...first!.fallback, width: 1440, height: 1080 };
    expect(() => verifyAssetBytes(wrongSize, fallback.bytes, sha(fallback.bytes))).toThrow(
      /dimensions/,
    );
  });
});

describe("the export carries numbers, not pictures", () => {
  const run = {
    jobId: "job_1",
    sessionId: "session_1",
    generation: 0,
    captureId: "capture_1",
    sourceId: "syn-1p-exit-clear",
    adapterId: "selfie",
    refine: "guided",
    backdropId: "01",
    format: "webp",
    profile: "legacy",
    width: 960,
    height: 720,
    state: "verified",
    errorCode: "",
    errorDetail: "",
    retriesUsed: 0,
    outputId: "output_1",
    outputSha256: "ab".repeat(32),
    outputBytes: 1234,
    backdropFallback: false,
    timings: {
      initMs: 310.234,
      inferMs: 15.81,
      totalMs: 400,
      matteFromCache: false,
      firstInference: true,
    },
    mask: {
      ok: true,
      failure: null,
      flags: ["holes"],
      coverage: 0.31,
      softShare: 0.02,
      pieces: 1,
      holes: 1,
    },
    runtime: "tasks-vision 0.10.21",
    backend: "wasm-nosimd",
    modelWidth: 256,
    modelHeight: 144,
    maskCount: 1,
    memory: { jsHeapUsedBytes: 1_000_000.4 },
    // What must never get out, should a later change add it to a record by mistake.
    bytes: new Uint8Array(10),
    alpha: new Float32Array(10),
    fileName: "IMG_0001.jpeg",
  } as unknown as RunRecord;

  it("copies named fields only", () => {
    const out = buildExport({
      environment: { userAgent: "UA", deviceLabel: "desk", capabilities: { wasm: true } },
      runs: [run],
      markers: [],
      heldBytes: { captures: 1 },
      responsiveness: { samples: 10, longestBlockMs: 33 },
      exportedAt: "2026-12-06T00:00:00.000Z",
    });
    const text = JSON.stringify(out);
    expect(text).not.toMatch(/IMG_0001|fileName|"bytes":\{|"alpha"/);
    expect(out.status).toBe("PROVISIONAL");
    expect(out.sampleCount).toBe(1);
    expect(out.runs[0]).toMatchObject({
      initMs: 310.23,
      inferMs: 15.81,
      maskFlags: "holes",
      maskCoverage: 31,
    });
    const walk = (v: unknown): void => {
      expect(ArrayBuffer.isView(v)).toBe(false);
      if (v && typeof v === "object") Object.values(v).forEach(walk);
    };
    walk(out);
  });

  it("writes the same fields as CSV", () => {
    const csv = runsCsv([run]);
    const [head, row] = csv.trim().split("\n");
    expect(head!.split(",")).toContain("inferMs");
    expect(row).toContain("job_1");
    expect(csv).not.toContain("IMG_0001");
    expect(runsCsv([]).trim().split("\n")).toHaveLength(1);
  });
});

describe("hashing without Web Crypto", () => {
  it("gives the same SHA-256 as the real one, for every padding case", async () => {
    const { sha256Hex, sha256HexPlain } = await import("@/lib/backdrop-lab/sha");
    for (const length of [0, 1, 55, 56, 57, 63, 64, 65, 119, 120, 1000, 70_001]) {
      const bytes = new Uint8Array(length).map((_, i) => (i * 131 + length) & 255);
      expect(sha256HexPlain(bytes), `length ${length}`).toBe(sha(bytes));
      expect(await sha256Hex(bytes)).toBe(sha(bytes));
    }
  });
});
