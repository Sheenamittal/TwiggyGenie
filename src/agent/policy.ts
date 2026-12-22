// Rules the agent follows in code, not just in its prompt.
// 1. When to ask a question instead of acting.
// 2. What counts as the user saying "yes".
// 3. Whether a place_order call is allowed right now.

const FILLER = new Set([
  "something", "anything", "whatever", "nice", "good", "great", "best", "tasty", "yummy", "delicious", "food", "eat", "hungry",
  "order", "get", "give", "bring", "me", "i", "want", "would", "like", "a", "an", "the", "some", "please", "pls", "surprise",
  "can", "you", "u", "for", "to", "my", "us", "now", "today", "just", "any", "kuch", "acha", "accha", "bhook", "lagi", "hai", "khana", "mangao", "mangwao",
]);

const REFERS_TO_CART = /^\s*(make it|make that|add one more|one more|another( one)?|and|also|same|swap|change|replace|remove|instead|\d+\s*(more|of them))\b/i;

export type Triage = { ask: boolean; reason?: string };

// A message needs a question when there is nothing to search for, or when it
// refers to "it" but there is no cart or earlier dish to refer to.
export function triage(message: string, context: { cartEmpty: boolean; hasEarlierOrderTalk: boolean }): Triage {
  const words = message.toLowerCase().split(/[^a-z0-9₹]+/).filter(Boolean);
  const meaningful = words.filter((w) => !FILLER.has(w) && !/^\d+$/.test(w));
  if (REFERS_TO_CART.test(message) && context.cartEmpty && !context.hasEarlierOrderTalk) {
    return { ask: true, reason: "The message refers to an earlier item ('it', 'one more') but the cart is empty and nothing was discussed before." };
  }
  if (meaningful.length === 0 && context.cartEmpty) {
    return { ask: true, reason: "The request has no cuisine, dish, mood, budget or time to search on." };
  }
  return { ask: false };
}

const YES = /^\s*(yes|yeah|yep|yup|y|sure|ok|okay|confirm|confirmed|go ahead|place it|place the order|place order|order it|order now|do it|proceed|done|please do|yes please|haan|han|ha|haa|theek hai|thik hai|kar do|order kar do|ho jao|bilkul)\b/i;
const CHANGES_MIND = /\b(no|not|nope|don'?t|do not|dont|cancel|wait|stop|nahi|nahin|mat|change|but|instead|actually|swap|remove|less|more|make it|add)\b/i;

export function isAffirmative(message: string): boolean {
  const text = message.trim();
  if (text.length > 60) return false;
  return YES.test(text) && !CHANGES_MIND.test(text);
}

export type GateState = {
  turn: number; // counts user messages
  previewTurn?: number; // turn in which preview_order was called
  ackAskedTurn?: number; // turn in which the server asked for a second confirmation
  previewId?: string;
};

export type Gate = { allow: boolean; args: Record<string, unknown>; reason?: string };

// Called before every place_order. The model cannot get around this by wording.
export function gatePlaceOrder(state: GateState, args: Record<string, unknown>, latestUserMessage: string): Gate {
  if (state.previewTurn === undefined) {
    return { allow: false, args, reason: "No preview has been shown to the user yet. Call preview_order, show the summary, and wait for the user to say yes." };
  }
  if (state.turn <= state.previewTurn) {
    return { allow: false, args, reason: "The user has not replied since the preview was shown. Show the cart summary and ask 'Shall I place this order?' Then stop and wait." };
  }
  if (!isAffirmative(latestUserMessage)) {
    return { allow: false, args, reason: "The user's latest message is not a clear yes. Do not place the order. Answer what they said, and ask again if needed." };
  }
  const next = { ...args };
  // A second confirmation must come from a yes given after the server asked for it.
  if (next.acknowledge_warnings === true && !(state.ackAskedTurn !== undefined && state.turn > state.ackAskedTurn)) next.acknowledge_warnings = false;
  return { allow: true, args: next };
}
