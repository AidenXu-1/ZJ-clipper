import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {loadModules} from './bundle.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const u=await loadModules(root,['./utils/images','./utils/frontmatter','./utils/types','./utils/rest']);
const cfg={baseUrl:'http://test.invalid',apiKey:'test-only'};
test('同名文章的不同图片不会改掉旧笔记的附件',async()=>{
 const files=new Map();let payload='first';
 globalThis.chrome={runtime:{sendMessage:async()=>({ok:true,base64:Buffer.from(payload).toString('base64'),mime:'image/png'})}};
 globalThis.fetch=async(url,o={})=>{if(o.method==='PUT'){files.set(url,Buffer.from(o.body));return new Response('',{status:200});}return files.has(url)?new Response(files.get(url),{status:200}):new Response('',{status:404});};
 const a=await u.processNoteImages('![配图](https://example.org/a.png)','同名文章','附件',cfg);
 payload='second';const b=await u.processNoteImages('![配图](https://example.org/b.png)','同名文章','附件',cfg);
 assert.equal(files.size,2);assert.notEqual(a.note,b.note);assert.equal([...files.values()][0].toString(),'first');
});
test('41 张图片应全部保存，不能把第 41 张藏起来',async()=>{
 globalThis.chrome={runtime:{sendMessage:async()=>({ok:true,base64:'aW1hZ2U=',mime:'image/png'})}};
 // All 41 attachment paths are new in this isolated vault.
 globalThis.fetch=async(_url, options={})=>new Response('',{status:options.method==='PUT'?200:404});
 const r=await u.processNoteImages(Array.from({length:41},(_,i)=>`![图](https://example.org/${i}.png)`).join('\n'),'长文','附件',cfg);
 assert.equal(r.total,41);assert.equal(r.saved,41);assert.doesNotMatch(r.note,/https:\/\/example/);
});

test('备用文件名下已有另一张图片时也不能覆盖', async () => {
 const originalFetch = globalThis.fetch;
 let writes = 0;
 globalThis.fetch = async (_url, options) => {
   if (options.method === 'PUT') writes++;
   return new Response(new Uint8Array([1]), { status: 200 });
 };
 try {
   await assert.rejects(u.putImageSafely(cfg, 'folder/photo.png', new Uint8Array([2]), 'image/png'), /同名图片已存在/);
   assert.equal(writes, 0);
 } finally {
   globalThis.fetch = originalFetch;
 }
});

test('不同标签页同时写同名附件时，各自保留正确的图片', async () => {
 const files = new Map();
 const firstBytes = new Uint8Array([1, 2, 3]);
 const secondBytes = new Uint8Array([4, 5, 6]);
 const originalFetch = globalThis.fetch;
 let enteredFirstWrite;
 let finishFirstWrite;
 const firstWrite = new Promise(resolve => { enteredFirstWrite = resolve; });
 const gate = new Promise(resolve => { finishFirstWrite = resolve; });
 globalThis.fetch = async (url, options = {}) => {
   if (options.method !== 'PUT') {
     const current = files.get(url);
     return current ? new Response(current, { status: 200 }) : new Response('', { status: 404 });
   }
   if (options.body[0] === firstBytes[0]) {
     enteredFirstWrite();
     await gate;
   }
   files.set(url, new Uint8Array(options.body));
   return new Response('', { status: 200 });
 };
 const path = 'attachments/shared.png';
 const first = u.putImageSafely(cfg, path, firstBytes, 'image/png');
 try {
   await firstWrite;
   const second = u.putImageSafely(cfg, path, secondBytes, 'image/png');
   await new Promise(resolve => setImmediate(resolve));
   finishFirstWrite();
   const [firstPath, secondPath] = await Promise.all([first, second]);
   assert.notEqual(firstPath, secondPath);
   assert.deepEqual(files.get(cfg.baseUrl + '/vault/' + firstPath), firstBytes);
   assert.deepEqual(files.get(cfg.baseUrl + '/vault/' + secondPath), secondBytes);
   assert.equal(await u.putImageSafely(cfg, path, secondBytes, 'image/png'), secondPath);
   assert.equal(files.size, 2);
 } finally {
   finishFirstWrite();
   globalThis.fetch = originalFetch;
 }
});

test('Obsidian 接口超时时返回清楚的结果', async () => {
 const originalFetch = globalThis.fetch;
 const originalTimeout = AbortSignal.timeout;
 const deadlines = [];
 AbortSignal.timeout = ms => {
   deadlines.push(ms);
   return AbortSignal.abort(new DOMException('Timed out', 'TimeoutError'));
 };
 globalThis.fetch = async (_url, options = {}) => {
   assert.ok(options.signal instanceof AbortSignal);
   options.signal.throwIfAborted();
 };
 try {
   await assert.rejects(u.saveViaRest(cfg, 'folder/note', '正文'), /超时/);
   assert.equal(await u.fileExists(cfg, 'folder/note'), false);
   await assert.rejects(u.putImageSafely(cfg, 'folder/photo.png', new Uint8Array([1]), 'image/png'), /超时/);
   assert.match((await u.testRest(cfg)).msg, /超时/);
   assert.equal(deadlines.length, 4);
   assert.ok(deadlines.every(ms => ms > 0 && ms <= 30_000));
 } finally {
   globalThis.fetch = originalFetch;
   AbortSignal.timeout = originalTimeout;
 }
});
