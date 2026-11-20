import type { KnowledgeSummary } from "./memory-index.js";
import type { ContextSelectionSignal, OmittedContextCandidate } from "./types.js";
import { RELEVANT_HARD_ITEMS } from "./context-allocation.js";

export type ContextCandidate = { item: KnowledgeSummary; score: number; signals: ContextSelectionSignal[]; stale: boolean; recencyTime?: number };
type Ranked = ContextCandidate & { rankScore: number };
type Omitted = Ranked & Pick<OmittedContextCandidate, "reason" | "constraint">;

// Keep optional retrieval selective even when only one weak candidate exists.
const MINIMUM_UTILITY = 2;
const CONTINUATION_UTILITY = 12;
const MINIMUM_NOVEL_FRACTION = 0.2;
const FIRST_WINNER_FRACTION = 0.4;

export function marginalUtility(relevance: number, novelFraction: number, estimatedTokens: number) {
  return relevance * novelFraction / (1 + estimatedTokens / 256);
}

/** Greedy marginal utility over whole records. Only delivered content consumes novelty or diversity. */
export function selectRelevant(candidates: ContextCandidate[], query: Set<string>, supplied: Set<string>, capacity: number, softTarget: number) {
  const pending = candidates.map(candidate => {
    const body = candidate.item.normalizedContent.split(" ").filter(Boolean);
    const nonQuery = body.filter(word => !query.has(word));
    const terms = nonQuery.length ? nonQuery : body;
    return { candidate, terms, novel: terms.filter(word => !supplied.has(word)).length };
  });
  type Entry = typeof pending[number];
  const consumers = new Map<string, Entry[]>();
  for (const entry of pending) {
    for (const term of entry.terms) {
      if (supplied.has(term)) continue;
      const bucket = consumers.get(term);
      if (bucket) bucket.push(entry);
      else consumers.set(term, [entry]);
    }
  }

  const scopes = new Map<string, number>();
  const categories = new Map<string, number>();
  const scope = (c: ContextCandidate) => c.item.scopeRef ?? c.item.scope;
  const fraction = (e: Entry) => e.terms.length ? e.novel / e.terms.length : 0;
  const diversityScore = (c: ContextCandidate) => c.score - (scopes.get(scope(c)) ?? 0) * 1.2 - (categories.get(c.item.category) ?? 0) * 0.3;
  // A 256-token record costs one additional unit. Short facts and longer, strongly
  // matched procedures compete on the same scale without a per-record size cutoff.
  const utility = (e: Entry) => marginalUtility(diversityScore(e.candidate), fraction(e), e.candidate.item.estimatedTokens);
  const tie = (a: ContextCandidate, b: ContextCandidate) => b.score - a.score || (b.recencyTime ?? 0) - (a.recencyTime ?? 0) || a.item.title.localeCompare(b.item.title) || a.item.id.localeCompare(b.item.id);
  function ranked(e: Entry, rankScore: number): Ranked {
    const c = e.candidate;
    const signals = [...c.signals];
    const scopePenalty = (scopes.get(scope(c)) ?? 0) * 1.2;
    const categoryPenalty = (categories.get(c.item.category) ?? 0) * 0.3;
    if (scopePenalty) signals.push({kind:"scope-diversity", label:"Previously supplied scope", score:-scopePenalty});
    if (categoryPenalty) signals.push({kind:"category-diversity", label:"Previously supplied category", score:-categoryPenalty});
    signals.push({kind:"marginal-value", label:`New body terms: ${e.novel}/${e.terms.length}; estimated tokens: ${c.item.estimatedTokens}`, score:rankScore-diversityScore(c)});
    return {...c, signals, rankScore};
  }

  const selected: Ranked[] = [];
  let remaining = capacity;
  let firstScore = 0;
  while (pending.length && selected.length < RELEVANT_HARD_ITEMS) {
    let best = -1;
    let bestScore = 0;
    const beyondTarget = selected.length >= softTarget;
    const floor = Math.max(firstScore * FIRST_WINNER_FRACTION, beyondTarget ? CONTINUATION_UTILITY : MINIMUM_UTILITY);
    for (let i = 0; i < pending.length; i++) {
      const entry = pending[i];
      if (entry.candidate.item.estimatedTokens > remaining || !entry.novel || fraction(entry) < MINIMUM_NOVEL_FRACTION) continue;
      if (beyondTarget && entry.novel < 3) continue;
      const score = utility(entry);
      if (score < floor) continue;
      if (best < 0 || score > bestScore || (score === bestScore && tie(entry.candidate, pending[best].candidate) < 0)) {
        best = i;
        bestScore = score;
      }
    }
    if (best < 0) break;
    const [winner] = pending.splice(best, 1);
    const c = winner.candidate;
    selected.push(ranked(winner, bestScore));
    if (selected.length === 1) firstScore = bestScore;
    remaining -= c.item.estimatedTokens;
    scopes.set(scope(c), (scopes.get(scope(c)) ?? 0) + 1);
    categories.set(c.item.category, (categories.get(c.item.category) ?? 0) + 1);
    for (const word of c.item.normalizedContent.split(" ")) {
      for (const other of consumers.get(word) ?? []) other.novel--;
      consumers.delete(word);
    }
  }
  const omitted = pending.map((entry): Omitted => {
    const c = ranked(entry, utility(entry));
    if (selected.length === RELEVANT_HARD_ITEMS) return {...c, reason:"item-limit", constraint:"relevant-item-ceiling"};
    if (c.item.estimatedTokens > remaining) return {...c, reason:"budget", constraint:"total-capacity"};
    return {...c, reason:"marginal-value"};
  }).sort((a, b) => b.rankScore - a.rankScore || tie(a,b));
  return {selected, omitted};
}
