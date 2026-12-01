// @vitest-environment node
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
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
 * file the test writes: `osascript` (the screen list, where the wall's window is, and it records
 * every dialog), `curl` (the wall's address, and Chrome's status port), `lsof` (who holds that
 * port), `launchctl`, `plutil`, `defaults`, and a fake Chrome that records how it was opened and
 * shows in the real process list under its own path, as Chrome does. `ps` and `kill` are real.
 * What is checked is the script's decisions and words on Linux, NOT macOS, Chrome's window
 * placement or the LED: those are the venue rehearsal's (docs/RUNBOOK.md).
 */
const script =
  process.env.WALL_SCRIPT ?? path.resolve(import.meta.dirname, "../../ops/wall-mac.command");
const paste = path.resolve(import.meta.dirname, "../../ops/wall-mac-paste.sh");
const usable =
  process.platform !== "win32" &&
  spawnSync("pgrep", ["-V"]).error === undefined &&
  spawnSync("python3", ["-V"]).error === undefined;

// What a real Chrome (158) answered on its status port, kept byte for byte: the wall loaded, a
// page that failed to load (same address, the bare host name as its title), one still loading.
const pages = (name: "loaded" | "error" | "loading") =>
  readFileSync(
    path.resolve(import.meta.dirname, `../fixtures/wall-mac/chrome-pages-${name}.json`),
    "utf8",
  );
const WALL_URL = "http://wall.test:8765/wall.html?photos=4";

const IMAC = "0,0,2560,1440\tiMac\textended";
const X4S = "2560,0,3840,2160\tX4s HDMI\textended";
const X16E = "-1920,360,1920,1080\tX16E HDMI\textended";
const LED = "-1920,360,1920,1080";

