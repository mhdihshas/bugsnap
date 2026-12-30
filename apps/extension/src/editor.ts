import { redactUrl, type ConsoleLogEntry, type NetworkLogEntry } from "./redact";

interface DeviceInfo {
  userAgent?: string;
  viewport?: {
    width?: number;
    height?: number;
  };
  language?: string;
}

interface PendingCapture {
  screenshotDataUrl: string;
  pageUrl?: string;
  deviceInfo?: DeviceInfo;
  consoleLogs?: ConsoleLogEntry[];
  networkLogs?: NetworkLogEntry[];
  capturedAt?: string;
}

type ToolKind = "box" | "arrow" | "pen" | "redact";

interface Point {
  x: number;
  y: number;
}

interface ShapeAnnotation {
  tool: "box" | "arrow" | "redact";
  color: string;
  lineWidth: number;
  start: Point;
  end: Point;
}

interface PenAnnotation {
  tool: "pen";
  color: string;
  lineWidth: number;
  points: Point[];
}

type Annotation = ShapeAnnotation | PenAnnotation;

const PNG_DATA_URL_PREFIX = "data:image/png;base64,";
const WEBP_DATA_URL_PREFIX = "data:image/webp;base64,";
const PENDING_CAPTURE_KEY = "pending_capture";
const SETTINGS_STORAGE_KEY = "bugsnap_settings";
const DEFAULT_API_BASE_URL = "http://127.0.0.1:8787";
const REDACT_FILL_COLOR = "#09090b";
const MAX_EXPORT_WIDTH = 1920;
const MAX_SUBMIT_IMAGE_BYTES = 2.8 * 1024 * 1024;
const MAX_SCREENSHOT_DATA_URL_LEN = 5_000_000;

interface BugSnapSettings {
  apiBaseUrl: string;
  apiKey: string;
}

interface AiAnalysis {
  ai_summary: string;
  repro_steps: string[];
  expected_result: string;
  actual_result: string;
  suspected_layer: "ui" | "api" | "network" | "auth" | "other";
  severity: "low" | "medium" | "high" | "critical";
}

interface ApiErrorResponse {
  ok?: false;
  error?: string;
}

interface ListBugsResponse extends Omit<ApiErrorResponse, "ok"> {
  ok?: boolean;
  total?: number;
}

interface CreateBugResponse extends Omit<ApiErrorResponse, "ok"> {
  ok?: boolean;
  bug?: {
    id?: string;
  };
}

interface AnalyzeBugResponse extends Omit<ApiErrorResponse, "ok"> {
  ok?: boolean;
  analysis?: AiAnalysis;
}

const canvas = document.getElementById("editor-canvas") as HTMLCanvasElement;
const ctx = canvas.getContext("2d");
const canvasWrapEl = document.getElementById("canvas-wrap") as HTMLElement;
const emptyStateEl = document.getElementById("empty-state") as HTMLElement;

const titleInputEl = document.getElementById("bug-title") as HTMLInputElement;
const descriptionInputEl = document.getElementById("bug-description") as HTMLTextAreaElement;

const metaUrlEl = document.getElementById("meta-url") as HTMLElement;
const metaViewportEl = document.getElementById("meta-viewport") as HTMLElement;
const metaLanguageEl = document.getElementById("meta-language") as HTMLElement;
const metaTimestampEl = document.getElementById("meta-timestamp") as HTMLElement;

const tabConsoleBtn = document.getElementById("tab-console") as HTMLButtonElement;
const tabNetworkBtn = document.getElementById("tab-network") as HTMLButtonElement;
const logListEl = document.getElementById("log-list") as HTMLElement;

const apiSettingsDetailsEl = document.getElementById("api-settings") as HTMLDetailsElement;
const apiBaseUrlInputEl = document.getElementById("api-base-url") as HTMLInputElement;
const apiKeyInputEl = document.getElementById("api-key-input") as HTMLInputElement;
const toggleKeyBtn = document.getElementById("toggle-key-btn") as HTMLButtonElement;
const saveSettingsBtn = document.getElementById("save-settings-btn") as HTMLButtonElement;
const testConnectionBtn = document.getElementById("test-connection-btn") as HTMLButtonElement;
const settingsStatusEl = document.getElementById("settings-status") as HTMLElement;

