// Own-code update fixtures only: no real npm install, HOME or user prefix access.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {PassThrough} from 'node:stream';
import {updateCommand,terminalConfirmation} from '../dist/update-command.js';
function tar(entries){const blocks=[];for(const [name,bodyValue,type='0']of entries){const body=Buffer.from(bodyValue),h=Buffer.alloc(512);h.write(name);h.write('0000755\0',100);h.write('0000000\0',108);h.write('0000000\0',116);h.write(body.length.toString(8).padStart(11,'0')+'\0',124);h.write('00000000000\0',136);h.fill(32,148,156);h.write(type,156);h.write('ustar\0',257);h.write('00',263);h.write(h.reduce((a,b)=>a+b,0).toString(8).padStart(6,'0')+'\0 ',148);blocks.push(h,body,Buffer.alloc((512-body.length%512)%512));}return gzipSync(Buffer.concat([...blocks,Buffer.alloc(1024)]));}
async function fixture(t,changes={}){
 const base=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'prodero-npm-update-test-')));t.after(()=>fs.rm(base,{recursive:true,force:true}));const prefix=path.join(base,'prefix'),root=path.join(prefix,'lib/node_modules/@prodero/curator'),tools=path.join(base,'tools'),node=path.join(tools,'bin/node'),npm=path.join(tools,'lib/node_modules/npm/bin/npm-cli.js');
 await fs.mkdir(path.join(root,'dist/core'),{recursive:true});await fs.mkdir(path.join(root,'bin'));await fs.mkdir(path.join(prefix,'bin'));await fs.mkdir(path.dirname(npm),{recursive:true});await fs.mkdir(path.dirname(node),{recursive:true});await fs.writeFile(node,'fixture Node, never executed',{mode:0o755});await fs.writeFile(npm,'fixture npm, never executed',{mode:0o755});await fs.writeFile(path.join(path.dirname(npm),'../package.json'),JSON.stringify({name:'npm',version:'10.9.2',bin:{npm:'bin/npm-cli.js',npx:'bin/npx-cli.js'}}));await fs.symlink(npm,path.join(path.dirname(node),'npm'));
 const installed={name:'@prodero/curator',version:'0.1.0',type:'module',bin:{prodero:'./bin/prodero'},engines:{node:'>=22.14.0 <23'}};await fs.writeFile(path.join(root,'package.json'),JSON.stringify(installed));await fs.writeFile(path.join(root,'bin/prodero'),'#!/usr/bin/env node\n// fixture',{mode:0o755});await fs.symlink(path.join(root,'bin/prodero'),path.join(prefix,'bin/prodero'));
 // The actual controller module is inside the fixture payload and is removed by
 // the install callback, proving it does not import old helpers after replacement.
 for(const file of ['npm-update.js','github-dev.js'])await fs.copyFile(new URL('../dist/core/'+file,import.meta.url),path.join(root,'dist/core',file));const api=await import(pathToFileURL(path.join(root,'dist/core/npm-update.js')).href);
 const packageTarget={...installed,version:'0.2.0',...changes},entries=[['package/package.json',JSON.stringify(packageTarget)],['package/bin/prodero','#!/usr/bin/env node\n// prebuilt'],['package/dist/cli.js','// prebuilt']];let artifact=tar(entries),metadata={...packageTarget,dist:{tarball:'https://registry.npmjs.org/@prodero/curator/-/curator-'+packageTarget.version+'.tgz',integrity:'sha512-'+crypto.createHash('sha512').update(artifact).digest('base64')}};
 const calls=[],messages=[],requests=[];const deps={packageRoot:root,entryPath:path.join(prefix,'bin/prodero'),nodePath:node,interactive:true,write:message=>messages.push(message),confirm:async()=>true,request:async url=>{requests.push(String(url));return new Response(String(url).endsWith('.tgz')?artifact:JSON.stringify(metadata));},run:async(nodePath,args,options)=>{calls.push({nodePath,args,options});if(args[1]==='root')return {code:0,stdout:path.join(prefix,'lib/node_modules')+'\n',stderr:''};if(args[1]==='ls')return {code:0,stdout:prefix+'\n'+root+'\n',stderr:''};if(args[1]==='install'){await fs.rm(path.join(root,'dist'),{recursive:true});await fs.writeFile(path.join(root,'package.json'),JSON.stringify(packageTarget));return {code:0,stdout:'installed',stderr:''};}return {code:0,stdout:args[1]==='--version'?packageTarget.version+'\n':'Usage: prodero <command>\n',stderr:''};}};
 return {base,prefix,root,node,npm,installed,packageTarget,entries,api,deps,calls,messages,requests,get metadata(){return metadata;},set metadata(m){metadata=m;},set artifact(bytes){artifact=bytes;metadata.dist.integrity='sha512-'+crypto.createHash('sha512').update(bytes).digest('base64');}};
}
const installs=f=>f.calls.filter(c=>c.args[1]==='install');
const denied=async(f,code,options={targetVersion:'0.2.0',yes:true},deps=f.deps)=>{await assert.rejects(f.api.runNpmUpdate(options,deps),e=>e.code===code);assert.equal(installs(f).length,0);};

