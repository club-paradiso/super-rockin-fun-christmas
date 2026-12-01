// @vitest-environment node
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * ops/wall-mac.command keeps the media wall on the LED of the venue Mac by itself. It runs on
 * macOS; here it runs under bash with stand-ins for the Mac's commands, each answering from a
 * file the test writes: `osascript` (the screen list, where Chrome's window is, and it records
 * every dialog), `curl` (the network), `system_profiler` (plugged-in displays), `launchctl`
 * (records its calls) and a fake Chrome that records how it was opened. What is checked is the
 * script's decisions and words, not macOS or Chrome.
 */
const script = path.resolve(import.meta.dirname, "../../ops/wall-mac.command");
const hasPgrep = spawnSync("pgrep", ["-V"]).error === undefined;

// What a real Chrome (158) answered on its status port for the wall loaded, for a page that
// failed to load, and for one still loading: captured, not written by hand. A failed page keeps
// the wanted address and has the bare host name as its title.
const pages = (name: "loaded" | "error" | "loading") =>
  readFileSync(
    path.resolve(import.meta.dirname, `../fixtures/wall-mac/chrome-pages-${name}.json`),
    "utf8",
  );
const IMAC = "0,0,2560,1440\tiMac";
const X4S = "2560,0,3840,2160\tX4s HDMI";
const X16E = "-1920,360,1920,1080\tX16E HDMI";

