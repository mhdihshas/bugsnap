import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { createBugSchema } from "@bugsnap/shared";
import { hashApiKey } from "./lib/api-key";
import { createAdminSupabaseClient } from "./lib/supabase";
import {
  decodeScreenshotDataUrl,
  ScreenshotDecodeError,
} from "./lib/screenshot";
import {
  GeminiAnalysisError,
  generateBugAnalysis,
  type BugScreenshotInput,
} from "./lib/gemini";

export interface Bindings {
  ALLOWED_ORIGINS: string;
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  SCREENSHOTS: R2Bucket;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
}

type AppContext = Context<{ Bindings: Bindings }>;
type AdminSupabaseClient = ReturnType<typeof createAdminSupabaseClient>;

type ProjectResolution =
  | { ok: true; projectId: string; supabase: AdminSupabaseClient }
  | { ok: false; response: Response };

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_STATUSES = new Set(["open", "in_progress", "resolved", "ignored"]);
const VALID_SEVERITIES = new Set(["low", "medium", "high", "critical"]);
const VALID_SOURCES = new Set(["extension", "playwright"]);
const MAX_GEMINI_SCREENSHOT_BYTES = 2 * 1024 * 1024;

function isValidUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}

async function resolveProjectId(c: AppContext): Promise<ProjectResolution> {
  const rawApiKey = c.req.header("X-BugSnap-Key")?.trim();
  if (!rawApiKey) {
    return {
      ok: false,
      response: c.json({ ok: false, error: "Missing API key" }, 401),
    };
  }

  const keyHash = await hashApiKey(rawApiKey);
  const supabase = createAdminSupabaseClient(
    c.env.SUPABASE_URL,
    c.env.SUPABASE_SERVICE_ROLE_KEY
  );

  const { data: project, error: projectError } = await supabase
    .from("projects")
    .select("id")
    .eq("api_key_hash", keyHash)
    .maybeSingle();

  if (projectError) {
    console.error("Failed to verify API key:", projectError.message);
    return {
      ok: false,
      response: c.json({ ok: false, error: "Failed to verify API key" }, 500),
    };
  }

  if (!project) {
    return {
      ok: false,
      response: c.json({ ok: false, error: "Invalid API key" }, 401),
    };
  }

  return { ok: true, projectId: project.id as string, supabase };
}

const app = new Hono<{ Bindings: Bindings }>();

app.use(
  "*",
  cors({
    origin: (origin: string, c: Context<{ Bindings: Bindings }>): string => {
      if (!origin) return "";
      if (origin.startsWith("chrome-extension://")) {
        return origin;
      }
      const rawAllowed =
        typeof c.env.ALLOWED_ORIGINS === "string" ? c.env.ALLOWED_ORIGINS : "";
      const allowed = rawAllowed
        .split(",")
        .map((item: string) => item.trim())
        .filter(Boolean);
      return allowed.includes(origin) ? origin : "";
    },
    allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization", "X-BugSnap-Key"],
  })
);

app.get("/api/health", (c) => {
  return c.json({
    ok: true,
    service: "bugsnap-api",
    timestamp: new Date().toISOString(),
  });
});

app.get("/api/bugs", async (c) => {
  const resolved = await resolveProjectId(c);
  if (!resolved.ok) return resolved.response;

  const statusParam = c.req.query("status");
  const severityParam = c.req.query("severity");
  const sourceParam = c.req.query("source");
  const limitParam = c.req.query("limit");
  const offsetParam = c.req.query("offset");

  const parsedLimit = limitParam ? Number.parseInt(limitParam, 10) : 20;
  const limit = Number.isFinite(parsedLimit)
    ? Math.min(50, Math.max(1, parsedLimit))
    : 20;

  const parsedOffset = offsetParam ? Number.parseInt(offsetParam, 10) : 0;
  const offset = Number.isFinite(parsedOffset) ? Math.max(0, parsedOffset) : 0;

  let query = resolved.supabase
    .from("bugs")
    .select(
      "id, project_id, title, page_url, screenshot_key, ai_summary, suspected_layer, severity, status, source, external_provider, external_issue_key, external_issue_url, created_at, updated_at",
      { count: "exact" }
    )
    .eq("project_id", resolved.projectId)
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  if (statusParam && VALID_STATUSES.has(statusParam)) {
    query = query.eq("status", statusParam);
  }
  if (severityParam && VALID_SEVERITIES.has(severityParam)) {
    query = query.eq("severity", severityParam);
  }
  if (sourceParam && VALID_SOURCES.has(sourceParam)) {
    query = query.eq("source", sourceParam);
  }

  const { data: bugs, error, count } = await query;
  if (error) {
    console.error("Failed to list bugs:", error.message);
    return c.json({ ok: false, error: "Failed to fetch bugs" }, 500);
  }

  return c.json({ ok: true, bugs: bugs ?? [], total: count ?? 0 });
});