test('exact checked global npm artifact replaces controller then verifies target with no project/host changes',async t=>{
 const f=await fixture(t),sentinel=path.join(f.base,'project/.prodero/local');await fs.mkdir(sentinel,{recursive:true});await fs.writeFile(path.join(sentinel,'preferences.json'),'synthetic preserved preferences');const native=path.join(f.base,'host-settings');await fs.writeFile(native,'saved dev selection');const result=await f.api.runNpmUpdate({targetVersion:'0.2.0'},f.deps);assert.equal(result.status,'updated');assert.equal(result.installedVersion,'0.2.0');assert.equal(result.restartRequired,true);assert.equal(installs(f).length,1);assert.equal(await fs.stat(path.join(f.root,'dist/core/npm-update.js')).catch(()=>null),null);assert.equal(await fs.readFile(path.join(sentinel,'preferences.json'),'utf8'),'synthetic preserved preferences');assert.equal(await fs.readFile(native,'utf8'),'saved dev selection');
 const invoked=installs(f)[0];assert.equal(invoked.nodePath,f.node);assert.equal(invoked.args[0],f.npm);assert.ok(invoked.args.includes('--ignore-scripts'));assert.ok(invoked.args.includes('--engine-strict'));assert.ok(invoked.args.includes('--omit=dev'));assert.ok(!invoked.args.includes('latest'));assert.equal(invoked.args[invoked.args.indexOf('--prefix')+1],f.prefix);assert.equal(invoked.options.cwd.startsWith(f.root),false);assert.equal(invoked.options.env.NODE_OPTIONS,undefined);assert.equal(invoked.options.env.NPM_CONFIG_PREFIX,undefined);assert.equal(invoked.options.env.npm_config_prefix,undefined);assert.notEqual(invoked.options.env.HOME,process.env.HOME);assert.match(f.messages.join('\n'),/close Codex and Claude/);assert.equal(f.requests[0],'https://registry.npmjs.org/@prodero%2fcurator/0.2.0');
});

test('latest is pinned to checked artifact; same version is no-op and downgrade is rejected',async t=>{const f=await fixture(t);const result=await f.api.runNpmUpdate({},f.deps);assert.equal(result.status,'updated');assert.match(f.requests[0],/\/latest$/);const equal=await fixture(t,{version:'0.1.0'});assert.equal((await equal.api.runNpmUpdate({targetVersion:'0.1.0',yes:true},equal.deps)).status,'current');assert.equal(installs(equal).length,0);const old=await fixture(t,{version:'0.0.1'});await denied(old,'NPM_UPDATE_VERSION',{targetVersion:'0.0.1',yes:true});});

test('registry-normalized bin path permits exact upgrade and same-version no-op',async t=>{const f=await fixture(t);f.metadata.bin={prodero:'bin/prodero'};assert.equal((await f.api.runNpmUpdate({targetVersion:'0.2.0',yes:true},f.deps)).status,'updated');assert.equal(installs(f).length,1);const equal=await fixture(t,{version:'0.1.0'});equal.metadata.bin={prodero:'bin/prodero'};assert.equal((await equal.api.runNpmUpdate({targetVersion:'0.1.0',yes:true},equal.deps)).status,'current');assert.equal(installs(equal).length,0);});

