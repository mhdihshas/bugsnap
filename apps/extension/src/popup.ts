import { redactUrl, type ConsoleLogEntry, type NetworkLogEntry } from "./redact";

interface TabLogsResponse {
  consoleLogs: ConsoleLogEntry[];
  networkLogs: NetworkLogEntry[];
}

interface DeviceInfo {
  userAgent?: string;
  viewport?: {
    width?: number;
    height?: number;
  };
  language?: string;
}

interface PageInfoResponse {
  pageUrl?: string;
  deviceInfo?: DeviceInfo;
}

interface PendingCapture {
  screenshotDataUrl: string;
  pageUrl: string;
  deviceInfo: DeviceInfo;
  consoleLogs: ConsoleLogEntry[];
  networkLogs: NetworkLogEntry[];
  capturedAt: string;
}

const PNG_DATA_URL_PREFIX = "data:image/png;base64,";
const PENDING_CAPTURE_KEY = "pending_capture";

const consoleCountEl = document.getElementById("console-count") as HTMLElement;
const networkCountEl = document.getElementById("network-count") as HTMLElement;
const logListEl = document.getElementById("log-list") as HTMLElement;
const refreshBtn = document.getElementById("refresh-btn") as HTMLButtonElement;
const clearBtn = document.getElementById("clear-btn") as HTMLButtonElement;
const captureBtn = document.getElementById("capture-btn") as HTMLButtonElement;
const annotateBtn = document.getElementById("annotate-btn") as HTMLButtonElement;
const statusTextEl = document.getElementById("status-text") as HTMLElement;
const errorBannerEl = document.getElementById("error-banner") as HTMLElement;
const previewSectionEl = document.getElementById("preview-section") as HTMLElement;
const previewImgEl = document.getElementById("preview-img") as HTMLImageElement;
const previewUrlEl = document.getElementById("preview-url") as HTMLElement;
const previewMetaEl = document.getElementById("preview-meta") as HTMLElement;
const downloadBtnEl = document.getElementById("download-btn") as HTMLAnchorElement;
const clearPreviewBtn = document.getElementById("clear-preview-btn") as HTMLButtonElement;

let latestLogs: TabLogsResponse = { consoleLogs: [], networkLogs: [] };
let latestCapture: {
  screenshotDataUrl: string;
  pageUrl: string;
  deviceInfo: DeviceInfo;
} | null = null;

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function showError(message: string): void {
  errorBannerEl.textContent = message;
  errorBannerEl.classList.remove("hidden");
}

function clearError(): void {
  errorBannerEl.textContent = "";
  errorBannerEl.classList.add("hidden");
}

function clearPreview(): void {
  latestCapture = null;
  previewImgEl.removeAttribute("src");
  downloadBtnEl.setAttribute("href", "#");
  previewUrlEl.textContent = "";
  previewMetaEl.textContent = "";
  previewSectionEl.classList.add("hidden");
}

async function getActiveTab(): Promise<chrome.tabs.Tab | null> {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0] ?? null;
}

async function getActiveTabId(): Promise<number | null> {
  const tab = await getActiveTab();
  const tabId = tab?.id;
  return typeof tabId === "number" ? tabId : null;
}

function renderLogs(data: TabLogsResponse): void {
  const consoleLogs = Array.isArray(data.consoleLogs) ? data.consoleLogs : [];
  const networkLogs = Array.isArray(data.networkLogs) ? data.networkLogs : [];
  latestLogs = { consoleLogs, networkLogs };

  consoleCountEl.textContent = String(consoleLogs.length);
  networkCountEl.textContent = String(networkLogs.length);

  logListEl.textContent = "";

  const combined: Array<{ timestamp: string; kind: "console" | "network"; text: string; level?: string }> = [];

  for (const entry of consoleLogs) {
    const stackLine = entry.stack ? `\n${entry.stack.split("\n").slice(0, 2).join("\n")}` : "";
    combined.push({
      timestamp: entry.timestamp,
      kind: "console",
      level: entry.level,
      text: `[${formatTime(entry.timestamp)}] CONSOLE.${entry.level.toUpperCase()}\n${entry.message}${stackLine}`,
    });
  }

  for (const entry of networkLogs) {
    const duration = typeof entry.durationMs === "number" ? ` (${entry.durationMs}ms)` : "";
    const errorDetail = entry.errorText ? ` — ${entry.errorText}` : "";
    combined.push({
      timestamp: entry.timestamp,
      kind: "network",
      text: `[${formatTime(entry.timestamp)}] ${entry.method} ${entry.status}${duration}\n${entry.url}${errorDetail}`,
    });
  }

  if (combined.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "No logs captured for this tab yet.";
    logListEl.appendChild(empty);
    return;
  }

  combined.sort((a, b) => b.timestamp.localeCompare(a.timestamp));

  const recent = combined.slice(0, 30);
  for (const item of recent) {
    const pre = document.createElement("pre");
    pre.className =
      item.kind === "network"
        ? "log-item network"
        : item.level === "warn"
          ? "log-item warn"
          : "log-item error";
    pre.textContent = item.text;
    logListEl.appendChild(pre);
  }
}

