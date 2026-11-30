// @vitest-environment node
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * ops/wall-agent-mac.sh keeps the media wall on the LED of the venue Mac by itself. It runs on
 * macOS; here it runs under bash with stand-ins: `osascript` answers the LED's box (or "missing")
 * from a file, `curl` answers the network from a file, `system_profiler` lists the plugged-in
 * displays from a file, and a fake Chrome records how it was opened.
 * What is checked is the keeper's decisions, not macOS or Chrome.
 */
const agent = path.resolve(import.meta.dirname, "../../ops/wall-agent-mac.sh");
const hasPgrep = (() => {
  try {
    execFileSync("pgrep", ["-V"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(process.platform === "win32" || !hasPgrep)("media wall keeper (macOS)", () => {
  let dir: string;
  let keeper: ChildProcess;
  const profile = () => path.join(dir, "profile");
  const set = (name: string, value: string) => writeFileSync(path.join(dir, name), value);
  const launches = () =>
    readFileSync(path.join(dir, "launches"), "utf8").split("\n").filter(Boolean);
  const running = () => {
    try {
      execFileSync("pgrep", ["-f", "--", `--user-data-dir=${profile()}`], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  };
  const until = async (check: () => boolean, ms = 8_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (check()) return true;
      await new Promise((r) => setTimeout(r, 100));
    }
    return check();
  };
  const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const status = () => {
    try {
      return readFileSync(path.join(dir, "status"), "utf8").trim();
    } catch {
      return "";
    }
  };
  const lastArg = (flag: string) => {
    const line = launches().at(-1) ?? "";
    return new RegExp(`--${flag}=(\\S+)`).exec(line)?.[1];
  };

  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), "wall-agent-"));
    const bin = path.join(dir, "bin");
    execFileSync("mkdir", ["-p", bin]);
    writeFileSync(
      path.join(bin, "osascript"),
      `#!/bin/bash\ncat >/dev/null\ncat "${dir}/screen"\n`,
    );
    writeFileSync(path.join(bin, "curl"), `#!/bin/bash\nprintf "%s" "$(cat "${dir}/net")"\n`);
    writeFileSync(path.join(bin, "system_profiler"), `#!/bin/bash\ncat "${dir}/displays"\n`);
    writeFileSync(
      path.join(dir, "chrome"),
      `#!/bin/bash\necho "$*" >> "${dir}/launches"\nwhile :; do sleep 0.2; done\n`,
    );
    for (const f of ["bin/osascript", "bin/curl", "bin/system_profiler", "chrome"])
      chmodSync(path.join(dir, f), 0o755);
    set("launches", "");
    set("screen", "missing");
    set("net", "200");
    set("displays", "Graphics/Displays:\n  iMac:\n    Displays:\n      Color LCD:\n");
    keeper = spawn("bash", [agent], {
      stdio: "ignore",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        WALL_CHROME: path.join(dir, "chrome"),
        WALL_PROFILE: profile(),
        WALL_LOG: path.join(dir, "log"),
        WALL_STATUS: path.join(dir, "status"),
        WALL_URL: "https://example.test/wall",
        WALL_POLL: "0.3",
        WALL_MIN_GAP: "1",
      },
    });
  });

  afterAll(() => {
    keeper?.kill();
    try {
      execFileSync("pkill", ["-f", "--", `--user-data-dir=${profile()}`]);
    } catch {
      // nothing left running
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it("follows the LED, the network and Chrome, and never opens the wall anywhere else", async () => {
    // The LED is off: nothing is opened (the wall would land on the iMac screen).
    await settle(1_000);
    expect(launches()).toHaveLength(0);
    expect(status()).toBe("wait-screen");

    // The LED comes on while the network is down: still waiting, no error page.
    set("net", "000");
    set("screen", "-1920,360,1920,1080");
    await settle(1_200);
    expect(launches()).toHaveLength(0);
    expect(status()).toBe("wait-network");

    // The network answers: the wall opens on the LED, at its place and size, full screen.
    set("net", "200");
    expect(await until(() => launches().length === 1 && running())).toBe(true);
    expect(lastArg("window-position")).toBe("-1920,360");
    expect(lastArg("window-size")).toBe("1920,1080");
    expect(launches()[0]).toContain("--kiosk");
    expect(await until(() => status() === "open")).toBe(true);

    // The LED's resolution changes: opened again at the new size.
    set("screen", "-1920,360,3840,1080");
    expect(await until(() => lastArg("window-size") === "3840,1080" && running())).toBe(true);
    const opened = launches().length;

    // Someone quits Chrome: opened again.
    execFileSync("pkill", ["-f", "--", `--user-data-dir=${profile()}`]);
    expect(await until(() => launches().length === opened + 1 && running())).toBe(true);

    // The LED is unplugged: the wall is taken down, not left on the iMac.
    set("screen", "missing");
    expect(await until(() => !running())).toBe(true);
    expect(await until(() => status() === "wait-screen")).toBe(true);

    // The LED is plugged in but mirrored (no screen of its own): said so, nothing opened.
    set("displays", "Graphics/Displays:\n  iMac:\n    Displays:\n      X16E HDMI:\n");
    // A mirrored LED is asked about at most every 30 s; it is asked again once it was found.
    set("screen", "-1920,360,3840,1080");
    expect(await until(() => running())).toBe(true);
    set("screen", "missing");
    expect(await until(() => status() === "mirrored")).toBe(true);
    expect(running()).toBe(false);
    const beforeBack = launches().length;

    // The LED is back: the wall comes back on it.
    set("screen", "-1920,360,3840,1080");
    expect(await until(() => launches().length === beforeBack + 1 && running())).toBe(true);
    expect(await until(() => status() === "open")).toBe(true);
  }, 40_000);
});
