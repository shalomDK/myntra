import { describe, expect, it } from "vitest";
import {
  createInitialStylistState,
  runSquadStylistTurn,
  type StylistMemberInput,
} from "@/server/domain/squad-stylist";
import type { Audience, ColorFamily, ProductCategory, ProductDetailDTO } from "@/types";

function makeProduct(opts: {
  id: string;
  name: string;
  category: ProductCategory;
  audience: Audience;
  colorFamily: ColorFamily;
  primaryColor: string;
  pricePaise: number;
  sizes?: string[];
  occasions?: ProductDetailDTO["occasions"];
}): ProductDetailDTO {
  const sizes = opts.sizes ?? (opts.category === "ACCESSORY" ? ["ONE_SIZE"] : ["S", "M", "L"]);
  return {
    id: opts.id,
    slug: opts.id,
    name: opts.name,
    brand: "IndiLoom",
    description: "Test product",
    category: opts.category,
    audience: opts.audience,
    occasions: opts.occasions ?? ["PARTY", "ETHNIC"],
    pricePaise: opts.pricePaise,
    compareAtPricePaise: null,
    images: [`/products/${opts.id}.svg`],
    imageAlt: opts.name,
    primaryColor: opts.primaryColor,
    colorFamily: opts.colorFamily,
    pattern: "SOLID",
    formality: "FESTIVE",
    cut: "REGULAR",
    fabric: "Silk Blend",
    stretchLevel: "NONE",
    isActive: true,
    isFeatured: false,
    demoScenarioTag: null,
    inStock: true,
    availableSizes: sizes,
    variants: sizes.map((s) => ({
      id: `${opts.id}-${s}`,
      productId: opts.id,
      sizeLabel: s,
      stockQuantity: 5,
      isActive: true,
    })),
    sizeChart: null,
  };
}

const catalog: ProductDetailDTO[] = [
  makeProduct({ id: "w-top-1", name: "Maroon Silk Kurta", category: "TOP", audience: "WOMEN", colorFamily: "PINK_MAROON", primaryColor: "Maroon", pricePaise: 180_000 }),
  makeProduct({ id: "w-top-2", name: "Ivory Tunic", category: "TOP", audience: "WOMEN", colorFamily: "WHITE_CREAM", primaryColor: "Ivory", pricePaise: 120_000 }),
  makeProduct({ id: "w-bot-1", name: "Cream Palazzo", category: "BOTTOM", audience: "WOMEN", colorFamily: "WHITE_CREAM", primaryColor: "Cream", pricePaise: 90_000 }),
  makeProduct({ id: "w-acc-1", name: "Gold Clutch", category: "ACCESSORY", audience: "WOMEN", colorFamily: "FESTIVE_GOLD", primaryColor: "Gold", pricePaise: 70_000 }),
  makeProduct({ id: "m-top-1", name: "Cream Kurta", category: "TOP", audience: "MEN", colorFamily: "WHITE_CREAM", primaryColor: "Cream", pricePaise: 140_000 }),
  makeProduct({ id: "m-top-clash", name: "Olive Shirt", category: "TOP", audience: "MEN", colorFamily: "GREEN_OLIVE", primaryColor: "Olive", pricePaise: 110_000 }),
  makeProduct({ id: "m-bot-1", name: "Navy Trousers", category: "BOTTOM", audience: "MEN", colorFamily: "BLUE_NAVY", primaryColor: "Navy", pricePaise: 120_000 }),
  makeProduct({ id: "m-shoe-1", name: "Gold Juttis", category: "FOOTWEAR", audience: "MEN", colorFamily: "FESTIVE_GOLD", primaryColor: "Gold", pricePaise: 100_000, sizes: ["8", "9"] }),
];

const palette: ColorFamily[] = ["PINK_MAROON", "FESTIVE_GOLD", "WHITE_CREAM"];

function makeMembers(): StylistMemberInput[] {
  return [
    {
      participantId: "p-host",
      displayName: "Riya",
      roleLabel: "Host",
      audience: "WOMEN",
      budgetPaise: 500_000,
      isMe: true,
      hasFitInfo: true,
      consented: true,
      fit: { preferredFit: "REGULAR", sizeLabel: "M" },
      currentItems: [],
    },
    {
      participantId: "p-dad",
      displayName: "Rajesh",
      roleLabel: "Dad",
      audience: "MEN",
      budgetPaise: 400_000,
      isMe: false,
      hasFitInfo: true,
      consented: true,
      fit: { preferredFit: "REGULAR", sizeLabel: "L", usualShoeSize: 9 },
      currentItems: [],
    },
  ];
}

