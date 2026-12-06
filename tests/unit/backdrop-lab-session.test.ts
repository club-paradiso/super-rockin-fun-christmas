// @vitest-environment node
import { describe, expect, it } from "vitest";
import { FAULTS, withFault, type Fault } from "@/lib/backdrop-lab/faults";
import { DeliveryError, type LabRenderRequest } from "@/lib/backdrop-lab/session";
import { LabError, type CaptureFrame, type MatteAdapter } from "@/lib/backdrop-lab/types";
import {
  controllerWith,
  decodeToRgba,
  encodeJpeg,
  envelopeFor,
  frameOf,
  halfMask,
  heldAdapter,
  pixel,
  sha,
  solid,
  tick,
} from "../helpers/backdrop-lab";

/** Session A is a red picture, session B a blue one: their outputs cannot be mistaken. */
const RED = [220, 30, 30] as const;
const BLUE = [30, 40, 220] as const;
const legacy = (rgb: readonly [number, number, number], id: string) =>
  frameOf(solid(960, 720, rgb), "legacy", id);

const request = (frame: CaptureFrame, over: Partial<LabRenderRequest> = {}): LabRenderRequest => ({
  captureId: frame.captureId,
  adapterId: "synthetic",
  refine: "raw",
  backdropId: "01",
  format: "webp",
  ...over,
});

const instant: MatteAdapter = {
  modelId: "synthetic",
  cancel: "none",
  init: async () => undefined,
  segment: async (frame) => envelopeFor(frame, halfMask(frame)),
  dispose: () => undefined,
};

const code = (promise: Promise<unknown>) =>
  promise.then(
    () => "resolved",
    (e: unknown) => (e instanceof LabError ? e.message : `other:${String(e)}`),
  );

describe("one inference at a time", () => {
  it("never runs two models at once, whatever is asked for", async () => {
    const held = heldAdapter();
    const second = heldAdapter();
    const { controller } = controllerWith({
      synthetic: held.adapter,
      "synthetic-residual": second.adapter,
    });
    const a = legacy(RED, "a");
    const b = legacy(BLUE, "b");
    controller.addCapture(a);
    controller.addCapture(b);
    const jobs = [
      controller.render(request(a)),
      controller.render(request(b)),
      controller.render(request(a, { adapterId: "synthetic-residual" })),
    ];
    await tick();
    expect(held.calls.length + second.calls.length).toBe(1);
    expect(controller.inferenceBusy).toBe(true);
    held.answer(0);
    await tick();
    expect(held.calls.length + second.calls.length).toBe(2);
    held.answer(1);
    await tick();
    second.answer(0);
    const results = await Promise.all(jobs);
    expect(results.map((r) => r.output.state)).toEqual(["VERIFIED", "VERIFIED", "VERIFIED"]);
    expect(held.peak()).toBe(1);
    expect(controller.inferenceBusy).toBe(false);
  });

  it("keeps the slot of a model that cannot be interrupted until it has really finished", async () => {
    const held = heldAdapter("none");
    const { controller } = controllerWith({ synthetic: held.adapter });
    const a = legacy(RED, "a");
    const b = legacy(BLUE, "b");
    controller.addCapture(a);
    controller.addCapture(b);
    const first = controller.render(request(a));
    await tick();
    const jobId = controller.runs[0]!.jobId;
    controller.cancel(jobId);
    expect(await code(first)).toBe("cancel");
    const next = controller.render(request(b));
    await tick();
    // The cancelled job's model is still running: B has not been started.
    expect(held.calls.length).toBe(1);
    expect(controller.inferenceBusy).toBe(true);
    held.answer(0);
    await tick();
    expect(held.calls.length).toBe(2);
    held.answer(1);
    expect((await next).output.captureId).toBe(b.captureId);
    expect(controller.job(jobId)?.state).toBe("canceled");
  });

  it("stops a model that can be interrupted", async () => {
    const held = heldAdapter("abortable");
    const { controller } = controllerWith({ synthetic: held.adapter });
    const a = legacy(RED, "a");
    controller.addCapture(a);
    const first = controller.render(request(a));
    await tick();
    controller.cancel(controller.runs[0]!.jobId);
    expect(await code(first)).toBe("cancel");
    expect(held.calls[0]!.signal?.aborted).toBe(true);
    await tick();
    expect(controller.inferenceBusy).toBe(false);
  });

  it("times a silent model out, and still waits for it before the next one", async () => {
    const held = heldAdapter("none");
    // The second call answers by itself: the 20 ms limit is real time, and a busy machine must
    // not be able to time the second job out between its start and the test's answer.
    const segment = held.adapter.segment.bind(held.adapter);
    held.adapter.segment = (frame, signal) => {
      const answer = segment(frame, signal);
      if (held.calls.length === 2) held.answer(1);
      return answer;
    };
    const { controller } = controllerWith(
      { synthetic: held.adapter },
      { limits: { inferTimeoutMs: 20 } },
    );
    const a = legacy(RED, "a");
    const b = legacy(BLUE, "b");
    controller.addCapture(a);
    controller.addCapture(b);
    expect(await code(controller.render(request(a)))).toBe("timeout:infer");
    const next = controller.render(request(b));
    await tick();
    expect(held.calls.length).toBe(1);
    held.answer(0);
    await next;
    expect(held.calls.length).toBe(2);
    // The late answer of the timed-out job made no output.
    expect(controller.runs[0]).toMatchObject({
      state: "failed",
      errorCode: "timeout",
      outputId: "",
    });
  });

  it("makes one job of the same request asked twice", async () => {
    const held = heldAdapter();
    const { controller } = controllerWith({ synthetic: held.adapter });
    const a = legacy(RED, "a");
    controller.addCapture(a);
    const one = controller.render(request(a));
    const two = controller.render(request(a));
    expect(two).toBe(one);
    await tick();
    held.answer(0);
    await one;
    expect(held.calls.length).toBe(1);
    expect(controller.runs.length).toBe(1);
  });
});

