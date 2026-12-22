import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("qrcode", () => ({
  default: { toDataURL: vi.fn().mockResolvedValue("data:image/png;base64,MOCK") },
}));

const mockPrisma = vi.hoisted(() => ({
  squadRoom: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
  product: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
  },
  squadOutfitItem: {
    upsert: vi.fn(),
  },
  $transaction: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { executeSquadCommand, parseSquadCommandWithLLM } from "@/server/services/squad.service";

function makeRoom(overrides?: Partial<{ participants: unknown[] }>) {
  return {
    id: "room-1",
    inviteCode: "ABC123",
    name: "Riya's Sangeet",
    occasion: "ETHNIC",
    palette: ["PINK_MAROON", "FESTIVE_GOLD", "WHITE_CREAM"],
    hostUserId: "host-u1",
    status: "STYLED",
    version: 1,
    harmonyScore: 80,
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    participants: overrides?.participants ?? [
      {
        id: "p-host",
        roomId: "room-1",
        userId: "host-u1",
        displayName: "Riya",
        roleLabel: "Host",
        audience: "WOMEN",
        budgetPaise: 500_000,
        preferredFit: "REGULAR",
        sizeLabel: "M",
        heightCm: null,
        weightKg: null,
        chestCm: null,
        waistCm: null,
        hipCm: null,
        usualShoeSize: 5,
        isHost: true,
        joinedAt: new Date("2026-01-01T00:00:00.000Z"),
        outfitItems: [],
      },
      {
        id: "p-papa",
        roomId: "room-1",
        userId: "papa-u2",
        displayName: "Rajesh",
        roleLabel: "Papa",
        audience: "MEN",
        budgetPaise: 400_000,
        preferredFit: "REGULAR",
        sizeLabel: "L",
        heightCm: 175,
        weightKg: 76,
        chestCm: null,
        waistCm: null,
        hipCm: null,
        usualShoeSize: 9,
        isHost: false,
        joinedAt: new Date("2026-01-01T00:01:00.000Z"),
        outfitItems: [
          {
            slot: "TOP",
            productId: "prod-heavy",
            variantId: "var-heavy-L",
            isLocked: false,
            product: {
              id: "prod-heavy",
              slug: "heavy-kurta",
              name: "Heavy Embroidered Kurta",
              brand: "IndiLoom",
              category: "TOP",
              audience: "MEN",
              images: ["/products/k1.svg"],
              imageAlt: "Heavy Kurta",
              primaryColor: "Maroon",
              colorFamily: "PINK_MAROON",
              pattern: "EMBROIDERED",
              formality: "FESTIVE",
              pricePaise: 249_900,
              isActive: true,
              variants: [{ id: "var-heavy-L", sizeLabel: "L", stockQuantity: 5, isActive: true }],
            },
            variant: { id: "var-heavy-L", sizeLabel: "L", stockQuantity: 5, isActive: true },
          },
        ],
      },
    ],
  };
}

const simpleKurta = {
  id: "prod-simple",
  slug: "simple-kurta",
  name: "Simple Cotton Kurta",
  brand: "IndiLoom",
  category: "TOP",
  audience: "MEN",
  occasions: ["ETHNIC", "CASUAL"],
  images: ["/products/k2.svg"],
  imageAlt: "Simple Kurta",
  primaryColor: "Cream",
  colorFamily: "WHITE_CREAM",
  pattern: "SOLID",
  formality: "CASUAL",
  pricePaise: 129_900,
  isActive: true,
  variants: [
    { id: "var-simple-M", sizeLabel: "M", stockQuantity: 4, isActive: true },
    { id: "var-simple-L", sizeLabel: "L", stockQuantity: 3, isActive: true },
  ],
};

describe("Talk to Squad Room command", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        squadOutfitItem: mockPrisma.squadOutfitItem,
        squadRoom: mockPrisma.squadRoom,
      }),
    );
    mockPrisma.squadRoom.update.mockResolvedValue({});
    mockPrisma.squadOutfitItem.upsert.mockResolvedValue({});
  });

  it("sends only command, member names, roles, and slots to LLM and validates JSON", async () => {
    process.env.LLM_API_KEY = "test-key";
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                action: "swap",
                memberName: "Papa",
                slot: "TOP",
                maxPrice: 1500,
                style: "simpler",
              }),
            },
          },
        ],
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const intent = await parseSquadCommandWithLLM({
      command: "Papa ka kurta 1500 ke andar, thoda simple",
      language: "ta-IN",
      members: [{ name: "Rajesh", role: "Papa", slots: ["TOP", "BOTTOM", "THIRD"] }],
    });

    expect(intent).toEqual({
      action: "swap",
      memberName: "Papa",
      slot: "TOP",
      maxPrice: 1500,
      style: "simpler",
    });

    const [, reqInit] = fetchMock.mock.calls[0]!;
    const body = JSON.parse(reqInit.body as string);
    const userContent = JSON.parse(body.messages[1].content);
    expect(userContent).toEqual({
      command: "Papa ka kurta 1500 ke andar, thoda simple",
      language: "ta-IN",
      members: [{ name: "Rajesh", role: "Papa", slots: ["TOP", "BOTTOM", "THIRD"] }],
    });
    vi.unstubAllGlobals();
  });

  it("swaps only the named slot, keeps saved size, and reports price and harmony score", async () => {
    const roomBefore = makeRoom();
    const roomAfter = makeRoom();
    (roomAfter.participants[1] as { outfitItems: unknown[] }).outfitItems = [
      {
        slot: "TOP",
        productId: simpleKurta.id,
        variantId: "var-simple-L",
        isLocked: false,
        product: simpleKurta,
        variant: simpleKurta.variants[1],
      },
    ];

    mockPrisma.squadRoom.findUnique
      .mockResolvedValueOnce(roomBefore)
      .mockResolvedValueOnce(roomBefore)
      .mockResolvedValueOnce(roomAfter)
      .mockResolvedValueOnce(roomAfter);
    mockPrisma.product.findMany.mockResolvedValue([simpleKurta]);
    mockPrisma.product.findFirst.mockResolvedValue(simpleKurta);

    const res = await executeSquadCommand(
      "ABC123",
      "host-u1",
      "Papa ka kurta 1500 ke andar, thoda simple",
      "http://localhost:3000",
      {
        parseIntent: async () => ({
          action: "swap",
          memberName: "Papa",
          slot: "TOP",
          maxPrice: 1500,
          style: "simpler",
        }),
      },
    );

    expect(res.applied).toBe(true);
    expect(mockPrisma.squadOutfitItem.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { participantId_slot: { participantId: "p-papa", slot: "TOP" } },
        update: expect.objectContaining({ productId: "prod-simple", variantId: "var-simple-L" }),
      }),
    );
    expect(res.reply).toContain("Simple Cotton Kurta");
    expect(res.reply).toContain("₹1,299");
    expect(res.reply).toContain("Harmony Score:");
  });

  it("asks and changes nothing when two members match or intent is unclear", async () => {
    const baseParticipants = makeRoom().participants as Array<Record<string, unknown>>;
    const room = makeRoom({
      participants: [
        { ...baseParticipants[0], id: "p1", displayName: "Aarav", roleLabel: "Brother" },
        { ...baseParticipants[1], id: "p2", displayName: "Aarav K", roleLabel: "Brother" },
      ],
    });
    mockPrisma.squadRoom.findUnique.mockResolvedValue(room);

    const ambig = await executeSquadCommand("ABC123", "host-u1", "Brother ka kurta change karo", "http://localhost:3000", {
      parseIntent: async () => ({ action: "swap", memberName: "Brother", slot: "TOP" }),
    });
    expect(ambig.applied).toBe(false);
    expect(ambig.reply).toContain("Multiple members match");
    expect(mockPrisma.squadOutfitItem.upsert).not.toHaveBeenCalled();

    const unclear = await executeSquadCommand("ABC123", "host-u1", "kuch bhi", "http://localhost:3000", {
      parseIntent: async () => ({ action: "unclear" }),
    });
    expect(unclear.applied).toBe(false);
    expect(mockPrisma.squadOutfitItem.upsert).not.toHaveBeenCalled();
  });

  it("keeps saved shoe size for footwear swaps and reports unavailable when out of stock", async () => {
    mockPrisma.squadRoom.findUnique.mockResolvedValue(makeRoom());
    mockPrisma.product.findMany.mockResolvedValue([
      {
        id: "shoe-1",
        slug: "gold-jutti",
        name: "Gold Jutti",
        brand: "IndiLoom",
        category: "FOOTWEAR",
        audience: "MEN",
        occasions: ["ETHNIC"],
        primaryColor: "Gold",
        colorFamily: "FESTIVE_GOLD",
        pattern: "SOLID",
        formality: "FESTIVE",
        pricePaise: 120_000,
        isActive: true,
        variants: [{ id: "shoe-8", sizeLabel: "8", stockQuantity: 3, isActive: true }],
      },
    ]);

    const res = await executeSquadCommand("ABC123", "host-u1", "Papa ke shoes change karo", "http://localhost:3000", {
      parseIntent: async () => ({ action: "swap", memberName: "Papa", slot: "THIRD" }),
    });

    expect(res.applied).toBe(false);
    expect(res.reply).toContain("shoe size 9");
    expect(mockPrisma.squadOutfitItem.upsert).not.toHaveBeenCalled();
  });

  it("rejects non-host callers", async () => {
    mockPrisma.squadRoom.findUnique.mockResolvedValue(makeRoom());
    await expect(
      executeSquadCommand("ABC123", "papa-u2", "Papa ka kurta", "http://localhost:3000", {
        parseIntent: async () => ({ action: "unclear" }),
      }),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
  });
});