test('normalized installed and archive bin paths preserve exact public executable binding',async t=>{const f=await fixture(t,{bin:{prodero:'bin/prodero'}});await fs.writeFile(path.join(f.root,'package.json'),JSON.stringify({...f.installed,bin:{prodero:'bin/prodero'}}));assert.equal((await f.api.runNpmUpdate({targetVersion:'0.2.0',yes:true},f.deps)).status,'updated');assert.equal(installs(f).length,1);});

for(const bin of [{prodero:'../bin/prodero'},{prodero:'/bin/prodero'},{prodero:'bin/./prodero'},{prodero:'bin/prodero',alias:'bin/prodero'}])test('normalized bin allowance still rejects '+JSON.stringify(bin),async t=>{const f=await fixture(t);f.metadata.bin=bin;await denied(f,'NPM_UPDATE_TARGET');});

test('declined prompt and noninteractive missing exact acknowledgment cannot install',async t=>{const f=await fixture(t);const result=await f.api.runNpmUpdate({targetVersion:'0.2.0'},{...f.deps,confirm:async()=>false});assert.equal(result.status,'cancelled');assert.equal(installs(f).length,0);for(const options of [{},{yes:true},{targetVersion:'0.2.0'}])await denied(f,'NPM_UPDATE_CONFIRMATION',options,{...f.deps,interactive:false});assert.equal((await f.api.runNpmUpdate({targetVersion:'0.2.0',yes:true},{...f.deps,interactive:false})).status,'updated');});

for(const version of ['latest','^0.2.0','0.2.0-beta.1','https://example.invalid/x.tgz','0.2.0;echo unsafe','01.2.3'])test('rejects nonexact version '+version,async t=>{const f=await fixture(t);await denied(f,'NPM_UPDATE_VERSION',{targetVersion:version,yes:true});assert.equal(f.requests.length,0);});

for(const kind of ['name','bin','engines','scripts','url','integrity'])test('rejects invalid target '+kind+' before mutation',async t=>{const f=await fixture(t);if(kind==='name')f.metadata.name='other';if(kind==='bin')f.metadata.bin={prodero:'./bin/prodero',npm:'./evil'};if(kind==='engines')f.metadata.engines.node='>=24';if(kind==='scripts')f.metadata.scripts={postinstall:'untrusted'};if(kind==='url')f.metadata.dist.tarball='https://unapproved.invalid/curator.tgz';if(kind==='integrity')f.metadata.dist.integrity='sha512-'+Buffer.alloc(64).toString('base64');await denied(f,kind==='scripts'?'NPM_UPDATE_SCRIPTS':kind==='integrity'?'NPM_UPDATE_INTEGRITY':kind==='url'?'NPM_UPDATE_TARGET':'NPM_UPDATE_TARGET');});

for(const kind of ['traversal','link','missing-build','native','manifest-mismatch'])test('rejects unsupported verified archive '+kind,async t=>{const f=await fixture(t);let entries=f.entries;if(kind==='traversal')entries=[...entries,['package/../sentinel','untrusted']];if(kind==='link')entries=[...entries,['package/alias','', '2']];if(kind==='missing-build')entries=entries.filter(([name])=>name!=='package/dist/cli.js');if(kind==='native')entries=[...entries,['package/binding.gyp','{}']];if(kind==='manifest-mismatch')entries=entries.map(([name,body])=>[name,name==='package/package.json'?JSON.stringify({...f.packageTarget,version:'9.9.9'}):body]);f.artifact=tar(entries);await denied(f,kind==='native'?'NPM_UPDATE_SCRIPTS':kind==='manifest-mismatch'?'NPM_UPDATE_TARGET':'NPM_UPDATE_ARTIFACT');});