const submissionCardEl = document.getElementById("submission-card") as HTMLElement;
const submissionBannerEl = document.getElementById("submission-banner") as HTMLElement;
const savedBugIdEl = document.getElementById("saved-bug-id") as HTMLElement;
const aiReportEl = document.getElementById("ai-report") as HTMLElement;
const aiSeverityBadgeEl = document.getElementById("ai-severity-badge") as HTMLElement;
const aiLayerBadgeEl = document.getElementById("ai-layer-badge") as HTMLElement;
const aiSummaryEl = document.getElementById("ai-summary") as HTMLElement;
const aiReproStepsEl = document.getElementById("ai-repro-steps") as HTMLOListElement;
const aiExpectedEl = document.getElementById("ai-expected") as HTMLElement;
const aiActualEl = document.getElementById("ai-actual") as HTMLElement;

const runAiCheckboxEl = document.getElementById("run-ai-checkbox") as HTMLInputElement;
const submitBtn = document.getElementById("submit-btn") as HTMLButtonElement;

const undoBtn = document.getElementById("undo-btn") as HTMLButtonElement;
const clearMarksBtn = document.getElementById("clear-marks-btn") as HTMLButtonElement;
const discardBtn = document.getElementById("discard-btn") as HTMLButtonElement;
const exportWebpBtn = document.getElementById("export-webp-btn") as HTMLButtonElement;
const exportPngBtn = document.getElementById("export-png-btn") as HTMLButtonElement;

const toolButtons = Array.from(document.querySelectorAll<HTMLButtonElement>(".tool-btn"));
const colorButtons = Array.from(document.querySelectorAll<HTMLButtonElement>(".swatch"));
const widthButtons = Array.from(document.querySelectorAll<HTMLButtonElement>(".width-btn"));

let activeTool: ToolKind = "box";
let activeColor = "#ef4444";
let activeLineWidth = 4;
let activeLogTab: "console" | "network" = "console";

let baseImage: HTMLImageElement | null = null;
let currentDraft: PendingCapture | null = null;
let annotations: Annotation[] = [];
let activeAnnotation: Annotation | null = null;
let activePointerId: number | null = null;
let isSubmitting = false;
let lastSavedBugId: string | null = null;

let consoleLogs: ConsoleLogEntry[] = [];
let networkLogs: NetworkLogEntry[] = [];

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}

function normalizeApiBaseUrl(raw: string): string | null {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol === "https:") {
    return trimmed;
  }
  if (
    parsed.protocol === "http:" &&
    (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
  ) {
    return trimmed;
  }
  return null;
}

function estimateBase64Bytes(dataUrl: string): number {
  const commaIndex = dataUrl.indexOf(",");
  if (commaIndex === -1) return Number.POSITIVE_INFINITY;
  const base64 = dataUrl.slice(commaIndex + 1);
  return Math.floor((base64.length * 3) / 4);
}

function setSettingsStatus(
  message: string,
  tone: "neutral" | "ok" | "warn" | "error" = "neutral"
): void {
  settingsStatusEl.textContent = message;
  settingsStatusEl.className = "status-line";
  if (tone !== "neutral") {
    settingsStatusEl.classList.add(tone);
  }
}

function setSubmissionBanner(
  message: string,
  tone: "neutral" | "ok" | "warn" | "error" = "neutral"
): void {
  submissionCardEl.classList.remove("hidden");
  submissionBannerEl.textContent = message;
  submissionBannerEl.className = "result-banner";
  if (tone !== "neutral") {
    submissionBannerEl.classList.add(tone);
  }
}

function showSavedBugId(bugId: string): void {
  lastSavedBugId = bugId;
  savedBugIdEl.textContent = `Bug ID: ${bugId}`;
  savedBugIdEl.classList.remove("hidden");
}

function clearAiReport(): void {
  aiReportEl.classList.add("hidden");
  aiSeverityBadgeEl.textContent = "";
  aiSeverityBadgeEl.className = "report-badge";
  aiLayerBadgeEl.textContent = "";
  aiSummaryEl.textContent = "";
  aiReproStepsEl.textContent = "";
  aiExpectedEl.textContent = "";
  aiActualEl.textContent = "";
}

function renderAiReport(analysis: AiAnalysis): void {
  aiSeverityBadgeEl.textContent = `Severity: ${analysis.severity}`;
  aiSeverityBadgeEl.className = `report-badge severity-${analysis.severity}`;
  aiLayerBadgeEl.textContent = `Layer: ${analysis.suspected_layer}`;
  aiSummaryEl.textContent = analysis.ai_summary;

  aiReproStepsEl.textContent = "";
  for (const step of analysis.repro_steps) {
    const li = document.createElement("li");
    li.textContent = step;
    aiReproStepsEl.appendChild(li);
  }

  aiExpectedEl.textContent = analysis.expected_result;
  aiActualEl.textContent = analysis.actual_result;
  aiReportEl.classList.remove("hidden");
}

