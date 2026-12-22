import "server-only";
import crypto from "node:crypto";
import QRCode from "qrcode";
import { prisma } from "@/lib/prisma";
import { AppError } from "@/lib/api-response";
import { isAudienceCompatible } from "@/lib/constants";
import { mapProductDetail } from "@/server/services/catalog.service";
import {
  scoreGroupHarmony,
  styleEveryone,
  type GroupHarmonyReport,
} from "@/server/domain/squad-engine";
import { addOutfitToCart, addCartItem } from "@/server/services/cart.service";
import { SquadCommandIntentSchema, type SquadCommandIntent } from "@/schemas/squad";
import type {
  Audience,
  ColorFamily,
  Occasion,
  OutfitSlot,
  PreferredFit,
  ProductCategory,
} from "@/types";

export interface SquadRoomItemView {
  slot: OutfitSlot;
  productId: string;
  productSlug: string;
  productName: string;
  brand: string;
  category: ProductCategory;
  audience: Audience;
  image: string;
  imageAlt: string;
  primaryColor: string;
  colorFamily: ColorFamily;
  pricePaise: number;
  isLocked: boolean;
  /** Strictly private: populated ONLY when viewer owns this participant record */
  myVariantId: string | null;
  mySizeLabel: string | null;
  inStock: boolean;
}

export interface SquadParticipantView {
  id: string;
  displayName: string;
  roleLabel: string;
  audience: Audience;
  budgetPaise: number;
  isHost: boolean;
  isMe: boolean;
  hasFitInfo: boolean;
  /** Strictly private fit fields — ALWAYS null for other participants */
  myFit: {
    preferredFit: PreferredFit;
    sizeLabel: string | null;
    heightCm: number | null;
    weightKg: number | null;
    chestCm: number | null;
    waistCm: number | null;
    hipCm: number | null;
    usualShoeSize: number | null;
  } | null;
  totalPricePaise: number;
  withinBudget: boolean;
  items: SquadRoomItemView[];
  joinedAt: string;
}

export interface SquadRoomDTO {
  id: string;
  inviteCode: string;
  name: string;
  occasion: Occasion;
  palette: ColorFamily[];
  status: "LOBBY" | "STYLED";
  version: number;
  isHost: boolean;
  myParticipantId: string | null;
  inviteUrl: string;
  qrDataUrl: string;
  participants: SquadParticipantView[];
  harmony: GroupHarmonyReport;
  updatedAt: string;
}

const roomInclude = {
  participants: {
    orderBy: [{ isHost: "desc" as const }, { joinedAt: "asc" as const }],
    include: {
      outfitItems: {
        include: {
          product: {
            include: { variants: true },
          },
          variant: true,
        },
      },
    },
  },
};

const SLOT_ORDER: Record<OutfitSlot, number> = { TOP: 1, BOTTOM: 2, THIRD: 3 };

function generateInviteCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  const bytes = crypto.randomBytes(6);
  for (let i = 0; i < 6; i++) {
    code += chars[bytes[i]! % chars.length];
  }
  return code;
}

async function generateUniqueInviteCode(): Promise<string> {
  for (let i = 0; i < 10; i++) {
    const code = generateInviteCode();
    const exists = await prisma.squadRoom.findUnique({
      where: { inviteCode: code },
      select: { id: true },
    });
    if (!exists) return code;
  }
  return `${generateInviteCode()}${Date.now().toString(36).slice(-2).toUpperCase()}`;
}

function buildHarmonyInput(
  room: Awaited<ReturnType<typeof loadRoomByCode>>,
) {
  return room.participants.map((p) => ({
    participantId: p.id,
    displayName: p.displayName,
    roleLabel: p.roleLabel,
    audience: p.audience,
    budgetPaise: p.budgetPaise,
    items: [...p.outfitItems]
      .sort((a, b) => SLOT_ORDER[a.slot] - SLOT_ORDER[b.slot])
      .map((item) => ({
        slot: item.slot,
        productId: item.productId,
        productName: item.product.name,
        brand: item.product.brand,
        category: item.product.category,
        colorFamily: item.product.colorFamily,
        primaryColor: item.product.primaryColor,
        pattern: item.product.pattern,
        formality: item.product.formality,
        pricePaise: item.product.pricePaise,
        variantId: item.variantId,
        isLocked: item.isLocked,
      })),
  }));
}