for(const kind of ['checkout','package-symlink','public-bin','bin-directory','npm-version','npm-provenance','npm-bin','shared-prefix','readonly-prefix'])test('rejects unsupported installation '+kind,async t=>{const f=await fixture(t);if(kind==='checkout'){await fs.mkdir(path.join(f.root,'src'));await fs.writeFile(path.join(f.root,'src/cli.ts'),'fixture');}if(kind==='package-symlink'){await fs.rename(f.root,f.root+'-other');await fs.symlink(f.root+'-other',f.root);}if(kind==='public-bin'){await fs.rm(path.join(f.prefix,'bin/prodero'));await fs.writeFile(path.join(f.prefix,'bin/prodero'),'external');}if(kind==='bin-directory'){await fs.rename(path.join(f.prefix,'bin'),path.join(f.base,'outside-bin'));await fs.symlink(path.join(f.base,'outside-bin'),path.join(f.prefix,'bin'));}if(kind==='npm-version')await fs.writeFile(path.join(f.npm,'../../package.json'),JSON.stringify({name:'npm',version:'12.2.0'}));if(kind==='npm-bin')await fs.writeFile(path.join(f.npm,'../../package.json'),JSON.stringify({name:'npm',version:'10.9.2',bin:{npm:'bin/other.js'}}));if(kind==='npm-provenance'){const run=f.deps.run;f.deps.run=async(...args)=>args[1][1]==='ls'?{code:0,stdout:'/other/install',stderr:''}:run(...args);}if(kind==='shared-prefix')await fs.chmod(f.prefix,0o777);if(kind==='readonly-prefix')await fs.chmod(f.prefix,0o555);try{await denied(f,['npm-version','npm-bin'].includes(kind)?'NPM_UPDATE_TOOLCHAIN':kind==='readonly-prefix'?'NPM_UPDATE_PERMISSION':'NPM_UPDATE_LAYOUT');}finally{if(kind==='readonly-prefix')await fs.chmod(f.prefix,0o755);}});

test('confirmation revalidates swapped package before npm starts',async t=>{const f=await fixture(t);f.deps.confirm=async()=>{await fs.writeFile(path.join(f.root,'package.json'),JSON.stringify({...f.installed,version:'0.1.1'}));return true;};await denied(f,'NPM_UPDATE_CHANGED',{targetVersion:'0.2.0'});});

for(const mode of ['exit','timeout','incomplete-output','smoke','missing-payload'])test('failed npm or verification '+mode+' never reports installed success',async t=>{const f=await fixture(t),run=f.deps.run;f.deps.run=async(node,args,options)=>{if(args[1]==='install'&&['exit','timeout','incomplete-output'].includes(mode))f.calls.push({nodePath:node,args,options});if(args[1]==='install'&&mode==='exit')return {code:17,stdout:'',stderr:'PRIVATE password=synthetic_fixture'};if(args[1]==='install'&&mode==='incomplete-output')return {code:0,exited:true,outputIncomplete:true,stdout:'',stderr:''};if(args[1]==='install'&&mode==='timeout')return {code:null,timedOut:true,stdout:'',stderr:'PRIVATE'};const result=await run(node,args,options);if(mode==='missing-payload'&&args[1]==='install')await fs.rm(path.join(f.root,'package.json'));if(mode==='smoke'&&args[1]==='--version')return {...result,stdout:'0.1.0'};return result;};if(['exit','timeout','incomplete-output'].includes(mode)){const r=await f.api.runNpmUpdate({targetVersion:'0.2.0',yes:true},f.deps);assert.equal(r.ok,false);assert.equal(r.exitCode,mode==='exit'?17:1);assert.match(r.message,/may be partial/);assert.doesNotMatch(r.message,/PRIVATE|synthetic_fixture/);}else await assert.rejects(f.api.runNpmUpdate({targetVersion:'0.2.0',yes:true},f.deps),e=>e.code==='NPM_UPDATE_VERIFY');assert.equal(installs(f).length,1);});

test('terminal command reports nonzero for failure and documents exact nonTTY acknowledgment',async t=>{const messages=[];assert.equal(await updateCommand(['--help'],{write:m=>messages.push(m)}),0);assert.match(messages[0],/exact-version.*--yes/);assert.equal(await updateCommand([],{interactive:false,write:m=>messages.push(m)}),1);assert.match(messages.at(-1),/NPM_UPDATE_CONFIRMATION/);const cli=new URL('../dist/cli.js',import.meta.url);const r=spawnSync(process.execPath,[cli.pathname,'update','0.2.0','--root','/unsupported'],{encoding:'utf8'});assert.notEqual(r.status,0);assert.match(r.stderr,/NPM_UPDATE_ARGUMENT|Use prodero update/);});


