import { describe, expect, it } from "vitest";
import { installPlatform } from "./install-app.ts";

const MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";

describe("home screen installation", () => {
  it.each([
    [
      "Chrome on iPhone",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0 Mobile/15E148 Safari/604.1",
      5,
      "ios",
    ],
    ["iPadOS, which reports a Mac", MAC, 5, "ios"],
    [
      "Chrome on Android",
      "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36",
      5,
      "android",
    ],
    ["Safari on a Mac", MAC, 0, null],
    [
      "a Windows touch laptop",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
      10,
      null,
    ],
  ])("recognizes %s", (_name, userAgent, maxTouchPoints, platform) => {
    expect(installPlatform({ userAgent, maxTouchPoints })).toBe(platform);
  });
});