describe.skipIf(process.platform === "win32" || !hasPgrep)("media wall on the venue Mac", () => {
  let dir: string;
  let keeper: ChildProcess | null = null;
  const file = (name: string) => path.join(dir, name);
  const set = (name: string, value: string) => writeFileSync(file(name), value);
  const read = (name: string) => (existsSync(file(name)) ? readFileSync(file(name), "utf8") : "");
  const lines = (name: string) => read(name).split("\n").filter(Boolean);
  const launches = () => lines("launches");
  const status = () => read("app/status").trim();
  const profile = () => file("profile");
  const running = () =>
    spawnSync("pgrep", ["-f", "--", `--user-data-dir=${profile()}`]).status === 0;
  const until = async (check: () => boolean, ms = 8_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (check()) return true;
      await new Promise((r) => setTimeout(r, 100));
    }
    return check();
  };
  const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const env = () => ({
    ...process.env,
    HOME: file("home"),
    PATH: `${file("bin")}:${process.env.PATH}`,
    WALL_APP_DIR: file("app"),
    WALL_CHROME: file("chrome"),
    WALL_PROFILE: profile(),
    WALL_LOG: file("log"),
    WALL_PLIST: file("agent.plist"),
    WALL_DESKTOP: file("desktop"),
    WALL_URL: "http://wall.test:8765/wall.html?photos=4",
    WALL_SCREEN: "",
    WALL_POLL: "0.3",
    WALL_MIN_GAP: "1",
    WALL_CHECK_AFTER: "1",
    WALL_WAIT_STEP: "0.1",
    WALL_WAIT_TRIES: "30",
  });
  const run = (mode: string, extra: Record<string, string> = {}) =>
    spawnSync("bash", [script, mode], { env: { ...env(), ...extra }, encoding: "utf8" });
  const startKeeper = () => {
    keeper = spawn("bash", [script, "run"], { stdio: "ignore", env: env() });
  };

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "wall-mac-"));
    for (const d of ["bin", "app", "home", "desktop"]) mkdirSync(file(d));
    const bin = (name: string, body: string) => {
      writeFileSync(file(`bin/${name}`), `#!/bin/bash\n${body}\n`);
      chmodSync(file(`bin/${name}`), 0o755);
    };
    // osascript -l JavaScript - screens | - window x y w h | -e 'display dialog "…" …'
    bin(
      "osascript",
      `if [ "$1" = "-e" ]; then for a in "$@"; do case "$a" in "display dialog"*) echo "$a" | sed -e 's/^display dialog "//' -e 's/" buttons.*//' >> "${dir}/dialogs";; esac; done; exit 0; fi
cat >/dev/null
if [ "$4" = "window" ]; then echo "$*" > "${dir}/window-args"; cat "${dir}/window"; else cat "${dir}/screens"; fi`,
    );
    // The wall's address (answers a status code) or Chrome's own status port (answers its pages).
    bin(
      "curl",
      `case "$*" in *127.0.0.1*) cat "${dir}/pages" 2>/dev/null;; *) printf "%s" "$(cat "${dir}/net")";; esac`,
    );
    bin("system_profiler", `cat "${dir}/displays"`);
    // launchd as far as the script can tell: "print" succeeds only while the agent is loaded,
    // "bootstrap" loads it (after refusing as many times as the file "refuse" says).
    bin(
      "launchctl",
      `echo "$*" >> "${dir}/launchctl"
case "$1" in
  print) [ -f "${dir}/loaded" ]; exit $?;;
  bootout) rm -f "${dir}/loaded"; exit 0;;
  bootstrap) n=$(cat "${dir}/refuse" 2>/dev/null || echo 0)
    if [ "$n" -gt 0 ]; then echo $((n - 1)) > "${dir}/refuse"; exit 5; fi
    touch "${dir}/loaded";;
esac
[ -f "${dir}/launchctl-do" ] && bash "${dir}/launchctl-do" "$@"
exit 0`,
    );
    bin("defaults", "exit 0");
    writeFileSync(
      file("chrome"),
      `#!/bin/bash\necho "$*" >> "${dir}/launches"\nwhile :; do sleep 0.2; done\n`,
    );
    chmodSync(file("chrome"), 0o755);
    set("launches", "");
    set("screens", IMAC);
    set("window", "on");
    set("net", "200");
    set("pages", pages("loaded"));
    set("displays", "Displays:\n  iMac:\n");
  });

  afterEach(() => {
    keeper?.kill();
    keeper = null;
    spawnSync("pkill", ["-f", "--", `--user-data-dir=${profile()}`]);
    spawnSync("pkill", ["-f", "--", `${script} run`]);
    rmSync(dir, { recursive: true, force: true });
  });

  const lastArg = (flag: string) =>
    new RegExp(`--${flag}=(\\S+)`).exec(launches().at(-1) ?? "")?.[1];

  it("follows the LED, the network and Chrome, and never opens the wall anywhere else", async () => {
    startKeeper();
    // Only the iMac's own screen: nothing is opened (the wall would land on it).
    await settle(1_000);
    expect(launches()).toHaveLength(0);
    expect(status()).toBe("wait-screen");

    // The LED comes on while the network is down: still waiting, no error page.
    set("net", "000");
    set("screens", [IMAC, X4S, X16E].join("\n"));
    await settle(1_200);
    expect(launches()).toHaveLength(0);
    expect(status()).toBe("wait-network");

    // The network answers: the wall opens on X16E (not on the larger X4s), full screen, and is
    // called open only after its window was looked for (the other screens are named to the
    // check, so only a window filling one of them counts as misplaced).
    set("net", "200");
    expect(await until(() => launches().length === 1 && running())).toBe(true);
    expect(lastArg("window-position")).toBe("-1920,360");
    expect(lastArg("window-size")).toBe("1920,1080");
    expect(launches()[0]).toContain("--kiosk");
    expect(await until(() => status() === "open")).toBe(true);
    expect(read("window-args")).toContain(
      "window -1920,360,1920,1080 0,0,2560,1440 2560,0,3840,2160",
    );

    // The LED's resolution changes: opened again at the new size.
    set("screens", [IMAC, X4S, "-1920,360,3840,1080\tX16E HDMI"].join("\n"));
    expect(await until(() => lastArg("window-size") === "3840,1080" && running())).toBe(true);
    const opened = launches().length;

    // Someone quits Chrome: opened again.
    execFileSync("pkill", ["-f", "--", `--user-data-dir=${profile()}`]);
    expect(await until(() => launches().length === opened + 1 && running())).toBe(true);

    // The LED is unplugged: the wall is taken down, not left on the iMac.
    set("screens", [IMAC, X4S].join("\n"));
    expect(await until(() => !running())).toBe(true);
    expect(await until(() => status() === "wait-screen")).toBe(true);

    // The LED is back: the wall comes back on it.
    set("screens", [IMAC, X4S, "-1920,360,3840,1080\tX16E HDMI"].join("\n"));
    expect(await until(() => launches().length === opened + 2 && running())).toBe(true);
    expect(await until(() => status() === "open")).toBe(true);

    // The LED is switched to mirroring (plugged in, no screen of its own): said so, and the
    // wall is left alone, because someone may be showing it by hand.
    set("displays", "Displays:\n  iMac:\n  X16E HDMI:\n");
    set("screens", [IMAC, X4S].join("\n"));
    expect(await until(() => status() === "mirrored")).toBe(true);
    expect(running()).toBe(true);
    expect(launches()).toHaveLength(opened + 2);
  }, 60_000);

  it("with the LED off, the other screen that is left never gets the wall", async () => {
    // The venue: X16E off, X4s still on. X4s is the only other screen, and still not the LED.
    set("screens", [IMAC, X4S].join("\n"));
    startKeeper();
    await settle(1_500);
    expect(launches()).toHaveLength(0);
    expect(status()).toBe("wait-screen");
    // The names it saw are in the log, for whoever is helping.
    expect(read("log")).toContain("X4s HDMI");
  }, 20_000);

  it("screen name auto: the only other screen, and nothing when there are two", async () => {
    set("screens", [IMAC, "2560,0,1920,1080\tLED Wall"].join("\n"));
    keeper = spawn("bash", [script, "run"], {
      stdio: "ignore",
      env: { ...env(), WALL_SCREEN: "auto" },
    });
    expect(await until(() => launches().length === 1)).toBe(true);
    expect(lastArg("window-position")).toBe("2560,0");
    set("screens", [IMAC, X4S, "2560,0,1920,1080\tLED Wall"].join("\n"));
    expect(await until(() => !running())).toBe(true);
    expect(launches()).toHaveLength(1);
  }, 20_000);

  it("sees Chrome on another screen, tries the other way of opening once, then says so", async () => {
    set("screens", [IMAC, X16E].join("\n"));
    set("window", "off");
    startKeeper();
    expect(await until(() => launches().length === 2)).toBe(true);
    expect(launches()[0]).toContain("--kiosk");
    expect(launches()[1]).toContain("--start-fullscreen");
    expect(launches()[1]).not.toContain("--kiosk");
    expect(await until(() => status() === "misplaced")).toBe(true);
    // Not in a loop: it stays up the second way and says where it is.
    await settle(2_000);
    expect(launches()).toHaveLength(2);
    expect(read("app/strategy").trim()).toBe("fullscreen");
  }, 30_000);

  it("one reading without the LED, or an unreadable screen list, does not take the wall down", async () => {
    set("screens", [IMAC, X4S, X16E].join("\n"));
    startKeeper();
    expect(await until(() => status() === "open")).toBe(true);
    // The screens cannot be read for a while: nothing is known, nothing is touched.
    set("screens", "");
    await settle(1_500);
    expect(running()).toBe(true);
    expect(launches()).toHaveLength(1);
    expect(status()).toBe("open");
    set("screens", [IMAC, X4S, X16E].join("\n"));
    await settle(800);
    expect(launches()).toHaveLength(1);
  }, 30_000);

  it("Chrome on its own error page: the wall is opened again once the address answers", async () => {
    set("screens", [IMAC, X16E].join("\n"));
    startKeeper();
    expect(await until(() => status() === "open")).toBe(true);
    // The network dropped while the page was loading: Chrome shows its error page for good.
    set("net", "000");
    set("pages", pages("error"));
    expect(await until(() => status() === "wait-network")).toBe(true);
    await settle(1_500);
    expect(launches()).toHaveLength(1);
    // The address answers again: opened afresh, and open once the wall is back.
    set("net", "200");
    expect(await until(() => launches().length === 2)).toBe(true);
    // Still loading (an empty title) is not an error: nothing is opened a third time.
    set("pages", pages("loading"));
    await settle(2_500);
    expect(launches()).toHaveLength(2);
    set("pages", pages("loaded"));
    expect(await until(() => status() === "open")).toBe(true);
    await settle(1_500);
    expect(launches()).toHaveLength(2);
  }, 30_000);

  it("opened in the right place but on Chrome's error page is never called open", async () => {
    set("screens", [IMAC, X16E].join("\n"));
    set("pages", pages("error"));
    set("net", "200");
    // The address answers, so the keeper keeps opening afresh; what matters is the word it uses.
    const seen = new Set<string>();
    startKeeper();
    const end = Date.now() + 5_000;
    while (Date.now() < end) {
      seen.add(status());
      await settle(50);
    }
    expect(seen.has("open")).toBe(false);
    expect(seen.has("wait-network")).toBe(true);
  }, 20_000);

  it("a Chrome that closes right after opening is said so, and opened less often", async () => {
    set("screens", [IMAC, X16E].join("\n"));
    writeFileSync(file("chrome"), `#!/bin/bash\necho "$*" >> "${dir}/launches"\nexit 1\n`);
    startKeeper();
    expect(await until(() => status() === "chrome-fails", 15_000)).toBe(true);
    // Four times the usual gap from here on: at most one more opening in the next 3 seconds.
    const n = launches().length;
    await settle(3_000);
    expect(launches().length - n).toBeLessThanOrEqual(1);
  }, 30_000);

  it("a status port that does not answer concludes nothing", async () => {
    set("screens", [IMAC, X16E].join("\n"));
    set("pages", "");
    startKeeper();
    expect(await until(() => status() === "open")).toBe(true);
    await settle(1_500);
    expect(launches()).toHaveLength(1);
    expect(launches()[0]).toContain("--remote-debugging-port=9339");
  }, 20_000);

  it("a window check that cannot tell concludes nothing", async () => {
    set("screens", [IMAC, X16E].join("\n"));
    set("window", "unknown");
    startKeeper();
    expect(await until(() => status() === "open")).toBe(true);
    expect(launches()).toHaveLength(1);
  }, 20_000);

  describe("install and the two icons", () => {
    // launchctl "starts" the keeper by writing the status it would reach.
    const keeperWillSay = (s: string) =>
      set(
        "launchctl-do",
        `case "$1" in bootstrap|kickstart) echo ${s} > "${dir}/app/status";; esac`,
      );

    it("installs one file, the agent and both icons, and reports that the wall is up", () => {
      set("screens", [IMAC, X4S, X16E].join("\n"));
      keeperWillSay("open");
      const out = run("install");
      expect(out.status).toBe(0);
      expect(readFileSync(file("app/wall-mac.sh"), "utf8")).toBe(readFileSync(script, "utf8"));
      const plist = read("agent.plist");
      expect(plist).toContain("<string>kr.studioshalom.wall</string>");
      expect(plist).toContain(`<string>${file("app/wall-mac.sh")}</string>`);
      expect(plist).toContain("<string>run</string>");
      expect(plist).toContain("<key>RunAtLoad</key><true/>");
      expect(plist).toContain("<key>KeepAlive</key><true/>");
      expect(read("desktop/미디어월 시작.command")).toContain("start");
      expect(read("desktop/미디어월 끄기.command")).toContain("stop");
      expect(read("app/config")).toContain("WALL_SCREEN=X16E");
      expect(out.stdout).toContain("X16E HDMI");
      expect(lines("launchctl").some((l) => l.startsWith("bootstrap "))).toBe(true);
      expect(lines("dialogs").at(-1)).toContain("큰 화면에 미디어월을 띄웠습니다");
    });

    it("「미디어월 시작」 says in one box what happened and what to do", () => {
      set("screens", [IMAC, X4S, X16E].join("\n"));
      keeperWillSay("open");
      run("install");
      const icon = file("desktop/미디어월 시작.command");
      const cases: [string, string][] = [
        ["open", "큰 화면에 미디어월을 띄웠습니다"],
        ["wait-screen", "큰 화면 전원을 켜 주세요"],
        ["mirrored", "「확장된 디스플레이」가 아닙니다"],
        ["wait-network", "와이파이를 확인해 주세요"],
        ["no-chrome", "Google Chrome 이 없습니다"],
        ["chrome-fails", "켜지자마자 꺼지고 있습니다"],
        ["misplaced", "사진 벽이 나와 있으면 그대로 두시면 됩니다"],
        ["starting", "아직 켜지는 중입니다"],
      ];
      for (const [state, words] of cases) {
        keeperWillSay(state);
        rmSync(file("app/status"), { force: true });
        set("dialogs", "");
        const out = spawnSync("bash", [icon], { env: env(), encoding: "utf8" });
        expect(out.status, state).toBe(0);
        expect(lines("dialogs"), state).toHaveLength(1);
        expect(lines("dialogs")[0], state).toContain(words);
        // The same words are in the Terminal window, in case the box is behind something.
        expect(out.stdout, state).toContain(words);
      }
    }, 60_000);

    it("「미디어월 시작」 never repeats what an earlier run left behind", () => {
      set("screens", [IMAC, X4S, X16E].join("\n"));
      keeperWillSay("open");
      run("install");
      // Yesterday's "open" is still on disk, the wall is not running, and today the LED is off.
      set("app/status", "open\n");
      keeperWillSay("wait-screen");
      set("dialogs", "");
      spawnSync("bash", [file("desktop/미디어월 시작.command")], { env: env(), encoding: "utf8" });
      expect(lines("dialogs")).toHaveLength(1);
      expect(lines("dialogs")[0]).toContain("큰 화면 전원을 켜 주세요");
    }, 30_000);

    it("launchd refusing for a moment is asked again; a Mac that will not load it is said so", () => {
      keeperWillSay("open");
      run("install");
      const icon = file("desktop/미디어월 시작.command");
      const off = file("desktop/미디어월 끄기.command");
      spawnSync("bash", [off], { env: env(), encoding: "utf8" });
      // Refuses three times, then loads.
      set("refuse", "3");
      set("dialogs", "");
      spawnSync("bash", [icon], { env: env(), encoding: "utf8" });
      expect(lines("dialogs")[0]).toContain("큰 화면에 미디어월을 띄웠습니다");
      // Never loads (switched off in 로그인 항목).
      spawnSync("bash", [off], { env: env(), encoding: "utf8" });
      set("refuse", "99");
      set("dialogs", "");
      const out = spawnSync("bash", [icon], { env: env(), encoding: "utf8" });
      expect(out.status).toBe(1);
      expect(lines("dialogs")).toHaveLength(1);
      expect(lines("dialogs")[0]).toContain("자동 실행을 막고 있습니다");
    }, 30_000);

    it("「미디어월 끄기」 stops the agent and says how to start again", () => {
      keeperWillSay("open");
      run("install");
      set("launchctl", "");
      set("dialogs", "");
      const out = spawnSync("bash", [file("desktop/미디어월 끄기.command")], {
        env: env(),
        encoding: "utf8",
      });
      expect(out.status).toBe(0);
      expect(lines("launchctl").some((l) => l.startsWith("bootout "))).toBe(true);
      expect(lines("dialogs")[0]).toContain("미디어월을 껐습니다");
      expect(existsSync(file("app/status"))).toBe(false);
    });
  });
});
