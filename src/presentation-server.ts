import { projectSettings } from "./core/settings.js";
import { z } from "zod";
import type { McpServer, ToolCallback } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { buildViewModel, renderText, PRESENTATION_REPLY } from "./presentation.js";
import { createPresentationCards } from './presentation-cards.js';
import { conversationOperation } from './conversation-presentation.js';
import { PRODERO_TOOLS } from './contracts.js';

export const PRESENTED_TOOLS = ["prodero_initialize","prodero_context","prodero_curation","prodero_curation_question","prodero_migrate","prodero_open","prodero_status","prodero_status_details","prodero_prepare","prodero_session_close","prodero_knowledge","prodero_knowledge_mutate","prodero_instruction_review","prodero_instruction_optimize","prodero_session_review","prodero_session_review_mutate","prodero_promotion_preview","prodero_promote","prodero_sync","prodero_memory_sync","prodero_skill_preview","prodero_skill_review"] as const;
/** Shared validated callbacks; project defaults are read afresh for each invocation. */
export function presentationTools(server:McpServer,resolveRoot:(explicit?:string)=>Promise<string>, desktop:(meta?:Record<string,unknown>)=>boolean) {
  const cards = createPresentationCards();
  const groupSchema = z.string().regex(/^[a-zA-Z0-9_-]{8,128}$/).optional().describe('Reuse one opaque presentationGroup for this conversation across UI calls so older cards collapse. Never reuse it in another conversation. Omit when unknown; lifecycle cards then group only by their exact session.');
  type Extra = Parameters<ToolCallback<z.ZodRawShape>>[1];
  const handlers=new Map<string,(args:Record<string,unknown>,extra:Extra)=>Promise<CallToolResult>>();
  type PresentationContext = { resolved:"ui"|"text" };
  type PresentedCallback<Shape extends z.ZodRawShape> = (input:Parameters<ToolCallback<Shape>>[0],extra:Extra,presentation?:PresentationContext)=>CallToolResult|Promise<CallToolResult>;
  function register<Shape extends z.ZodRawShape>(target:McpServer,name:string,config:{title?:string;description?:string;inputSchema:Shape;annotations?:ToolAnnotations;_meta?:Record<string,unknown>},handler:PresentedCallback<Shape>) {
    const hasUi = Boolean((config._meta?.ui as {resourceUri?:string} | undefined)?.resourceUri);
    if(!(PRESENTED_TOOLS as readonly string[]).includes(name)) return registerAppTool<z.ZodRawShape, z.ZodRawShape>(target,name,{...config,_meta:config._meta ?? {},...(hasUi ? {inputSchema:{...config.inputSchema,presentationGroup:groupSchema}} : {})},async(input,extra)=>{
      const {presentationGroup, ...args} = input;
      const result=await handler(args as Parameters<ToolCallback<Shape>>[0],extra);
      if(result.isError || !result.structuredContent)return result;
      const settings=await projectSettings(await resolveRoot(args.projectRoot as string|undefined),desktop(extra._meta));
      const resolved = settings.presentation.graphics ? 'ui' : 'text';
      const group = groupSchema.parse(presentationGroup);
      const card = hasUi && resolved === 'ui' && group ? cards.issue(settings.root, `conversation:${group}`) : undefined;
      return {...result,structuredContent:{...result.structuredContent,projectSettings:{root:settings.root,presentation:settings.presentation,presentationSources:settings.presentationSources,diagnostics:settings.diagnostics},presentation:{graphics:settings.presentation.graphics,resolved,scope:"project",...(card ? {card} : {})}}};
    });
    const schema=z.object(config.inputSchema);
    const run=async (input:Record<string,unknown>,extra:Extra, textOnly=false):Promise<CallToolResult> => {
      if(name===PRODERO_TOOLS.curationQuestion)z.object({...config.inputSchema,presentationGroup:groupSchema,details:z.boolean().optional(),diagnostics:z.boolean().optional(),plain:z.boolean().optional()}).strict().parse(input);
      const root=await resolveRoot(input.projectRoot as string | undefined);
      const settings=await projectSettings(root,desktop(extra._meta));
      const details=z.boolean().optional().parse(input.details);
      const diagnostics=z.boolean().optional().parse(input.diagnostics);
      const plain=z.boolean().optional().parse(input.plain);
      const presentationGroup = groupSchema.parse(input.presentationGroup);
      const resolved=!textOnly && settings.presentation.graphics ? 'ui' : 'text';
      // Only validated operation arguments reach Core.
      const args=schema.parse({...input,projectRoot:root});
      const result=await handler(args as Parameters<ToolCallback<Shape>>[0],extra,{resolved});
      if(result.isError || !result.structuredContent) return result;
      const payload=result.structuredContent;
      const viewModel=buildViewModel(payload);
      const sessionId = ['prepare','session-close'].includes(String(payload.action)) ? (payload.result as any)?.session?.id : undefined;
      const group = presentationGroup ? `conversation:${presentationGroup}` : sessionId ? `session:${sessionId}` : undefined;
      const card = resolved === 'ui' && hasUi && group ? cards.issue(root, group) : undefined;
      const deliversContext = payload.action === "prepare" || payload.action === "context";
      const showDiagnostics = !deliversContext && diagnostics;
      const expanded = details || showDiagnostics;
      const operational = conversationOperation(payload, viewModel, expanded, showDiagnostics, plain);
      // Skill preview already supplies its complete exact Markdown and approval guidance.
      // A generic compact projection must not discard that reviewed procedure.
      const skillCompanion = ['skill-preview','skill-review'].includes(String(payload.action)) ? result.content.find(c=>c.type==='text') : undefined;
      const humanText = skillCompanion?.type === 'text' ? skillCompanion.text : renderText(viewModel,showDiagnostics,expanded,plain);
      // Core already supplies the selected context and session. Keep a single copy in structured data.
      const {context,session,automaticSync,maintenance,...contextBindings}=operational;
      const structuredOperation = deliversContext ? contextBindings : operational;
      return {...result,
        content:[{type:"text",text:humanText},{type:"text",text:JSON.stringify({proderoOperation:operational}),annotations:{audience:["assistant"]}}],
        structuredContent:{...payload,projectSettings:{root:settings.root,presentation:settings.presentation,presentationSources:settings.presentationSources,...(deliversContext ? {} : {diagnostics:settings.diagnostics})},
          presentation:{graphics:resolved==="ui",resolved,scope:textOnly?"invocation":"project",textFormat:plain ? "terminal":"markdown",actions:resolved === "ui" ? viewModel.actions : operational.availableActions,text:humanText,operational:structuredOperation,...(card ? {card} : {})}}};
    };
    handlers.set(name,(args,extra)=>run(args,extra,true));
    if(name===PRODERO_TOOLS.curationQuestion)return target.registerTool(name,{...config,inputSchema:z.object({...config.inputSchema,presentationGroup:groupSchema,details:z.boolean().optional(),diagnostics:z.boolean().optional(),plain:z.boolean().optional()}).strict()},run);
    return registerAppTool<z.ZodRawShape, z.ZodRawShape>(target,name,{...config,_meta:config._meta ?? {},inputSchema:{...config.inputSchema,presentationGroup:groupSchema,details:z.boolean().optional().describe("Show full details and proposed wording instead of the compact summary."),plain:z.boolean().optional().describe("Explicit terminal-compatible ASCII fallback with frame and navigation aliases; default chat text is native Markdown."),diagnostics:z.boolean().optional().describe("Include available technical diagnostics and workflow data. Prepare and Context always return selected records only.")}},run);
  }
  function registerGateway() {
    // Register after the server installs its diagnostic boundary. Registering a
    // tool during factory creation would initialize the SDK handlers too early.
    registerAppTool(server, PRODERO_TOOLS.uiCardState, {
      title: 'Prodero card display state',
      description: 'App-only ephemeral card coordination. No project reads or knowledge changes.',
      inputSchema: { cardId: z.string().uuid(), activate: z.boolean().optional() },
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { visibility: ['app'] } },
    }, async ({cardId, activate}) => ({content: [], structuredContent: cards.inspect(cardId, activate)}));
    server.registerTool("prodero_text",{
      title:"Prodero Text Presentation",
      description:PRESENTATION_REPLY + " Open Prodero as compact conversational text (details:true for full inspection), or present a covered lifecycle/knowledge tool without an MCP App attachment. Uses the original tool schema, Core operation and approval rules. Pass its normal arguments unchanged. Mutating operations require the same explicit human review. No preference is persisted. Relay presentation.text as native Markdown without wrapping the interface in a code fence. Preserve exact source/code bodies and named action bindings. Explicit plain:true retains the ASCII terminal fallback. Healthy Prepare continues automatically; details use its returned context snapshot, never repeat retrieval. Operational data are for the agent; use exact continuations for follow-up replies. Show full proposed wording before approval.",
      inputSchema:{tool:z.enum(PRESENTED_TOOLS).default("prodero_open"),arguments:z.record(z.string(), z.unknown()).default({})},
      // Conservatively describe the entire gateway; never mark a mixed operation tool read-only.
      annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:false},
    },async ({tool,arguments:args},extra)=>handlers.get(tool)!(args,extra));
  }
  return {register,registerGateway};
}
