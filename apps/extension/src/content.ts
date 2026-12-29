import { redactUrl, sanitizeConsoleEntry, sanitizeNetworkEntry } from "./redact";

const MESSAGE_SOURCE = "__BUGSNAP_MAIN__";

interface MainWorldMessage {
  source?: unknown;
  kind?: unknown;
  payload?: unknown;
}

chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse): boolean => {
  if (
    message &&
    typeof message === "object" &&
    "type" in message &&
    (message as { type?: unknown }).type === "BUGSNAP_GET_PAGE_INFO"
  ) {
    sendResponse({
      pageUrl: redactUrl(window.location.href),
      deviceInfo: {
        userAgent: navigator.userAgent.slice(0, 512),
        viewport: { width: window.innerWidth, height: window.innerHeight },
        language: (navigator.language || "").slice(0, 32),
      },
    });
    return false;
  }
  return false;
});

window.addEventListener("message", (event: MessageEvent<MainWorldMessage>) => {
  if (event.source !== window) return;
  const data = event.data;
  if (!data || typeof data !== "object") return;
  if (data.source !== MESSAGE_SOURCE) return;

  let kind: "console" | "network";
  let payload: unknown;

  if (data.kind === "console") {
    kind = "console";
    payload = sanitizeConsoleEntry(data.payload);
  } else if (data.kind === "network") {
    kind = "network";
    payload = sanitizeNetworkEntry(data.payload);
  } else {
    return;
  }

  try {
    const maybePromise = chrome.runtime.sendMessage({
      type: "BUGSNAP_LOG",
      kind,
      payload,
    });
    if (maybePromise && typeof maybePromise.catch === "function") {
      maybePromise.catch(() => {
        // Extension context may be invalidated
      });
    }
  } catch {
    // Extension context may be invalidated
  }
});