describe("the matte is reused only where it is the same matte", () => {
  it("does not ask the model again when only the backdrop changes", async () => {
    const { controller } = controllerWith({ synthetic: instant });
    const a = legacy(RED, "a");
    controller.addCapture(a);
    const hashes = new Set<string>();
    for (const backdropId of ["01", "02", "04", "12", "14", "15", "01"]) {
      const result = await controller.render(request(a, { backdropId }));
      hashes.add(result.output.sha256);
      expect(result.timings.matteFromCache).toBe(backdropId !== "01" || hashes.size > 1);
    }
    expect(controller.inferenceCalls.get("synthetic")).toBe(1);
    expect(hashes.size).toBe(6);
  });

  it("does not ask again for another refinement of the same answer", async () => {
    const { controller } = controllerWith({ synthetic: instant });
    const a = legacy(RED, "a");
    controller.addCapture(a);
    for (const refine of ["raw", "edge", "guided"] as const)
      await controller.render(request(a, { refine }));
    expect(controller.inferenceCalls.get("synthetic")).toBe(1);
  });

  it("removes loose pieces only when asked, as its own result, with no new inference", async () => {
    // The left half is the person; a block in the upper right touches nobody.
    const withPiece: MatteAdapter = {
      ...instant,
      segment: async (frame) => {
        const data = halfMask(frame);
        for (let y = 40; y < 100; y++)
          for (let x = 800; x < 880; x++) data[y * frame.width + x] = 1;
        return envelopeFor(frame, data);
      },
    };
    const { controller } = controllerWith({ synthetic: withPiece });
    const a = legacy(RED, "a");
    controller.addCapture(a);
    const off = await controller.render(request(a));
    const on = await controller.render(request(a, { cleanup: "islands" }));
    const offAgain = await controller.render(request(a, { cleanup: "off" }));
    expect(controller.inferenceCalls.get("synthetic")).toBe(1);
    expect(off.islands).toBeNull();
    expect(on.islands).toMatchObject({ found: 2, kept: 1, removed: 1 });
    expect(on.output.sha256).not.toBe(off.output.sha256);
    expect(on.job.renderRevision).not.toBe(off.job.renderRevision);
    // Turning it off again is the first picture, not a picture that lost its piece for good.
    expect(offAgain.output.sha256).toBe(off.output.sha256);
    const at = (r: typeof off, x: number, y: number) => r.alpha.data[y * a.width + x];
    expect(at(off, 840, 70)).toBe(1);
    expect(at(on, 840, 70)).toBe(0);
    expect(at(on, 100, 300)).toBe(1);
    const rows = controller.runs.map((r) => [r.cleanup, r.islands?.removed ?? null]);
    expect(rows).toEqual([
      ["off", null],
      ["islands", 1],
      ["off", null],
    ]);
    controller.reset();
    expect(controller.heldBytes()).toMatchObject({ alphas: 0 });
  });

  it("estimates edge colour only when asked, as its own result, with no new inference", async () => {
    // A soft edge down the middle: alpha falls from 1 to 0 over 40 pixels.
    const softEdge: MatteAdapter = {
      ...instant,
      segment: async (frame) => {
        const data = new Float32Array(frame.width * frame.height);
        for (let y = 0; y < frame.height; y++)
          for (let x = 0; x < frame.width; x++)
            data[y * frame.width + x] = Math.min(1, Math.max(0, (500 - x) / 40));
        return envelopeFor(frame, data);
      },
    };
    const { controller } = controllerWith({ synthetic: softEdge });
    const a = legacy(RED, "a");
    const pixels = new Uint8ClampedArray(a.data);
    controller.addCapture(a);
    const off = await controller.render(request(a));
    const on = await controller.render(request(a, { fringe: "estimate" }));
    const offAgain = await controller.render(request(a, { fringe: "off" }));
    expect(controller.inferenceCalls.get("synthetic")).toBe(1);
    expect(off.edgeColour).toBeNull();
    expect(on.edgeColour!.softShare).toBeGreaterThan(0);
    expect(on.job.renderRevision).not.toBe(off.job.renderRevision);
    expect(offAgain.output.sha256).toBe(off.output.sha256);
    // The alpha is never raised, and neither the cached alpha nor the capture is written to.
    expect(on.alpha.data.every((v, i) => v <= off.alpha.data[i]!)).toBe(true);
    expect(offAgain.alpha).toBe(off.alpha);
    expect(a.data.every((v, i) => v === pixels[i])).toBe(true);
    expect(controller.runs.map((r) => r.fringe)).toEqual(["off", "estimate", "off"]);
    controller.reset();
    expect(controller.heldBytes()).toMatchObject({ alphas: 0, edgeColours: 0 });
  });

  it("asks again for a new capture, another model, and after a reset", async () => {
    const { controller } = controllerWith({ synthetic: instant, "synthetic-residual": instant });
    const a = legacy(RED, "a");
    controller.addCapture(a);
    await controller.render(request(a));
    // The same pixels taken again are a new capture.
    const again = legacy(RED, "a");
    controller.addCapture(again);
    await controller.render(request(again));
    expect(controller.inferenceCalls.get("synthetic")).toBe(2);
    await controller.render(request(a, { adapterId: "synthetic-residual" }));
    expect(controller.inferenceCalls.get("synthetic-residual")).toBe(1);
    controller.reset();
    expect(await code(controller.render(request(a)))).toBe("stale:capture");
    controller.addCapture(a);
    await controller.render(request(a));
    expect(controller.inferenceCalls.get("synthetic")).toBe(3);
  });

  it("drops a render whose backdrop was changed while it was being made", async () => {
    const held = heldAdapter();
    const { controller } = controllerWith({ synthetic: held.adapter });
    const a = legacy(RED, "a");
    controller.addCapture(a);
    const first = controller.render(request(a, { backdropId: "01" }));
    await tick();
    const second = controller.render(request(a, { backdropId: "02" }));
    held.answer(0);
    expect(await code(first)).toBe("stale:revision");
    expect((await second).output.backdropId).toBe("02");
    expect(held.calls.length).toBe(1);
  });
});