async function loadRoomByCode(code: string) {
  const normalized = code.trim().toUpperCase();
  const room = await prisma.squadRoom.findUnique({
    where: { inviteCode: normalized },
    include: roomInclude,
  });
  if (!room) {
    throw new AppError("ROOM_NOT_FOUND", "Squad Room not found. Check your invite code or link.", 404);
  }
  return room;
}

async function mapRoomDTO(
  room: Awaited<ReturnType<typeof loadRoomByCode>>,
  viewerUserId: string | null,
  baseUrl: string,
): Promise<SquadRoomDTO> {
  const harmony = scoreGroupHarmony(buildHarmonyInput(room), room.palette);
  const inviteUrl = `${baseUrl.replace(/\/$/, "")}/squad/${room.inviteCode}`;
  const qrDataUrl = await QRCode.toDataURL(inviteUrl, {
    width: 260,
    margin: 2,
    color: { dark: "#171717", light: "#FFFFFF" },
  });

  const me = viewerUserId
    ? room.participants.find((p) => p.userId === viewerUserId) ?? null
    : null;

  const participants: SquadParticipantView[] = room.participants.map((p) => {
    const isMe = Boolean(viewerUserId && p.userId === viewerUserId);
    const orderedItems = [...p.outfitItems].sort((a, b) => SLOT_ORDER[a.slot] - SLOT_ORDER[b.slot]);
    const totalPricePaise = orderedItems.reduce((s, i) => s + i.product.pricePaise, 0);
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
      id: p.id,
      displayName: p.displayName,
      roleLabel: p.roleLabel,
      audience: p.audience,
      budgetPaise: p.budgetPaise,
      isHost: p.isHost,
      isMe,
      hasFitInfo,
      // Strict privacy boundary: NEVER expose sizes or body measurements to other devices.
      myFit: isMe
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
      totalPricePaise,
      withinBudget: totalPricePaise <= p.budgetPaise,
      items: orderedItems.map((i) => ({
        slot: i.slot,
        productId: i.productId,
        productSlug: i.product.slug,
        productName: i.product.name,
        brand: i.product.brand,
        category: i.product.category,
        audience: i.product.audience,
        image: i.product.images[0] ?? "/products/placeholder.svg",
        imageAlt: i.product.imageAlt,
        primaryColor: i.product.primaryColor,
        colorFamily: i.product.colorFamily,
        pricePaise: i.product.pricePaise,
        isLocked: i.isLocked,
        myVariantId: isMe ? i.variantId : null,
        mySizeLabel: isMe ? (i.variant?.sizeLabel ?? null) : null,
        inStock: i.product.isActive && i.product.variants.some((v) => v.isActive && v.stockQuantity > 0),
      })),
      joinedAt: p.joinedAt.toISOString(),
    };
  });

  return {
    id: room.id,
    inviteCode: room.inviteCode,
    name: room.name,
    occasion: room.occasion,
    palette: room.palette,
    status: room.status,
    version: room.version,
    isHost: Boolean(viewerUserId && room.hostUserId === viewerUserId),
    myParticipantId: me?.id ?? null,
    inviteUrl,
    qrDataUrl,
    participants,
    harmony,
    updatedAt: room.updatedAt.toISOString(),
  };
}

export async function createSquadRoom(
  hostUserId: string,
  input: {
    name: string;
    occasion: Occasion;
    palette: ColorFamily[];
    hostName: string;
    hostRole: string;
    audience: Audience;
    budgetPaise: number;
    preferredFit: PreferredFit;
    sizeLabel?: string | null;
    heightCm?: number | null;
    weightKg?: number | null;
    chestCm?: number | null;
    waistCm?: number | null;
    hipCm?: number | null;
    usualShoeSize?: number | null;
  },
  baseUrl: string,
): Promise<SquadRoomDTO> {
  const inviteCode = await generateUniqueInviteCode();
  await prisma.squadRoom.create({
    data: {
      inviteCode,
      name: input.name,
      occasion: input.occasion,
      palette: input.palette,
      hostUserId,
      status: "LOBBY",
      version: 1,
      participants: {
        create: {
          userId: hostUserId,
          displayName: input.hostName,
          roleLabel: input.hostRole,
          audience: input.audience,
          budgetPaise: input.budgetPaise,
          preferredFit: input.preferredFit,
          sizeLabel: input.sizeLabel || null,
          heightCm: input.heightCm ?? null,
          weightKg: input.weightKg ?? null,
          chestCm: input.chestCm ?? null,
          waistCm: input.waistCm ?? null,
          hipCm: input.hipCm ?? null,
          usualShoeSize: input.usualShoeSize ?? null,
          isHost: true,
        },
      },
    },
  });

  const loaded = await loadRoomByCode(inviteCode);
  return mapRoomDTO(loaded, hostUserId, baseUrl);
}

