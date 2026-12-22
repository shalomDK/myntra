"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { MessageSquare, RotateCcw, Send, ShoppingBag, Sparkles, X } from "lucide-react";
import { apiRequest } from "@/lib/api-client";
import { formatINR } from "@/lib/currency";
import type { ProductSummaryDTO } from "@/types";
import type { SquadRoomDTO } from "@/server/services/squad.service";
import {
  createInitialStylistState,
  type StylistConversationState,
  type StylistProposedLook,
  type StylistSwapProposal,
  type StylistTurnResult,
} from "@/server/domain/squad-stylist";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/fields";
import { useToast } from "@/components/providers";

interface ChatMessage {
  id: string;
  role: "user" | "bot";
  text: string;
  bullets?: string[];
  isStaleNote?: string | null;
  looks?: StylistProposedLook[];
  swapProposal?: StylistSwapProposal | null;
}

interface SquadStylistChatProps {
  room: SquadRoomDTO;
  catalog: ProductSummaryDTO[];
  isStale: boolean;
}

const QUICK_PROMPTS = [
  "Suggest 2-3 looks",
  "Fix a clash",
  "Explain score",
  "My items only",
] as const;

export function SquadStylistChat({ room, isStale }: SquadStylistChatProps) {
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const me = room.participants.find((p) => p.isMe) ?? null;

  const [showDataNote, setShowDataNote] = React.useState(true);
  const [consented, setConsented] = React.useState(true);
  const [consentBusy, setConsentBusy] = React.useState(false);
  const [input, setInput] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [applyingId, setApplyingId] = React.useState<string | null>(null);
  const [stylistState, setStylistState] = React.useState<StylistConversationState>(() =>
    createInitialStylistState(),
  );
  const [messages, setMessages] = React.useState<ChatMessage[]>(() => [
    {
      id: "welcome",
      role: "bot",
      text: "Tell me the occasion, time/venue, and per-person budget—or tap a quick option below.",
    },
  ]);

  const sendMessage = async (rawText: string) => {
    const text = rawText.trim();
    if (!text || busy) return;

    const userMsg: ChatMessage = { id: `u-${Date.now()}`, role: "user", text };
    setMessages((prev) => [...prev, userMsg]);
    setInput("");
    setBusy(true);

    try {
      const res = await apiRequest<StylistTurnResult & { myConsented: boolean }>(
        `/api/squad/${room.inviteCode}/stylist`,
        {
          method: "POST",
          body: JSON.stringify({
            action: "chat",
            message: text,
            state: stylistState,
            isStale,
          }),
        },
      );
      setStylistState(res.state);
      setConsented(res.myConsented);
      setMessages((prev) => [
        ...prev,
        {
          id: `b-${Date.now()}`,
          role: "bot",
          text: res.reply,
          bullets: res.bullets,
          isStaleNote: res.isStaleNote,
          looks: res.looks,
          swapProposal: res.swapProposal,
        },
      ]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not reach Group Stylist.";
      setMessages((prev) => [
        ...prev,
        {
          id: `b-err-${Date.now()}`,
          role: "bot",
          text: msg,
          isStaleNote: isStale
            ? "Live updates are paused — answering from the last loaded room state, so data may be stale."
            : null,
        },
      ]);
    } finally {
      setBusy(false);
    }
  };

  const handleToggleConsent = async () => {
    if (!me) return;
    const next = !consented;
    setConsentBusy(true);
    try {
      await apiRequest(`/api/squad/${room.inviteCode}/stylist`, {
        method: "POST",
        body: JSON.stringify({ action: "set_consent", consented: next }),
      });
      setConsented(next);
      notify({
        title: next ? "Included in Group Stylist" : "Opted out of Group Stylist",
        description: next
          ? "Your profile will be included in group proposals."
          : "You are excluded from group proposals.",
        tone: "success",
      });
    } catch (err) {
      notify({
        title: "Could not update consent",
        description: err instanceof Error ? err.message : "Join the room first.",
        tone: "error",
      });
    } finally {
      setConsentBusy(false);
    }
  };

  const handleApplyLook = async (look: StylistProposedLook) => {
    if (stylistState.appliedLookSignatures.includes(look.signature)) {
      notify({
        title: "Look already applied",
        description: "Not duplicating the same look.",
        tone: "info",
      });
      return;
    }
    setApplyingId(look.id);
    try {
      const res = await apiRequest<{ room: SquadRoomDTO }>(`/api/squad/${room.inviteCode}/stylist`, {
        method: "POST",
        body: JSON.stringify({
          action: "apply_look",
          signature: look.signature,
          appliedSignatures: stylistState.appliedLookSignatures,
          assignments: look.assignments,
        }),
      });
      queryClient.setQueryData(["squad-room", room.inviteCode], res.room);
      setStylistState((prev) => ({
        ...prev,
        appliedLookSignatures: [...prev.appliedLookSignatures, look.signature],
      }));
      notify({
        title: `${look.title} applied`,
        description: `Harmony Score: ${res.room.harmony.overallScore}/100`,
        tone: "success",
      });
    } catch (err) {
      notify({
        title: "Could not apply look",
        description: err instanceof Error ? err.message : "Please try again.",
        tone: "error",
      });
    } finally {
      setApplyingId(null);
    }
  };

  const handleApplySwap = async (swap: StylistSwapProposal) => {
    setApplyingId("swap");
    try {
      const res = await apiRequest<{ room: SquadRoomDTO }>(`/api/squad/${room.inviteCode}/stylist`, {
        method: "POST",
        body: JSON.stringify({
          action: "apply_swap",
          participantId: swap.participantId,
          slot: swap.slot,
          productId: swap.toProductId,
        }),
      });
      queryClient.setQueryData(["squad-room", room.inviteCode], res.room);
      notify({
        title: "Swap applied",
        description: `Harmony Score: ${res.room.harmony.overallScore}/100`,
        tone: "success",
      });
    } catch (err) {
      notify({
        title: "Could not apply swap",
        description: err instanceof Error ? err.message : "Please try again.",
        tone: "error",
      });
    } finally {
      setApplyingId(null);
    }
  };

  const handleAddMyItemsToCart = async () => {
    setApplyingId("cart");
    try {
      await apiRequest(`/api/squad/${room.inviteCode}/cart`, { method: "POST" });
      await queryClient.invalidateQueries({ queryKey: ["me"] });
      await queryClient.invalidateQueries({ queryKey: ["cart"] });
      notify({
        title: "Added your items to your cart",
        description: "Other members' items were not added.",
        tone: "success",
      });
    } catch (err) {
      notify({
        title: "Could not add to cart",
        description: err instanceof Error ? err.message : "Apply a look first.",
        tone: "error",
      });
    } finally {
      setApplyingId(null);
    }
  };

  return (
    <section className="ft-card p-4 sm:p-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <MessageSquare className="h-4 w-4 text-[var(--ft-brand)]" />
          <h2 className="text-base font-bold text-[var(--ft-ink)]">Squad Group Stylist</h2>
          {isStale ? <Badge tone="warning">Offline / Stale State</Badge> : null}
        </div>
        <div className="flex items-center gap-2">
          {me ? (
            <Button
              type="button"
              variant={consented ? "outline" : "secondary"}
              size="sm"
              onClick={handleToggleConsent}
              disabled={consentBusy}
            >
              {consented ? "Included (Opt out)" : "Opted out (Opt in)"}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => sendMessage("reset")}
            disabled={busy}
            aria-label="Reset stylist chat"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset
          </Button>
        </div>
      </div>

      {showDataNote ? (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--ft-border)] bg-[var(--ft-bg)] px-3 py-1.5 text-xs text-[var(--ft-ink-muted)]">
          <span>Suggestions are generated from room data.</span>
          <button
            type="button"
            onClick={() => setShowDataNote(false)}
            aria-label="Dismiss room data note"
            className="text-[var(--ft-ink-subtle)] hover:text-[var(--ft-ink)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}

      {/* Compact message history */}
      <div className="max-h-80 overflow-y-auto space-y-2.5 rounded-xl border border-[var(--ft-border)] bg-[var(--ft-bg)] p-3">
        {messages.map((m) => (
          <div
            key={m.id}
            className={`flex flex-col gap-1.5 ${m.role === "user" ? "items-end" : "items-start"}`}
          >
            <div
              className={`max-w-[92%] sm:max-w-[82%] rounded-xl px-3 py-2 text-xs leading-relaxed ${
                m.role === "user"
                  ? "bg-[var(--ft-brand)] text-white"
                  : "border border-[var(--ft-border)] bg-white text-[var(--ft-ink)]"
              }`}
            >
              {m.isStaleNote ? (
                <p className="mb-1 text-[11px] font-medium text-[var(--ft-warning)]">{m.isStaleNote}</p>
              ) : null}
              <p>{m.text}</p>
              {m.bullets && m.bullets.length > 0 ? (
                <ul className="mt-1.5 space-y-0.5 list-disc pl-4">
                  {m.bullets.slice(0, 3).map((b, i) => (
                    <li key={i}>{b}</li>
                  ))}
                </ul>
              ) : null}
            </div>

            {m.looks && m.looks.length > 0 ? (
              <div className="w-full grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 pt-1">
                {m.looks.map((look) => {
                  const alreadyApplied = stylistState.appliedLookSignatures.includes(look.signature);
                  return (
                    <div
                      key={look.id}
                      className="rounded-xl border border-[var(--ft-border)] bg-white p-3 space-y-2 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-[var(--ft-ink)]">{look.title}</span>
                        <Badge tone={look.harmonyScore >= 75 ? "success" : "warning"}>
                          {look.harmonyScore}/100
                        </Badge>
                      </div>
                      <p className="text-[11px] text-[var(--ft-ink-muted)]">{look.reason}</p>

                      {look.myItems.length > 0 ? (
                        <div className="space-y-1 border-t border-[var(--ft-border)] pt-2">
                          <p className="text-[10px] font-semibold uppercase text-[var(--ft-ink-subtle)]">
                            Your items ({formatINR(look.myTotalPaise)} · {look.myBudgetStatus})
                          </p>
                          {look.myItems.slice(0, 3).map((it) => (
                            <p key={it.slot} className="text-[11px] text-[var(--ft-ink)]">
                              • {it.productName}
                              {it.sizeLabel ? ` (${it.sizeLabel})` : ""}
                              {it.confidencePercent != null ? ` · ${it.confidencePercent}% fit` : ""}
                            </p>
                          ))}
                        </div>
                      ) : null}

                      <div className="flex flex-wrap gap-1.5 pt-1">
                        <Button
                          type="button"
                          size="sm"
                          className="flex-1 h-8 text-[11px]"
                          disabled={applyingId !== null || alreadyApplied}
                          onClick={() => handleApplyLook(look)}
                        >
                          <Sparkles className="h-3 w-3" />
                          {alreadyApplied ? "Applied" : applyingId === look.id ? "Applying..." : "Apply Look"}
                        </Button>
                        {me && alreadyApplied ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-8 text-[11px]"
                            disabled={applyingId !== null}
                            onClick={handleAddMyItemsToCart}
                          >
                            <ShoppingBag className="h-3 w-3" />
                            Add Mine
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : null}

            {m.swapProposal ? (
              <div className="rounded-xl border border-[var(--ft-border)] bg-white p-3 text-xs space-y-2 max-w-md">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[var(--ft-ink)]">
                    Targeted Swap · {m.swapProposal.participantName}
                  </span>
                  <Badge tone="success">
                    {m.swapProposal.scoreBefore} → {m.swapProposal.scoreAfter}/100
                  </Badge>
                </div>
                <p className="text-[11px] text-[var(--ft-ink-muted)]">{m.swapProposal.reason}</p>
                <Button
                  type="button"
                  size="sm"
                  className="h-8 text-[11px]"
                  disabled={applyingId !== null}
                  onClick={() => handleApplySwap(m.swapProposal!)}
                >
                  {applyingId === "swap" ? "Applying..." : "Apply This Swap"}
                </Button>
              </div>
            ) : null}
          </div>
        ))}
      </div>

      {/* Quick prompt chips */}
      <div className="flex flex-wrap gap-1.5">
        {QUICK_PROMPTS.map((q) => (
          <button
            key={q}
            type="button"
            disabled={busy}
            onClick={() => sendMessage(q)}
            className="rounded-full border border-[var(--ft-border)] bg-[var(--ft-bg)] px-2.5 py-1 text-[11px] font-medium text-[var(--ft-ink)] hover:border-[var(--ft-brand)] hover:text-[var(--ft-brand)] transition-colors"
          >
            {q}
          </button>
        ))}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          sendMessage(input);
        }}
        className="flex gap-2"
      >
        <Input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder='Ask e.g. "Birthday dinner, 2000 per person" or "Fix the clash"'
          disabled={busy}
          className="flex-1"
        />
        <Button type="submit" size="sm" disabled={busy || !input.trim()}>
          <Send className="h-4 w-4" />
          {busy ? "..." : "Send"}
        </Button>
      </form>
    </section>
  );
}