test('maintenance confirmation refuses EOF and Ctrl-C without an affirmative answer',async()=>{for(const cancel of ['eof','interrupt']){const input=new PassThrough(),output=new PassThrough();if(cancel==='interrupt'){input.isTTY=true;output.isTTY=true;}const result=terminalConfirmation('Continue? ',input,output);if(cancel==='eof')input.end();else input.write('\u0003');assert.equal(await result,false);input.destroy();output.destroy();}});


test('an alias from prefix A into a separately valid prefix B cannot update B',async t=>{const a=await fixture(t),b=await fixture(t);await fs.rm(path.join(a.prefix,'bin/prodero'));await fs.symlink(path.join(b.root,'bin/prodero'),path.join(a.prefix,'bin/prodero'));await denied(b,'NPM_UPDATE_LAYOUT',{targetVersion:'0.2.0',yes:true},{...b.deps,entryPath:path.join(a.prefix,'bin/prodero')});assert.equal(b.requests.length,0);assert.equal(JSON.parse(await fs.readFile(path.join(b.root,'package.json'),'utf8')).version,'0.1.0');});

test('own subprocess exit with inherited descendant output returns bounded incomplete evidence',async t=>{const f=await fixture(t),source=`const {spawn}=require('node:child_process');const c=spawn(process.execPath,['-e','setTimeout(()=>{},10000)'],{stdio:['ignore',process.stdout,process.stderr]});console.log(c.pid);c.unref();`;let pid;try{const started=Date.now(),result=await f.api.runNpmCommand(process.execPath,['-e',source],{cwd:f.base,env:{},timeout:2000});pid=Number(result.stdout.trim());assert.ok(pid>0);assert.equal(result.exited,true);assert.equal(result.code,0);assert.equal(result.outputIncomplete,true);assert.ok(Date.now()-started<1800,'must not wait for descendant output EOF');}finally{if(pid)try{process.kill(pid,'SIGTERM');}catch{}}});

test('own subprocess timeout records actual direct-child exit and returns non-success',async t=>{const f=await fixture(t),result=await f.api.runNpmCommand(process.execPath,['-e','setInterval(()=>{},10000)'],{cwd:f.base,env:{},timeout:100});assert.equal(result.timedOut,true);assert.equal(result.exited,true);assert.equal(result.signal,'SIGTERM');assert.equal(result.code,null);});

const commit = 'ab'.repeat(20);
const devBuild = {branch:'work/test-channel',commit,runNumber:14};
const devArtifact = {name:'curator-dev',id:87,size_in_bytes:400,expired:false,digest:'sha256:'+'a'.repeat(64)};
function devRequests(build, artifact = devArtifact) {
 return async input => {
  const url = new URL(input);
  assert.equal(url.origin,'https://api.github.com');
  if (url.pathname.endsWith('/actions/workflows/release-gate.yml/runs')) {
   assert.equal(url.searchParams.get('branch'),build.branch);
   assert.equal(url.searchParams.get('status'),'success');
   assert.equal(url.searchParams.get('event'),'push');
   return Response.json({workflow_runs:[{id:65,run_number:build.runNumber,head_branch:build.branch,head_sha:build.commit,
    event:'push',status:'completed',conclusion:'success',head_repository:{full_name:'Prodero/curator'}}]});
  }
  assert.equal(url.pathname,'/repos/Prodero/curator/actions/runs/65/artifacts');
  return Response.json({artifacts:[artifact]});
 };
}

test('GitHub branch can replace a stable package of the same version and persists its commit',async t=>{
 const f=await fixture(t,{version:'0.1.0',proderoDevBuild:devBuild});
 f.deps.request=devRequests(devBuild);
 f.deps.downloadDev=async a=>{assert.equal(a.artifactId,87);return tar(f.entries);};
 const updated=await f.api.runNpmUpdate({devBranch:devBuild.branch,commit,yes:true},f.deps);
 assert.equal(updated.status,'updated');
 assert.match(updated.message,/work\/test-channel/);
 assert.equal(f.messages.find(m=>m.startsWith('Update ')).split('\n')[0],
  'Update @prodero/curator: 0.1.0 (stable) → 0.1.0 (dev: work/test-channel @ abababa)');
 assert.equal((await f.api.runNpmUpdate({},f.deps)).status,'current');
 assert.equal(installs(f).length,1);
});

