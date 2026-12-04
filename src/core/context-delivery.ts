import { fullContextWithReferences, projectContextDelta, type VisibleContext } from "./context-delta.js";
import type { prepareProject } from "./project.js";
import type { ContextResult, KnowledgeItem } from "./types.js";

function deliveredRecord(item: KnowledgeItem) {
  const {id, title, content, category, contextPolicy, authority, priority, applicability, scope, scopeRef} = item;
  return {
    id, title, content, category, contextPolicy, authority, priority, scope, scopeRef,
    ...(applicability ? {applicability} : {}),
    ...(item.kind ? {kind:item.kind} : {}),
    ...(item.enforcement ? {enforcement:item.enforcement} : {}),
    ...(item.scopeKind ? {scopeKind:item.scopeKind} : {}),
  };
}

/** The agent and the App read the same selected bodies. Ranking evidence stays in Core. */
export function modelContext(context: ContextResult) {
  const {metrics, policyReadiness, scopeNeeded} = context;
  return {
    projectRoot: context.projectRoot,
    purpose: context.purpose,
    query: context.query,
    snapshot: context.snapshot,
    policyReadiness,
    ...(scopeNeeded?.length ? {scopeNeeded} : {}),
    required: context.required.map(deliveredRecord),
    relevant: context.relevant.map(deliveredRecord),
    skills: context.skills.map(({id, title, path, content}) => ({id, title, path, content})),
    metrics: {
      estimated: metrics.estimated,
      contextTokens: metrics.contextTokens,
      contextBudgetTokens: metrics.contextBudgetTokens,
      requiredGlobalExcludedItems: metrics.requiredGlobalExcludedItems,
      ...(metrics.requiredGlobalExcludedItems ? {
        requiredCriticalOmitted:metrics.requiredCriticalOmitted,
        requiredNormalOmitted:metrics.requiredNormalOmitted,
      } : {}),
    },
    ...(context.attention.length ? {attention:context.attention} : {}),
  };
}

export function modelContextForAgent(context: ContextResult, visibleContext?: VisibleContext) {
  const selected = modelContext(context);
  return visibleContext === undefined ? fullContextWithReferences(selected) : projectContextDelta(selected, visibleContext);
}

export function modelPrepare(result: Awaited<ReturnType<typeof prepareProject>>, visibleContext?: VisibleContext) {
  const reconciliation = result.maintenance.reconciliation;
  return {
    project: {root:result.project.root, name:result.project.name},
    session: result.session,
    context: modelContextForAgent(result.context, visibleContext),
    uiState: result.uiState,
    automaticSync: {sessions:result.automaticSync.sessions, sessionsProcessed:result.automaticSync.sessionsProcessed},
    ...(reconciliation.state === "reasoning-required" ? {
      maintenance: {reconciliation: {
        state: reconciliation.state,
        continuation: {tool: "prodero_session_reconcile_prepare", arguments: {projectRoot:result.project.root, sessionId:result.session.id}},
      }},
    } : {}),
  };
}
