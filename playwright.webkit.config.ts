import { defineConfig, devices } from "@playwright/test";
import base from "./playwright.config";

/**
 * A separate modern-WebKit smoke test of the iPadOS 15 compatibility profile.
 * WebKit from Playwright is NOT Safari 15, so device acceptance remains separate.
 */
export default defineConfig({
  ...base,
  projects: [
    {
      name: "kiosk-webkit",
      testMatch: /(?:legacy-ipad|kiosk-frontend)\.spec\.ts/,
      use: {
        ...devices["Desktop Safari"],
        viewport: { width: 768, height: 1024 },
      },
    },
    // 문의 채팅 on a phone-sized WebKit (the engine behind every iPhone browser). Still not a real
    // iPhone: Safari's toolbars, the keyboard and KakaoTalk's in-app browser need a person.
    {
      name: "help-webkit-iphone",
      testMatch: /help\.spec\.ts/,
      use: { ...devices["iPhone 13"] },
    },
  ],
});