describe("sessions do not mix", () => {
  it("gives B's link B's bytes when A answers late, and A's link A's bytes", async () => {
    const held = heldAdapter();
    const { controller } = controllerWith({ synthetic: held.adapter });

    // A finishes one picture and gets a mock QR for it.
    const a = legacy(RED, "a");
    controller.addCapture(a);
    const aDone = controller.render(request(a));
    await tick();
    held.answer(0);
    const aResult = await aDone;
    const aLink = controller.issueMockLink(aResult.output.outputId);
    const aSession = controller.sessionId;

    // A starts another picture; it is still with the model when the session is reset.
    const a2 = legacy([200, 60, 60], "a2");
    controller.addCapture(a2);
    const aLate = controller.render(request(a2));
    await tick();
    controller.reset();
    expect(await code(aLate)).toBe("stale:session_reset");

    // B starts while A's model call is still running.
    const b = legacy(BLUE, "b");
    controller.addCapture(b);
    const bDone = controller.render(request(b));
    await tick();
    expect(held.calls.length).toBe(2);
    held.answer(1); // A's late answer
    await tick();
    held.answer(2); // B's answer
    const bResult = await bDone;
    const bLink = controller.issueMockLink(bResult.output.outputId);

    expect(bResult.output.sessionId).toBe(controller.sessionId);
    expect(bResult.output.sessionId).not.toBe(aSession);
    expect(bResult.output.sha256).not.toBe(aResult.output.sha256);

    const gotB = await controller.readMockLink(bLink);
    expect(gotB.sha256).toBe(bResult.output.sha256);
    expect(sha(gotB.bytes)).toBe(sha(bResult.output.bytes));
    expect(gotB.sessionId).toBe(controller.sessionId);
    // The picture really is B's: the person half is blue.
    expect(pixel(await decodeToRgba(gotB.bytes), 100, 360)[2]).toBeGreaterThan(180);

    const gotA = await controller.readMockLink(aLink);
    expect(gotA.sha256).toBe(aResult.output.sha256);
    expect(gotA.sessionId).toBe(aSession);
    expect(pixel(await decodeToRgba(gotA.bytes), 100, 360)[0]).toBeGreaterThan(180);

    // A's late picture exists nowhere: no output, no run with bytes, nothing to issue.
    const late = controller.runs.find((r) => r.captureId === a2.captureId)!;
    expect(late).toMatchObject({ state: "stale", outputId: "", outputSha256: "" });
    expect(() => controller.issueMockLink(aResult.output.outputId)).toThrow(DeliveryError);
  });

  it("issues a mock QR only for a verified output of the session on screen", async () => {
    const { controller, clock } = controllerWith(
      { synthetic: instant },
      { limits: { mockLinkTtlMs: 1000 } },
    );
    const a = legacy(RED, "a");
    controller.addCapture(a);
    const reason = (run: () => unknown) => {
      try {
        run();
        return "issued";
      } catch (e) {
        return e instanceof DeliveryError ? e.reason : "other";
      }
    };
    expect(reason(() => controller.issueMockLink("output_nope"))).toBe("not_verified");
    expect(reason(() => controller.issueMockLink(a.captureId))).toBe("not_verified");
    const result = await controller.render(request(a));
    const one = controller.issueMockLink(result.output.outputId);
    const two = controller.issueMockLink(result.output.outputId);
    expect(two).not.toBe(one);
    expect((await controller.readMockLink(one)).sha256).toBe(
      (await controller.readMockLink(two)).sha256,
    );
    await expect(controller.readMockLink("mockqr_unknown")).rejects.toMatchObject({
      reason: "not_found",
    });
    clock.now += 1001;
    await expect(controller.readMockLink(one)).rejects.toMatchObject({ reason: "expired" });
    controller.purge();
    await expect(controller.readMockLink(two)).rejects.toMatchObject({ reason: "not_found" });
  });

  it("keeps an output's bytes its own: a caller cannot change what a link gives", async () => {
    const { controller } = controllerWith({ synthetic: instant });
    const a = legacy(RED, "a");
    controller.addCapture(a);
    const result = await controller.render(request(a));
    const link = controller.issueMockLink(result.output.outputId);
    const got = await controller.readMockLink(link);
    got.bytes.fill(0);
    expect(Object.isFrozen(result.output)).toBe(true);
    expect((await controller.readMockLink(link)).sha256).toBe(result.output.sha256);
  });

  it("holds nothing of a session after its reset", async () => {
    const { controller } = controllerWith({ synthetic: instant });
    const a = legacy(RED, "a");
    controller.addCapture(a);
    await controller.render(request(a));
    expect(controller.heldBytes().captures).toBeGreaterThan(0);
    controller.reset();
    expect(controller.heldBytes()).toMatchObject({ captures: 0, mattes: 0, alphas: 0, outputs: 0 });
    for (let i = 0; i < 20; i++) {
      const f = legacy([i * 10, 50, 50], `loop-${i}`);
      controller.addCapture(f);
      await controller.render(request(f));
      controller.reset();
    }
    expect(controller.heldBytes()).toMatchObject({
      captures: 0,
      mattes: 0,
      alphas: 0,
      outputs: 0,
      mockLinks: 0,
    });
  });
});