export async function getSquadRoom(
  code: string,
  viewerUserId: string | null,
  baseUrl: string,
): Promise<SquadRoomDTO> {
  const loaded = await loadRoomByCode(code);
  return mapRoomDTO(loaded, viewerUserId, baseUrl);
}

export async function listMySquadRooms(userId: string) {
  const rooms = await prisma.squadRoom.findMany({
    where: {
      OR: [
        { hostUserId: userId },
        { participants: { some: { userId } } },
      ],
    },
    include: {
      _count: { select: { participants: true } },
    },
    orderBy: { updatedAt: "desc" },
    take: 20,
  });

  return rooms.map((r) => ({
    id: r.id,
    inviteCode: r.inviteCode,
    name: r.name,
    occasion: r.occasion,
    palette: r.palette,
    status: r.status,
    harmonyScore: r.harmonyScore,
    participantCount: r._count.participants,
    isHost: r.hostUserId === userId,
    updatedAt: r.updatedAt.toISOString(),
  }));
}

export async function joinOrUpdateSquadRoom(
  code: string,
  userId: string,
  input: {
    displayName: string;
    roleLabel: string;
    audience: Audience;
    budgetPaise: number;
    preferredFit: PreferredFit;
    sizeLabel?: string | null;
    heightCm?: number | null;
    weightKg?: number | null;
    chestCm?: number | null;
    waistCm?: number | null;
    hipCm?: number | null;
    usualShoeSize?: number | null;
  },
  baseUrl: string,
): Promise<SquadRoomDTO> {
  const room = await loadRoomByCode(code);

  await prisma.$transaction(async (tx) => {
    await tx.squadParticipant.upsert({
      where: { roomId_userId: { roomId: room.id, userId } },
      create: {
        roomId: room.id,
        userId,
        displayName: input.displayName,
        roleLabel: input.roleLabel,
        audience: input.audience,
        budgetPaise: input.budgetPaise,
        preferredFit: input.preferredFit,
        sizeLabel: input.sizeLabel || null,
        heightCm: input.heightCm ?? null,
        weightKg: input.weightKg ?? null,
        chestCm: input.chestCm ?? null,
        waistCm: input.waistCm ?? null,
        hipCm: input.hipCm ?? null,
        usualShoeSize: input.usualShoeSize ?? null,
        isHost: room.hostUserId === userId,
      },
      update: {
        displayName: input.displayName,
        roleLabel: input.roleLabel,
        audience: input.audience,
        budgetPaise: input.budgetPaise,
        preferredFit: input.preferredFit,
        sizeLabel: input.sizeLabel || null,
        heightCm: input.heightCm ?? null,
        weightKg: input.weightKg ?? null,
        chestCm: input.chestCm ?? null,
        waistCm: input.waistCm ?? null,
        hipCm: input.hipCm ?? null,
        usualShoeSize: input.usualShoeSize ?? null,
      },
    });

    await tx.squadRoom.update({
      where: { id: room.id },
      data: { version: { increment: 1 } },
    });
  });

  const updated = await loadRoomByCode(code);
  return mapRoomDTO(updated, userId, baseUrl);
}

