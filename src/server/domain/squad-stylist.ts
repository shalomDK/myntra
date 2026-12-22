import { isAudienceCompatible } from "@/lib/constants";
import { recommendFit } from "@/server/domain/fit-engine";
import {
  scoreGroupHarmony,
  styleEveryone,
  type GroupHarmonyReport,
  type SquadFitInputs,
  type SquadHarmonyParticipantInput,
  type SquadStyleItem,
} from "@/server/domain/squad-engine";
import type {
  Audience,
  ColorFamily,
  Occasion,
  OutfitSlot,
  PreferredFit,
  ProductDetailDTO,
} from "@/types";

export type StylistIntent =
  | "describe_event"
  | "suggest_looks"
  | "fix_clash"
  | "explain_score"
  | "my_items"
  | "reset";

export interface StylistMemberInput {
  participantId: string;
  displayName: string;
  roleLabel: string;
  audience: Audience;
  budgetPaise: number;
  isMe: boolean;
  hasFitInfo: boolean;
  consented: boolean;
  fit: SquadFitInputs | null;
  currentItems: SquadStyleItem[];
}

export interface StylistConversationState {
  occasion?: Occasion;
  eventSummary?: string;
  dressCode?: string;
  weatherOrVenue?: string;
  kidsIncluded?: boolean;
  perPersonBudgetPaise?: number;
  questionsAsked: number;
  clarificationsDone: boolean;
  proposedLookSignatures: string[];
  appliedLookSignatures: string[];
}

export interface StylistMyItemView {
  slot: OutfitSlot;
  productId: string;
  productName: string;
  primaryColor: string;
  pricePaise: number;
  sizeLabel: string | null;
  confidencePercent: number | null;
  fitReason: string | null;
}

export interface StylistProposedLook {
  id: string;
  title: string;
  signature: string;
  harmonyScore: number;
  harmonyLabel: GroupHarmonyReport["label"];
  reason: string;
  myItems: StylistMyItemView[];
  myTotalPaise: number;
  myBudgetStatus: string | null;
  /** Participant-to-slot-to-product mapping for applying the look; contains NO sizes or budgets */
  assignments: Array<{
    participantId: string;
    slot: OutfitSlot;
    productId: string;
  }>;
}

export interface StylistSwapProposal {
  participantId: string;
  participantName: string;
  slot: OutfitSlot;
  fromProductName: string;
  toProductId: string;
  toProductName: string;
  toPrimaryColor: string;
  toPricePaise: number;
  scoreBefore: number;
  scoreAfter: number;
  reason: string;
}

export interface StylistTurnResult {
  intent: StylistIntent;
  reply: string;
  bullets: string[];
  isStaleNote: string | null;
  state: StylistConversationState;
  looks: StylistProposedLook[];
  swapProposal: StylistSwapProposal | null;
  missingSizePrompt: string | null;
}

export function createInitialStylistState(): StylistConversationState {
  return {
    questionsAsked: 0,
    clarificationsDone: false,
    proposedLookSignatures: [],
    appliedLookSignatures: [],
  };
}

function formatINRSimple(paise: number): string {
  return `₹${Math.round(paise / 100).toLocaleString("en-IN")}`;
}

export function classifyStylistIntent(message: string, state: StylistConversationState): StylistIntent {
  const lower = message.trim().toLowerCase();
  if (/^(reset|start over|clear|new look)\b/.test(lower)) return "reset";
  if (/\b(my items|my outfit|only mine|what am i wearing|my size)\b/.test(lower)) return "my_items";
  if (/\b(explain|why.*score|harmony score|score.*low|score.*why)\b/.test(lower)) return "explain_score";
  if (/\b(fix.*clash|clash|swap|conflict|duplicate)\b/.test(lower)) return "fix_clash";
  if (/\b(suggest|propose|looks|options|show looks|style us|recommend)\b/.test(lower)) {
    return "suggest_looks";
  }
  if (state.clarificationsDone && state.questionsAsked >= 1) {
    return "suggest_looks";
  }
  return "describe_event";
}

