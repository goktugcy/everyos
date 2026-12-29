import { create } from "zustand";

const DISMISSED_KEY = "everyos.install-app.dismissed";

/** Chromium's install offer; other browsers only have a manual menu entry. */
interface InstallPromptEvent extends Event {
  prompt(): Promise<unknown>;
}

export type InstallPlatform = "ios" | "android";

/** Phones and tablets whose browser can add a page to the home screen. */
export function installPlatform(device: {
  userAgent: string;
  maxTouchPoints: number;
}): InstallPlatform | null {
  if (/Android/i.test(device.userAgent)) return "android";
  if (/iPhone|iPad|iPod/.test(device.userAgent)) return "ios";
  // iPadOS identifies itself as a Mac, but no Mac has a touch screen.
  if (/Macintosh/.test(device.userAgent) && device.maxTouchPoints > 1) return "ios";
  return null;
}

/** Already opened from the home screen. */
function openedAsApp(): boolean {
  return (
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    window.matchMedia("(display-mode: standalone), (display-mode: fullscreen)").matches
  );
}

function readDismissed(): boolean {
  try {
    return localStorage.getItem(DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

interface InstallAppState {
  prompt: InstallPromptEvent | null;
  /** Opened from the home screen, or just added to it. */
  installed: boolean;
  dismissed: boolean;
}

export const useInstallApp = create<InstallAppState>()(() => ({
  prompt: null,
  installed: false,
  dismissed: false,
}));

/** Remembered per device: another phone of the same user still sees the card. */
export function dismissInstallApp(): void {
  try {
    localStorage.setItem(DISMISSED_KEY, "1");
  } catch {
    // Storage unavailable: the card stays closed for this page.
  }
  useInstallApp.setState({ dismissed: true });
}

export function watchInstallPrompt(): void {
  useInstallApp.setState({ installed: openedAsApp(), dismissed: readDismissed() });
  window.addEventListener("beforeinstallprompt", (event) => {
    // Desktop browsers keep their own install button; only phones and tablets show the card.
    if (!installPlatform(navigator)) return;
    event.preventDefault();
    useInstallApp.setState({ prompt: event as InstallPromptEvent });
  });
  window.addEventListener("appinstalled", () => {
    dismissInstallApp();
    useInstallApp.setState({ prompt: null, installed: true });
  });
}

/** Opens the browser's install dialog. Each offer works once; the manual steps remain after it. */
export async function installApp(): Promise<void> {
  const { prompt } = useInstallApp.getState();
  if (!prompt) return;
  useInstallApp.setState({ prompt: null });
  await prompt.prompt();
}