describe("a failure never becomes a picture", () => {
  const expectations: Record<Exclude<Fault, "none">, string> = {
    init_fail: "init:forced",
    init_fail_once: "resolved",
    timeout: "timeout:infer",
    mask_nan: "quality:mask_nonfinite",
    mask_empty: "quality:mask_empty",
    mask_full: "quality:mask_full",
    mask_wrong_size: "quality:mask_shape",
    mask_truncated: "quality:mask_shape",
    oom: "memory:allocation",
    composite_fail: "composite:forced",
    composite_fail_once: "resolved",
    encode_fail: "encode:forced",
    encode_fail_once: "resolved",
  };

  for (const fault of FAULTS.filter((f): f is Exclude<Fault, "none"> => f !== "none")) {
    it(`${fault} → ${expectations[fault]}`, async () => {
      const encoded: Uint8Array[] = [];
      const { controller } = controllerWith(
        { synthetic: withFault(instant, () => fault) },
        {
          limits: { inferTimeoutMs: 30 },
          encode: async (image, quality) => {
            const bytes = await encodeJpeg(image, quality);
            encoded.push(bytes);
            return bytes;
          },
        },
      );
      if (fault === "composite_fail") controller.faults.composite = 5;
      if (fault === "composite_fail_once") controller.faults.composite = 1;
      if (fault === "encode_fail") controller.faults.encode = 5;
      if (fault === "encode_fail_once") controller.faults.encode = 1;
      const a = legacy(RED, "a");
      controller.addCapture(a);
      const outcome = await code(controller.render(request(a)));
      expect(outcome).toBe(expectations[fault]);
      const run = controller.runs[0]!;
      if (outcome === "resolved") {
        expect(run).toMatchObject({ state: "verified", retriesUsed: 1 });
        return;
      }
      // No output, no bytes, nothing to hand a link for: and in particular not the capture.
      expect(run).toMatchObject({
        state: "failed",
        outputId: "",
        outputSha256: "",
        outputBytes: 0,
      });
      expect(controller.heldBytes().outputs).toBe(0);
      const original = sha(await encodeJpeg(a));
      for (const bytes of encoded) expect(sha(bytes)).not.toBe(original);
      expect(() => controller.issueMockLink(run.jobId)).toThrow(DeliveryError);
    });
  }

  it("retries once and no more, and only what can be recovered", async () => {
    let fault: Fault = "timeout";
    const { controller } = controllerWith(
      { synthetic: withFault(instant, () => fault) },
      { limits: { inferTimeoutMs: 20 } },
    );
    const a = legacy(RED, "a");
    controller.addCapture(a);
    expect(await code(controller.render(request(a)))).toBe("timeout:infer");
    const first = controller.runs[0]!.jobId;
    // The model never answered, so it still holds the slot: only shutting it down frees it.
    expect(controller.inferenceBusy).toBe(true);
    controller.terminate("synthetic");
    expect(controller.inferenceBusy).toBe(false);
    expect(await code(controller.render(request(a), { retryOf: first }))).toBe("timeout:infer");
    const second = controller.runs[1]!.jobId;
    expect(await code(controller.render(request(a), { retryOf: second }))).toBe("retry_exhausted");
    controller.terminate("synthetic");

    // A mask that is wrong is not retried: the same picture would give the same mask.
    fault = "mask_empty";
    const b = legacy(BLUE, "b");
    controller.addCapture(b);
    expect(await code(controller.render(request(b)))).toBe("quality:mask_empty");
    expect(
      await code(controller.render(request(b), { retryOf: controller.runs.at(-1)!.jobId })),
    ).toBe("retry_exhausted");
  });

  it("does not retry a job of a session that is over", async () => {
    const { controller } = controllerWith({ synthetic: withFault(instant, () => "init_fail") });
    const a = legacy(RED, "a");
    controller.addCapture(a);
    await code(controller.render(request(a)));
    const failed = controller.runs[0]!.jobId;
    controller.reset();
    controller.addCapture(a);
    expect(await code(controller.render(request(a), { retryOf: failed }))).toBe("retry_exhausted");
  });

  it("refuses a capture that is not the profile's size and a backdrop that is not the capture's", async () => {
    const { controller } = controllerWith(
      { synthetic: instant },
      {
        backdrops: {
          "99": {
            ...solid(100, 75, [1, 2, 3]),
            backdropId: "99",
            assetSha256: "x",
            profile: "legacy",
            format: "webp",
            fallback: false,
            releaseStatus: "RELEASE PENDING",
          },
        },
      },
    );
    expect(() => controller.addCapture(frameOf(solid(800, 600, RED), "legacy"))).toThrow(
      /capture_size/,
    );
    const a = legacy(RED, "a");
    controller.addCapture(a);
    expect(await code(controller.render(request(a, { backdropId: "99" })))).toBe(
      "asset:backdrop_size",
    );
  });
});
