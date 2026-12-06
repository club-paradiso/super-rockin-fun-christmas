import { PROFILES, type BackdropFormat, type ProfileId } from "@/lib/backdrop-lab/config";
import {
  parseManifest,
  pickAsset,
  verifyAssetBytes,
  type BackdropAsset,
  type BackdropEntry,
} from "@/lib/backdrop-lab/manifest";
import { sha256Hex } from "@/lib/backdrop-lab/sha";
import { LabError, asLabError, type BackdropPlate } from "@/lib/backdrop-lab/types";
import { decodeBytes, scaleSmooth } from "./browser";

/** What the page knows of the lab host: reachable or not, and what it has. */
export interface HostHealth {
  manifest: boolean;
  selfieWeights: boolean;
  simdRuntime: boolean;
  assetsOnly: boolean;
  fixtures: { id: string; file: string; sha256: string; credit: string }[];
  modnet: { state: string; reason: string; runtime: string; weightsSha256: string };
  problems: string[];
}

export class LabHost {
  health: HostHealth | null = null;
  entries: BackdropEntry[] = [];
  /** Decoded plates, at most two: only what the experiment on screen needs. */
  private plates = new Map<string, BackdropPlate>();
  /** Set by the drill that pretends this engine cannot decode WebP. */
  failWebp = false;

  constructor(readonly base: string | null) {}

  async connect(): Promise<void> {
    this.health = null;
    this.entries = [];
    if (!this.base) return;
    const response = await fetch(`${this.base}/health`, { cache: "no-store" }).catch(() => null);
    if (!response?.ok) return;
    this.health = (await response.json()) as HostHealth;
    if (!this.health.manifest) return;
    const manifest = await fetch(`${this.base}/manifest`, { cache: "no-store" }).catch(() => null);
    if (manifest?.ok) this.entries = parseManifest(await manifest.json());
  }

  /** A file of the package, checked against its manifest row before anything decodes it. */
  async verified(asset: BackdropAsset): Promise<Uint8Array> {
    if (!this.base) throw new LabError("unavailable", "no_host");
    const response = await fetch(`${this.base}/assets/${asset.assetPath}`, {
      cache: "no-store",
    }).catch(() => null);
    if (!response?.ok) throw new LabError("asset", "fetch");
    const bytes = new Uint8Array(await response.arrayBuffer());
    verifyAssetBytes(asset, bytes, await sha256Hex(bytes));
    return bytes;
  }

  /** A thumbnail as a blob URL (WebP, or its JPEG twin). The caller revokes it. */
  async thumbnail(entry: BackdropEntry): Promise<{ url: string; fallback: boolean }> {
    try {
      if (this.failWebp) throw new LabError("decode", "forced");
      const bytes = await this.verified(entry.thumbnail);
      await decodeBytes(bytes);
      return {
        url: URL.createObjectURL(new Blob([bytes.slice().buffer], { type: "image/webp" })),
        fallback: false,
      };
    } catch {
      const bytes = await this.verified(entry.thumbnailFallback);
      return {
        url: URL.createObjectURL(new Blob([bytes.slice().buffer], { type: "image/jpeg" })),
        fallback: true,
      };
    }
  }

  /**
   * The plate behind a capture. WebP at the profile's size; if this engine cannot decode it,
   * the same theme's JPEG, checked the same way and marked `fallback`. The JPEG exists at the
   * legacy size only, so on Standard it is enlarged and still says `fallback`.
   */
  async plate(
    backdropId: string,
    profile: ProfileId,
    format: BackdropFormat,
  ): Promise<BackdropPlate> {
    const key = `${backdropId}|${profile}|${format}|${this.failWebp}`;
    const cached = this.plates.get(key);
    if (cached) return cached;
    const entry = this.entries.find((e) => e.id === backdropId);
    if (!entry) throw new LabError("asset", "unknown_backdrop");
    const want = PROFILES[profile];
    const load = async (wanted: BackdropFormat, fallback: boolean): Promise<BackdropPlate> => {
      const { asset, exactSize } = pickAsset(entry, profile, wanted);
      const bytes = await this.verified(asset);
      const decoded = await decodeBytes(bytes, { forceFail: wanted === "webp" && this.failWebp });
      if (decoded.image.width !== asset.width || decoded.image.height !== asset.height) {
        throw new LabError("asset", "decoded_size");
      }
      const image = exactSize ? decoded.image : scaleSmooth(decoded.image, want.width, want.height);
      return {
        ...image,
        backdropId,
        assetSha256: asset.sha256,
        profile,
        format: wanted,
        fallback: fallback || !exactSize,
        releaseStatus: entry.releaseStatus,
      };
    };
    let plate: BackdropPlate;
    try {
      plate = await load(format, false);
    } catch (error) {
      const lab = asLabError(error, "asset");
      // Only "this engine could not decode it" leads to the JPEG. A wrong hash, type or size
      // is a wrong file, and the JPEG twin of a wrong file is not asked for.
      if (format !== "webp" || lab.code !== "decode")
        throw lab.code === "decode" ? new LabError("asset", lab.detail) : lab;
      plate = await load("jpeg", true);
    }
    if (this.plates.size >= 2) this.plates.delete(this.plates.keys().next().value!);
    this.plates.set(key, plate);
    return plate;
  }

  forget(): void {
    this.plates.clear();
  }

  async fixture(file: string, sha256: string): Promise<Uint8Array> {
    if (!this.base) throw new LabError("unavailable", "no_host");
    const response = await fetch(`${this.base}/fixtures/${file}`, { cache: "no-store" }).catch(
      () => null,
    );
    if (!response?.ok) throw new LabError("asset", "fixture_fetch");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if ((await sha256Hex(bytes)) !== sha256) throw new LabError("asset", "fixture_sha256");
    return bytes;
  }
}