test('a pin mismatch, expired build, mismatched embedded identity or declined confirmation never installs',async t=>{
 const f=await fixture(t,{version:'0.1.0',proderoDevBuild:devBuild}),opts={devBranch:devBuild.branch};
 f.deps.request=devRequests(devBuild);
 await denied(f,'DEV_UPDATE_CHANGED',{...opts,commit:'f'.repeat(40),yes:true});
 f.deps.request=devRequests(devBuild,{...devArtifact,expired:true});
 await denied(f,'DEV_UPDATE_SOURCE',opts);
 f.deps.request=devRequests(devBuild);
 f.deps.downloadDev=async()=>tar(f.entries.map(([p,b])=>[p,p==='package/package.json'?JSON.stringify(f.installed):b]));
 await denied(f,'DEV_UPDATE_IDENTITY',opts);
 f.deps.downloadDev=async()=>tar(f.entries);
 f.deps.confirm=async()=>false;
 assert.equal((await f.api.runNpmUpdate(opts,f.deps)).status,'cancelled');assert.equal(installs(f).length,0);
});

test('dev preview distinguishes two commits of the same package version before confirmation',async t=>{
 const next={...devBuild,commit:'cd'.repeat(20),runNumber:devBuild.runNumber+1};
 const f=await fixture(t,{version:'0.1.0',proderoDevBuild:next});
 await fs.writeFile(path.join(f.root,'package.json'),JSON.stringify({...f.installed,proderoDevBuild:devBuild}));
 f.deps.request=devRequests(next);
 f.deps.downloadDev=async()=>tar(f.entries);
 f.deps.confirm=async()=>{
  assert.equal(f.messages.find(m=>m.startsWith('Update ')).split('\n')[0],
   'Update @prodero/curator: 0.1.0 (dev: work/test-channel @ abababa) → 0.1.0 (dev: work/test-channel @ cdcdcdc)');
  return false;
 };
 assert.equal((await f.api.runNpmUpdate({},f.deps)).status,'cancelled');
 assert.equal(installs(f).length,0);
});

test('explicit stable switch replaces the same version of a dev build',async t=>{
 const f=await fixture(t,{version:'0.1.0'});
 await fs.writeFile(path.join(f.root,'package.json'),JSON.stringify({...f.installed,proderoDevBuild:devBuild}));
 assert.equal((await f.api.runNpmUpdate({stableChannel:true},f.deps)).status,'updated');
 assert.equal(JSON.parse(await fs.readFile(path.join(f.root,'package.json'))).proderoDevBuild,undefined);
 assert.equal(f.messages.find(m=>m.startsWith('Update ')).split('\n')[0],
  'Update @prodero/curator: 0.1.0 (dev: work/test-channel @ abababa) → 0.1.0 (stable)');
});

test('passive GitHub check reports exact commits and ignores older runs',async()=>{
 const {GitHubDevSource,checkForUpdate,installLatest}=await import('../dist/core/update.js');
 const older={...devBuild,commit:'ab'.repeat(19)+'cd',runNumber:13};
 const current=await checkForUpdate(new GitHubDevSource(devBuild,devRequests(devBuild)),'0.1.0');
 assert.equal(current.status,'current');assert.equal(current.latestCommit,commit);
 const source=new GitHubDevSource(older,devRequests(devBuild));
 const newer=await checkForUpdate(source,'0.1.0');assert.equal(newer.status,'update-available');assert.equal(newer.installedCommit,older.commit);
 assert.equal((await installLatest(source,'0.1.0')).status,'manual-update');
 assert.equal((await checkForUpdate(new GitHubDevSource(devBuild,devRequests(older)),'0.1.0')).status,'unavailable');
});

