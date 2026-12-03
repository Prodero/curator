import { z } from "zod";
import { CANONICAL_ID_PATTERN, sha256 } from "./storage.js";
import { estimateTokens } from "./telemetry.js";

export const visibleContextSchema = z.array(z.object({
  kind: z.enum(["knowledge", "skill"]),
  id: z.string().max(256).regex(CANONICAL_ID_PATTERN),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
}).strict()).max(512).refine(
  entries => new Set(entries.map(entry => `${entry.kind}:${entry.id}`)).size === entries.length,
  "Visible context must contain each kind and ID only once.",
).describe(
  "Opt into delta delivery. Pass [] on the first call or after compaction, or pass only exact references for bodies you can still see in this conversation. Never infer visibility from sessionId.",
);

export type VisibleContext = z.infer<typeof visibleContextSchema>;
type ContextReference = VisibleContext[number];
type Group = "required" | "relevant" | "skills";
type RecordBody = { id: string; title: string; content: string };

export interface ContextDelta {
  state: "unchanged" | "changed";
  reused: Array<ContextReference & { group: Group }>;
  invalidated: Array<ContextReference & { reason: "replaced" | "not-selected" }>;
  added: number;
  updated: number;
  deliveredEstimatedTokens: number;
}

type SelectedContext = { projectRoot: string } & Record<Group, RecordBody[]>;
const key = ({ kind, id }: Pick<ContextReference, "kind" | "id">) => `${kind}:${id}`;

/** Delta is a wire projection only. It can never change selection, budget, or policy readiness. */
export function projectContextDelta<T extends SelectedContext>(context: T, visible: VisibleContext) {
  const reported = new Map(visible.map(ref => [key(ref), ref]));
  const selected = new Map<string, string>();
  const reused: ContextDelta["reused"] = [];
  let added = 0;
  let updated = 0;
  let deliveredEstimatedTokens = 0;

  const deliver = <R extends RecordBody>(group: Group, records: R[]): Array<R & ContextReference> =>
    records.flatMap(item => {
      const kind = group === "skills" ? "skill" : "knowledge";
      // The fingerprint includes the entire model-visible record, its policy grouping, and project identity.
      const revision = sha256(JSON.stringify(["prepare-context-v1", context.projectRoot, group, item]));
      const ref = { kind, id: item.id, revision } as const;
      const identity = key(ref);
      selected.set(identity, revision);
      const previous = reported.get(identity);
      if (previous?.revision === revision) {
        reused.push({ ...ref, group });
        return [];
      }
      if (previous) updated++;
      else added++;
      deliveredEstimatedTokens += estimateTokens(group === "skills" ? item.content : `${item.title}\n${item.content}`);
      return [{ ...item, ...ref }];
    });

  const required = deliver("required", context.required);
  const relevant = deliver("relevant", context.relevant);
  const skills = deliver("skills", context.skills);
  const invalidated: ContextDelta["invalidated"] = visible.flatMap(ref => {
    const current = selected.get(key(ref));
    if (current === ref.revision) return [];
    return [{ ...ref, reason: current ? "replaced" : "not-selected" }];
  });
  const delta: ContextDelta = {
    state: added || updated || invalidated.length ? "changed" : "unchanged",
    reused, invalidated, added, updated, deliveredEstimatedTokens,
  };
  return { ...context, required, relevant, skills, delta };
}
