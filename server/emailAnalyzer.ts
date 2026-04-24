import { invokeLLM } from "./_core/llm";
import { Vehicle } from "../drizzle/schema";

// Buyer name is read from env so it stays consistent across all LLM prompts and email signatures
const BUYER_NAME = process.env.BUYER_NAME || "Alex";

export type ReplyIntent =
  | "counter_offer"    // dealer gave a price
  | "acceptance"       // dealer accepted our offer
  | "rejection"        // dealer rejected / not interested
  | "info_request"     // dealer asking for more info
  | "availability"     // dealer confirming car is available
  | "scheduling"       // dealer wants to schedule test drive
  | "pressure"         // dealer is pushing for quick decision
  | "unknown";

export interface ReplyAnalysis {
  intent: ReplyIntent;
  dealerPrice?: number;       // extracted price if counter offer
  summary: string;            // 1-2 sentence summary
  urgency: "low" | "medium" | "high";
  recommendedAction: string;
  shouldAlertBuyer: boolean;
}

/**
 * Analyze an inbound dealer email and classify its intent
 */
export async function analyzeReply(emailBody: string, vehicle: Vehicle): Promise<ReplyAnalysis> {
  const prompt = `You are analyzing an email from a car dealer about a ${vehicle.year} ${vehicle.make} ${vehicle.model} listed at $${(vehicle.price ?? 0).toLocaleString()}.

The buyer sent an initial inquiry and this is the dealer's reply:

---
${emailBody}
---

Classify this email and extract key information. Return JSON only.`;

  try {
    const response = await invokeLLM({
      messages: [
        {
          role: "system",
          content: "You are a car buying assistant that analyzes dealer email replies. Return only valid JSON.",
        },
        { role: "user", content: prompt },
      ],
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "reply_analysis",
          strict: true,
          schema: {
            type: "object",
            properties: {
              intent: {
                type: "string",
                enum: ["counter_offer", "acceptance", "rejection", "info_request", "availability", "scheduling", "pressure", "unknown"],
              },
              dealerPrice: { type: "number" },
              summary: { type: "string" },
              urgency: { type: "string", enum: ["low", "medium", "high"] },
              recommendedAction: { type: "string" },
              shouldAlertBuyer: { type: "boolean" },
            },
            required: ["intent", "summary", "urgency", "recommendedAction", "shouldAlertBuyer"],
            additionalProperties: false,
          },
        },
      },
    });

    const content = response.choices?.[0]?.message?.content;
    if (!content) throw new Error("No response from LLM");

    const parsed = JSON.parse(content as string);
    // Normalize field name for backwards compatibility
    if ("shouldAlertBuyer" in parsed) {
      parsed.shouldAlertBuyer = parsed.shouldAlertBuyer;
      delete parsed.shouldAlertBuyer;
    }
    return parsed as ReplyAnalysis;
  } catch (err) {
    console.error("[EmailAnalyzer] LLM analysis failed:", err);
    return {
      intent: "unknown",
      summary: "Could not analyze reply automatically",
      urgency: "medium",
      recommendedAction: "Review manually",
      shouldAlertBuyer: true,
    };
  }
}

/**
 * Generate a human-sounding reply from the buyer based on the situation.
 * The LLM writes as a real human — casual, direct, never robotic.
 */
export async function generateReply(
  vehicle: Vehicle,
  dealerEmailBody: string,
  analysis: ReplyAnalysis,
  negotiationRound: number,
  ourTargetPrice: number
): Promise<string> {
  const context = `
You are writing an email reply as ${BUYER_NAME}, a real human buyer looking for a ${vehicle.year} ${vehicle.make} ${vehicle.model}.

CRITICAL RULES:
- Write like a real person, NOT a bot or formal business email
- Keep it casual, direct, friendly — like texting a friend who happens to sell cars
- NEVER reveal you are AI or automated
- Sign off as "${BUYER_NAME}"
- DO NOT make any final commitments or confirm any deal
- If the dealer is pushing hard for a decision, say you need to "talk to your partner" and will get back to them
- Target price: $${ourTargetPrice.toLocaleString()} (max authorized: ${process.env.BUDGET_MAX || "$40,000"})
- Current negotiation round: ${negotiationRound}
- Dealer's email: "${dealerEmailBody.slice(0, 500)}"
- Situation: ${analysis.intent} — ${analysis.summary}
${analysis.dealerPrice ? `- Dealer's price: $${analysis.dealerPrice.toLocaleString()}` : ""}

Write ONLY the email body (no subject line). Keep it under 150 words.`;

  try {
    const response = await invokeLLM({
      messages: [
        {
          role: "system",
          content: `You are ${BUYER_NAME}, a real human car buyer. Write casual, human email replies. Never sound like a bot.`,
        },
        { role: "user", content: context },
      ],
    });

    return (response.choices?.[0]?.message?.content as string) ?? buildFallbackReply(analysis, vehicle, ourTargetPrice);
  } catch (err) {
    console.error("[EmailAnalyzer] Reply generation failed:", err);
    return buildFallbackReply(analysis, vehicle, ourTargetPrice);
  }
}

function buildFallbackReply(analysis: ReplyAnalysis, vehicle: Vehicle, targetPrice: number): string {
  if (analysis.intent === "pressure") {
    return `Hey,\n\nAppreciate the follow-up! I need to loop in my partner before we go any further — they're part of this decision and I don't want to commit without them. I'll get back to you in a day or two.\n\nThanks,\n${BUYER_NAME}`;
  }
  if (analysis.intent === "counter_offer" && analysis.dealerPrice) {
    return `Hey,\n\nThanks for getting back to me. Honestly $${analysis.dealerPrice.toLocaleString()} is a bit more than I was hoping. Would you be able to do $${targetPrice.toLocaleString()} out the door? That's where I need to land. Let me know!\n\n${BUYER_NAME}`;
  }
  return `Hey,\n\nThanks for the reply! I'm still very interested. Can we talk more about the price? I'm looking to land around $${targetPrice.toLocaleString()} out the door. Does that work?\n\n${BUYER_NAME}`;
}