function extractEventContext(message: string, prev: StylistConversationState): StylistConversationState {
  const lower = message.toLowerCase();
  const next: StylistConversationState = { ...prev };

  if (/\b(wedding|sangeet|mehendi|haldi|ethnic|puja|diwali|festive)\b/.test(lower)) {
    next.occasion = "ETHNIC";
  } else if (/\b(birthday|party|cocktail|dinner|reception|club)\b/.test(lower)) {
    next.occasion = "PARTY";
  } else if (/\b(office|work|formal|conference|meeting)\b/.test(lower)) {
    next.occasion = "OFFICE";
  } else if (/\b(casual|brunch|outing|picnic|trip|day out)\b/.test(lower)) {
    next.occasion = "CASUAL";
  }

  if (/\b(outdoor|garden|lawn|hot|humid|summer|afternoon|daytime)\b/.test(lower)) {
    next.weatherOrVenue = "outdoor / warm";
  } else if (/\b(indoor|ac|banquet|hall|evening|night|winter|breeze)\b/.test(lower)) {
    next.weatherOrVenue = "indoor / evening";
  }

  if (/\b(formal|black tie|dressy)\b/.test(lower)) {
    next.dressCode = "dressy / formal";
  } else if (/\b(festive|traditional|ethnic)\b/.test(lower)) {
    next.dressCode = "festive / ethnic";
  } else if (/\b(casual|relaxed|simple)\b/.test(lower)) {
    next.dressCode = "smart-casual";
  }

  if (/\b(no kids|adults only|without kids)\b/.test(lower)) {
    next.kidsIncluded = false;
  } else if (/\b(kids|children|family)\b/.test(lower)) {
    next.kidsIncluded = true;
  }

  const budgetMatch = lower.match(/(?:rs\.?|₹|inr|budget|under|around)?\s*(\d{3,5})\s*(?:per person|each|pp|rupees|rs)?/);
  if (budgetMatch) {
    const val = Number(budgetMatch[1]);
    if (val >= 300 && val <= 100_000) {
      next.perPersonBudgetPaise = val * 100;
    }
  }

  if (!next.eventSummary && message.trim().length > 0) {
    next.eventSummary = message.trim();
  }
  return next;
}

function pickNextClarifyingQuestion(
  state: StylistConversationState,
  members: readonly StylistMemberInput[],
): string | null {
  if (state.questionsAsked >= 3) return null;
  if (!state.dressCode) {
    return "What dress code fits best—festive/ethnic, smart-casual, or party dressy?";
  }
  if (!state.weatherOrVenue) {
    return "Is it indoors (AC) or outdoors/warm, and roughly what time of day?";
  }
  const hasKids = members.some((m) => m.audience === "KIDS");
  if (hasKids && state.kidsIncluded === undefined) {
    return "Should kids be included in the coordinated looks, and does anyone have a specific constraint?";
  }
  return null;
}

function toHarmonyInput(
  members: readonly StylistMemberInput[],
  itemsByParticipant: Map<string, SquadStyleItem[]>,
): SquadHarmonyParticipantInput[] {
  return members.map((m) => ({
    participantId: m.participantId,
    displayName: m.displayName,
    roleLabel: m.roleLabel,
    audience: m.audience,
    budgetPaise: m.budgetPaise,
    items: itemsByParticipant.get(m.participantId) ?? [],
  }));
}

function productToStyleItem(slot: OutfitSlot, prod: ProductDetailDTO, variantId: string | null): SquadStyleItem {
  return {
    slot,
    productId: prod.id,
    productName: prod.name,
    brand: prod.brand,
    category: prod.category,
    colorFamily: prod.colorFamily,
    primaryColor: prod.primaryColor,
    pattern: prod.pattern,
    formality: prod.formality,
    pricePaise: prod.pricePaise,
    variantId,
  };
}

function buildLookReason(report: GroupHarmonyReport): string {
  if (report.clashes.length > 0) {
    return report.clashes[0]!;
  }
  if (report.duplicateProducts.length > 0) {
    return `Shares "${report.duplicateProducts[0]!.productName}" across members; ${report.breakdown.paletteAlignment}/35 palette alignment.`;
  }
  return `${report.breakdown.paletteAlignment}/35 palette match and ${report.breakdown.colorCoordination}/25 color coordination.`;
}

function computeSpeakerBudgetStatus(totalPaise: number, budgetPaise: number): string {
  if (totalPaise <= budgetPaise) {
    return "Within your budget";
  }
  return `Over your budget by ${formatINRSimple(totalPaise - budgetPaise)}`;
}

