# Context Selection v2

Context Selection v2 changes runtime allocation only. Knowledge Schema remains v3. Applicability, authority, canonical writers, migration and curation authorization are unchanged. Open/Bootstrap keeps its existing compact allocation.

## One resource ledger

Prepare uses `ContextAllocation` as its single capacity ledger. Existing applicability and ranking identify candidates before allocation. Delivery is whole-record and deterministic; no model calls occur in selection.

Order:

1. Applicable Required, using existing criticality/relevance ordering.
2. Strong matching active Skills (existing skill score at least 14).
3. Relevant, using task relevance, body novelty, scope/category diversity and whole-record cost.
4. Weak matching Skills that add enough information for their size.

Required takes precedence over Skills. A skill with strong domain evidence gets capacity before optional knowledge. Four skills and 1,500 skill tokens remain safety limits. The score 14 threshold uses accumulated domain evidence in the existing scoring model (for example, title plus scope, or multiple trigger matches), rather than introducing new skill semantics. Skills omitted by total/token/item constraints are diagnosed individually.

## Required reserve and safety

The default total remains 6,000 estimated tokens. The existing 2,000 Required setting is a reserve, not a ceiling. Required may borrow all unused total capacity; an unused reserve is released to Skills/Relevant. With default total, Required is bounded by 6,000; independent hard ceilings of 16,000 tokens and 128 records protect projects configured with much larger totals. Hard ceilings are runtime safeguards, not new required user configuration.

No record is split. An oversized record can be omitted while later fitting Required records are delivered, but the result is explicitly incomplete. No required record is reclassified as Relevant to evade a ceiling.

`policyReadiness` precedence remains conflict (`review-required`), unknown applicability (`context-needed`), then delivery failure (`required-incomplete`), then `ready`. All first three states block safe continuation. Allocation completeness and omission diagnostics remain available even when another readiness state takes precedence. Incomplete delivery is not ordinary optimization; inspect omissions and retry after providing an appropriate task boundary or explicitly changing total capacity. The allocator never changes policy or scope itself.

## Relevant selection

At each slot, starting with the first, the resolver chooses the fitting record with the highest marginal utility.

```text
utility = diversity-adjusted relevance × fraction of new body terms / (1 + estimated tokens / 256)
```

The base score retains lexical, graph, applicability, priority, freshness and purpose signals. An applicable scoped boundary adds 10 points, or 20 when its repository path is named in the task. Multiple matching scope dimensions and a legacy projection of that boundary earn a single boundary bonus. The diversity penalties count previously delivered Relevant from the same scope and category.

Novelty uses distinct normalized body terms, excluding query terms when other terms are available. The initial comparison includes the delivered Required records and reserved Skills. Each selection updates the remaining candidates' novelty. A rejected or oversized item contributes no coverage. Titles alone cannot make identical bodies novel. At every slot a record needs utility of at least 2, at least one new term, and at least 20% new terms. After the first selection, each winner must reach 40% of the first winner's utility. At or beyond the soft target (`max_items`, default 8), each additional record also needs three new terms and utility of at least 12. The selector stops when no remaining candidate qualifies or 128 have been selected.

Size contributes a continuous cost. A long record can still win if it offers the best distinct evidence. The configured token budget is a ceiling. Weak Skills are considered after Relevant against the supplied vocabulary with the same size discount, a utility floor of 2 and an exception for a skill requested by its exact normalized title. Strong Skills keep their existing reservation and all Skills respect the item and token ceilings.

## Model delivery and inspection

Prepare, Context and Recall deliver the task and selected instruction, knowledge and skill bodies through the CLI and MCP. The graphical **View context** reads that same prepared selection. Both MCP result channels exclude ranking traces, allocation diagnostics, and rejected candidates. Readiness, total estimated usage and actionable blockers are retained. When Required instructions are missing, Prepare supplies counts and a review handle. The explicit instruction review operation resolves the original omissions. Pending reconciliation has a separate continuation that loads its bounded evidence when needed.

Core retains `ContextResult.allocation.version = 2` for the capacity ledger and bounded internal omission details. Local retrieval evidence remains available for investigation. Neither displaying the prepared snapshot nor retrieving its text representation runs selection again.

Legacy `budgetTokens`/`requiredBudgetTokens` config aliases remain supported. No config edit or knowledge migration is required for this allocator.

Skill curation previously simulated a one-token Required ceiling to retrieve those records as optional evidence. It now consumes delivered Required and Relevant explicitly; no escape hatch can bypass the Required safety ceiling.

## Stable acceptance fixtures

`test/helpers/context-v2-fixture.mjs` creates synthetic temporary projects with explicit v3 policies/applicability. Fixed token demands exercise Required borrowing, Relevant novelty and skill competition using the actual estimator, catalog and selector. These fixtures are not a copy of a private project.

## Limitations

Token counts remain byte-based estimates of knowledge/skill payload, not a tokenizer count of the entire MCP/JSON envelope or host prompt. Marginal novelty cannot prove semantic redundancy; synonymous notes or incidental vocabulary may be misestimated. Thresholds are deterministic heuristics, tested against synthetic workloads, not a guarantee for arbitrary live project corpora. Large genuinely mandatory corpora can still produce incomplete context; the allocator does not silently relax protection.

## Validation

- Server TypeScript build and MCP Apps UI/plugin builds: passed through `npm test` pretest.
- `git diff --check`: passed.
- Allocator regressions cover selector fixtures, Required borrowing and hard ceilings, oversized records, Relevant novelty, Skill competition, readiness precedence, MCP/text serialization and the selected records shown in View context.
