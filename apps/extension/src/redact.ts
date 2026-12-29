export type ConsoleLogLevel = "error" | "warn" | "log" | "info";

export interface ConsoleLogEntry {
  level: ConsoleLogLevel;
  message: string;
  stack?: string;
  timestamp: string;
}

export interface NetworkLogEntry {
  url: string;
  method: string;
  status: number;
  durationMs?: number;
  errorText?: string;
  timestamp: string;
}

const SENSITIVE_QUERY_PARAMS = new Set([
  "token",
  "access_token",
  "id_token",
  "refresh_token",
  "apikey",
  "api_key",
  "key",
  "code",
  "password",
  "passwd",
  "secret",
  "auth",
  "authorization",
  "sig",
  "signature",
]);

const MAX_URL_LEN = 2048;
const MAX_MESSAGE_LEN = 2000;
const MAX_STACK_LEN = 4000;
const MAX_METHOD_LEN = 16;
const MAX_ERROR_TEXT_LEN = 1000;
const MAX_TIMESTAMP_LEN = 64;

const BEARER_PATTERN = /\bBearer\s+[^\s"'&,;]+/gi;
const BASIC_PATTERN = /\bBasic\s+[^\s"'&,;]+/gi;
const KV_SECRET_PATTERN =
  /(["']?)\b(authorization|cookie|set-cookie|password|passwd|secret|api_key|apikey|access_token|id_token|refresh_token|token|auth)\b\1(\s*[:=]\s*)(?:(")([^"]*)(")|(')([^']*)(')|([^\s&,;}\]]+))/gi;

function truncate(value: string, maxLen: number): string {
  if (value.length <= maxLen) return value;
  return value.slice(0, maxLen);
}

export function redactText(text: string, maxLen = MAX_MESSAGE_LEN): string {
  let out = text
    .replace(BEARER_PATTERN, "Bearer [REDACTED]")
    .replace(BASIC_PATTERN, "Basic [REDACTED]")
    .replace(
      KV_SECRET_PATTERN,
      (
        match: string,
        keyQuote: string,
        key: string,
        sep: string,
        dqOpen: string | undefined,
        _dqVal: string | undefined,
        dqClose: string | undefined,
        sqOpen: string | undefined,
        _sqVal: string | undefined,
        sqClose: string | undefined,
        unquotedVal: string | undefined
      ) => {
        if (dqOpen !== undefined && dqClose !== undefined) {
          return `${keyQuote}${key}${keyQuote}${sep}${dqOpen}[REDACTED]${dqClose}`;
        }
        if (sqOpen !== undefined && sqClose !== undefined) {
          return `${keyQuote}${key}${keyQuote}${sep}${sqOpen}[REDACTED]${sqClose}`;
        }
        if (unquotedVal === "Bearer" || unquotedVal === "Basic") {
          return match;
        }
        return `${keyQuote}${key}${keyQuote}${sep}[REDACTED]`;
      }
    );
  if (out.length > maxLen) {
    out = out.slice(0, maxLen);
  }
  return out;
}

export function redactUrl(rawUrl: string): string {
  if (!rawUrl) return "";
  try {
    const parsed = new URL(rawUrl);
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (SENSITIVE_QUERY_PARAMS.has(key.toLowerCase())) {
        parsed.searchParams.set(key, "[REDACTED]");
      }
    }
    const readable = parsed.toString().replace(/%5BREDACTED%5D/gi, "[REDACTED]");
    return truncate(readable, MAX_URL_LEN);
  } catch {
    return truncate(redactText(rawUrl, MAX_URL_LEN), MAX_URL_LEN);
  }
}

function normalizeLevel(value: unknown): ConsoleLogLevel {
  if (value === "error" || value === "warn" || value === "log" || value === "info") {
    return value;
  }
  return "error";
}

function normalizeTimestamp(value: unknown): string {
  if (typeof value === "string" && value.length > 0) {
    return truncate(value, MAX_TIMESTAMP_LEN);
  }
  return new Date().toISOString();
}

export function sanitizeConsoleEntry(raw: unknown): ConsoleLogEntry {
  const input = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const message =
    typeof input.message === "string" ? input.message : String(input.message ?? "");
  const entry: ConsoleLogEntry = {
    level: normalizeLevel(input.level),
    message: redactText(message, MAX_MESSAGE_LEN),
    timestamp: normalizeTimestamp(input.timestamp),
  };

  if (typeof input.stack === "string" && input.stack.length > 0) {
    entry.stack = redactText(input.stack, MAX_STACK_LEN);
  }

  return entry;
}

export function sanitizeNetworkEntry(raw: unknown): NetworkLogEntry {
  const input = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const rawUrl = typeof input.url === "string" ? input.url : "";
  const rawMethod = typeof input.method === "string" ? input.method.toUpperCase() : "GET";
  const rawStatus =
    typeof input.status === "number" && Number.isFinite(input.status)
      ? Math.min(599, Math.max(0, Math.trunc(input.status)))
      : 0;

  const entry: NetworkLogEntry = {
    url: redactUrl(rawUrl),
    method: truncate(rawMethod || "GET", MAX_METHOD_LEN),
    status: rawStatus,
    timestamp: normalizeTimestamp(input.timestamp),
  };

  if (
    typeof input.durationMs === "number" &&
    Number.isFinite(input.durationMs) &&
    input.durationMs >= 0
  ) {
    entry.durationMs = Math.round(input.durationMs);
  }

  if (typeof input.errorText === "string" && input.errorText.length > 0) {
    entry.errorText = redactText(input.errorText, MAX_ERROR_TEXT_LEN);
  }

  return entry;
}