async function loadLogs(): Promise<void> {
  try {
    const tabId = await getActiveTabId();
    if (tabId === null) {
      statusTextEl.textContent = "No tab";
      renderLogs({ consoleLogs: [], networkLogs: [] });
      return;
    }

    statusTextEl.textContent = "Active";
    const response = (await chrome.runtime.sendMessage({
      type: "BUGSNAP_GET_TAB_LOGS",
      tabId,
    })) as TabLogsResponse | undefined;

    renderLogs(response ?? { consoleLogs: [], networkLogs: [] });
  } catch {
    statusTextEl.textContent = "Error";
    renderLogs({ consoleLogs: [], networkLogs: [] });
  }
}

async function handleClear(): Promise<void> {
  try {
    const tabId = await getActiveTabId();
    if (tabId === null) return;

    await chrome.runtime.sendMessage({
      type: "BUGSNAP_CLEAR_TAB_LOGS",
      tabId,
    });
    await loadLogs();
  } catch {
    statusTextEl.textContent = "Error";
  }
}

async function handleCapture(): Promise<void> {
  clearError();
  captureBtn.disabled = true;

  try {
    const tab = await getActiveTab();
    if (!tab || typeof tab.windowId !== "number") {
      showError("No active browser tab found to capture.");
      return;
    }

    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
    if (typeof dataUrl !== "string" || !dataUrl.startsWith(PNG_DATA_URL_PREFIX)) {
      showError("Screenshot capture returned an invalid image format.");
      return;
    }

    let pageUrl = redactUrl(tab.url ?? "");
    let deviceInfo: DeviceInfo = {};
    let metaText = "Viewport: unavailable";

    if (typeof tab.id === "number") {
      try {
        const info = (await chrome.tabs.sendMessage(tab.id, {
          type: "BUGSNAP_GET_PAGE_INFO",
        })) as PageInfoResponse | undefined;

        if (info && typeof info === "object") {
          if (typeof info.pageUrl === "string" && info.pageUrl.length > 0) {
            pageUrl = redactUrl(info.pageUrl);
          }
          if (info.deviceInfo && typeof info.deviceInfo === "object") {
            deviceInfo = info.deviceInfo;
          }
          const viewport = info.deviceInfo?.viewport;
          const width = viewport?.width;
          const height = viewport?.height;
          const language = info.deviceInfo?.language || "unknown";
          if (typeof width === "number" && typeof height === "number") {
            metaText = `Viewport: ${width} x ${height} | Lang: ${language}`;
          } else {
            metaText = `Lang: ${language}`;
          }
        }
      } catch {
        metaText = "Page metadata unavailable on this tab.";
      }
    }

    latestCapture = {
      screenshotDataUrl: dataUrl,
      pageUrl,
      deviceInfo,
    };

    previewImgEl.src = dataUrl;
    downloadBtnEl.href = dataUrl;
    downloadBtnEl.download = "bugsnap-capture.png";
    previewUrlEl.textContent = pageUrl || "URL unavailable";
    previewMetaEl.textContent = metaText;
    previewSectionEl.classList.remove("hidden");
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to capture screenshot.";
    showError(`Capture failed: ${message}`);
  } finally {
    captureBtn.disabled = false;
  }
}

async function handleAnnotateAndReport(): Promise<void> {
  clearError();
  if (!latestCapture || !latestCapture.screenshotDataUrl.startsWith(PNG_DATA_URL_PREFIX)) {
    showError("Capture a screenshot before opening the editor.");
    return;
  }

  const pendingCapture: PendingCapture = {
    screenshotDataUrl: latestCapture.screenshotDataUrl,
    pageUrl: latestCapture.pageUrl,
    deviceInfo: latestCapture.deviceInfo,
    consoleLogs: latestLogs.consoleLogs,
    networkLogs: latestLogs.networkLogs,
    capturedAt: new Date().toISOString(),
  };

  try {
    await chrome.storage.session.set({ [PENDING_CAPTURE_KEY]: pendingCapture });
    await chrome.tabs.create({ url: chrome.runtime.getURL("editor.html") });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Unable to save pending capture draft.";
    showError(`Failed to open editor: ${message}`);
  }
}

captureBtn.addEventListener("click", () => {
  void handleCapture();
});

annotateBtn.addEventListener("click", () => {
  void handleAnnotateAndReport();
});

clearPreviewBtn.addEventListener("click", () => {
  clearPreview();
});

refreshBtn.addEventListener("click", () => {
  void loadLogs();
});

clearBtn.addEventListener("click", () => {
  void handleClear();
});

void loadLogs();
