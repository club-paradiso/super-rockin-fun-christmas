import { describe, expect, it } from "vitest";
import { oneAtATime } from "@/lib/vision/one-at-a-time";

/** A load the test settles by hand. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("oneAtATime: MediaPipe tasks are created one after another", () => {
  it("does not start the second load before the first has settled", async () => {
    const first = deferred<string>();
    const started: string[] = [];
    const a = oneAtATime(() => {
      started.push("a");
      return first.promise;
    });
    const b = oneAtATime(async () => {
      started.push("b");
      return "b";
    });
    await tick();
    expect(started).toEqual(["a"]);
    first.resolve("a");
    await expect(a).resolves.toBe("a");
    await expect(b).resolves.toBe("b");
    expect(started).toEqual(["a", "b"]);
  });

  it("a failed load never blocks the next one", async () => {
    const a = oneAtATime(() => Promise.reject(new Error("ModuleFactory not set.")));
    const b = oneAtATime(async () => "b");
    await expect(a).rejects.toThrow("ModuleFactory");
    await expect(b).resolves.toBe("b");
  });

  it("a load that throws at once never blocks the next one", async () => {
    const a = oneAtATime<string>(() => {
      throw new Error("no wasm");
    });
    await expect(a).rejects.toThrow("no wasm");
    await expect(oneAtATime(async () => "b")).resolves.toBe("b");
  });

  it("the time limit starts on the load's own turn, and the next waits for the load itself", async () => {
    const first = deferred<string>();
    const started: string[] = [];
    // The caller gives up on the first at once (its limit), but the load is still running.
    const a = oneAtATime(
      () => {
        started.push("a");
        return first.promise;
      },
      () => Promise.reject(new Error("init-timeout")),
    );
    let limitStartedFor: string | null = null;
    const b = oneAtATime(
      async () => {
        started.push("b");
        return "b";
      },
      (work) => {
        limitStartedFor = "b";
        return work;
      },
    );
    await expect(a).rejects.toThrow("init-timeout");
    await tick();
    // Given up, still loading: the second has not started, and its time is not running.
    expect(started).toEqual(["a"]);
    expect(limitStartedFor).toBeNull();
    first.resolve("late");
    await expect(b).resolves.toBe("b");
    expect(started).toEqual(["a", "b"]);
  });
});
