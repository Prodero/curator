import { z } from 'zod';
import { DEFAULT_CONTEXT_BUDGET_TOKENS } from './core/telemetry.js';

export const THEMES = [
  { id: 'prodero', label: 'Current / Prodero', swatch: '#c6ff76', base: '#0b0d0c' },
  { id: 'dark-neon', label: 'Dark Neon', swatch: '#b6efff', base: '#020304' },
  { id: 'pink-neon', label: 'Pink Neon', swatch: '#ff63c5', base: '#090307' },
  { id: 'blue-neon', label: 'Blue Neon', swatch: '#55c9ff', base: '#020710' },
  { id: 'purple-neon', label: 'Purple Neon', swatch: '#b98aff', base: '#07030e' },
  { id: 'light', label: 'Light', swatch: '#3e6516', base: '#f7f9fc' },
  { id: 'system', label: 'System', swatch: '#a0adbd', base: '#f7f9fc' },
] as const;
export type Theme = typeof THEMES[number]["id"];
export const graphicsSchema=z.boolean();
export const modeSchema=z.enum(['auto','ui','text']);
export const themeSchema=z.enum(['prodero','dark-neon','pink-neon','blue-neon','purple-neon','light','system']);
export const presentationConfigSchema=z.object({mode:modeSchema.optional(),theme:themeSchema.optional()}).passthrough();
export const SETTINGS = [
 {key:'presentation.graphics',group:'Presentation',label:'Graphic UI',description:'Show graphical cards alongside chat text in ChatGPT Desktop and Codex Desktop.',type:'boolean',defaultValue:true,validation:graphicsSchema},
 {key:'presentation.theme',group:'Presentation',label:'Theme',description:'Visual theme used by Prodero on this checkout.',type:'enum',defaultValue:'prodero',options:THEMES,validation:themeSchema},
 {key:'context.max_tokens',group:'Context',label:'Task context budget',description:'Maximum Prodero context budget prepared for a task.',type:'integer',defaultValue:DEFAULT_CONTEXT_BUDGET_TOKENS,unit:'tokens',min:1,max:1000000,validation:z.number().int().min(1).max(1000000)},
] as const;
export const settingKeySchema=z.enum(['presentation.graphics','presentation.theme','context.max_tokens']);
export const SETTINGS_ROUTING='Show the friendly settings returned by prodero_config_get for the current workspace. In ChatGPT Desktop and Codex Desktop, use prodero_config_set with presentation.graphics=true or false to show or hide additional graphical cards. Text UI is always available. Theme is a checkout preference. Set context.max_tokens to change the shared task budget. Use reset:true without a value to remove a local override. Never store settings as knowledge.';