app.get("/api/bugs/:id", async (c) => {
  const id = c.req.param("id");
  if (!isValidUuid(id)) {
    return c.json({ ok: false, error: "Invalid bug ID" }, 400);
  }

  const resolved = await resolveProjectId(c);
  if (!resolved.ok) return resolved.response;

  const { data: bug, error } = await resolved.supabase
    .from("bugs")
    .select("*")
    .eq("id", id)
    .eq("project_id", resolved.projectId)
    .maybeSingle();

  if (error) {
    console.error("Failed to fetch bug:", error.message);
    return c.json({ ok: false, error: "Failed to fetch bug" }, 500);
  }

  if (!bug) {
    return c.json({ ok: false, error: "Bug not found" }, 404);
  }

  return c.json({ ok: true, bug });
});

app.get("/api/bugs/:id/screenshot", async (c) => {
  const id = c.req.param("id");
  if (!isValidUuid(id)) {
    return c.json({ ok: false, error: "Invalid bug ID" }, 400);
  }

  const resolved = await resolveProjectId(c);
  if (!resolved.ok) return resolved.response;

  const { data: bug, error } = await resolved.supabase
    .from("bugs")
    .select("screenshot_key")
    .eq("id", id)
    .eq("project_id", resolved.projectId)
    .maybeSingle();

  if (error) {
    console.error("Failed to fetch bug screenshot key:", error.message);
    return c.json({ ok: false, error: "Failed to fetch screenshot" }, 500);
  }

  if (!bug || typeof bug.screenshot_key !== "string" || !bug.screenshot_key) {
    return c.json({ ok: false, error: "Screenshot not found" }, 404);
  }

  const object = await c.env.SCREENSHOTS.get(bug.screenshot_key);
  if (!object) {
    return c.json({ ok: false, error: "Screenshot not found" }, 404);
  }

  const contentType =
    object.httpMetadata?.contentType ?? "application/octet-stream";

  return new Response(object.body, {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "private, max-age=300",
      "X-Content-Type-Options": "nosniff",
    },
  });
});

