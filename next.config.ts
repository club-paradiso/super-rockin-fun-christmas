import type { NextConfig } from "next";
import { parseWallHosts, wallHostRedirects, wallHostRewrites } from "./lib/wall/host";

/** Dedicated media-wall address(es) (D68), read at build time. Unset = no change at all. */
const wallHosts = parseWallHosts(process.env.WALL_HOSTS);

const PEOPLE_TRACE = [
  "./models/people/face_detection_yunet_2023mar.onnx",
  "./node_modules/onnxruntime-web/dist/ort.node.min.mjs",
  "./node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs",
  "./node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm",
];

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  // "same-origin", not "no-referrer": with no-referrer, Chrome sends `Origin: null` on form
  // POSTs, which defeats the Origin-based CSRF check. Guest photo pages set no-referrer themselves.
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  // Camera only for this origin (the kiosk); nothing else is used.
  {
    key: "Permissions-Policy",
    value: "camera=(self), microphone=(), geolocation=(), interest-cohort=()",
  },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // 「촬영 인원」 (D150): the face counter runs on the server with onnxruntime-web (WebAssembly).
  // Loaded from node_modules as is (its .wasm sits next to its module), with the model file.
  serverExternalPackages: ["onnxruntime-web"],
  outputFileTracingIncludes: {
    "/api/kiosk/heartbeat": PEOPLE_TRACE,
    // The page is in the (staff) route group: the key is matched against its app path, with the
    // group (2026-12-21: "/admin/analytics" matched nothing, the page had no model on Vercel).
    "/admin/(staff)/analytics": PEOPLE_TRACE,
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // The look LUTs are plain text (about 750 KB each): say so, and they are sent compressed.
      {
        source: "/looks/:name.cube",
        headers: [{ key: "Content-Type", value: "text/plain; charset=utf-8" }],
      },
    ];
  },
  async rewrites() {
    return { beforeFiles: wallHostRewrites(wallHosts), afterFiles: [], fallback: [] };
  },
  async redirects() {
    return wallHostRedirects(wallHosts, process.env.PUBLIC_BASE_URL?.trim() || null);
  },
};

export default nextConfig;
