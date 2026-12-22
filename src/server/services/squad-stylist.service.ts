import "server-only";
import { prisma } from "@/lib/prisma";
import { AppError } from "@/lib/api-response";
import { mapProductDetail } from "@/server/services/catalog.service";
import {
  getSquadRoom,
  swapParticipantItem,
  type SquadRoomDTO,
} from "@/server/services/squad.service";
import {
  runSquadStylistTurn,
  type StylistConversationState,
  type StylistMemberInput,
  type StylistTurnResult,
} from "@/server/domain/squad-stylist";
import type { OutfitSlot } from "@/types";

const optedOutByRoom = new Map<string, Set<string>>();

function getOptedOutSet(code: string): Set<string> {
  const key = code.trim().toUpperCase();
  let set = optedOutByRoom.get(key);
  if (!set) {
    set = new Set<string>();
    optedOutByRoom.set(key, set);
  }
  return set;
}

async function loadRoomForStylist(code: string) {
  const normalized = code.trim().toUpperCase();
  const room = await prisma.squadRoom.findUnique({
    where: { inviteCode: normalized },
    include: {
      participants: {
        orderBy: [{ isHost: "desc" }, { joinedAt: "asc" }],
        include: {
          outfitItems: {
            include: {
              product: { include: { variants: true } },
              variant: true,
            },
          },
        },
      },
    },
  });
  if (!room) {
    throw new AppError(
      "ROOM_NOT_FOUND",
      "This Squad Room invite code is invalid or expired.",
      404,
    );
  }
  return room;
}

export async function setStylistConsent(
  code: string,
  userId: string,
  consented: boolean,
): Promise<{ consented: boolean }> {
  const room = await loadRoomForStylist(code);
  const me = room.participants.find((p) => p.userId === userId);
  if (!me) {
    throw new AppError("NOT_IN_ROOM", "Join this Squad Room first to update stylist consent.", 403);
  }
  const optedOut = getOptedOutSet(code);
  if (consented) {
    optedOut.delete(me.id);
  } else {
    optedOut.add(me.id);
  }
  return { consented };
}

export async function chatWithSquadStylist(
  code: string,
  userId: string,
  input: {
    message: string;
    state: StylistConversationState;
    isStale?: boolean;
  },
): Promise<StylistTurnResult & { myConsented: boolean }> {
  const room = await loadRoomForStylist(code);
  const me = room.participants.find((p) => p.userId === userId);
  if (!me) {
    throw new AppError("NOT_IN_ROOM", "Join this Squad Room first to chat with the Group Stylist.", 403);
  }

  const dbProducts = await prisma.product.findMany({
    where: { isActive: true },
    include: {
      variants: true,
      sizeChart: { include: { rows: true } },
    },
    orderBy: [{ sortRank: "asc" }, { id: "asc" }],
  });
  const catalog = dbProducts.map(mapProductDetail);
  const optedOut = getOptedOutSet(code);

  const members: StylistMemberInput[] = room.participants.map((p) => {
    const hasFitInfo = Boolean(
      p.sizeLabel ||
        p.heightCm != null ||
        p.weightKg != null ||
        p.chestCm != null ||
        p.waistCm != null ||
        p.hipCm != null ||
        p.usualShoeSize != null,
    );
    return {
      participantId: p.id,
      displayName: p.displayName,
      roleLabel: p.roleLabel,
      audience: p.audience,
      budgetPaise: p.budgetPaise,
      isMe: p.userId === userId,
      hasFitInfo,
      consented: !optedOut.has(p.id),
      fit: hasFitInfo
        ? {
            preferredFit: p.preferredFit,
            sizeLabel: p.sizeLabel,
            heightCm: p.heightCm,
            weightKg: p.weightKg,
            chestCm: p.chestCm,
            waistCm: p.waistCm,
            hipCm: p.hipCm,
            usualShoeSize: p.usualShoeSize,
          }
        : null,
      currentItems: p.outfitItems.map((i) => ({
        slot: i.slot,
        productId: i.productId,
        productName: i.product.name,
        brand: i.product.brand,
        category: i.product.category,
        colorFamily: i.product.colorFamily,
        primaryColor: i.product.primaryColor,
        pattern: i.product.pattern,
        formality: i.product.formality,
        pricePaise: i.product.pricePaise,
        variantId: i.variantId,
        isLocked: i.isLocked,
      })),
    };
  });

  const turn = runSquadStylistTurn({
    message: input.message,
    roomOccasion: room.occasion,
    roomPalette: room.palette,
    members,
    catalog,
    state: input.state,
    isStale: input.isStale,
  });

  return {
    ...turn,
    myConsented: !optedOut.has(me.id),
  };
}

export async function applyStylistSwap(
  code: string,
  callerUserId: string,
  swap: { participantId: string; slot: OutfitSlot; productId: string },
  baseUrl: string,
): Promise<SquadRoomDTO> {
  const room = await loadRoomForStylist(code);
  const me = room.participants.find((p) => p.userId === callerUserId);
  if (!me) {
    throw new AppError("NOT_IN_ROOM", "Join this Squad Room first.", 403);
  }
  const target = room.participants.find((p) => p.id === swap.participantId);
  if (!target) {
    throw new AppError("PARTICIPANT_NOT_FOUND", "Member not found in this room.", 404);
  }
  if (target.id !== me.id && room.hostUserId !== callerUserId) {
    throw new AppError("FORBIDDEN", "Only the host can apply swaps for another member.", 403);
  }
  if (getOptedOutSet(code).has(target.id)) {
    throw new AppError("OPTED_OUT", `${target.displayName} has opted out of Group Stylist suggestions.`, 400);
  }

  return swapParticipantItem(
    code,
    target.userId,
    { slot: swap.slot, productId: swap.productId },
    baseUrl,
  );
}

export async function applyStylistLook(
  code: string,
  callerUserId: string,
  input: {
    signature: string;
    appliedSignatures: string[];
    assignments: Array<{ participantId: string; slot: OutfitSlot; productId: string }>;
  },
  baseUrl: string,
): Promise<SquadRoomDTO> {
  if (input.appliedSignatures.includes(input.signature)) {
    throw new AppError("DUPLICATE_LOOK", "This look is already applied—skipping duplicate.", 409);
  }
  const room = await loadRoomForStylist(code);
  const me = room.participants.find((p) => p.userId === callerUserId);
  if (!me) {
    throw new AppError("NOT_IN_ROOM", "Join this Squad Room first.", 403);
  }
  const isHost = room.hostUserId === callerUserId;
  const optedOut = getOptedOutSet(code);

  let latestRoom: SquadRoomDTO | null = null;
  for (const a of input.assignments) {
    const target = room.participants.find((p) => p.id === a.participantId);
    if (!target || optedOut.has(target.id)) continue;
    if (!isHost && target.id !== me.id) continue;
    latestRoom = await swapParticipantItem(
      code,
      target.userId,
      { slot: a.slot, productId: a.productId },
      baseUrl,
    );
  }

  return latestRoom ?? getSquadRoom(code, callerUserId, baseUrl);
}
