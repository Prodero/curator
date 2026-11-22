import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {createServer} from '../dist/server.js';
import {isDesktopChat} from '../dist/desktop-presentation.js';

const html = {extensions:{'io.modelcontextprotocol/ui':{mimeTypes:['text/html;profile=mcp-app']}}};
const nativeMac = {'openai/userAgent':'ChatGPT/1.2026.42 (Mac OS X 15.1; arm64)'};
const phone = {'openai/userAgent':'ChatGPT/1.2026.42 (iOS 19; iPhone)'};
const key = 'presentation.graphics';

test('generic protocol capability, desktop OS and shared Codex client name never identify the UI',()=>{
  const client = {name:'codex-mcp-client',version:'1'};
  assert.equal(isDesktopChat(client,undefined,true),true);
  assert.equal(isDesktopChat(client,phone,true),false);
  assert.equal(isDesktopChat(client,undefined,false),false);
  assert.equal(isDesktopChat({name:'claude-code',version:'1'},undefined,true),false);
  assert.equal(isDesktopChat({name:'ChatGPT',version:'1'},nativeMac),true);
  assert.equal(isDesktopChat({name:'ChatGPT',version:'1'},{'openai/userAgent':'Mozilla/5.0 (Macintosh; Intel Mac OS X)'}),false);
});

for(const [name,capabilities,desktop] of [
  ['Codex Desktop',{},true],['ChatGPT Desktop',{},true],['codex-mcp-client',html,false],
  ['ChatGPT',html,false],['claude-desktop',html,false],['unknown',html,false]
]) test(`${name} receives text and its own desktop settings`, async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'curator-presentation-'));
  const server=createServer({projectRoot:root}),client=new Client({name,version:'1'},{capabilities});
  const [a,b]=InMemoryTransport.createLinkedPair();await server.connect(b);await client.connect(a);
  t.after(async()=>{await client.close();await server.close();await fs.rm(root,{recursive:true,force:true});});
  const call=(name,args={},_meta)=>client.callTool({name,arguments:args,_meta});
  const catalog=async()=> (await client.listTools()).tools;
  const attached=async()=>Boolean((await catalog()).find(t=>t.name==='prodero_open')._meta?.ui?.resourceUri);
  await call('prodero_initialize');
  const shared=await fs.readFile(path.join(root,'.prodero/config.json'));
  const settings=(await call('prodero_config_get')).structuredContent.projectSettings;
  assert.equal(settings.settings.some(s=>s.key===key),desktop);
  assert.equal((await catalog()).find(t=>t.name==='prodero_config_set').inputSchema.properties.key.enum.includes(key),desktop);
  assert.equal(await attached(),desktop);
  const plugin=(await catalog()).find(t=>t.name==='prodero_plugin_migrate_ai_studio');
  assert.equal(Boolean(plugin._meta?.ui?.resourceUri),desktop);
  assert.equal((await call(plugin.name,{action:'detect'})).structuredContent.presentation.graphics,desktop);
  const open=await call('prodero_open');
  assert.equal(open.structuredContent.presentation.graphics,desktop);
  assert.equal(open.content[0].text,open.structuredContent.presentation.text);
  if(desktop){
    assert.equal(open.content[0].text,(await call('prodero_text')).content[0].text);
    const ready=await call('prodero_prepare',{task:'Inspect desktop text and card'});
    assert.ok(ready.structuredContent.presentation.card);assert.match(ready.content[0].text,/Context Ready/);
    const closed=await call('prodero_session_close',{sessionId:ready.structuredContent.result.session.id});
    assert.ok(closed.structuredContent.presentation.card);assert.match(closed.content[0].text,/Session closed/);
    assert.ok(!(await call('prodero_config_set',{key,value:false})).isError);
    assert.equal(await attached(),false);
    assert.equal((await call('prodero_open',{presentation:'ui'})).structuredContent.presentation.graphics,false);
    assert.ok(!(await call('prodero_config_set',{key,reset:true})).isError);
    assert.equal(await attached(),true);
    assert.equal((await call('prodero_open',{},phone)).structuredContent.presentation.graphics,false);
  } else {
    for(const args of [{key,value:true},{key,value:false},{key,reset:true}]) assert.equal((await call('prodero_config_set',args)).isError,true);
    if(name==='ChatGPT'){
      const native=await call('prodero_config_get',{},nativeMac);
      assert.equal(native.structuredContent.projectSettings.presentation.graphics,true);
      assert.equal(await attached(),true);
      assert.equal((await call('prodero_open',{},phone)).structuredContent.presentation.graphics,false);
      assert.equal(await attached(),false);
    }
    await assert.rejects(fs.access(path.join(root,'.prodero/local/preferences.json')),{code:'ENOENT'});
  }
  assert.deepEqual(await fs.readFile(path.join(root,'.prodero/config.json')),shared);
});
