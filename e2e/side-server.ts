import { spawn, type ChildProcess } from "node:child_process";

/**
 * A second `next start` on the build the run already made, with exactly the environment given
 * (nothing of this process's own but PATH and HOME): how the specs of the local booth prove that
 * it needs no setting at all, and that SHALOM_MODE=public closes the event.
 */
export async function startSideServer(port: number, env: Record<string, string> = {}) {
  let output = "";
  const child: ChildProcess = spawn(
    process.execPath,
    ["node_modules/next/dist/bin/next", "start", "-p", String(port), "-H", "127.0.0.1"],
    {
      env: {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
        NODE_ENV: "production",
        NEXT_TELEMETRY_DISABLED: "1",
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  child.stdout?.on("data", (d) => (output += d));
  child.stderr?.on("data", (d) => (output += d));
  const origin = `http://127.0.0.1:${port}`;
  const until = Date.now() + 40_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`side server stopped:\n${output}`);
    if (
      await fetch(`${origin}/booth.webmanifest`).then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    if (Date.now() > until) {
      child.kill();
      throw new Error(`side server did not start:\n${output}`);
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return {
    origin,
    /** Everything it printed: the app logs one JSON line per event. */
    log: () => output,
    stop: () =>
      new Promise<void>((resolve) => {
        if (child.exitCode !== null) return resolve();
        child.once("exit", () => resolve());
        child.kill();
      }),
  };
}
