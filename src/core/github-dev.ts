// The installed artifact selects its own update branch. No checkout or project settings are consulted.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const repo = 'Prodero/curator';
const api = 'https://api.github.com/repos/' + repo;
const maxBytes = 32 * 1024 * 1024;
export const devCommit = /^[0-9a-f]{40}$/;
export interface DevBuild { branch: string; commit: string; runNumber: number }
export interface DevArtifact extends DevBuild { artifactId: number; digest: string; size: number }

export function validDevBranch(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.startsWith('-') || value.endsWith('.')) return false;
  if (/[\x00-\x20\x7f~^:?*\[\\]/u.test(value) || value.includes('..') || value.includes('@{')) return false;
  return value.split('/').every(part => part && !part.startsWith('.') && !part.endsWith('.lock'));
}

export function devBuildFrom(pkg: {proderoDevBuild?: DevBuild}): DevBuild | undefined {
  const build = pkg.proderoDevBuild;
  if (build === undefined) return undefined;
  if (!build || !validDevBranch(build.branch) || !devCommit.test(build.commit) || !Number.isSafeInteger(build.runNumber) || build.runNumber < 1)
    throw new Error('Invalid dev build identity in the Curator package.');
  return build;
}

export function installedDevBuild(): DevBuild | undefined {
  return devBuildFrom(JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')));
}

export async function latestDevArtifact(branch: string, signal?: AbortSignal, request: typeof fetch = fetch): Promise<DevArtifact> {
  if (!validDevBranch(branch)) throw new Error('Invalid dev branch.');
  const get = async (route: string) => {
    const response = await request(api + route, { signal, redirect: 'error', headers: { Accept: 'application/vnd.github+json' } });
    if (!response.ok) throw new Error('GitHub build metadata unavailable (HTTP ' + response.status + ').');
    return response.json();
  };
  const query = new URLSearchParams({branch, event:'push', status:'success', per_page:'1'});
  const { workflow_runs } = await get('/actions/workflows/release-gate.yml/runs?' + query);
  const run = workflow_runs?.[0];
  if (run?.head_branch !== branch || run.event !== 'push' || run.conclusion !== 'success' || run.status !== 'completed'
    || run.head_repository?.full_name?.toLowerCase() !== repo.toLowerCase() || !devCommit.test(run.head_sha)
    || !Number.isSafeInteger(run.id) || run.id < 1 || !Number.isSafeInteger(run.run_number) || run.run_number < 1)
    throw new Error('No successful Curator push build for branch ' + branch + '.');
  const { artifacts } = await get('/actions/runs/' + run.id + '/artifacts?name=curator-dev');
  const matches = artifacts?.filter((a: { name: string }) => a.name === 'curator-dev');
  const a = matches?.[0];
  if (matches?.length !== 1 || a.expired !== false || !Number.isSafeInteger(a.id) || a.id < 1
    || !Number.isSafeInteger(a.size_in_bytes) || a.size_in_bytes < 1 || a.size_in_bytes > maxBytes || !/^sha256:[0-9a-f]{64}$/.test(a.digest))
    throw new Error('The successful build has no available curator-dev artifact for ' + branch + '.');
  return {branch, commit:run.head_sha, runNumber:run.run_number, artifactId:a.id, digest:a.digest, size:a.size_in_bytes};
}

export function sameDevBuild(left: DevBuild | undefined, right: DevBuild | undefined): boolean {
  return left?.branch === right?.branch && left?.commit === right?.commit;
}

export async function downloadDevPackage(artifact: DevArtifact, directory: string): Promise<Buffer> {
  // gh owns login and redirects. The reviewed artifact ID is the only variable in the request.
  // Use a private working directory and ignore host overrides, pagers and interactive prompts.
  const options = {cwd:directory, maxBuffer:maxBytes, timeout:60_000, encoding:'buffer' as const};
  let zip: Buffer;
  try {
    const result = await exec('gh', ['api','--hostname','github.com','/repos/' + repo + '/actions/artifacts/' + artifact.artifactId + '/zip'],
      {...options, env:{...process.env, GH_PAGER:'cat', GH_PROMPT_DISABLED:'1'}});
    zip = result.stdout;
  } catch { throw new Error('Cannot download the GitHub artifact. Check gh auth status --hostname github.com and retry.'); }
  if (zip.length !== artifact.size || 'sha256:' + createHash('sha256').update(zip).digest('hex') !== artifact.digest)
    throw new Error('The downloaded GitHub artifact failed its size or SHA-256 check.');
  const archive = path.join(directory, 'github-artifact.zip');
  await fs.writeFile(archive, zip, {flag:'wx', mode:0o600});
  // Read just the fixed tarball member to stdout. Never extract archive paths to the filesystem.
  try { return (await exec('unzip', ['-p',archive,'curator.tgz'], {...options,env:{PATH:process.env.PATH,LANG:'C'}})).stdout; }
  catch { throw new Error('Cannot read curator.tgz from the verified GitHub artifact. Check that unzip is installed.'); }
}