function resetSubmissionCard(): void {
  lastSavedBugId = null;
  submissionCardEl.classList.add("hidden");
  submissionBannerEl.textContent = "";
  submissionBannerEl.className = "result-banner";
  savedBugIdEl.textContent = "";
  savedBugIdEl.classList.add("hidden");
  clearAiReport();
}

function sanitizeHttpUrlForPayload(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  const redacted = redactUrl(rawUrl).slice(0, 2048);
  try {
    const parsed = new URL(redacted);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return redacted;
    }
    return null;
  } catch {
    return null;
  }
}

function buildConsoleLogsPayload(): ConsoleLogEntry[] {
  return consoleLogs.slice(-50).map((entry) => {
    const level: ConsoleLogEntry["level"] =
      entry.level === "error" ||
      entry.level === "warn" ||
      entry.level === "log" ||
      entry.level === "info"
        ? entry.level
        : "error";
    const result: ConsoleLogEntry = {
      level,
      message: String(entry.message ?? "").slice(0, 2000),
      timestamp: String(entry.timestamp || new Date().toISOString()).slice(0, 64),
    };
    if (typeof entry.stack === "string" && entry.stack.length > 0) {
      result.stack = entry.stack.slice(0, 4000);
    }
    return result;
  });
}

function buildNetworkLogsPayload(): NetworkLogEntry[] {
  return networkLogs.slice(-50).map((entry) => {
    const status =
      typeof entry.status === "number" && Number.isFinite(entry.status)
        ? Math.min(599, Math.max(0, Math.trunc(entry.status)))
        : 0;
    const result: NetworkLogEntry = {
      url: redactUrl(String(entry.url ?? "")).slice(0, 2048),
      method: String(entry.method || "GET").slice(0, 16),
      status,
      timestamp: String(entry.timestamp || new Date().toISOString()).slice(0, 64),
    };
    if (
      typeof entry.durationMs === "number" &&
      Number.isFinite(entry.durationMs) &&
      entry.durationMs >= 0
    ) {
      result.durationMs = entry.durationMs;
    }
    if (typeof entry.errorText === "string" && entry.errorText.length > 0) {
      result.errorText = entry.errorText.slice(0, 1000);
    }
    return result;
  });
}

function buildDeviceInfoPayload(info: DeviceInfo | undefined): DeviceInfo {
  const result: DeviceInfo = {};
  if (typeof info?.userAgent === "string" && info.userAgent.length > 0) {
    result.userAgent = info.userAgent.slice(0, 512);
  }
  const width = info?.viewport?.width;
  const height = info?.viewport?.height;
  if (
    typeof width === "number" &&
    typeof height === "number" &&
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width > 0 &&
    height > 0
  ) {
    result.viewport = { width, height };
  }
  if (typeof info?.language === "string" && info.language.length > 0) {
    result.language = info.language.slice(0, 32);
  }
  return result;
}

function showEmptyState(): void {
  baseImage = null;
  currentDraft = null;
  annotations = [];
  activeAnnotation = null;
  canvasWrapEl.classList.add("hidden");
  emptyStateEl.classList.remove("hidden");
  exportWebpBtn.disabled = true;
  exportPngBtn.disabled = true;
  undoBtn.disabled = true;
  clearMarksBtn.disabled = true;
  submitBtn.disabled = true;
}

function updateActionButtons(): void {
  const hasImage = baseImage !== null;
  const hasMarks = annotations.length > 0;
  exportWebpBtn.disabled = !hasImage;
  exportPngBtn.disabled = !hasImage;
  undoBtn.disabled = !hasImage || !hasMarks;
  clearMarksBtn.disabled = !hasImage || !hasMarks;
  submitBtn.disabled = !hasImage || isSubmitting;
}

function getCanvasPoint(event: PointerEvent): Point {
  const rect = canvas.getBoundingClientRect();
  const scaleX = rect.width > 0 ? canvas.width / rect.width : 1;
  const scaleY = rect.height > 0 ? canvas.height / rect.height : 1;
  return {
    x: (event.clientX - rect.left) * scaleX,
    y: (event.clientY - rect.top) * scaleY,
  };
}

