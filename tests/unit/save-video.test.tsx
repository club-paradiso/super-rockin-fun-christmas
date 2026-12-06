import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SaveVideo } from "@/app/p/[token]/save-video";
import { MP4 } from "../helpers/images";

function video() {
  return new Response(MP4, { headers: { "content-type": "video/mp4" } });
}

const revoke = vi.fn();
beforeEach(() => {
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = () => "blob:clip";
      static revokeObjectURL = revoke;
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("reuses the downloaded clip after a cancelled share and releases it on a new QR", async () => {
  const share = vi
    .fn()
    .mockRejectedValueOnce(new DOMException("cancelled", "AbortError"))
    .mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { userAgent: "iPhone", canShare: () => true, share });
  const get = vi
    .fn()
    .mockResolvedValueOnce(video())
    .mockResolvedValue(new Response(null, { status: 404 }));
  vi.stubGlobal("fetch", get);
  const view = render(<SaveVideo videoUrl="/p/a/video" initialMime="video/mp4" />);
  await screen.findByTestId("video-preview");
  const button = screen.getByTestId("video-download-button");
  fireEvent.click(button);
  await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
  fireEvent.click(button);
  expect(share).toHaveBeenCalledTimes(2);
  expect(share.mock.calls[0]![0].files[0]).toBe(share.mock.calls[1]![0].files[0]);
  expect(get).toHaveBeenCalledTimes(1);
  view.rerender(<SaveVideo videoUrl="/p/b/video" initialMime={null} />);
  expect(revoke).toHaveBeenCalledWith("blob:clip");
  expect(screen.queryByTestId("video-preview")).toBeNull();
  expect(screen.queryByTestId("video-download-button")).toBeNull();
});

it("aborts a pending transfer and ignores a late result for another guest", async () => {
  const late = Promise.withResolvers<Response>();
  const get = vi.fn().mockReturnValueOnce(late.promise).mockResolvedValue(video());
  vi.stubGlobal("fetch", get);
  const view = render(<SaveVideo videoUrl="/p/a/video" initialMime="video/mp4" />);
  expect(screen.getByTestId("video-download-button").getAttribute("href")).toBe(
    "/p/a/video?download=1",
  );
  view.rerender(<SaveVideo videoUrl="/p/b/video" initialMime={null} />);
  expect(get.mock.calls[0]![1].signal.aborted).toBe(true);
  const stale = video();
  late.resolve(stale);
  await screen.findByTestId("video-preview");
  expect(stale.bodyUsed).toBe(false);
  expect(screen.getByTestId("video-file-download").getAttribute("href")).toBe(
    "/p/b/video?download=1",
  );
});

it("keeps the file when the browser cannot decode the preview", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(video()));
  render(<SaveVideo videoUrl="/p/a/video" initialMime="video/mp4" />);
  fireEvent.error(await screen.findByTestId("video-preview"));
  expect(screen.queryByTestId("video-preview")).toBeNull();
  expect(screen.getByTestId("video-download-button").getAttribute("href")).toBe("blob:clip");
});