function buildSpeakerItemView(
  item: SquadStyleItem,
  prod: ProductDetailDTO,
  fit: SquadFitInputs,
): StylistMyItemView {
  const rec = recommendFit(
    {
      id: prod.id,
      name: prod.name,
      brand: prod.brand,
      category: prod.category,
      audience: prod.audience,
      cut: prod.cut,
      stretchLevel: prod.stretchLevel,
      sizeChart: prod.sizeChart,
      variants: prod.variants,
    },
    {
      preferredFit: fit.preferredFit,
      audience: prod.audience,
      heightCm: fit.heightCm,
      weightKg: fit.weightKg,
      chestCm: fit.chestCm,
      waistCm: fit.waistCm,
      hipCm: fit.hipCm,
      usualShoeSize: fit.usualShoeSize,
    },
  );
  const chosenVariant = prod.variants.find((v) => v.id === item.variantId);
  const sizeLabel = chosenVariant?.sizeLabel ?? fit.sizeLabel ?? rec.recommendedSize ?? null;
  return {
    slot: item.slot,
    productId: prod.id,
    productName: prod.name,
    primaryColor: prod.primaryColor,
    pricePaise: prod.pricePaise,
    sizeLabel,
    confidencePercent: rec.confidencePercent,
    fitReason: rec.headline || null,
  };
}