function drawAnnotation(targetCtx: CanvasRenderingContext2D, annotation: Annotation): void {
  targetCtx.save();
  targetCtx.lineCap = "round";
  targetCtx.lineJoin = "round";

  if (annotation.tool === "box") {
    const x = Math.min(annotation.start.x, annotation.end.x);
    const y = Math.min(annotation.start.y, annotation.end.y);
    const width = Math.abs(annotation.end.x - annotation.start.x);
    const height = Math.abs(annotation.end.y - annotation.start.y);
    targetCtx.strokeStyle = annotation.color;
    targetCtx.lineWidth = annotation.lineWidth;
    targetCtx.strokeRect(x, y, width, height);
  } else if (annotation.tool === "redact") {
    const x = Math.min(annotation.start.x, annotation.end.x);
    const y = Math.min(annotation.start.y, annotation.end.y);
    const width = Math.abs(annotation.end.x - annotation.start.x);
    const height = Math.abs(annotation.end.y - annotation.start.y);
    targetCtx.fillStyle = REDACT_FILL_COLOR;
    targetCtx.fillRect(x, y, width, height);
  } else if (annotation.tool === "arrow") {
    const { start, end, lineWidth, color } = annotation;
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const len = Math.hypot(dx, dy);
    if (len > 0.5) {
      const angle = Math.atan2(dy, dx);
      const headLength = Math.max(12, lineWidth * 4);
      const lineEndX = end.x - Math.cos(angle) * (headLength * 0.65);
      const lineEndY = end.y - Math.sin(angle) * (headLength * 0.65);

      targetCtx.strokeStyle = color;
      targetCtx.fillStyle = color;
      targetCtx.lineWidth = lineWidth;

      targetCtx.beginPath();
      targetCtx.moveTo(start.x, start.y);
      targetCtx.lineTo(lineEndX, lineEndY);
      targetCtx.stroke();

      targetCtx.beginPath();
      targetCtx.moveTo(end.x, end.y);
      targetCtx.lineTo(
        end.x - headLength * Math.cos(angle - Math.PI / 6),
        end.y - headLength * Math.sin(angle - Math.PI / 6)
      );
      targetCtx.lineTo(
        end.x - headLength * Math.cos(angle + Math.PI / 6),
        end.y - headLength * Math.sin(angle + Math.PI / 6)
      );
      targetCtx.closePath();
      targetCtx.fill();
    }
  } else if (annotation.tool === "pen") {
    const { points, color, lineWidth } = annotation;
    if (points.length === 1) {
      const first = points[0];
      if (first) {
        targetCtx.fillStyle = color;
        targetCtx.beginPath();
        targetCtx.arc(first.x, first.y, lineWidth / 2, 0, Math.PI * 2);
        targetCtx.fill();
      }
    } else if (points.length > 1) {
      const first = points[0];
      if (first) {
        targetCtx.strokeStyle = color;
        targetCtx.lineWidth = lineWidth;
        targetCtx.beginPath();
        targetCtx.moveTo(first.x, first.y);
        for (let i = 1; i < points.length; i += 1) {
          const pt = points[i];
          if (pt) {
            targetCtx.lineTo(pt.x, pt.y);
          }
        }
        targetCtx.stroke();
      }
    }
  }

  targetCtx.restore();
}

function renderScene(targetCtx: CanvasRenderingContext2D, width: number, height: number): void {
  if (!baseImage) return;
  targetCtx.clearRect(0, 0, width, height);
  targetCtx.drawImage(baseImage, 0, 0, width, height);

  const scaleX = baseImage.naturalWidth > 0 ? width / baseImage.naturalWidth : 1;
  const scaleY = baseImage.naturalHeight > 0 ? height / baseImage.naturalHeight : 1;

  targetCtx.save();
  targetCtx.scale(scaleX, scaleY);
  for (const annotation of annotations) {
    drawAnnotation(targetCtx, annotation);
  }
  if (activeAnnotation) {
    drawAnnotation(targetCtx, activeAnnotation);
  }
  targetCtx.restore();
}

function redraw(): void {
  if (!ctx || !baseImage) return;
  renderScene(ctx, canvas.width, canvas.height);
  updateActionButtons();
}

