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
  "Send exact {kind, id, revision} references for bodies still visible in this conversation, from Prepare or Recall. Omit or pass [] if none are known or after compaction. Never infer visibility from sessionId.",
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

function reference(projectRoot: string, group: Group, item: RecordBody): ContextReference {
  // Include the entire model-visible record, its policy grouping, and project identity.
  const revision = sha256(JSON.stringify(["prepare-context-v1", projectRoot, group, item]));
  return { kind: group === "skills" ? "skill" : "knowledge", id: item.id, revision };
}

export function fullContextWithReferences<T extends SelectedContext>(context: T) {
  const groups: Group[] = ["required", "relevant", "skills"];
  return { ...context, references: groups.flatMap(group => context[group].map(item => reference(context.projectRoot, group, item))) };
}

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
      const ref = reference(context.projectRoot, group, item);
      const { revision } = ref;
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
