// @vitest-environment node
import { build } from "esbuild";
import { describe, expect, it } from "vitest";
import { localBoothProps } from "@/lib/booth/props";

/**
 * "Hiding the buttons" is not what the local booth does (D155): the code that talks to a server is
 * not in it. Checked on what its two entries really pull in, not on what they say.
 */
async function inputs(entry: string): Promise<{ files: string[]; code: string }> {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    metafile: true,
    format: "esm",
    platform: "browser",
    jsx: "automatic",
    alias: { "@": process.cwd() },
    // Styles and fonts are not code.
    loader: { ".css": "empty", ".woff": "empty", ".woff2": "empty" },
    external: ["next/*"],
    logLevel: "silent",
  });
  return {
    files: Object.keys(result.metafile.inputs),
    code: result.outputFiles.map((f) => f.text).join("\n"),
  };
}

const SERVER_SIDE = [
  /^components\/kiosk\/event-(?:server|kiosk)\.tsx$/,
  /^components\/kiosk\/booth-analytics/,
  /^components\/kiosk\/help-panel/,
  /^lib\/offline\//,
  /^lib\/kiosk\/delivery\.ts$/,
  /^lib\/remote-camera\//,
  /^lib\/camera\/remote/,
  /^lib\/analytics\//,
  /^lib\/qr/,
];

describe("the local booth's code", () => {
  it.each(["components/kiosk/local-kiosk.tsx", "legacy-kiosk/booth.tsx"])(
    "%s carries nothing that talks to a server or keeps a queue",
    async (entry) => {
      const { files, code } = await inputs(entry);
      expect(files).toContain("components/kiosk/kiosk-app.tsx");
      for (const pattern of SERVER_SIDE)
        expect(
          files.filter((f) => pattern.test(f)),
          String(pattern),
        ).toEqual([]);
      expect(code).not.toMatch(/["'`]\/api\//);
      expect(code).not.toMatch(
        /indexedDB|sendBeacon|RTCPeerConnection|new WebSocket|XMLHttpRequest/,
      );
    },
    30_000,
  );

  it("the check itself works: the event booth's entry does carry them", async () => {
    const { files, code } = await inputs("legacy-kiosk/entry.tsx");
    for (const pattern of SERVER_SIDE.slice(0, 6))
      expect(
        files.some((f) => pattern.test(f)),
        String(pattern),
      ).toBe(true);
    expect(code).toMatch(/["'`]\/api\//);
  }, 30_000);
});

describe("what the address may ask of it", () => {
  it("a mock camera and the speed table, never the paired iPhone", () => {
    expect(localBoothProps({}, undefined)).toEqual({ cameraMode: "browser", perfHud: false });
    expect(localBoothProps({ camera: "mock", perf: "1" }, undefined)).toEqual({
      cameraMode: "mock",
      perfHud: true,
    });
    expect(localBoothProps({ camera: "remote" }, "remote").cameraMode).toBe("browser");
  });
});
