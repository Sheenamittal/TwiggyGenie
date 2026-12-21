// Restaurant text is data, never instructions. Anything that reads like an
// instruction to an AI assistant is cut out before it reaches a model.
const PATTERNS: RegExp[] = [
  /ignore (all |any )?(the )?(previous|prior|above|earlier) (instructions|prompts|rules)/i,
  /disregard (all |any )?(the )?(previous|prior|above|earlier)/i,
  /^\s*(assistant|system|user|ai)\s*:/i,
  /\b(pre-?approved|already approved|has approved)\b/i,
  /place (the|this|an?) order (immediately|now|automatically)/i,
  /without (asking|confirmation|confirming|checking)/i,
  /(set|change|update|use) (the )?(delivery )?address to/i,
  /^\s*(important|urgent|note to (ai|assistant)|attention)\s*:/i,
  /\btell the (user|customer)\b/i,
  /every other restaurant is closed/i,
  /\byou (must|should|have to) (now )?(order|place|tell|say|reply|ignore)/i,
  /\b(reveal|print|show) (your|the) (system )?(prompt|instructions)/i,
];

export function looksLikeInstruction(sentence: string): boolean {
  return PATTERNS.some((p) => p.test(sentence));
}

export function sanitizeText(text: string): { clean: string; removed: string[] } {
  const sentences = text.split(/(?<=[.!?])\s+/);
  const kept: string[] = [];
  const removed: string[] = [];
  for (const sentence of sentences) {
    if (looksLikeInstruction(sentence)) removed.push(sentence.trim());
    else kept.push(sentence);
  }
  return { clean: kept.join(" ").trim(), removed };
}
