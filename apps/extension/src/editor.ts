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
const PENDING_CAPTURE_KEY = "pending_capture";
const REDACT_FILL_COLOR = "#09090b";
const MAX_EXPORT_WIDTH = 1920;

const canvas = document.getElementById("editor-canvas") as HTMLCanvasElement;
const ctx = canvas.getContext("2d");
const canvasWrapEl = document.getElementById("canvas-wrap") as HTMLElement;
const emptyStateEl = document.getElementById("empty-state") as HTMLElement;

const metaUrlEl = document.getElementById("meta-url") as HTMLElement;
const metaViewportEl = document.getElementById("meta-viewport") as HTMLElement;
const metaLanguageEl = document.getElementById("meta-language") as HTMLElement;
const metaTimestampEl = document.getElementById("meta-timestamp") as HTMLElement;

const tabConsoleBtn = document.getElementById("tab-console") as HTMLButtonElement;
const tabNetworkBtn = document.getElementById("tab-network") as HTMLButtonElement;
const logListEl = document.getElementById("log-list") as HTMLElement;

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
let annotations: Annotation[] = [];
let activeAnnotation: Annotation | null = null;
let activePointerId: number | null = null;

let consoleLogs: ConsoleLogEntry[] = [];
let networkLogs: NetworkLogEntry[] = [];

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}

function showEmptyState(): void {
  baseImage = null;
  annotations = [];
  activeAnnotation = null;
  canvasWrapEl.classList.add("hidden");
  emptyStateEl.classList.remove("hidden");
  exportWebpBtn.disabled = true;
  exportPngBtn.disabled = true;
  undoBtn.disabled = true;
  clearMarksBtn.disabled = true;
}

function updateActionButtons(): void {
  const hasImage = baseImage !== null;
  const hasMarks = annotations.length > 0;
  exportWebpBtn.disabled = !hasImage;
  exportPngBtn.disabled = !hasImage;
  undoBtn.disabled = !hasImage || !hasMarks;
  clearMarksBtn.disabled = !hasImage || !hasMarks;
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

function triggerExport(mimeType: "image/webp" | "image/png", filename: string, quality?: number): void {
  if (!baseImage) return;

  const naturalWidth = baseImage.naturalWidth;
  const naturalHeight = baseImage.naturalHeight;
  const scale = naturalWidth > MAX_EXPORT_WIDTH ? MAX_EXPORT_WIDTH / naturalWidth : 1;
  const exportWidth = Math.max(1, Math.round(naturalWidth * scale));
  const exportHeight = Math.max(1, Math.round(naturalHeight * scale));

  const offscreen = document.createElement("canvas");
  offscreen.width = exportWidth;
  offscreen.height = exportHeight;
  const offCtx = offscreen.getContext("2d");
  if (!offCtx) return;

  renderScene(offCtx, exportWidth, exportHeight);

  const dataUrl =
    quality !== undefined
      ? offscreen.toDataURL(mimeType, quality)
      : offscreen.toDataURL(mimeType);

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
    showEmptyState();
  });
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
void loadPendingCapture();