export async function runStyleEveryone(
  code: string,
  callerUserId: string,
  baseUrl: string,
): Promise<SquadRoomDTO> {
  const room = await loadRoomByCode(code);
  if (room.hostUserId !== callerUserId) {
    throw new AppError("FORBIDDEN", "Only the room host can run Style Everyone.", 403);
  }
  if (room.participants.length === 0) {
    throw new AppError("EMPTY_ROOM", "Wait for at least one participant before styling.", 400);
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

  const styled = styleEveryone({
    participants: room.participants.map((p) => ({
      id: p.id,
      displayName: p.displayName,
      audience: p.audience,
      budgetPaise: p.budgetPaise,
      fit: {
        preferredFit: p.preferredFit,
        sizeLabel: p.sizeLabel,
        heightCm: p.heightCm,
        weightKg: p.weightKg,
        chestCm: p.chestCm,
        waistCm: p.waistCm,
        hipCm: p.hipCm,
        usualShoeSize: p.usualShoeSize,
      },
      lockedItems: p.outfitItems
        .filter((i) => i.isLocked)
        .map((i) => ({ slot: i.slot, productId: i.productId, variantId: i.variantId })),
    })),
    palette: room.palette,
    occasion: room.occasion,
    catalog,
  });

  await prisma.$transaction(async (tx) => {
    for (const sel of styled) {
      if (sel.items.length === 0) continue;
      for (const item of sel.items) {
        await tx.squadOutfitItem.upsert({
          where: {
            participantId_slot: {
              participantId: sel.participantId,
              slot: item.slot,
            },
          },
          create: {
            participantId: sel.participantId,
            slot: item.slot,
            productId: item.productId,
            variantId: item.variantId,
            isLocked: item.isLocked,
          },
          update: {
            productId: item.productId,
            variantId: item.variantId,
            isLocked: item.isLocked,
          },
        });
      }
    }

    await tx.squadRoom.update({
      where: { id: room.id },
      data: {
        status: "STYLED",
        version: { increment: 1 },
      },
    });
  });

  const reloaded = await loadRoomByCode(code);
  const harmony = scoreGroupHarmony(buildHarmonyInput(reloaded), reloaded.palette);
  await prisma.squadRoom.update({
    where: { id: reloaded.id },
    data: { harmonyScore: harmony.overallScore },
  });

  const finalRoom = await loadRoomByCode(code);
  return mapRoomDTO(finalRoom, callerUserId, baseUrl);
}

export async function swapParticipantItem(
  code: string,
  userId: string,
  input: {
    slot: OutfitSlot;
    productId: string;
    variantId?: string | null;
    isLocked?: boolean;
  },
  baseUrl: string,
): Promise<SquadRoomDTO> {
  const room = await loadRoomByCode(code);
  const me = room.participants.find((p) => p.userId === userId);
  if (!me) {
    throw new AppError("NOT_IN_ROOM", "Join this Squad Room first to swap items.", 403);
  }

  const product = await prisma.product.findFirst({
    where: { id: input.productId, isActive: true },
    include: { variants: true },
  });
  if (!product) {
    throw new AppError("PRODUCT_NOT_FOUND", "Selected product is unavailable.", 404);
  }

  if (!isAudienceCompatible(product.audience, me.audience)) {
    throw new AppError(
      "AUDIENCE_MISMATCH",
      `"${product.name}" is in ${product.audience}, not compatible with ${me.audience}.`,
      400,
    );
  }

  const expectedMatches =
    input.slot === "TOP"
      ? product.category === "TOP"
      : input.slot === "BOTTOM"
        ? product.category === "BOTTOM"
        : product.category === "FOOTWEAR" || product.category === "ACCESSORY";
  if (!expectedMatches) {
    throw new AppError("SLOT_CATEGORY_MISMATCH", `"${product.name}" does not fit the ${input.slot} slot.`, 400);
  }

  const inStock = product.variants.filter((v) => v.isActive && v.stockQuantity > 0);
  if (inStock.length === 0) {
    throw new AppError("OUT_OF_STOCK", `"${product.name}" is currently out of stock.`, 409);
  }

  let resolvedVariantId: string | null = null;
  if (input.variantId) {
    const match = inStock.find((v) => v.id === input.variantId);
    if (!match) {
      throw new AppError("VARIANT_UNAVAILABLE", "Selected size is out of stock.", 409);
    }
    resolvedVariantId = match.id;
  } else if (me.sizeLabel) {
    resolvedVariantId =
      inStock.find((v) => v.sizeLabel.toUpperCase() === me.sizeLabel!.toUpperCase())?.id ??
      inStock[0]!.id;
  } else {
    resolvedVariantId =
      inStock.find((v) => v.sizeLabel === "ONE_SIZE")?.id ?? inStock[0]!.id;
  }

  await prisma.$transaction(async (tx) => {
    await tx.squadOutfitItem.upsert({
      where: { participantId_slot: { participantId: me.id, slot: input.slot } },
      create: {
        participantId: me.id,
        slot: input.slot,
        productId: product.id,
        variantId: resolvedVariantId,
        isLocked: input.isLocked ?? false,
      },
      update: {
        productId: product.id,
        variantId: resolvedVariantId,
        ...(input.isLocked !== undefined ? { isLocked: input.isLocked } : {}),
      },
    });

    await tx.squadRoom.update({
      where: { id: room.id },
      data: { version: { increment: 1 } },
    });
  });

  const reloaded = await loadRoomByCode(code);
  const harmony = scoreGroupHarmony(buildHarmonyInput(reloaded), reloaded.palette);
  await prisma.squadRoom.update({
    where: { id: reloaded.id },
    data: { harmonyScore: harmony.overallScore },
  });

  const finalRoom = await loadRoomByCode(code);
  return mapRoomDTO(finalRoom, userId, baseUrl);
}

export async function addMySquadOutfitToCart(code: string, userId: string) {
  const room = await loadRoomByCode(code);
  const me = room.participants.find((p) => p.userId === userId);
  if (!me) {
    throw new AppError("NOT_IN_ROOM", "Join this Squad Room first.", 403);
  }
  if (me.outfitItems.length === 0) {
    throw new AppError("NO_OUTFIT", "Your outfit has not been styled yet.", 400);
  }

  const ready = me.outfitItems.filter((i) => i.variantId !== null);
  if (ready.length === 3) {
    return addOutfitToCart(
      userId,
      ready.map((i) => ({ slot: i.slot, variantId: i.variantId!, quantity: 1 })),
    );
  }

  let cart = null;
  for (const item of ready) {
    cart = await addCartItem(userId, item.variantId!, 1);
  }
  if (!cart) {
    throw new AppError("NO_VARIANTS", "Select an available size for your outfit items first.", 400);
  }
  return cart;
}

export interface SquadCommandResult {
  applied: boolean;
  intent: SquadCommandIntent;
  reply: string;
  harmonyBefore: number;
  harmonyAfter: number;
  room: SquadRoomDTO | null;
}

export type SquadCommandParser = (input: {
  command: string;
  language?: string;
  members: Array<{ name: string; role: string; slots: OutfitSlot[] }>;
}) => Promise<SquadCommandIntent>;

const COLOR_SYNONYMS: Record<string, ColorFamily> = {
  neutral: "NEUTRAL",
  beige: "NEUTRAL",
  grey: "NEUTRAL",
  gray: "NEUTRAL",
  khaki: "NEUTRAL",
  white: "WHITE_CREAM",
  cream: "WHITE_CREAM",
  ivory: "WHITE_CREAM",
  offwhite: "WHITE_CREAM",
  black: "BLACK_CHARCOAL",
  charcoal: "BLACK_CHARCOAL",
  blue: "BLUE_NAVY",
  navy: "BLUE_NAVY",
  brown: "EARTH_BROWN",
  earth: "EARTH_BROWN",
  tan: "EARTH_BROWN",
  green: "GREEN_OLIVE",
  olive: "GREEN_OLIVE",
  emerald: "GREEN_OLIVE",
  pink: "PINK_MAROON",
  maroon: "PINK_MAROON",
  red: "PINK_MAROON",
  rose: "PINK_MAROON",
  burgundy: "PINK_MAROON",
  gold: "FESTIVE_GOLD",
  golden: "FESTIVE_GOLD",
  yellow: "FESTIVE_GOLD",
  mustard: "FESTIVE_GOLD",
  pastel: "PASTEL",
  blush: "PASTEL",
  peach: "PASTEL",
  mint: "PASTEL",
  lavender: "PASTEL",
};

function normalizeColorQuery(raw: string): { family: ColorFamily | null; text: string } {
  const cleaned = raw.trim().toLowerCase().replace(/[\s_-]+/g, "");
  for (const [key, fam] of Object.entries(COLOR_SYNONYMS)) {
    if (cleaned === key || cleaned.includes(key)) {
      return { family: fam, text: raw.trim().toLowerCase() };
    }
  }
  const enumKey = raw.trim().toUpperCase().replace(/[\s-]+/g, "_") as ColorFamily;
  if (Object.values(COLOR_SYNONYMS).includes(enumKey)) {
    return { family: enumKey, text: raw.trim().toLowerCase() };
  }
  return { family: null, text: raw.trim().toLowerCase() };
}

function formatRupees(paise: number): string {
  return `₹${Math.round(paise / 100).toLocaleString("en-IN")}`;
}

function matchParticipants(
  participants: Awaited<ReturnType<typeof loadRoomByCode>>["participants"],
  memberQuery: string,
) {
  const q = memberQuery.trim().toLowerCase();
  if (!q) return [];

  const exact = participants.filter(
    (p) => p.displayName.toLowerCase() === q || p.roleLabel.toLowerCase() === q,
  );
  if (exact.length > 0) return exact;

  return participants.filter((p) => {
    const name = p.displayName.toLowerCase();
    const role = p.roleLabel.toLowerCase();
    return name.includes(q) || q.includes(name) || role.includes(q) || q.includes(role);
  });
}

function resolveSavedVariantForProduct(
  participant: Awaited<ReturnType<typeof loadRoomByCode>>["participants"][number],
  slot: OutfitSlot,
  product: { category: ProductCategory; audience: Audience; variants: Array<{ id: string; sizeLabel: string; stockQuantity: number; isActive: boolean }> },
): string | null {
  const inStock = product.variants.filter((v) => v.isActive && v.stockQuantity > 0);
  if (inStock.length === 0) return null;

  if (product.category === "ACCESSORY") {
    return (inStock.find((v) => v.sizeLabel === "ONE_SIZE") ?? inStock[0]!).id;
  }

  if (product.category === "FOOTWEAR") {
    if (participant.usualShoeSize != null) {
      const shoeStr = String(participant.usualShoeSize);
      const kidsShoeStr = `K${shoeStr}`;
      const match = inStock.find(
        (v) =>
          v.sizeLabel.toUpperCase() === shoeStr.toUpperCase() ||
          (participant.audience === "KIDS" && v.sizeLabel.toUpperCase() === kidsShoeStr.toUpperCase()),
      );
      return match ? match.id : null;
    }
    const existingShoeSize = participant.outfitItems.find((i) => i.slot === slot)?.variant?.sizeLabel;
    if (existingShoeSize) {
      const match = inStock.find((v) => v.sizeLabel.toUpperCase() === existingShoeSize.toUpperCase());
      return match ? match.id : null;
    }
    return inStock[0]!.id;
  }

  if (participant.sizeLabel) {
    const match = inStock.find((v) => v.sizeLabel.toUpperCase() === participant.sizeLabel!.toUpperCase());
    return match ? match.id : null;
  }

  const existingSize = participant.outfitItems.find((i) => i.slot === slot)?.variant?.sizeLabel;
  if (existingSize) {
    const match = inStock.find((v) => v.sizeLabel.toUpperCase() === existingSize.toUpperCase());
    return match ? match.id : null;
  }

  return inStock[0]!.id;
}

export async function parseSquadCommandWithLLM(input: {
  command: string;
  language?: string;
  members: Array<{ name: string; role: string; slots: OutfitSlot[] }>;
}): Promise<SquadCommandIntent> {
  const apiKey = process.env.LLM_API_KEY;
  if (!apiKey) {
    throw new AppError(
      "LLM_NOT_CONFIGURED",
      "Talk to Squad Room is not configured on the server (missing LLM_API_KEY).",
      503,
    );
  }

  const baseUrl = (process.env.LLM_BASE_URL ?? "https://api.openai.com/v1").replace(/\/$/, "");
  const model = process.env.LLM_MODEL ?? "gpt-4o-mini";

  const systemPrompt = [
    "You parse multilingual styling commands (English, Hinglish, Hindi, Tamil, Telugu, Kannada, Malayalam, Marathi, Bengali, Gujarati, Punjabi, or any language/script) for a group outfit room into strict JSON.",
    "Return ONLY a JSON object with keys:",
    '- action: "swap" | "restyle" | "unclear"',
    "- memberName?: string (name or role from the provided members list)",
    '- slot?: "TOP" | "BOTTOM" | "THIRD" (kurta/shirt/top -> TOP; pant/churidar/palazzo/skirt/dhoti -> BOTTOM; shoes/juttis/mojaris/stole/dupatta/accessory -> THIRD)',
    "- maxPrice?: number (budget in INR rupees, e.g. 1500)",
    '- style?: "simpler" | "festive"',
    "- color?: string (normalized English color name, e.g. maroon, gold, cream, navy, pastel)",
    'If the command is ambiguous or unrelated, return {"action":"unclear"}.',
  ].join("\n");

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: systemPrompt },
        {
          role: "user",
          content: JSON.stringify({
            command: input.command,
            ...(input.language ? { language: input.language } : {}),
            members: input.members,
          }),
        },
      ],
    }),
  });

  if (!res.ok) {
    throw new AppError("LLM_ERROR", "Could not interpret command right now. Please try again.", 502);
  }

  const payload = (await res.json()) as {
    choices?: Array<{ message?: { content?: string | null } }>;
  };
  const content = payload.choices?.[0]?.message?.content;
  if (!content) {
    return { action: "unclear" };
  }

  try {
    const parsedJson = JSON.parse(content);
    return SquadCommandIntentSchema.parse(parsedJson);
  } catch {
    return { action: "unclear" };
  }
}