test('GitHub download verifies the ZIP digest and reads only the named package',async t=>{
 const {downloadDevPackage}=await import('../dist/core/github-dev.js');
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'curator-github-zip-'));
 t.after(()=>fs.rm(temp,{recursive:true,force:true}));
 const source=path.join(temp,'source'),destination=path.join(temp,'download');
 await fs.mkdir(source);await fs.mkdir(destination);
 await fs.writeFile(path.join(source,'curator.tgz'),'exact package bytes');
 const zip=spawnSync('zip',['-q','-','curator.tgz'],{cwd:source});
 assert.equal(zip.status,0);
 // Stand-in for gh api. Reject any host or artifact ID other than the exact selected target.
 const fake=path.join(source,'gh');
 await fs.writeFile(fake,'#!/bin/sh\n[ "$*" = "api --hostname github.com /repos/Prodero/curator/actions/artifacts/87/zip" ] || exit 2\ncat "$(dirname "$0")/fixture.zip"\n',{mode:0o700});
 await fs.writeFile(path.join(source,'fixture.zip'),zip.stdout);
 const before=process.env.PATH;process.env.PATH=source+path.delimiter+before;t.after(()=>{process.env.PATH=before;});
 const artifact={...devBuild,artifactId:87,size:zip.stdout.length,digest:'sha256:'+crypto.createHash('sha256').update(zip.stdout).digest('hex')};
 await assert.rejects(downloadDevPackage({...artifact,digest:'sha256:'+'0'.repeat(64)},destination),/SHA-256/);
 assert.equal((await downloadDevPackage(artifact,destination)).toString(),'exact package bytes');
});

async function fixtureWithManagedTarget(t){
 const f=await fixture(t),home=path.join(f.base,'isolated-user');
 const {packageFixture}=await import('./helpers/public-runtime.mjs');
 const {machineIntegrations}=await import('../dist/hosts/manager.js');
 await fs.mkdir(path.join(home,'.codex'),{recursive:true});
 await fs.writeFile(path.join(home,'.codex/config.toml'),'# Keep this Codex setting exactly.\nmodel = "fixture"\n');
 await fs.writeFile(path.join(home,'.codex/AGENTS.md'),'Before managed block.\n');
 await fs.writeFile(path.join(home,'.claude.json'),'{ "privateOther": true, "mcpServers": { "other": { "custom" : 8 } }, "after": 123 }\n');
 const env={HOME:home,PATH:'/usr/bin:/bin',NODE_OPTIONS:'--synthetic-must-not-inherit'};
 const hostOpts={home,env,entryPoint:path.join(f.root,'dist/cli.js')};
 await fs.mkdir(path.join(f.root,'dist/hosts'),{recursive:true});
 await fs.writeFile(path.join(f.root,'dist/cli.js'),'// old installed CLI');
 await fs.writeFile(path.join(f.root,'dist/hosts/runtime.js'),'// old runtime');
 assert.equal((await machineIntegrations('install','all',hostOpts)).ok,true);
 const codex=path.join(home,'.codex/config.toml'),launcher=path.join(home,'.codex/AGENTS.md'),claude=path.join(home,'.claude.json');
 const receipt=host=>path.join(home,'.local/state/prodero/host-integrations',host,'receipt.json');
 const oldCodex=JSON.parse(await fs.readFile(receipt('codex'),'utf8'));
 delete oldCodex.entry.env_vars;
 const previous=oldCodex.mcpBlock;
 oldCodex.mcpBlock=previous.replace(/^env_vars = .*\n/m,'');
 oldCodex.installedConfig=oldCodex.installedConfig.replace(previous,oldCodex.mcpBlock);
 await fs.writeFile(codex,oldCodex.installedConfig+'\n[extra]\nkeep = true\n');
 await fs.writeFile(receipt('codex'),JSON.stringify(oldCodex));
 const oldClaude=JSON.parse(await fs.readFile(receipt('claude'),'utf8'));
 const oldLaunch=oldClaude.launcher.replace('immediately call','invoke');
 oldClaude.installedLauncher=oldClaude.installedLauncher.replace(oldClaude.launcher,oldLaunch);
 oldClaude.launcher=oldLaunch;
 await fs.writeFile(oldClaude.launcherPath,oldClaude.installedLauncher);
 await fs.writeFile(receipt('claude'),JSON.stringify(oldClaude));

 const helper='dist/hosts/update-managed.js';
 f.artifact=tar([...f.entries,['package/'+helper,await fs.readFile(new URL('../dist/hosts/update-managed.js',import.meta.url))]]);
 const baseRun=f.deps.run;
 f.deps.hostEnvironment=env;
 f.deps.run=async(node,args,opts)=>{
  if(args[0]===path.join(f.root,helper)){
   f.calls.push({nodePath:node,args,options:opts});
   assert.equal(opts.env.NODE_OPTIONS,undefined);
   assert.equal(opts.env.HOME,home);
   return f.api.runNpmCommand(process.execPath,args,opts);
  }
  const result=await baseRun(node,args,opts);
  if(args[1]==='install'&&result.code===0){
   await packageFixture(f.root,{full:true});
   await fs.writeFile(path.join(f.root,'package.json'),JSON.stringify(f.packageTarget));
  }
  return result;
 };
 return {...f,home,codex,claude,launcher,receipt,helper:path.join(f.root,helper),expectedCodex:oldCodex.installedConfig+'\n[extra]\nkeep = true\n',hostOpts,packageFixture};
}