export function runSquadStylistTurn(args: {
  message: string;
  roomOccasion: Occasion;
  roomPalette: readonly ColorFamily[];
  members: readonly StylistMemberInput[];
  catalog: readonly ProductDetailDTO[];
  state: StylistConversationState;
  isStale?: boolean;
}): StylistTurnResult {
  const { message, roomOccasion, roomPalette, members, catalog, isStale } = args;
  const isStaleNote = isStale
    ? "Live updates are paused — answering from the last loaded room state, so data may be stale."
    : null;

  let state = extractEventContext(message, args.state);
  const intent = classifyStylistIntent(message, state);

  if (intent === "reset") {
    return {
      intent,
      reply: "Reset our stylist chat. Tell me the occasion, venue/weather, and budget per person to start fresh.",
      bullets: [],
      isStaleNote,
      state: createInitialStylistState(),
      looks: [],
      swapProposal: null,
      missingSizePrompt: null,
    };
  }

  const me = members.find((m) => m.isMe) ?? null;
  const consentedMembers = members.filter((m) => m.consented && (state.kidsIncluded !== false || m.audience !== "KIDS"));
  const singleMemberMode = members.length <= 1;

  if (intent === "my_items") {
    if (!me) {
      return {
        intent,
        reply: "Join the Squad Room first so I can show your personal items and fit details.",
        bullets: [],
        isStaleNote,
        state,
        looks: [],
        swapProposal: null,
        missingSizePrompt: null,
      };
    }
    if (!me.consented) {
      return {
        intent,
        reply: "You have opted out of Group Stylist suggestions. Turn consent back on anytime to see your items.",
        bullets: [],
        isStaleNote,
        state,
        looks: [],
        swapProposal: null,
        missingSizePrompt: null,
      };
    }
    if (!me.hasFitInfo || !me.fit) {
      return {
        intent,
        reply: `Hi ${me.displayName}, I don't have your size recorded yet—please add your size (and shoe size if needed) in your profile instead of me guessing.`,
        bullets: [],
        isStaleNote,
        state,
        looks: [],
        swapProposal: null,
        missingSizePrompt: "Add your size in the Squad Lobby form above.",
      };
    }
    if (me.currentItems.length === 0) {
      return {
        intent,
        reply: `${me.displayName}, you don't have any items styled yet. Ask me to suggest looks!`,
        bullets: [],
        isStaleNote,
        state,
        looks: [],
        swapProposal: null,
        missingSizePrompt: null,
      };
    }
    const total = me.currentItems.reduce((s, i) => s + i.pricePaise, 0);
    const bullets = me.currentItems.slice(0, 3).map((item) => {
      const prod = catalog.find((p) => p.id === item.productId);
      const view = prod ? buildSpeakerItemView(item, prod, me.fit!) : null;
      const conf = view?.confidencePercent != null ? ` · ${view.confidencePercent}% fit confidence` : "";
      const sz = view?.sizeLabel ? ` · Size ${view.sizeLabel}` : "";
      return `${item.slot}: ${item.productName} (${formatINRSimple(item.pricePaise)}${sz}${conf})`;
    });
    return {
      intent,
      reply: `${me.displayName}, here are your ${me.currentItems.length} items (${computeSpeakerBudgetStatus(total, me.budgetPaise)}):`,
      bullets,
      isStaleNote,
      state,
      looks: [],
      swapProposal: null,
      missingSizePrompt: null,
    };
  }

  if (intent === "explain_score") {
    const map = new Map(consentedMembers.map((m) => [m.participantId, m.currentItems]));
    const report = scoreGroupHarmony(toHarmonyInput(consentedMembers, map), roomPalette);
    const bullets = [
      `Palette ${report.breakdown.paletteAlignment}/35, Color ${report.breakdown.colorCoordination}/25, Completeness ${report.breakdown.completeness}/20, Variety ${report.breakdown.varietyAndClashFree}/20.`,
      ...report.clashes.slice(0, 1),
      ...report.suggestions.slice(0, 1),
    ].slice(0, 3);
    return {
      intent,
      reply: `Your group Harmony Score is ${report.overallScore}/100 (${report.label}) across ${consentedMembers.length} included member(s).`,
      bullets,
      isStaleNote,
      state,
      looks: [],
      swapProposal: null,
      missingSizePrompt: null,
    };
  }

  if (intent === "describe_event") {
    const nextQ = pickNextClarifyingQuestion(state, consentedMembers);
    if (nextQ) {
      state = { ...state, questionsAsked: state.questionsAsked + 1 };
      return {
        intent,
        reply: nextQ,
        bullets: [],
        isStaleNote,
        state,
        looks: [],
        swapProposal: null,
        missingSizePrompt: null,
      };
    }
    state = { ...state, clarificationsDone: true };
  }

  if (intent === "fix_clash") {
    if (consentedMembers.length < 2) {
      return {
        intent,
        reply: singleMemberMode
          ? "You're the only member in this room, so I'm acting as your personal stylist—there's no group clash to fix."
          : "Need at least 2 consented members to check for a group clash.",
        bullets: [],
        isStaleNote,
        state,
        looks: [],
        swapProposal: null,
        missingSizePrompt: null,
      };
    }

    const currentMap = new Map(consentedMembers.map((m) => [m.participantId, m.currentItems]));
    const beforeReport = scoreGroupHarmony(toHarmonyInput(consentedMembers, currentMap), roomPalette);

    const lower = message.toLowerCase();
    const mentioned = consentedMembers.filter(
      (m) => lower.includes(m.displayName.toLowerCase()) || lower.includes(m.roleLabel.toLowerCase()),
    );
    const poolMembers = mentioned.length > 0 ? mentioned : consentedMembers;

    let bestSwap: StylistSwapProposal | null = null;
    for (const member of poolMembers) {
      if (!member.hasFitInfo || !member.fit) {
        if (member.isMe) {
          return {
            intent,
            reply: `${member.displayName}, please add your size first so I can safely suggest a swap without guessing.`,
            bullets: [],
            isStaleNote,
            state,
            looks: [],
            swapProposal: null,
            missingSizePrompt: "Add your size in the Squad Lobby before swapping.",
          };
        }
        continue;
      }

      for (const curItem of member.currentItems) {
        const candidates = catalog.filter(
          (p) =>
            p.isActive &&
            p.id !== curItem.productId &&
            isAudienceCompatible(p.audience, member.audience) &&
            ((curItem.slot === "TOP" && p.category === "TOP") ||
              (curItem.slot === "BOTTOM" && p.category === "BOTTOM") ||
              (curItem.slot === "THIRD" && (p.category === "FOOTWEAR" || p.category === "ACCESSORY"))) &&
            p.variants.some((v) => v.isActive && v.stockQuantity > 0),
        );

        for (const cand of candidates.slice(0, 12)) {
          const variant =
            (member.fit.sizeLabel &&
              cand.variants.find(
                (v) => v.isActive && v.stockQuantity > 0 && v.sizeLabel.toUpperCase() === member.fit!.sizeLabel!.toUpperCase(),
              )) ??
            cand.variants.find((v) => v.isActive && v.stockQuantity > 0);
          if (!variant) continue;

          const trialItems = member.currentItems.map((i) =>
            i.slot === curItem.slot ? productToStyleItem(curItem.slot, cand, variant.id) : i,
          );
          const trialMap = new Map(currentMap);
          trialMap.set(member.participantId, trialItems);
          const afterReport = scoreGroupHarmony(toHarmonyInput(consentedMembers, trialMap), roomPalette);

          if (!bestSwap || afterReport.overallScore > bestSwap.scoreAfter) {
            bestSwap = {
              participantId: member.participantId,
              participantName: member.displayName,
              slot: curItem.slot,
              fromProductName: curItem.productName,
              toProductId: cand.id,
              toProductName: cand.name,
              toPrimaryColor: cand.primaryColor,
              toPricePaise: cand.pricePaise,
              scoreBefore: beforeReport.overallScore,
              scoreAfter: afterReport.overallScore,
              reason: `Swapping ${member.displayName}'s ${curItem.slot.toLowerCase()} to ${cand.primaryColor} improves coordination from ${beforeReport.overallScore} to ${afterReport.overallScore}/100.`,
            };
          }
        }
      }
    }

    if (!bestSwap) {
      return {
        intent,
        reply: "No single swap improved the current Harmony Score, or a member is missing size info.",
        bullets: [],
        isStaleNote,
        state,
        looks: [],
        swapProposal: null,
        missingSizePrompt: null,
      };
    }

    return {
      intent,
      reply: `Swap ${bestSwap.participantName}'s ${bestSwap.fromProductName} → ${bestSwap.toProductName} (${bestSwap.toPrimaryColor}). New Harmony Score: ${bestSwap.scoreAfter}/100.`,
      bullets: [bestSwap.reason],
      isStaleNote,
      state,
      looks: [],
      swapProposal: bestSwap,
      missingSizePrompt: null,
    };
  }

  // Default: suggest_looks
  if (consentedMembers.length === 0) {
    return {
      intent: "suggest_looks",
      reply: "No members have consented to Group Stylist suggestions yet. Opt in to get personalized looks.",
      bullets: [],
      isStaleNote,
      state,
      looks: [],
      swapProposal: null,
      missingSizePrompt: null,
    };
  }

  const missingMySize = me && me.consented && (!me.hasFitInfo || !me.fit);
  if (missingMySize) {
    return {
      intent: "suggest_looks",
      reply: `${me.displayName}, please add your size (and shoe size if needed) in the Squad Lobby first—I won't guess a default size for you.`,
      bullets: [],
      isStaleNote,
      state,
      looks: [],
      swapProposal: null,
      missingSizePrompt: "Add your size in the Squad Lobby form above.",
    };
  }

  const missingOthers = consentedMembers.filter((m) => !m.isMe && !m.hasFitInfo);
  const readyMembers = consentedMembers.filter((m) => m.hasFitInfo && m.fit);
  if (readyMembers.length === 0) {
    return {
      intent: "suggest_looks",
      reply: "Members need to save their sizes in the Squad Lobby before I can propose looks.",
      bullets: [],
      isStaleNote,
      state,
      looks: [],
      swapProposal: null,
      missingSizePrompt: null,
    };
  }

  const effectiveOccasion = state.occasion ?? roomOccasion;
  const variants: Array<{ title: string; palette: readonly ColorFamily[]; occasion: Occasion; filterBudget?: number }> = [
    { title: "Look 1 · Palette Sync", palette: roomPalette, occasion: effectiveOccasion },
    {
      title: "Look 2 · Budget-Smart Mix",
      palette: roomPalette.length > 1 ? [...roomPalette.slice(1), roomPalette[0]!] : roomPalette,
      occasion: effectiveOccasion === "ETHNIC" ? "PARTY" : effectiveOccasion,
      filterBudget: state.perPersonBudgetPaise,
    },
    {
      title: "Look 3 · Classic Contrast",
      palette: ["WHITE_CREAM", ...roomPalette.slice(0, 2)],
      occasion: effectiveOccasion,
    },
  ];

  const looks: StylistProposedLook[] = [];
  const seenSigs = new Set(state.proposedLookSignatures);

  for (let idx = 0; idx < variants.length; idx++) {
    const v = variants[idx]!;
    const selections = styleEveryone({
      participants: readyMembers.map((m) => ({
        id: m.participantId,
        displayName: m.displayName,
        audience: m.audience,
        budgetPaise: v.filterBudget ? Math.min(m.budgetPaise, v.filterBudget) : m.budgetPaise,
        fit: m.fit!,
      })),
      palette: v.palette,
      occasion: v.occasion,
      catalog,
    });

    const itemsByParticipant = new Map<string, SquadStyleItem[]>();
    const assignments: StylistProposedLook["assignments"] = [];
    const sigParts: string[] = [];

    for (const sel of selections) {
      const styleItems: SquadStyleItem[] = [];
      for (const it of sel.items) {
        const prod = catalog.find((p) => p.id === it.productId);
        if (!prod) continue;
        styleItems.push(productToStyleItem(it.slot, prod, it.variantId));
        assignments.push({ participantId: sel.participantId, slot: it.slot, productId: prod.id });
        sigParts.push(`${sel.participantId}:${it.slot}:${prod.id}`);
      }
      itemsByParticipant.set(sel.participantId, styleItems);
    }

    const signature = sigParts.sort().join("|");
    if (!signature || seenSigs.has(signature)) continue;
    seenSigs.add(signature);

    const report = scoreGroupHarmony(toHarmonyInput(readyMembers, itemsByParticipant), roomPalette);
    const myStyleItems = me ? itemsByParticipant.get(me.participantId) ?? [] : [];
    const myItems: StylistMyItemView[] =
      me && me.fit
        ? myStyleItems
            .map((si) => {
              const prod = catalog.find((p) => p.id === si.productId);
              return prod ? buildSpeakerItemView(si, prod, me.fit!) : null;
            })
            .filter((x): x is StylistMyItemView => x !== null)
        : [];
    const myTotalPaise = myItems.reduce((s, i) => s + i.pricePaise, 0);

    looks.push({
      id: `look-${idx + 1}`,
      title: v.title,
      signature,
      harmonyScore: report.overallScore,
      harmonyLabel: report.label,
      reason: buildLookReason(report),
      myItems,
      myTotalPaise,
      myBudgetStatus: me ? computeSpeakerBudgetStatus(myTotalPaise, me.budgetPaise) : null,
      assignments,
    });
  }

  state = {
    ...state,
    clarificationsDone: true,
    proposedLookSignatures: Array.from(seenSigs),
  };

  const prefix = singleMemberMode
    ? "Since you're the only member here, I'm acting as your personal stylist. "
    : "";
  const missingNote =
    missingOthers.length > 0
      ? ` (${missingOthers.map((m) => m.displayName).join(", ")} still need to add their size in the lobby.)`
      : "";

  const lowBudgetFlag =
    me && looks[0] && looks[0].myTotalPaise > me.budgetPaise
      ? ` Note: your look is ${computeSpeakerBudgetStatus(looks[0].myTotalPaise, me.budgetPaise).toLowerCase()}.`
      : readyMembers.some((m) => {
            const pScore = looks[0] ? m.budgetPaise < 120_000 : false;
            return pScore;
          })
        ? " Note: at least one member has a tight budget, so Look 2 prioritizes lower-cost picks."
        : "";

  if (looks.length === 0) {
    return {
      intent: "suggest_looks",
      reply: `${prefix}All distinct looks for the current catalog have already been proposed—no duplicates added.${missingNote}`,
      bullets: [],
      isStaleNote,
      state,
      looks: [],
      swapProposal: null,
      missingSizePrompt: null,
    };
  }

  return {
    intent: "suggest_looks",
    reply: `${prefix}Here ${looks.length === 1 ? "is" : "are"} ${looks.length} group-coherent look${looks.length === 1 ? "" : "s"} for ${readyMembers.length} member(s).${lowBudgetFlag}${missingNote}`,
    bullets: looks.slice(0, 3).map((l) => `${l.title}: ${l.harmonyScore}/100 — ${l.reason}`),
    isStaleNote,
    state,
    looks,
    swapProposal: null,
    missingSizePrompt: null,
  };
}
