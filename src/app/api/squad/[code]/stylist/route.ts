import { NextRequest } from "next/server";
import { z } from "zod";
import { AppError, assertSameOrigin, handleRouteError, jsonOk } from "@/lib/api-response";
import { checkRateLimit, getClientKey } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { OutfitSlotSchema } from "@/schemas";
import {
  applyStylistLook,
  applyStylistSwap,
  chatWithSquadStylist,
  setStylistConsent,
} from "@/server/services/squad-stylist.service";
import { createInitialStylistState } from "@/server/domain/squad-stylist";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const StylistStateSchema = z
  .object({
    occasion: z.enum(["CASUAL", "ETHNIC", "PARTY", "OFFICE"]).optional(),
    eventSummary: z.string().optional(),
    dressCode: z.string().optional(),
    weatherOrVenue: z.string().optional(),
    kidsIncluded: z.boolean().optional(),
    perPersonBudgetPaise: z.number().int().positive().optional(),
    questionsAsked: z.number().int().min(0).max(10).default(0),
    clarificationsDone: z.boolean().default(false),
    proposedLookSignatures: z.array(z.string()).default([]),
    appliedLookSignatures: z.array(z.string()).default([]),
  })
  .optional();

const StylistActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("chat"),
    message: z.string().trim().min(1).max(300),
    state: StylistStateSchema,
    isStale: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("set_consent"),
    consented: z.boolean(),
  }),
  z.object({
    action: z.literal("apply_swap"),
    participantId: z.string().min(1),
    slot: OutfitSlotSchema,
    productId: z.string().min(1),
  }),
  z.object({
    action: z.literal("apply_look"),
    signature: z.string().min(1),
    appliedSignatures: z.array(z.string()).default([]),
    assignments: z.array(
      z.object({
        participantId: z.string().min(1),
        slot: OutfitSlotSchema,
        productId: z.string().min(1),
      }),
    ),
  }),
]);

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

    const rl = checkRateLimit(getClientKey(request, `squad-stylist:${user.id}`), {
      limit: 40,
      windowMs: 60_000,
    });
    if (!rl.allowed) {
      throw new AppError("RATE_LIMITED", "Too many stylist requests. Please wait a moment.", 429);
    }

    const { code } = await context.params;
    const body = await request.json();
    const parsed = StylistActionSchema.parse(body);

    if (parsed.action === "chat") {
      const result = await chatWithSquadStylist(code, user.id, {
        message: parsed.message,
        state: parsed.state ?? createInitialStylistState(),
        isStale: parsed.isStale,
      });
      return jsonOk(result);
    }

    if (parsed.action === "set_consent") {
      const result = await setStylistConsent(code, user.id, parsed.consented);
      return jsonOk(result);
    }

    if (parsed.action === "apply_swap") {
      const room = await applyStylistSwap(
        code,
        user.id,
        {
          participantId: parsed.participantId,
          slot: parsed.slot,
          productId: parsed.productId,
        },
        resolveBaseUrl(request),
      );
      return jsonOk({ room });
    }

    const room = await applyStylistLook(
      code,
      user.id,
      {
        signature: parsed.signature,
        appliedSignatures: parsed.appliedSignatures,
        assignments: parsed.assignments,
      },
      resolveBaseUrl(request),
    );
    return jsonOk({ room });
  } catch (err) {
    return handleRouteError(err);
  }
}
