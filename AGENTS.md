# BugSnap Project Rules

## Architecture
BugSnap is a pnpm monorepo organized into:
- `apps/web` — Next.js + TypeScript + Tailwind CSS dashboard
- `apps/api` — Cloudflare Workers + Hono + Zod + R2 API
- `apps/extension` — Chrome Extension (Manifest V3) + Vite
- `apps/runner` — Playwright + Docker replay runner
- `packages/shared` — Shared TypeScript types and Zod schemas (`@bugsnap/shared`)
- `supabase` — SQL migrations and Row Level Security (RLS) policies

## Coding Rules
- Use strict TypeScript across all workspaces.
- Keep shared payload contracts, DTOs, and Zod schemas in `@bugsnap/shared`.

## Security Rules
- Never expose `SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY`, or `INTEGRATION_ENC_KEY` in `apps/web` or `apps/extension`.
- Never commit `.env` or `.dev.vars`.
- Redact sensitive headers (`Authorization`, `Cookie`, `Set-Cookie`) before storing captured network logs.
- Store only SHA-256 hashed API keys plus a short prefix in `projects`.
- Keep `integrations` inaccessible directly to browser clients via RLS.

## UI Direction
- Use a clean developer-tool aesthetic (Linear/Sentry style) with dark/light mode support.
- Avoid generic AI template layouts.

## Workflow Rules
- Only make changes scoped to the explicitly requested step.
- Do not run destructive git commands.
- Summarize every file created or modified after completing a task.