app.post("/api/bugs/:id/analyze", async (c) => {
  const geminiApiKey = c.env.GEMINI_API_KEY?.trim();
  const geminiModel = c.env.GEMINI_MODEL?.trim();
  if (!geminiApiKey || !geminiModel) {
    return c.json({ ok: false, error: "Gemini API is not configured" }, 503);
  }

  const id = c.req.param("id");
  if (!isValidUuid(id)) {
    return c.json({ ok: false, error: "Invalid bug ID" }, 400);
  }

  const resolved = await resolveProjectId(c);
  if (!resolved.ok) return resolved.response;

  const { data: bug, error: fetchError } = await resolved.supabase
    .from("bugs")
    .select(
      "id, project_id, title, description, page_url, screenshot_key, console_logs, network_logs, device_info"
    )
    .eq("id", id)
    .eq("project_id", resolved.projectId)
    .maybeSingle();

  if (fetchError) {
    console.error("Failed to fetch bug for analysis:", fetchError.message);
    return c.json({ ok: false, error: "Failed to fetch bug" }, 500);
  }

  if (!bug) {
    return c.json({ ok: false, error: "Bug not found" }, 404);
  }

  let screenshotInput: BugScreenshotInput | undefined;
  if (typeof bug.screenshot_key === "string" && bug.screenshot_key) {
    try {
      const object = await c.env.SCREENSHOTS.get(bug.screenshot_key);
      if (object && object.size <= MAX_GEMINI_SCREENSHOT_BYTES) {
        const mime = object.httpMetadata?.contentType;
        if (mime === "image/webp" || mime === "image/png") {
          const buffer = await object.arrayBuffer();
          screenshotInput = {
            bytes: new Uint8Array(buffer),
            contentType: mime,
          };
        }
      }
    } catch (err) {
      console.error(
        "Failed to load screenshot for Gemini analysis:",
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  let analysis;
  try {
    analysis = await generateBugAnalysis({
      apiKey: geminiApiKey,
      model: geminiModel,
      bug: {
        title: String(bug.title ?? ""),
        description: String(bug.description ?? ""),
        page_url: String(bug.page_url ?? ""),
        console_logs: bug.console_logs,
        network_logs: bug.network_logs,
        device_info: bug.device_info,
      },
      screenshot: screenshotInput,
    });
  } catch (err) {
    if (err instanceof GeminiAnalysisError) {
      const status = err.code === "timeout" ? 504 : 502;
      return c.json({ ok: false, error: err.message }, status);
    }
    return c.json({ ok: false, error: "AI analysis failed" }, 502);
  }

  const { data: updatedBug, error: updateError } = await resolved.supabase
    .from("bugs")
    .update({
      ai_summary: analysis.ai_summary,
      repro_steps: analysis.repro_steps,
      expected_result: analysis.expected_result,
      actual_result: analysis.actual_result,
      suspected_layer: analysis.suspected_layer,
      severity: analysis.severity,
    })
    .eq("id", id)
    .eq("project_id", resolved.projectId)
    .select("*")
    .single();

  if (updateError) {
    console.error("Failed to save AI analysis:", updateError.message);
    return c.json({ ok: false, error: "Failed to save AI analysis" }, 500);
  }

  return c.json({ ok: true, bug: updatedBug, analysis });
});

app.post("/api/bugs", async (c) => {
  const resolved = await resolveProjectId(c);
  if (!resolved.ok) return resolved.response;

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "Invalid JSON body" }, 400);
  }

  const parsed = createBugSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      {
        ok: false,
        error: "Validation failed",
        details: parsed.error.flatten().fieldErrors,
      },
      400
    );
  }

  let screenshotKey: string | null = null;

  if (parsed.data.screenshotBase64) {
    let decoded;
    try {
      decoded = decodeScreenshotDataUrl(parsed.data.screenshotBase64);
    } catch (err) {
      if (err instanceof ScreenshotDecodeError) {
        const status = err.code === "too_large" ? 413 : 400;
        return c.json({ ok: false, error: err.message }, status);
      }
      return c.json({ ok: false, error: "Invalid screenshot data" }, 400);
    }

    const key = `${resolved.projectId}/${crypto.randomUUID()}.${decoded.ext}`;
    await c.env.SCREENSHOTS.put(key, decoded.bytes, {
      httpMetadata: {
        contentType: decoded.contentType,
      },
    });
    screenshotKey = key;
  }

  const { data: bug, error: insertError } = await resolved.supabase
    .from("bugs")
    .insert({
      project_id: resolved.projectId,
      title: parsed.data.title,
      description: parsed.data.description,
      page_url: parsed.data.pageUrl,
      screenshot_key: screenshotKey,
      console_logs: parsed.data.consoleLogs,
      network_logs: parsed.data.networkLogs,
      device_info: parsed.data.deviceInfo,
      source: parsed.data.source,
    })
    .select(
      "id, project_id, title, screenshot_key, severity, status, source, created_at"
    )
    .single();

  if (insertError) {
    console.error("Failed to insert bug:", insertError.message);
    if (screenshotKey) {
      try {
        await c.env.SCREENSHOTS.delete(screenshotKey);
      } catch (cleanupErr) {
        console.error(
          "Failed to delete orphaned screenshot:",
          cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)
        );
      }
    }
    return c.json({ ok: false, error: "Failed to save bug report" }, 500);
  }

  return c.json({ ok: true, bug }, 201);
});

app.notFound((c) => {
  return c.json({ ok: false, error: "Not found" }, 404);
});

app.onError((err, c) => {
  console.error("Unhandled API error:", err.message);
  return c.json({ ok: false, error: "Internal server error" }, 500);
});

export default app;