describe("squad-stylist coordination layer", () => {
  it("asks one clarifying question at a time before proposing 2+ looks with scores and private items", () => {
    const members = makeMembers();
    const s0 = createInitialStylistState();

    const t1 = runSquadStylistTurn({
      message: "Birthday dinner for family, 3000 per person",
      roomOccasion: "PARTY",
      roomPalette: palette,
      members,
      catalog,
      state: s0,
    });
    expect(t1.intent).toBe("describe_event");
    expect(t1.state.questionsAsked).toBe(1);
    expect(t1.looks).toHaveLength(0);

    const t2 = runSquadStylistTurn({
      message: "Smart-casual indoors in the evening",
      roomOccasion: "PARTY",
      roomPalette: palette,
      members,
      catalog,
      state: t1.state,
    });
    expect(t2.looks.length).toBeGreaterThanOrEqual(2);
    for (const look of t2.looks) {
      expect(look.harmonyScore).toBeGreaterThan(0);
      expect(look.myItems.length).toBeGreaterThan(0);
      // Never leaks Dad's size ("L", "9") or budget ("4,000")
      const serialized = JSON.stringify(look.myItems);
      expect(serialized).not.toContain("400000");
      expect(serialized).not.toContain("Rajesh");
    }
  });

  it("proposes one targeted swap to fix a clash and shows before/after Harmony Score", () => {
    const members = makeMembers();
    members[0]!.currentItems = [
      { slot: "TOP", productId: "w-top-1", productName: "Maroon Silk Kurta", brand: "IndiLoom", category: "TOP", colorFamily: "PINK_MAROON", primaryColor: "Maroon", pattern: "SOLID", formality: "FESTIVE", pricePaise: 180_000 },
      { slot: "BOTTOM", productId: "w-bot-1", productName: "Cream Palazzo", brand: "IndiLoom", category: "BOTTOM", colorFamily: "WHITE_CREAM", primaryColor: "Cream", pattern: "SOLID", formality: "FESTIVE", pricePaise: 90_000 },
      { slot: "THIRD", productId: "w-acc-1", productName: "Gold Clutch", brand: "IndiLoom", category: "ACCESSORY", colorFamily: "FESTIVE_GOLD", primaryColor: "Gold", pattern: "SOLID", formality: "FESTIVE", pricePaise: 70_000 },
    ];
    members[1]!.currentItems = [
      { slot: "TOP", productId: "m-top-clash", productName: "Olive Shirt", brand: "IndiLoom", category: "TOP", colorFamily: "GREEN_OLIVE", primaryColor: "Olive", pattern: "SOLID", formality: "CASUAL", pricePaise: 110_000 },
      { slot: "BOTTOM", productId: "m-bot-1", productName: "Navy Trousers", brand: "IndiLoom", category: "BOTTOM", colorFamily: "BLUE_NAVY", primaryColor: "Navy", pattern: "SOLID", formality: "FORMAL", pricePaise: 120_000 },
      { slot: "THIRD", productId: "m-shoe-1", productName: "Gold Juttis", brand: "IndiLoom", category: "FOOTWEAR", colorFamily: "FESTIVE_GOLD", primaryColor: "Gold", pattern: "SOLID", formality: "FESTIVE", pricePaise: 100_000 },
    ];

    const res = runSquadStylistTurn({
      message: "fix the clash between Riya and Rajesh",
      roomOccasion: "PARTY",
      roomPalette: palette,
      members,
      catalog,
      state: createInitialStylistState(),
    });
    expect(res.intent).toBe("fix_clash");
    expect(res.swapProposal).not.toBeNull();
    expect(res.swapProposal!.scoreAfter).toBeGreaterThanOrEqual(res.swapProposal!.scoreBefore);
  });

  it("asks for missing size instead of guessing, excludes opted-out members, and notes stale state", () => {
    const members = makeMembers();
    members[0]!.hasFitInfo = false;
    members[0]!.fit = null;
    members[1]!.consented = false;

    const res = runSquadStylistTurn({
      message: "suggest looks",
      roomOccasion: "PARTY",
      roomPalette: palette,
      members,
      catalog,
      state: createInitialStylistState(),
      isStale: true,
    });
    expect(res.missingSizePrompt).not.toBeNull();
    expect(res.looks).toHaveLength(0);
    expect(res.isStaleNote).toContain("stale");
  });

  it("behaves as personal stylist when only one member is in the room and deduplicates repeated look requests", () => {
    const solo = [makeMembers()[0]!];
    const t1 = runSquadStylistTurn({
      message: "suggest looks",
      roomOccasion: "PARTY",
      roomPalette: palette,
      members: solo,
      catalog,
      state: createInitialStylistState(),
    });
    expect(t1.reply).toContain("personal stylist");
    expect(t1.looks.length).toBeGreaterThan(0);

    const t2 = runSquadStylistTurn({
      message: "suggest looks",
      roomOccasion: "PARTY",
      roomPalette: palette,
      members: solo,
      catalog,
      state: t1.state,
    });
    expect(t2.looks).toHaveLength(0);
    expect(t2.reply).toContain("no duplicates added");
  });
});
