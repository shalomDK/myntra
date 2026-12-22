import { NextRequest } from "next/server";
import { AppError, assertSameOrigin, handleRouteError, jsonOk } from "@/lib/api-response";
import { checkRateLimit, getClientKey } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { SquadCommandRequestSchema } from "@/schemas/squad";
import { executeSquadCommand } from "@/server/services/squad.service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function resolveBaseUrl(request: NextRequest): string {
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  const proto = request.headers.get("x-forwarded-proto") ?? (host?.includes("localhost") ? "http" : "https");
  if (host) return `${proto}://${host}`;
  return process.env.NEXT_PUBLIC_APP_URL ?? process.env.BETTER_AUTH_URL ?? "http://localhost:3000";
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ code: string }> },
) {
  try {
    assertSameOrigin(request);
    const user = await requireUser(request.headers);

    const rl = checkRateLimit(getClientKey(request, `squad-command:${user.id}`), {
      limit: 20,
      windowMs: 60_000,
    });
    if (!rl.allowed) {
      throw new AppError(
        "RATE_LIMITED",
        `Too many commands. Please wait ${rl.retryAfterSeconds}s and try again.`,
        429,
      );
    }

    const { code } = await context.params;
    const body = await request.json();
    const parsed = SquadCommandRequestSchema.parse(body);
    const result = await executeSquadCommand(code, user.id, parsed.command, resolveBaseUrl(request), {
      language: parsed.language,
    });
    return jsonOk(result);
  } catch (err) {
    return handleRouteError(err);
  }
}