function renderLogs(): void {
  tabConsoleBtn.textContent = `Console (${consoleLogs.length})`;
  tabNetworkBtn.textContent = `Network (${networkLogs.length})`;
  tabConsoleBtn.classList.toggle("active", activeLogTab === "console");
  tabNetworkBtn.classList.toggle("active", activeLogTab === "network");

  logListEl.textContent = "";

  if (activeLogTab === "console") {
    if (consoleLogs.length === 0) {
      const empty = document.createElement("div");
      empty.className = "log-empty";
      empty.textContent = "No console logs captured.";
      logListEl.appendChild(empty);
      return;
    }

    for (const entry of consoleLogs) {
      const pre = document.createElement("pre");
      pre.className = entry.level === "warn" ? "log-item warn" : "log-item error";
      const stack = entry.stack ? `\n${entry.stack.split("\n").slice(0, 3).join("\n")}` : "";
      pre.textContent = `[${entry.level.toUpperCase()}] ${entry.message}${stack}`;
      logListEl.appendChild(pre);
    }
  } else {
    if (networkLogs.length === 0) {
      const empty = document.createElement("div");
      empty.className = "log-empty";
      empty.textContent = "No failed network requests captured.";
      logListEl.appendChild(empty);
      return;
    }

    for (const entry of networkLogs) {
      const pre = document.createElement("pre");
      pre.className = "log-item network";
      const duration = typeof entry.durationMs === "number" ? ` (${entry.durationMs}ms)` : "";
      const errorDetail = entry.errorText ? ` — ${entry.errorText}` : "";
      pre.textContent = `${entry.method} ${entry.status}${duration}\n${entry.url}${errorDetail}`;
      logListEl.appendChild(pre);
    }
  }
}

function renderMetadata(draft: Pick<PendingCapture, "pageUrl" | "deviceInfo" | "capturedAt">): void {
  const safeUrl = draft.pageUrl ? redactUrl(draft.pageUrl) : "—";
  metaUrlEl.textContent = safeUrl || "—";

  const width = draft.deviceInfo?.viewport?.width;
  const height = draft.deviceInfo?.viewport?.height;
  metaViewportEl.textContent =
    typeof width === "number" && typeof height === "number" ? `${width} x ${height}` : "—";

  metaLanguageEl.textContent = draft.deviceInfo?.language || "—";
  metaTimestampEl.textContent = draft.capturedAt ? formatTime(draft.capturedAt) : "—";
}

function exportCanvasDataUrl(
  mimeType: "image/webp" | "image/png",
  quality?: number
): string | null {
  if (!baseImage) return null;

  const naturalWidth = baseImage.naturalWidth;
  const naturalHeight = baseImage.naturalHeight;
  const scale = naturalWidth > MAX_EXPORT_WIDTH ? MAX_EXPORT_WIDTH / naturalWidth : 1;
  const exportWidth = Math.max(1, Math.round(naturalWidth * scale));
  const exportHeight = Math.max(1, Math.round(naturalHeight * scale));

  const offscreen = document.createElement("canvas");
  offscreen.width = exportWidth;
  offscreen.height = exportHeight;
  const offCtx = offscreen.getContext("2d");
  if (!offCtx) return null;

  renderScene(offCtx, exportWidth, exportHeight);

  return quality !== undefined
    ? offscreen.toDataURL(mimeType, quality)
    : offscreen.toDataURL(mimeType);
}

function triggerExport(mimeType: "image/webp" | "image/png", filename: string, quality?: number): void {
  const dataUrl = exportCanvasDataUrl(mimeType, quality);
  if (!dataUrl) return;

  const link = document.createElement("a");
  link.href = dataUrl;
  link.download = filename;
  link.click();
}

canvas.addEventListener("pointerdown", (event: PointerEvent) => {
  if (!baseImage || activePointerId !== null) return;
  if (event.button !== 0) return;

  const point = getCanvasPoint(event);
  activePointerId = event.pointerId;
  canvas.setPointerCapture(event.pointerId);

  if (activeTool === "pen") {
    activeAnnotation = {
      tool: "pen",
      color: activeColor,
      lineWidth: activeLineWidth,
      points: [point],
    };
  } else {
    activeAnnotation = {
      tool: activeTool,
      color: activeTool === "redact" ? REDACT_FILL_COLOR : activeColor,
      lineWidth: activeLineWidth,
      start: point,
      end: point,
    };
  }

  redraw();
});

canvas.addEventListener("pointermove", (event: PointerEvent) => {
  if (activePointerId !== event.pointerId || !activeAnnotation) return;
  const point = getCanvasPoint(event);

  if (activeAnnotation.tool === "pen") {
    activeAnnotation = {
      ...activeAnnotation,
      points: [...activeAnnotation.points, point],
    };
  } else {
    activeAnnotation = {
      ...activeAnnotation,
      end: point,
    };
  }

  redraw();
});

function finishPointerStroke(event: PointerEvent): void {
  if (activePointerId !== event.pointerId || !activeAnnotation) return;

  try {
    canvas.releasePointerCapture(event.pointerId);
  } catch {
    // Ignore if already released
  }

  annotations = [...annotations, activeAnnotation];
  activeAnnotation = null;
  activePointerId = null;
  redraw();
}

