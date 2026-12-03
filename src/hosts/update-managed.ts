/** Executed by the terminal updater as a separate process from the verified new package. */
import { machineIntegrations } from './manager.js';

const mode = process.argv[2];
if ((mode !== 'plan' && mode !== 'apply') || process.argv.length !== 3) {
  process.exitCode = 1;
} else {
  const reports = [];
  for (const host of ['codex', 'claude'] as const) {
    try {
      const result = await machineIntegrations('install', host, {refreshManagedOnly: mode});
      const row = result.hosts[0];
      const state = !result.ok ? 'blocked' : row.refreshed ? 'updated' : row.state === 'outdated' ? 'pending' : 'unchanged';
      reports.push({host, state, ...(state === 'blocked' ? {reason: row.state} : {})});
    } catch {
      reports.push({host, state:'blocked', reason:'unsupported-configuration'});
    }
  }
  process.stdout.write(JSON.stringify(reports)+'\n');
}