test('updater refreshes old owned registrations through the verified package and Codex gets card routes',async t=>{
 const f=await fixtureWithManagedTarget(t);
 await fs.appendFile(f.launcher,'\nCustom user instructions stay.\n');
 const claudeBefore=await fs.readFile(f.claude,'utf8');
 const result=await f.api.runNpmUpdate({targetVersion:'0.2.0'},f.deps);
 assert.equal(result.status,'updated');
 assert.match(result.message,/Updated managed integration: Codex, Claude Code/);
 assert.equal(await fs.readFile(f.codex,'utf8'),f.expectedCodex.replace('args = ["mcp"]\n','args = ["mcp"]\nenv_vars = ["CODEX_INTERNAL_ORIGINATOR_OVERRIDE"]\n'));
 assert.equal(await fs.readFile(f.claude,'utf8'),claudeBefore);
 assert.match(await fs.readFile(f.launcher,'utf8'),/Custom user instructions stay/);
 assert.match(await fs.readFile(path.join(f.home,'.claude/CLAUDE.md'),'utf8'),/immediately call/);
 assert.equal((await fs.stat(path.join(f.home,'.local/state/prodero/host-integrations/codex'))).isDirectory(),true);
 const backups=(await fs.readdir(path.dirname(f.receipt('codex')))).filter(x=>x.startsWith('backup-'));
 assert.equal(backups.length,2);
 for(const name of backups)assert.equal((await fs.stat(path.join(path.dirname(f.receipt('codex')),name))).mode&0o777,0o600);

 const {Client}=await import('@modelcontextprotocol/sdk/client/index.js');
 const {StdioClientTransport}=await import('@modelcontextprotocol/sdk/client/stdio.js');
 const root=path.join(f.base,'isolated-project');
 await fs.mkdir(root);
 const client=new Client({name:'codex-mcp-client',version:'1'});
 const marker=JSON.parse((await fs.readFile(f.codex,'utf8')).match(/^env_vars = (.*)$/m)[1])[0];
 const launch=new StdioClientTransport({command:process.execPath,args:[path.join(f.root,'bin/prodero'),'mcp','--root',root],
  env:{HOME:f.home,PATH:'/usr/bin:/bin',[marker]:'Codex Desktop'},stderr:'pipe'});
 try {
  await client.connect(launch);
  const open=(await client.listTools()).tools.find(x=>x.name==='prodero_open');
  assert.equal(open._meta?.ui?.resourceUri,'ui://prodero/status.html');
 }finally{await client.close();}
});

test('same-package retry refreshes only after confirmation and preserves a manually changed host',async t=>{
 const f=await fixtureWithManagedTarget(t);
 await f.packageFixture(f.root,{full:true});
 await fs.writeFile(path.join(f.root,'package.json'),JSON.stringify(f.packageTarget));
 const changed=f.expectedCodex.replace('args = ["mcp"]','args = ["mcp", "--manual"]');
 await fs.writeFile(f.codex,changed);
 const refused=await f.api.runNpmUpdate({}, {...f.deps,confirm:async()=>false});
 assert.equal(refused.status,'cancelled');
 assert.equal(f.calls.filter(x=>x.args[0]===f.helper&&x.args[1]==='apply').length,0);
 const result=await f.api.runNpmUpdate({},f.deps);
 assert.equal(result.status,'partial');
 assert.equal(result.installedVersion,'0.2.0');
 assert.match(result.message,/Updated managed integration: Claude Code/);
 assert.match(result.message,/Codex integration left unchanged/);
 assert.doesNotMatch(result.message,/--manual/);
 assert.equal(await fs.readFile(f.codex,'utf8'),changed);
 assert.equal(installs(f).length,0);
});
