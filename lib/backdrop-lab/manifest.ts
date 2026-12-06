import { LAB_BACKDROP_IDS, PROFILES, type BackdropFormat, type ProfileId } from "./config";
import { readImageHeader } from "./signature";
import { LabError } from "./types";

/**
 * The Curation manifest's lab subset, read strictly. A backdrop is used only when the manifest
 * names it, the file's SHA-256 is the manifest's, its first bytes are the type the manifest
 * says, and its stored size is the size the manifest says. Nothing here promotes a backdrop:
 * `RELEASE PENDING` is carried through to the screen as it is.
 */
export interface BackdropAsset {
  tier: string;
  /** Relative to the package's `assets/` folder. */
  assetPath: string;
  mimeType: string;
  width: number;
  height: number;
  sha256: string;
  fileSizeBytes: number;
}

export interface BackdropEntry {
  id: string;
  slug: string;
  displayName: string;
  displayNameKo: string;
  releaseStatus: string;
  thumbnail: BackdropAsset;
  thumbnailFallback: BackdropAsset;
  standard: BackdropAsset;
  legacy: BackdropAsset;
  /** The JPEG stand-in. In this package it is at the LEGACY size only. */
  fallback: BackdropAsset;
}

const TIERS = {
  standard: "standardKiosk",
  legacy: "legacyKiosk",
  fallback: "fallback",
  thumbnail: "thumbnail",
  thumbnailFallback: "thumbnailFallback",
} as const;

const SAFE_PATH = /^[a-z0-9][a-z0-9/_-]*\.(webp|jpg)$/;

function asset(raw: unknown): BackdropAsset {
  const a = raw as Record<string, unknown> | undefined;
  if (
    !a ||
    typeof a.assetPath !== "string" ||
    !SAFE_PATH.test(a.assetPath) ||
    a.assetPath.includes("..") ||
    typeof a.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(a.sha256) ||
    typeof a.width !== "number" ||
    typeof a.height !== "number" ||
    typeof a.mimeType !== "string" ||
    typeof a.fileSizeBytes !== "number"
  ) {
    throw new LabError("asset", "manifest_asset");
  }
  return {
    tier: String(a.tier ?? ""),
    assetPath: a.assetPath,
    mimeType: a.mimeType,
    width: a.width,
    height: a.height,
    sha256: a.sha256,
    fileSizeBytes: a.fileSizeBytes,
  };
}

export function parseManifest(raw: unknown): BackdropEntry[] {
  const m = raw as { schemaVersion?: unknown; backdrops?: unknown } | undefined;
  if (!m || m.schemaVersion !== 1 || !Array.isArray(m.backdrops)) {
    throw new LabError("asset", "manifest_shape");
  }
  const entries: BackdropEntry[] = [];
  for (const row of m.backdrops as Record<string, unknown>[]) {
    const assets = row.assets as Record<string, unknown> | undefined;
    if (typeof row.id !== "string" || !assets) throw new LabError("asset", "manifest_row");
    entries.push({
      id: row.id,
      slug: String(row.slug ?? ""),
      displayName: String(row.displayName ?? row.id),
      displayNameKo: String(row.displayNameKo ?? ""),
      releaseStatus: String(row.releaseStatus ?? "UNKNOWN"),
      standard: asset(assets[TIERS.standard]),
      legacy: asset(assets[TIERS.legacy]),
      fallback: asset(assets[TIERS.fallback]),
      thumbnail: asset(assets[TIERS.thumbnail]),
      thumbnailFallback: asset(assets[TIERS.thumbnailFallback]),
    });
  }
  for (const id of LAB_BACKDROP_IDS) {
    if (!entries.some((e) => e.id === id)) throw new LabError("asset", `manifest_missing_${id}`);
  }
  return entries;
}

/**
 * Which file a profile and a format ask for. WebP exists at both sizes; the JPEG only at the
 * legacy size, so a Standard run that asks for JPEG gets `null` here and the caller says so
 * (it may enlarge the legacy JPEG, and then shows the real size and the word "fallback").
 */
export function pickAsset(
  entry: BackdropEntry,
  profile: ProfileId,
  format: BackdropFormat,
): { asset: BackdropAsset; exactSize: boolean } {
  const want = PROFILES[profile];
  const asset = format === "jpeg" ? entry.fallback : entry[profile];
  return { asset, exactSize: asset.width === want.width && asset.height === want.height };
}

/** Checks a downloaded file against its manifest row. Throws `asset:<what>`; returns nothing. */
export function verifyAssetBytes(asset: BackdropAsset, bytes: Uint8Array, sha256: string): void {
  if (bytes.byteLength !== asset.fileSizeBytes) throw new LabError("asset", "bytes");
  if (sha256 !== asset.sha256) throw new LabError("asset", "sha256");
  const header = readImageHeader(bytes);
  if (!header) throw new LabError("asset", "signature");
  if (header.mime !== asset.mimeType) throw new LabError("asset", "mime");
  if (header.width !== asset.width || header.height !== asset.height) {
    throw new LabError("asset", "dimensions");
  }
}