describe.skipIf(!usable)("media wall on the venue Mac", () => {
  let dir: string;
  let keeper: ChildProcess | null = null;
  const file = (name: string) => path.join(dir, name);
  const set = (name: string, value: string) => writeFileSync(file(name), value);
  const read = (name: string) => (existsSync(file(name)) ? readFileSync(file(name), "utf8") : "");
  const lines = (name: string) => read(name).split("\n").filter(Boolean);
  const launches = () => lines("launches");
  const status = () => read("app/status").trim();
  const profile = () => file("profile");
  /** Pids of fake Chromes started with exactly this profile. */
  const pidsOf = (prof: string) =>
    spawnSync("pgrep", ["-f", "--", `--user-data-dir=${prof} `], { encoding: "utf8" })
      .stdout.split("\n")
      .filter(Boolean);
  const wallPids = () => pidsOf(profile());
  const until = async (check: () => boolean, ms = 8_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (check()) return true;
      await new Promise((r) => setTimeout(r, 50));
    }
    return check();
  };
  const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /** Every status the keeper writes while `ms` passes. */
  const statuses = async (ms: number) => {
    const seen = new Set<string>();
    const end = Date.now() + ms;
    while (Date.now() < end) {
      seen.add(status());
      await settle(25);
    }
    return seen;
  };
  const env = (extra: Record<string, string> = {}) => ({
    ...process.env,
    HOME: file("home"),
    PATH: `${file("bin")}:${process.env.PATH}`,
    WALL_APP_DIR: file("app"),
    WALL_CHROME: file("chrome"),
    WALL_PROFILE: profile(),
    WALL_LOG: file("log"),
    WALL_PLIST: file("agent.plist"),
    WALL_DESKTOP: file("desktop"),
    WALL_URL,
    WALL_SCREEN: "",
    WALL_TITLE: "",
    WALL_POLL: "0.2",
    WALL_MIN_GAP: "1",
    WALL_CHECK_AFTER: "1",
    WALL_PAGE_RETRY: "3",
    WALL_WAIT_STEP: "0.1",
    WALL_WAIT_TRIES: "30",
    ...extra,
  });
  const run = (mode: string, extra: Record<string, string> = {}) =>
    spawnSync("bash", [script, mode], { env: env(extra), encoding: "utf8" });
  const startKeeper = (extra: Record<string, string> = {}) => {
    keeper = spawn("bash", [script, "run"], { stdio: "ignore", env: env(extra) });
  };
  /** A Chrome that is not the wall's: the same program with another profile. */
  const otherChrome = (prof: string) =>
    spawn(file("chrome"), [`--user-data-dir=${prof}`, "--app=https://example.org/"], {
      stdio: "ignore",
      env: { ...process.env, FAKE_LAUNCH_LOG: file("other-launches") },
    });
  const fakeChrome = (python: string) => {
    // exec -a: the process list shows the Chrome path first, then its arguments, as on a Mac.
    writeFileSync(
      file("chrome"),
      `#!/bin/bash\necho "$*" >> "\${FAKE_LAUNCH_LOG:-${dir}/launches}"\nexec -a "$0" python3 -c '${python}' "$@"\n`,
    );
    chmodSync(file("chrome"), 0o755);
  };

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "wall-mac-"));
    for (const d of ["bin", "app", "home", "desktop"]) mkdirSync(file(d));
    const bin = (name: string, body: string) => {
      writeFileSync(file(`bin/${name}`), `#!/bin/bash\n${body}\n`);
      chmodSync(file(`bin/${name}`), 0o755);
    };
    // osascript - "words" (a dialog) | osascript -l JavaScript - screens | - window box pid others…
    bin(
      "osascript",
      `if [ "$1" = "-" ]; then cat >/dev/null; printf '%s\\n' "$2" >> "${dir}/dialogs"; exit 0; fi
cat >/dev/null
if [ "$4" = "window" ]; then echo "$*" > "${dir}/window-args"; cat "${dir}/window"; else cat "${dir}/screens"; fi`,
    );
    // The wall's address (answers a status code) or Chrome's own status port (answers its pages).
    bin(
      "curl",
      `case "$*" in *127.0.0.1*) [ -s "${dir}/pages" ] || exit 7; cat "${dir}/pages";; *) printf "%s" "$(cat "${dir}/net")";; esac`,
    );
    // Who listens on the status port: the pid asked about, unless the file "port-owner" says else.
    bin(
      "lsof",
      `if [ -f "${dir}/port-owner" ]; then cat "${dir}/port-owner"; exit 0; fi
while [ $# -gt 0 ]; do if [ "$1" = "-p" ]; then echo "$2"; exit 0; fi; shift; done`,
    );
    bin("plutil", `[ -f "${dir}/plutil-fail" ] && exit 1; exit 0`);
    bin("defaults", "exit 0");
    // launchd as far as the script can tell: "print" succeeds only while the agent is loaded,
    // "bootstrap" loads it (after refusing as often as "refuse" says), and files make the
    // other verbs fail. "launchctl-do" lets a test stand in for the keeper it would start.
    bin(
      "launchctl",
      `echo "$*" >> "${dir}/launchctl"
case "$1" in
  print) [ -f "${dir}/loaded" ]; exit $?;;
  bootout) [ -f "${dir}/bootout-fail" ] && exit 5; rm -f "${dir}/loaded"; exit 0;;
  kickstart) [ -f "${dir}/kick-fail" ] && exit 3;;
  bootstrap) n=$(cat "${dir}/refuse" 2>/dev/null || echo 0)
    if [ "$n" -gt 0 ]; then echo $((n - 1)) > "${dir}/refuse"; exit 5; fi
    touch "${dir}/loaded";;
esac
[ -f "${dir}/launchctl-do" ] && bash "${dir}/launchctl-do" "$@"
exit 0`,
    );
    fakeChrome("import time; time.sleep(1000000)");
    set("launches", "");
    set("screens", [IMAC, X4S, X16E].join("\n"));
    set("window", "on");
    set("net", "200");
    set("pages", pages("loaded"));
  });

  afterEach(() => {
    keeper?.kill();
    keeper = null;
    spawnSync("pkill", ["-f", "--", `${script} run`]);
    spawnSync("pkill", ["-9", "-f", "--", `${dir}/`]);
    rmSync(dir, { recursive: true, force: true });
  });

  const lastArg = (flag: string) =>
    new RegExp(`--${flag}=(\\S+)`).exec(launches().at(-1) ?? "")?.[1];

  // ── Regression 1: with the LED not there, no other screen ever gets the wall ───────────────
  describe("the LED is the only screen the wall may open on", () => {
    it("X16E off, X4s still on: nothing is opened, whatever the screen setting says", async () => {
      set("screens", [IMAC, X4S].join("\n"));
      startKeeper();
      await settle(1_500);
      expect(launches()).toHaveLength(0);
      expect(status()).toBe("wait-screen");
      expect(read("log")).toContain("X4s HDMI");
      keeper?.kill();
      // "auto" once meant "the only other screen", which is X4s here. It is now only a name
      // no screen has.
      startKeeper({ WALL_SCREEN: "auto" });
      await settle(1_500);
      expect(launches()).toHaveLength(0);
    }, 20_000);

    it("a name that only contains X16E, two screens of that name, a mirrored LED: none is used", async () => {
      set("screens", [IMAC, "2560,0,1920,1080\tX16E HDMI 2\textended"].join("\n"));
      startKeeper();
      await settle(1_200);
      expect(launches()).toHaveLength(0);
      expect(status()).toBe("wait-screen");

      set("screens", [IMAC, X16E, "2560,0,1920,1080\tX16E HDMI\textended"].join("\n"));
      expect(await until(() => status() === "unverified")).toBe(true);
      expect(launches()).toHaveLength(0);

      set("screens", [IMAC, "-1920,360,1920,1080\tX16E HDMI\tmirror"].join("\n"));
      expect(await until(() => status() === "mirrored")).toBe(true);
      await settle(600);
      expect(launches()).toHaveLength(0);
    }, 20_000);

    it("the install offers no list to pick from and keeps the exact name", () => {
      set("screens", [IMAC, X4S].join("\n"));
      set("launchctl-do", `case "$1" in kickstart) echo wait-screen > "${dir}/app/status";; esac`);
      const out = spawnSync("bash", [script], { env: env(), encoding: "utf8", input: "2\n" });
      expect(out.status).toBe(0);
      expect(read("app/config")).toContain("WALL_SCREEN=X16E\\ HDMI");
      expect(read("app/config")).not.toContain("X4s");
      expect(out.stdout).not.toContain("번호");
    }, 20_000);
  });

  // ── Regression 2: "open" only for what was just seen ──────────────────────────────────────
  describe("open is said only when the window and the page were both confirmed", () => {
    it.each([
      ["the window cannot be found", "unknown", "loaded"],
      ["the page is still loading", "on", "loading"],
      ["the status port does not answer", "on", ""],
    ])(
      "%s: unverified, never open, and the wall is left alone",
      async (_what, win, page) => {
        set("window", win);
        set("pages", page ? pages(page as "loaded") : "");
        startKeeper();
        expect(await until(() => status() === "unverified")).toBe(true);
        const seen = await statuses(1_500);
        expect(seen.has("open")).toBe(false);
        expect(launches()).toHaveLength(1);
        expect(wallPids()).toHaveLength(1);
      },
      20_000,
    );

    it("the status port held by another process is not the wall's word", async () => {
      set("port-owner", "1\n");
      startKeeper();
      expect(await until(() => status() === "unverified")).toBe(true);
      expect((await statuses(1_000)).has("open")).toBe(false);
    }, 20_000);

    it("another address, or two pages, in the wall's Chrome is not the wall", async () => {
      set("pages", pages("loaded").replace("wall.html?photos=4", "wall.html?photos=9"));
      startKeeper();
      expect(await until(() => status() === "unverified")).toBe(true);
      const two = pages("loaded").replace(/"type": "service_worker"/, '"type": "page"');
      set("pages", two);
      expect((await statuses(1_000)).has("open")).toBe(false);
    }, 20_000);

    it("「미디어월 시작」 does not announce success for anything but open", () => {
      set("launchctl-do", `case "$1" in kickstart) echo open > "${dir}/app/status";; esac`);
      expect(run("install").status).toBe(0);
      const icon = file("desktop/미디어월 시작.command");
      for (const state of ["unverified", "starting", "wait-screen", "misplaced", ""]) {
        set(
          "launchctl-do",
          `case "$1" in kickstart) [ -n "${state}" ] && echo ${state} > "${dir}/app/status";; esac`,
        );
        set("dialogs", "");
        const out = spawnSync("bash", [icon], { env: env(), encoding: "utf8" });
        expect(lines("dialogs"), state).toHaveLength(1);
        expect(lines("dialogs")[0], state).not.toContain(
          "확인했습니다. 큰 화면에 사진이 보이면 준비가 끝났습니다",
        );
        expect(out.stdout, state).toContain(lines("dialogs")[0]);
      }
    }, 60_000);
  });

  // ── The keeper, one situation after another ───────────────────────────────────────────────
  describe("the keeper over time", () => {
    it("iMac + X4s, then the LED connects, settles, and the page is the wall", async () => {
      set("screens", [IMAC, X4S].join("\n"));
      startKeeper();
      await settle(1_200);
      expect(launches()).toHaveLength(0);
      set("screens", [IMAC, X4S, X16E].join("\n"));
      expect(await until(() => status() === "open")).toBe(true);
      expect(launches()).toHaveLength(1);
      expect(lastArg("window-position")).toBe("-1920,360");
      expect(lastArg("window-size")).toBe("1920,1080");
      expect(launches()[0]).toContain("--kiosk");
      // The window was asked about by the wall's own pid, against the LED and the other screens.
      expect(read("window-args")).toContain(
        `window ${LED} ${wallPids()[0]} 0,0,2560,1440 2560,0,3840,2160`,
      );
    }, 20_000);

    it("one unreadable screen list: no longer called open, nothing closed, open again after", async () => {
      startKeeper();
      expect(await until(() => status() === "open")).toBe(true);
      const pid = wallPids()[0];
      set("screens", "");
      expect(await until(() => status() === "unverified")).toBe(true);
      await settle(800);
      set("screens", [IMAC, X4S, X16E].join("\n"));
      expect(await until(() => status() === "open")).toBe(true);
      expect(launches()).toHaveLength(1);
      expect(wallPids()).toEqual([pid]);
    }, 20_000);

    it("one reading without the LED does not close the wall; two do, and it returns with the LED", async () => {
      startKeeper();
      expect(await until(() => status() === "open")).toBe(true);
      set("screens", [IMAC, X4S].join("\n"));
      expect(await until(() => wallPids().length === 0)).toBe(true);
      expect(await until(() => status() === "wait-screen")).toBe(true);
      expect(launches()).toHaveLength(1);
      set("screens", [IMAC, X4S, X16E].join("\n"));
      expect(await until(() => status() === "open")).toBe(true);
      expect(launches()).toHaveLength(2);
    }, 30_000);

    it("the window moved away or hidden: no longer open, and not restarted for it", async () => {
      startKeeper();
      expect(await until(() => status() === "open")).toBe(true);
      set("window", "unknown");
      expect(await until(() => status() === "unverified")).toBe(true);
      await settle(1_500);
      expect(launches()).toHaveLength(1);
      set("window", "on");
      expect(await until(() => status() === "open")).toBe(true);
    }, 20_000);

    it("filling another screen: the other way once, then closed for good, never a loop", async () => {
      set("window", "off");
      startKeeper();
      expect(await until(() => launches().length === 2)).toBe(true);
      expect(launches()[0]).toContain("--kiosk");
      expect(launches()[1]).toContain("--start-fullscreen");
      expect(launches()[1]).not.toContain("--kiosk");
      expect(await until(() => status() === "misplaced")).toBe(true);
      // Not left on the other screen, and not opened a third time.
      expect(wallPids()).toHaveLength(0);
      await settle(2_500);
      expect(launches()).toHaveLength(2);
      expect(status()).toBe("misplaced");
    }, 30_000);

    it("Chrome's error page: waits for the address, opens afresh, then waits longer each time", async () => {
      startKeeper();
      expect(await until(() => status() === "open")).toBe(true);
      set("net", "000");
      set("pages", pages("error"));
      expect(await until(() => status() === "wait-network")).toBe(true);
      await settle(1_200);
      expect(launches()).toHaveLength(1);
      // The address answers again but the page stays broken: one fresh opening now…
      set("net", "200");
      expect(await until(() => launches().length === 2)).toBe(true);
      // …and no third one inside the wait that follows it (3 s here).
      await settle(2_000);
      expect(launches()).toHaveLength(2);
      expect((await statuses(300)).has("open")).toBe(false);
      // Recovery: the wall's page is back, and a later failure can be recovered from again.
      set("pages", pages("loaded"));
      expect(await until(() => status() === "open", 12_000)).toBe(true);
    }, 40_000);

    it("a Chrome that closes right after opening is said so, and opened less often", async () => {
      writeFileSync(file("chrome"), `#!/bin/bash\necho "$*" >> "${dir}/launches"\nexit 1\n`);
      startKeeper();
      expect(await until(() => status() === "chrome-fails", 15_000)).toBe(true);
      const n = launches().length;
      await settle(3_000);
      expect(launches().length - n).toBeLessThanOrEqual(1);
    }, 30_000);
  });

  // ── Only the wall's own Chrome is ever touched ────────────────────────────────────────────
  describe("the wall's Chrome and everyone else's", () => {
    it("a personal Chrome and a look-alike profile are neither counted nor closed", async () => {
      const personal = otherChrome(file("personal"));
      const lookalike = otherChrome(`${profile()}2`);
      await settle(300);
      startKeeper();
      expect(await until(() => status() === "open")).toBe(true);
      expect(launches()).toHaveLength(1);
      // The LED goes: the wall is closed, the others are not.
      set("screens", [IMAC, X4S].join("\n"));
      expect(await until(() => wallPids().length === 0)).toBe(true);
      await settle(500);
      expect(pidsOf(file("personal"))).toHaveLength(1);
      expect(pidsOf(`${profile()}2`)).toHaveLength(1);
      // And stop leaves them too.
      run("stop");
      expect(pidsOf(file("personal"))).toHaveLength(1);
      expect(pidsOf(`${profile()}2`)).toHaveLength(1);
      personal.kill();
      lookalike.kill();
    }, 30_000);

    it("a wall already running when the keeper starts is checked, not opened again", async () => {
      const wall = spawn(
        file("chrome"),
        [`--user-data-dir=${profile()}`, "--kiosk", `--app=${WALL_URL}`],
        {
          stdio: "ignore",
        },
      );
      await settle(300);
      const pid = wallPids();
      set("launches", "");
      startKeeper();
      expect(await until(() => status() === "open")).toBe(true);
      expect(launches()).toHaveLength(0);
      expect(wallPids()).toEqual(pid);
      wall.kill();
    }, 20_000);

    it("two processes on the wall's profile: nothing is assumed and nothing is signalled", async () => {
      const a = otherChrome(profile());
      const b = otherChrome(profile());
      await settle(300);
      set("screens", [IMAC, X4S].join("\n"));
      startKeeper();
      expect(await until(() => status() === "unverified")).toBe(true);
      await settle(800);
      expect(wallPids()).toHaveLength(2);
      expect(launches()).toHaveLength(0);
      a.kill();
      b.kill();
    }, 20_000);

    it("something on the wall's profile that is not recognisably its Chrome: no second opening", async () => {
      // Measured with a real Chrome started through a wrapper: it runs under another path.
      writeFileSync(
        file("wrapped"),
        `#!/bin/bash\nexec -a /somewhere/else/chrome python3 -c 'import time; time.sleep(1000000)' "$@"\n`,
      );
      chmodSync(file("wrapped"), 0o755);
      const wrapped = spawn(file("wrapped"), [`--user-data-dir=${profile()}`, "--kiosk"], {
        stdio: "ignore",
      });
      await settle(300);
      startKeeper();
      expect(await until(() => status() === "unverified")).toBe(true);
      await settle(2_000);
      expect(launches()).toHaveLength(0);
      expect(wallPids()).toHaveLength(1);
      wrapped.kill();
    }, 20_000);

    it("a Chrome that will not quit is not killed harder, and is not called closed", async () => {
      fakeChrome(
        "import signal,time; signal.signal(signal.SIGTERM, signal.SIG_IGN); time.sleep(1000000)",
      );
      startKeeper();
      expect(await until(() => status() === "open")).toBe(true);
      set("screens", [IMAC, X4S].join("\n"));
      expect(await until(() => read("log").includes("could not close"), 15_000)).toBe(true);
      expect(wallPids()).toHaveLength(1);
      expect(status()).toBe("unverified");
      // 「미디어월 끄기」 says it could not confirm, instead of "stopped".
      set("dialogs", "");
      keeper?.kill();
      const out = run("stop");
      expect(out.status).toBe(1);
      expect(lines("dialogs")[0]).toContain("꺼졌는지 확인하지 못했습니다");
    }, 40_000);
  });

  // ── The two icons ─────────────────────────────────────────────────────────────────────────
  describe("the icons", () => {
    const keeperWillSay = (s: string) =>
      set("launchctl-do", `case "$1" in kickstart) echo ${s} > "${dir}/app/status";; esac`);
    const icon = () => file("desktop/미디어월 시작.command");
    const off = () => file("desktop/미디어월 끄기.command");
    const press = (f: string) => spawnSync("bash", [f], { env: env(), encoding: "utf8" });
    beforeEach(() => {
      keeperWillSay("open");
      expect(run("install").status).toBe(0);
      set("dialogs", "");
    });

    it("「미디어월 시작」 says what was checked and the one thing to do", () => {
      const cases: [string, string][] = [
        ["open", "미디어월 창과 페이지를 확인했습니다"],
        ["unverified", "확인하지 못했습니다. 큰 화면을 봐 주세요"],
        ["misplaced", "다른 화면에서 열려서 닫았습니다"],
        ["wait-screen", "큰 화면 전원과 HDMI 선을 확인해 주세요"],
        ["mirrored", "「큰 화면 설정 되돌리기」"],
        ["wait-network", "미디어월 주소가 열리지 않습니다"],
        ["no-chrome", "Google Chrome 이 없습니다"],
        ["chrome-fails", "켜지자마자 꺼지고 있습니다"],
        ["starting", "아직 켜지는 중입니다"],
      ];
      for (const [state, words] of cases) {
        keeperWillSay(state);
        set("dialogs", "");
        const out = press(icon());
        expect(out.status, state).toBe(0);
        expect(lines("dialogs"), state).toHaveLength(1);
        expect(lines("dialogs")[0], state).toContain(words);
        expect(out.stdout, state).toContain(words);
      }
    }, 90_000);

    it("yesterday's open on disk is never repeated", () => {
      set("app/status", "open\n");
      keeperWillSay("wait-screen");
      press(icon());
      expect(lines("dialogs")).toHaveLength(1);
      expect(lines("dialogs")[0]).toContain("큰 화면을 찾지 못했습니다");
    }, 30_000);

    it("registered but not started, or not registered at all: said so, with no cause guessed", () => {
      set("kick-fail", "");
      let out = press(icon());
      expect(out.status).toBe(1);
      expect(lines("dialogs")[0]).toContain("자동 실행을 시작하지 못했습니다");
      expect(lines("dialogs")[0]).not.toContain("로그인 항목");
      expect(read("log")).toContain("kickstart refused");
      rmSync(file("kick-fail"));

      press(off());
      set("refuse", "99");
      set("dialogs", "");
      out = press(icon());
      expect(out.status).toBe(1);
      expect(lines("dialogs")[0]).toContain("자동 실행을 시작하지 못했습니다");
      expect(read("log")).toContain("bootstrap refused");
    }, 60_000);

    it("launchd refusing for a moment right after a stop is asked again", () => {
      press(off());
      set("refuse", "3");
      set("dialogs", "");
      press(icon());
      expect(lines("dialogs")[0]).toContain("미디어월 창과 페이지를 확인했습니다");
    }, 30_000);

    it("a second start while one is running answers 'already starting', not from its leftovers", () => {
      mkdirSync(file("app/start.lock"));
      set("launchctl", "");
      const out = press(icon());
      expect(out.status).toBe(0);
      expect(lines("dialogs")[0]).toContain("이미 켜는 중입니다");
      expect(lines("launchctl").some((l) => l.startsWith("kickstart"))).toBe(false);
    }, 20_000);

    it("「미디어월 끄기」 says stopped only when the agent and the wall are gone", () => {
      const out = press(off());
      expect(out.status).toBe(0);
      expect(lines("dialogs")[0]).toContain("미디어월을 껐습니다");
      expect(existsSync(file("app/status"))).toBe(false);

      keeperWillSay("open");
      press(icon());
      set("bootout-fail", "");
      set("dialogs", "");
      const refused = press(off());
      expect(refused.status).toBe(1);
      expect(lines("dialogs")[0]).toContain("멈추지 못했습니다");
    }, 30_000);

    it("status prints one snapshot: screens, target, the wall's process, window, page, last state", async () => {
      rmSync(file("app/status"), { force: true });
      startKeeper();
      expect(await until(() => wallPids().length === 1 && status() === "open")).toBe(true);
      const out = run("status").stdout;
      expect(out).toContain("X16E HDMI\textended");
      expect(out).toContain(`고른 화면        : ${LED}`);
      expect(out).toContain(`미디어월 Chrome  : ${wallPids()[0]}`);
      expect(out).toMatch(/창 위치 +: on/);
      expect(out).toMatch(/페이지 +: ok/);
      expect(out).toMatch(/마지막 상태 +: open/);
    }, 20_000);
  });

  // ── Install ───────────────────────────────────────────────────────────────────────────────
  describe("install", () => {
    const ok = () =>
      set("launchctl-do", `case "$1" in kickstart) echo open > "${dir}/app/status";; esac`);

    it("publishes one script, the agent and both icons, into folders with spaces and Korean", () => {
      const app = file("앱 지원/studio shalom");
      const desk = file("바탕 화면");
      mkdirSync(desk);
      set("launchctl-do", `case "$1" in kickstart) echo open > "${app}/status";; esac`);
      const out = run("install", { WALL_APP_DIR: app, WALL_DESKTOP: desk });
      expect(out.status).toBe(0);
      expect(readFileSync(path.join(app, "wall-mac.sh"), "utf8")).toBe(
        readFileSync(script, "utf8"),
      );
      const plist = read("agent.plist");
      expect(plist).toContain("<string>kr.studioshalom.wall</string>");
      expect(plist).toContain(`<string>${path.join(app, "wall-mac.sh")}</string>`);
      expect(plist).toContain("<string>run</string>");
      // The icons run from those folders.
      set("dialogs", "");
      const start = spawnSync("bash", [path.join(desk, "미디어월 시작.command")], {
        env: env({ WALL_APP_DIR: app, WALL_DESKTOP: desk }),
        encoding: "utf8",
      });
      expect(start.status).toBe(0);
      expect(lines("dialogs")).toHaveLength(1);
      expect(spawnSync("bash", ["-n", path.join(desk, "미디어월 끄기.command")]).status).toBe(0);
      expect(lines("dialogs").at(-1)).toContain("미디어월 창과 페이지를 확인했습니다");
    }, 30_000);

    it.each([
      [
        "the desktop folder is not there",
        () => rmSync(file("desktop"), { recursive: true }),
        "바탕화면 폴더",
      ],
      [
        "the agent file does not check out",
        () => set("plutil-fail", ""),
        "자동 실행 파일이 올바르지 않습니다",
      ],
      [
        "the old agent cannot be stopped",
        () => (set("loaded", ""), set("bootout-fail", "")),
        "이전 자동 실행을 멈추지 못했습니다",
      ],
    ])(
      "%s: nothing is published and success is not announced",
      (_what, breakIt, words) => {
        ok();
        breakIt();
        const out = run("install");
        expect(out.status).toBe(1);
        expect(out.stdout).toContain(words);
        expect(lines("dialogs").at(-1)).toContain("설치를 마치지 못했습니다");
        expect(lines("dialogs").join("\n")).not.toContain("확인했습니다");
        expect(existsSync(file("app/wall-mac.sh"))).toBe(false);
        expect(existsSync(file("agent.plist"))).toBe(false);
        expect(existsSync(file("desktop/미디어월 시작.command"))).toBe(false);
        // No staging folder is left behind.
        expect(
          spawnSync("bash", ["-c", `ls -A "${file("app")}" | grep -c install`], {
            encoding: "utf8",
          }).stdout.trim(),
        ).toBe("0");
      },
      30_000,
    );

    it("installing over a running wall stops that wall first, and only that", async () => {
      ok();
      const old = otherChrome(profile());
      const personal = otherChrome(file("personal"));
      await settle(300);
      expect(run("install").status).toBe(0);
      expect(wallPids()).toHaveLength(0);
      expect(pidsOf(file("personal"))).toHaveLength(1);
      old.kill();
      personal.kill();
    }, 30_000);

    it("the text pasted into Terminal decodes to the script, byte for byte", () => {
      const text = spawnSync("bash", [paste], { encoding: "utf8" });
      expect(text.status).toBe(0);
      const out = file("decoded.command");
      // What the person pastes, with the two fixed paths pointed into the test folder.
      const cmds = text.stdout
        .split("/tmp/wall-mac.command")
        .join(out)
        .replace(/\nbash [^\n]*\n?$/, "\n");
      expect(text.stdout).toMatch(/\nbash \/tmp\/wall-mac\.command\n$/);
      expect(spawnSync("bash", ["-c", cmds]).status).toBe(0);
      expect(readFileSync(out).equals(readFileSync(script))).toBe(true);
      // Nothing in it that a shell would expand or that history expansion would touch.
      const body = text.stdout.split("\n").slice(1, -3).join("\n");
      expect(body).toMatch(/^[A-Za-z0-9+/=\n]+$/);
    });
  });
});
