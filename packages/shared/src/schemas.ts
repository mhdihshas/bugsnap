import { z } from "zod";

const httpUrlSchema = z
  .string()
  .max(2048)
  .refine((val) => {
    try {
      const parsed = new URL(val);
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
      return false;
    }
  }, "URL must use http or https");

export const consoleLogEntrySchema = z.object({
  level: z.enum(["error", "warn", "log", "info"]),
  message: z.string().max(2000),
  stack: z.string().max(4000).optional(),
  timestamp: z.string().max(64),
});

export const networkLogEntrySchema = z.object({
  url: z.string().max(2048),
  method: z.string().max(16),
  status: z.number().int().min(0).max(599),
  durationMs: z.number().min(0).optional(),
  errorText: z.string().max(1000).optional(),
  timestamp: z.string().max(64),
});

export const deviceInfoSchema = z.object({
  userAgent: z.string().max(512).optional(),
  viewport: z
    .object({
      width: z.number().int().positive(),
      height: z.number().int().positive(),
    })
    .optional(),
  language: z.string().max(32).optional(),
});

export const createBugSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(4000).default(""),
  pageUrl: httpUrlSchema,
  screenshotBase64: z.string().max(5_000_000).optional(),
  consoleLogs: z.array(consoleLogEntrySchema).max(50).default([]),
  networkLogs: z.array(networkLogEntrySchema).max(50).default([]),
  deviceInfo: deviceInfoSchema.default({}),
  source: z.enum(["extension", "playwright"]).default("extension"),
});

export type ConsoleLogEntry = z.infer<typeof consoleLogEntrySchema>;
export type NetworkLogEntry = z.infer<typeof networkLogEntrySchema>;
export type DeviceInfo = z.infer<typeof deviceInfoSchema>;
export type CreateBugInput = z.infer<typeof createBugSchema>;