canvas.addEventListener("pointerup", finishPointerStroke);
canvas.addEventListener("pointercancel", finishPointerStroke);

for (const btn of toolButtons) {
  btn.addEventListener("click", () => {
    const tool = btn.dataset.tool;
    if (tool === "box" || tool === "arrow" || tool === "pen" || tool === "redact") {
      activeTool = tool;
      for (const b of toolButtons) {
        b.classList.toggle("active", b === btn);
      }
    }
  });
}

for (const btn of colorButtons) {
  btn.addEventListener("click", () => {
    const color = btn.dataset.color;
    if (color) {
      activeColor = color;
      for (const b of colorButtons) {
        b.classList.toggle("active", b === btn);
      }
    }
  });
}

for (const btn of widthButtons) {
  btn.addEventListener("click", () => {
    const parsed = Number(btn.dataset.width);
    if (Number.isFinite(parsed) && parsed > 0) {
      activeLineWidth = parsed;
      for (const b of widthButtons) {
        b.classList.toggle("active", b === btn);
      }
    }
  });
}

undoBtn.addEventListener("click", () => {
  if (annotations.length === 0) return;
  annotations = annotations.slice(0, -1);
  redraw();
});

clearMarksBtn.addEventListener("click", () => {
  if (annotations.length === 0) return;
  annotations = [];
  redraw();
});

discardBtn.addEventListener("click", () => {
  void chrome.storage.session.remove(PENDING_CAPTURE_KEY).then(() => {
    consoleLogs = [];
    networkLogs = [];
    renderMetadata({});
    renderLogs();
    resetSubmissionCard();
    showEmptyState();
  });
});

toggleKeyBtn.addEventListener("click", () => {
  const isPassword = apiKeyInputEl.type === "password";
  apiKeyInputEl.type = isPassword ? "text" : "password";
  toggleKeyBtn.textContent = isPassword ? "Hide" : "Show";
});

saveSettingsBtn.addEventListener("click", () => {
  void handleSaveSettings();
});

testConnectionBtn.addEventListener("click", () => {
  void handleTestConnection();
});

submitBtn.addEventListener("click", () => {
  void handleSubmitBug();
});

tabConsoleBtn.addEventListener("click", () => {
  activeLogTab = "console";
  renderLogs();
});

tabNetworkBtn.addEventListener("click", () => {
  activeLogTab = "network";
  renderLogs();
});

exportWebpBtn.addEventListener("click", () => {
  triggerExport("image/webp", "bugsnap-report.webp", 0.85);
});

exportPngBtn.addEventListener("click", () => {
  triggerExport("image/png", "bugsnap-report.png");
});

async function loadSettings(): Promise<void> {
  try {
    const result = await chrome.storage.local.get(SETTINGS_STORAGE_KEY);
    const saved = result[SETTINGS_STORAGE_KEY] as Partial<BugSnapSettings> | undefined;
    if (saved && typeof saved === "object") {
      const normalized =
        typeof saved.apiBaseUrl === "string"
          ? normalizeApiBaseUrl(saved.apiBaseUrl)
          : null;
      apiBaseUrlInputEl.value = normalized ?? DEFAULT_API_BASE_URL;
      apiKeyInputEl.value = typeof saved.apiKey === "string" ? saved.apiKey : "";
      if (normalized && apiKeyInputEl.value.trim()) {
        setSettingsStatus("Settings loaded", "ok");
      } else {
        setSettingsStatus("Not configured");
      }
      return;
    }
    apiBaseUrlInputEl.value = DEFAULT_API_BASE_URL;
    apiKeyInputEl.value = "";
    setSettingsStatus("Not configured");
  } catch {
    apiBaseUrlInputEl.value = DEFAULT_API_BASE_URL;
    setSettingsStatus("Unable to read saved settings", "error");
  }
}

async function handleSaveSettings(): Promise<void> {
  const normalizedUrl = normalizeApiBaseUrl(apiBaseUrlInputEl.value);
  if (!normalizedUrl) {
    setSettingsStatus(
      "Invalid URL. Use https:// or http://localhost / http://127.0.0.1.",
      "error"
    );
    return;
  }

  const apiKey = apiKeyInputEl.value.trim();
  if (!apiKey) {
    setSettingsStatus("Project API Key is required.", "error");
    return;
  }

  const settings: BugSnapSettings = {
    apiBaseUrl: normalizedUrl,
    apiKey,
  };

  try {
    await chrome.storage.local.set({ [SETTINGS_STORAGE_KEY]: settings });
    apiBaseUrlInputEl.value = normalizedUrl;
    apiKeyInputEl.value = apiKey;
    setSettingsStatus("Settings saved locally.", "ok");
  } catch (err) {
    const message = err instanceof Error ? err.message : "Storage write failed.";
    setSettingsStatus(`Failed to save settings: ${message}`, "error");
  }
}