export async function executeSquadCommand(
  code: string,
  callerUserId: string,
  command: string,
  baseUrl: string,
  options?: { parseIntent?: SquadCommandParser; language?: string },
): Promise<SquadCommandResult> {
  const room = await loadRoomByCode(code);
  if (room.hostUserId !== callerUserId) {
    throw new AppError("FORBIDDEN", "Only the room host can send squad commands.", 403);
  }

  const harmonyBefore = scoreGroupHarmony(buildHarmonyInput(room), room.palette).overallScore;
  const parser = options?.parseIntent ?? parseSquadCommandWithLLM;

  // Privacy: send ONLY command, optional language hint, member names, roles, and slots. Never sizes or personal data.
  const intent = await parser({
    command,
    ...(options?.language ? { language: options.language } : {}),
    members: room.participants.map((p) => ({
      name: p.displayName,
      role: p.roleLabel,
      slots: ["TOP", "BOTTOM", "THIRD"] as OutfitSlot[],
    })),
  });

  if (intent.action === "unclear") {
    return {
      applied: false,
      intent,
      reply:
        'Could not understand that command. Try mentioning a member, item, and budget or style (e.g. "Papa ka kurta 1500 ke andar, thoda simple").',
      harmonyBefore,
      harmonyAfter: harmonyBefore,
      room: null,
    };
  }

  let target: (typeof room.participants)[number] | null = null;
  if (intent.memberName) {
    const matches = matchParticipants(room.participants, intent.memberName);
    if (matches.length === 0) {
      const available = room.participants.map((p) => `${p.displayName} (${p.roleLabel})`).join(", ");
      return {
        applied: false,
        intent,
        reply: `Could not find "${intent.memberName}" in this room. Available members: ${available}.`,
        harmonyBefore,
        harmonyAfter: harmonyBefore,
        room: null,
      };
    }
    if (matches.length > 1) {
      const names = matches.map((p) => `${p.displayName} (${p.roleLabel})`).join(", ");
      return {
        applied: false,
        intent,
        reply: `Multiple members match "${intent.memberName}": ${names}. Which one did you mean?`,
        harmonyBefore,
        harmonyAfter: harmonyBefore,
        room: null,
      };
    }
    target = matches[0]!;
  } else if (intent.action === "restyle") {
    const updatedRoom = await runStyleEveryone(code, callerUserId, baseUrl);
    return {
      applied: true,
      intent,
      reply: `Restyled everyone in the room. Harmony Score: ${harmonyBefore}/100 → ${updatedRoom.harmony.overallScore}/100.`,
      harmonyBefore,
      harmonyAfter: updatedRoom.harmony.overallScore,
      room: updatedRoom,
    };
  } else if (room.participants.length === 1) {
    target = room.participants[0]!;
  } else {
    const available = room.participants.map((p) => `${p.displayName} (${p.roleLabel})`).join(", ");
    return {
      applied: false,
      intent,
      reply: `Which member's outfit should I update? (${available})`,
      harmonyBefore,
      harmonyAfter: harmonyBefore,
      room: null,
    };
  }

  if (intent.action === "swap" && !intent.slot) {
    return {
      applied: false,
      intent,
      reply: `Which item for ${target.displayName} should I swap—Top, Bottom, or Footwear/Accessory?`,
      harmonyBefore,
      harmonyAfter: harmonyBefore,
      room: null,
    };
  }

  const dbProducts = await prisma.product.findMany({
    where: { isActive: true },
    include: { variants: true },
    orderBy: [{ sortRank: "asc" }, { id: "asc" }],
  });

  const slotsToUpdate: OutfitSlot[] = intent.slot ? [intent.slot] : ["TOP", "BOTTOM", "THIRD"];
  const maxPricePaise = intent.maxPrice != null ? Math.round(intent.maxPrice * 100) : null;
  const colorQuery = intent.color ? normalizeColorQuery(intent.color) : null;

  let latestRoom: SquadRoomDTO | null = null;
  const changes: string[] = [];

  for (const slot of slotsToUpdate) {
    const currentItem = target.outfitItems.find((i) => i.slot === slot);
    const candidates = dbProducts
      .filter((p) => {
        if (!isAudienceCompatible(p.audience, target!.audience)) return false;
        if (slot === "TOP" && p.category !== "TOP") return false;
        if (slot === "BOTTOM" && p.category !== "BOTTOM") return false;
        if (slot === "THIRD" && p.category !== "FOOTWEAR" && p.category !== "ACCESSORY") return false;
        if (maxPricePaise != null && p.pricePaise > maxPricePaise) return false;
        if (colorQuery) {
          const matchesColor =
            (colorQuery.family !== null && p.colorFamily === colorQuery.family) ||
            p.primaryColor.toLowerCase().includes(colorQuery.text) ||
            p.name.toLowerCase().includes(colorQuery.text);
          if (!matchesColor) return false;
        }
        return true;
      })
      .map((p) => ({
        product: p,
        variantId: resolveSavedVariantForProduct(target!, slot, p),
      }))
      .filter((c): c is { product: (typeof dbProducts)[number]; variantId: string } => c.variantId !== null);

    if (candidates.length === 0) {
      if (intent.action === "swap") {
        const sizeNote =
          slot === "THIRD" && target.usualShoeSize != null
            ? ` in shoe size ${target.usualShoeSize}`
            : target.sizeLabel
              ? ` in size ${target.sizeLabel}`
              : "";
        const priceNote = intent.maxPrice != null ? ` under ${formatRupees(maxPricePaise!)}` : "";
        const colorNote = intent.color ? ` in ${intent.color}` : "";
        return {
          applied: false,
          intent,
          reply: `No in-stock ${slot.toLowerCase()} is available for ${target.displayName}${sizeNote}${priceNote}${colorNote}.`,
          harmonyBefore,
          harmonyAfter: harmonyBefore,
          room: null,
        };
      }
      continue;
    }

    candidates.sort((a, b) => {
      const scoreProduct = (p: (typeof dbProducts)[number]) => {
        let s = 0;
        if (currentItem && p.id !== currentItem.productId) s += 8;
        if (room.palette.includes(p.colorFamily)) s += 10;
        if (intent.style === "simpler") {
          if (p.pattern === "SOLID" || p.pattern === "TEXTURED") s += 12;
          if (p.formality === "CASUAL" || p.formality === "SMART_CASUAL") s += 8;
          if (p.pattern === "EMBROIDERED") s -= 6;
        } else if (intent.style === "festive") {
          if (p.formality === "FESTIVE") s += 12;
          if (p.pattern === "EMBROIDERED") s += 8;
          if (p.occasions.includes("ETHNIC")) s += 6;
        }
        return s;
      };
      const diff = scoreProduct(b.product) - scoreProduct(a.product);
      if (diff !== 0) return diff;
      return a.product.pricePaise - b.product.pricePaise;
    });

    const chosen = candidates[0]!;
    latestRoom = await swapParticipantItem(
      code,
      target.userId,
      {
        slot,
        productId: chosen.product.id,
        variantId: chosen.variantId,
      },
      baseUrl,
    );
    changes.push(`${slot.toLowerCase()} → ${chosen.product.name} (${formatRupees(chosen.product.pricePaise)})`);
  }

  if (!latestRoom || changes.length === 0) {
    return {
      applied: false,
      intent,
      reply: `No matching in-stock items were available for ${target.displayName} in their saved size.`,
      harmonyBefore,
      harmonyAfter: harmonyBefore,
      room: null,
    };
  }

  return {
    applied: true,
    intent,
    reply: `Updated ${target.displayName}: ${changes.join(", ")}. Harmony Score: ${harmonyBefore}/100 → ${latestRoom.harmony.overallScore}/100.`,
    harmonyBefore,
    harmonyAfter: latestRoom.harmony.overallScore,
    room: latestRoom,
  };
}
