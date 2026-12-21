import { afterEach, describe, expect, it, vi } from "vitest";
import { resetPeopleCountForTests, startPeopleCountWorker } from "@/lib/people/server";

/** The hub's 12:00 · 22:00 timer and its test-only switch (PEOPLE_COUNT_TIMER, e2e/env.ts). */
describe("people-count hub timer", () => {
  afterEach(() => {
    resetPeopleCountForTests();
    vi.unstubAllEnvs();
  });
  const timer = () => (globalThis as { __ftlPeopleWorker?: unknown }).__ftlPeopleWorker;

  it("starts by default", () => {
    startPeopleCountWorker();
    expect(timer()).toBeDefined();
  });

  it("PEOPLE_COUNT_TIMER=off keeps it from starting", () => {
    vi.stubEnv("PEOPLE_COUNT_TIMER", "off");
    startPeopleCountWorker();
    expect(timer()).toBeUndefined();
  });
});