async function handleTestConnection(): Promise<void> {
  const normalizedUrl = normalizeApiBaseUrl(apiBaseUrlInputEl.value);
  const apiKey = apiKeyInputEl.value.trim();

  if (!normalizedUrl) {
    setSettingsStatus(
      "Invalid URL. Use https:// or http://localhost / http://127.0.0.1.",
      "error"
    );
    return;
  }
  if (!apiKey) {
    setSettingsStatus("Enter a Project API Key before testing.", "error");
    return;
  }

  testConnectionBtn.disabled = true;
  setSettingsStatus("Testing connection...");

  try {
    const response = await fetch(`${normalizedUrl}/api/bugs?limit=1`, {
      method: "GET",
      headers: {
        "X-BugSnap-Key": apiKey,
      },
    });

    if (response.status === 401) {
      setSettingsStatus("Invalid API key (401)", "error");
      return;
    }

    let payload: ListBugsResponse | null = null;
    try {
      payload = (await response.json()) as ListBugsResponse;
    } catch {
      payload = null;
    }

    if (!response.ok) {
      const detail = payload?.error || response.statusText || `HTTP ${response.status}`;
      setSettingsStatus(`Connection failed: ${detail}`, "error");
      return;
    }

    const total = typeof payload?.total === "number" ? payload.total : 0;
    setSettingsStatus(`Connected (total bugs: ${total})`, "ok");
  } catch (err) {
    const message = err instanceof Error ? err.message : "Network error";
    setSettingsStatus(`Connection failed: ${message}`, "error");
  } finally {
    testConnectionBtn.disabled = false;
  }
}

async function readErrorMessage(response: Response): Promise<string> {
  try {
    const data = (await response.json()) as ApiErrorResponse;
    if (typeof data?.error === "string" && data.error.trim().length > 0) {
      return data.error.trim();
    }
  } catch {
    // Fall through to status text
  }
  return response.statusText || `HTTP ${response.status}`;
}

