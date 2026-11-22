import type { Implementation, ListToolsResult } from '@modelcontextprotocol/sdk/types.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { PRODERO_TOOLS } from './contracts.js';
import { projectSettings } from './core/settings.js';

type Metadata = Record<string, unknown> | undefined;

export function isDesktopChat(client: Implementation | undefined, meta: Metadata, codexDesktopLaunch = false): boolean {
  const agent = meta?.['openai/userAgent'];
  if (typeof agent === 'string') {
    if (/\b(?:android|iphone|ipad|ios|mobile|mozilla|web)\b/i.test(agent)) return false;
    if (/^ChatGPT\/[\w.-]+\s+\([^)]*\b(?:Mac OS X|macOS|Windows)\b/i.test(agent)) return true;
  }
  const desktopName = /^(?:chatgpt|codex)[ -]desktop$/i;
  return Boolean(client && (desktopName.test(client.name) || desktopName.test(client.title ?? '') ||
    (client.name === 'codex-mcp-client' && codexDesktopLaunch)));
}

/** Tool catalogs are connection-wide. Calls still resolve their exact checkout and
 * surface, including when a single connection serves multiple workspace roots. */
export function installDesktopPresentation(server: McpServer, workspaceRoot: () => Promise<string>, codexDesktopLaunch = false) {
  const desktop = (meta?: Metadata) => isDesktopChat(server.server.getClientVersion(), meta, codexDesktopLaunch);
  // ChatGPT can identify the native surface on calls after initial discovery.
  // This hint refreshes attachment metadata only. Each operation checks its own request.
  let catalogSurface: boolean | undefined;
  const register = server.server.setRequestHandler.bind(server.server);
  server.server.setRequestHandler = (schema, handler) => register(schema, async (request, extra) => {
    const meta = request.params?._meta;
    const hasUserAgent = typeof meta?.['openai/userAgent'] === 'string';
    if (request.method === 'tools/call') {
      const current = desktop(meta);
      const changed = catalogSurface !== undefined && catalogSurface !== current;
      catalogSurface = current;
      if (changed) server.sendToolListChanged();
    }
    const result = await handler(request, extra);
    if (request.method !== 'tools/list') return result;
    const eligible = hasUserAgent ? desktop(meta) : catalogSurface ?? desktop(meta);
    catalogSurface = eligible;
    let graphics = eligible;
    if (eligible) {
      // Without a single checkout the launcher chooses the route after config_get.
      const root = await workspaceRoot().catch(() => undefined);
      if (root) graphics = await projectSettings(root, true).then(view => view.presentation.graphics, () => false);
    }
    if (graphics) return result;
    const catalog = result as ListToolsResult;
    return {...catalog, tools: catalog.tools.map(tool => {
      if (!eligible && tool.name === PRODERO_TOOLS.configSet) {
        const properties = tool.inputSchema.properties;
        const key = properties?.key as {enum?:string[]} | undefined;
        if (key?.enum) return {...tool, inputSchema:{...tool.inputSchema,properties:{...properties,key:{...key,enum:key.enum.filter(id => id !== 'presentation.graphics')}}}};
      }
      const ui = tool._meta?.ui as { resourceUri?: string; visibility?: string[] } | undefined;
      if (!ui?.resourceUri) return tool;
      const meta = {...tool._meta};
      delete meta['ui/resourceUri'];
      const {resourceUri, ...rest} = ui;
      if (Object.keys(rest).length) meta.ui = rest;
      else delete meta.ui;
      return {...tool, _meta: meta};
    })};
  });
  return desktop;
}