async function handleSubmitBug(): Promise<void> {
  if (isSubmitting) return;

  if (!currentDraft || !baseImage) {
    setSubmissionBanner("No pending capture draft is loaded.", "error");
    return;
  }

  const normalizedUrl = normalizeApiBaseUrl(apiBaseUrlInputEl.value);
  const apiKey = apiKeyInputEl.value.trim();
  if (!normalizedUrl || !apiKey) {
    apiSettingsDetailsEl.open = true;
    const message = !normalizedUrl
      ? "Configure a valid API Base URL (https:// or http://localhost / http://127.0.0.1)."
      : "Configure your Project API Key in API Settings.";
    setSettingsStatus(message, "error");
    setSubmissionBanner(message, "error");
    return;
  }

  const title = titleInputEl.value.trim();
  if (!title) {
    setSubmissionBanner("Please enter a bug title before submitting.", "error");
    titleInputEl.focus();
    return;
  }

  const pageUrl = sanitizeHttpUrlForPayload(currentDraft.pageUrl);
  if (!pageUrl) {
    setSubmissionBanner(
      "Cannot submit: captured page URL must use http:// or https://.",
      "error"
    );
    return;
  }

  isSubmitting = true;
  submitBtn.disabled = true;
  submitBtn.textContent = "Submitting...";
  clearAiReport();
  savedBugIdEl.classList.add("hidden");
  setSubmissionBanner("Encoding screenshot and submitting bug report...");

  try {
    let screenshotBase64 = exportCanvasDataUrl("image/webp", 0.85);
    if (!screenshotBase64 || !screenshotBase64.startsWith(WEBP_DATA_URL_PREFIX)) {
      setSubmissionBanner("Failed to encode screenshot as WebP.", "error");
      return;
    }

    if (
      estimateBase64Bytes(screenshotBase64) > MAX_SUBMIT_IMAGE_BYTES ||
      screenshotBase64.length > MAX_SCREENSHOT_DATA_URL_LEN
    ) {
      screenshotBase64 = exportCanvasDataUrl("image/webp", 0.68);
      if (
        !screenshotBase64 ||
        !screenshotBase64.startsWith(WEBP_DATA_URL_PREFIX) ||
        estimateBase64Bytes(screenshotBase64) > MAX_SUBMIT_IMAGE_BYTES ||
        screenshotBase64.length > MAX_SCREENSHOT_DATA_URL_LEN
      ) {
        setSubmissionBanner(
          "Screenshot is too large even after compression (max ~2.8 MB). Crop or redact and retry.",
          "error"
        );
        return;
      }
    }

    const payload = {
      title: title.slice(0, 200),
      description: descriptionInputEl.value.slice(0, 4000),
      pageUrl,
      screenshotBase64,
      consoleLogs: buildConsoleLogsPayload(),
      networkLogs: buildNetworkLogsPayload(),
      deviceInfo: buildDeviceInfoPayload(currentDraft.deviceInfo),
      source: "extension" as const,
    };

    const createResponse = await fetch(`${normalizedUrl}/api/bugs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-BugSnap-Key": apiKey,
      },
      body: JSON.stringify(payload),
    });

    if (!createResponse.ok) {
      const errorMsg = await readErrorMessage(createResponse);
      setSubmissionBanner(`Submission failed (${createResponse.status}): ${errorMsg}`, "error");
      return;
    }

    const createData = (await createResponse.json()) as CreateBugResponse;
    const bugId = createData?.bug?.id;
    if (typeof bugId !== "string" || bugId.length === 0) {
      setSubmissionBanner("Bug submitted, but response did not include a bug ID.", "warn");
      return;
    }

    showSavedBugId(bugId);

    if (!runAiCheckboxEl.checked) {
      setSubmissionBanner("Bug saved to dashboard.", "ok");
      return;
    }

    submitBtn.textContent = "Analyzing with Gemini...";
    setSubmissionBanner(`Bug saved (ID: ${bugId}). Running Gemini AI analysis...`);

    try {
      const analyzeResponse = await fetch(
        `${normalizedUrl}/api/bugs/${encodeURIComponent(bugId)}/analyze`,
        {
          method: "POST",
          headers: {
            "X-BugSnap-Key": apiKey,
          },
        }
      );

      if (!analyzeResponse.ok) {
        const errorMsg = await readErrorMessage(analyzeResponse);
        setSubmissionBanner(
          `Bug saved (ID: ${bugId}), but AI analysis failed: ${errorMsg}`,
          "warn"
        );
        return;
      }

      const analyzeData = (await analyzeResponse.json()) as AnalyzeBugResponse;
      if (!analyzeData?.analysis) {
        setSubmissionBanner(
          `Bug saved (ID: ${bugId}), but AI analysis failed: empty analysis response.`,
          "warn"
        );
        return;
      }

      renderAiReport(analyzeData.analysis);
      setSubmissionBanner("Bug saved and analyzed with Gemini AI.", "ok");
    } catch (err) {
      const reason = err instanceof Error ? err.message : "Network error or timeout";
      setSubmissionBanner(
        `Bug saved (ID: ${bugId}), but AI analysis failed: ${reason}`,
        "warn"
      );
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : "Network error";
    if (lastSavedBugId) {
      setSubmissionBanner(
        `Bug saved (ID: ${lastSavedBugId}), but follow-up failed: ${reason}`,
        "warn"
      );
    } else {
      setSubmissionBanner(`Submission failed: ${reason}`, "error");
    }
  } finally {
    isSubmitting = false;
    submitBtn.textContent = "Submit to Dashboard";
    updateActionButtons();
  }
}

async function loadPendingCapture(): Promise<void> {
  try {
    const result = await chrome.storage.session.get(PENDING_CAPTURE_KEY);
    const draft = result[PENDING_CAPTURE_KEY] as PendingCapture | undefined;

    if (
      !draft ||
      typeof draft !== "object" ||
      typeof draft.screenshotDataUrl !== "string" ||
      !draft.screenshotDataUrl.startsWith(PNG_DATA_URL_PREFIX)
    ) {
      showEmptyState();
      return;
    }

    currentDraft = draft;
    consoleLogs = Array.isArray(draft.consoleLogs) ? draft.consoleLogs : [];
    networkLogs = Array.isArray(draft.networkLogs) ? draft.networkLogs : [];
    renderMetadata(draft);
    renderLogs();

    const img = new Image();
    img.onload = () => {
      baseImage = img;
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      emptyStateEl.classList.add("hidden");
      canvasWrapEl.classList.remove("hidden");
      redraw();
    };
    img.onerror = () => {
      showEmptyState();
    };
    img.src = draft.screenshotDataUrl;
  } catch {
    showEmptyState();
  }
}

updateActionButtons();
void loadSettings();
void loadPendingCapture();
