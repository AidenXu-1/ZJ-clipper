import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { loadModules } from './bundle.mjs';
import { formatResults } from './format-fixture.mjs';
import { formatProtection } from './format-protection.mjs';
const root = process.cwd();
const u = await loadModules(root, ['./utils/clip-save','./utils/save-jobs','./utils/types']);
const fixture = JSON.parse(await readFile('tests/fixtures/feishu-format.json','utf8'));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lXcAAAAASUVORK5CYII=', 'base64');
const page = { ...fixture, contentMarkdown:fixture.body, inlineImages:[{url:'blob:https://example.feishu.cn/board-fixture',base64:png.toString('base64'),mime:'image/png'}] };
const profile = { id:'test',vaultName:'独立测试库',saveMethod:'rest',restBaseUrl:'http://fixture.invalid:27123',restApiKey:'fixture-key',defaultFolder:'剪藏' };
const input = { page, settings:{...u.DEFAULT_SETTINGS}, profile, props:fixture, body:fixture.body, clipFolder:'剪藏/飞书排版对照',filename:fixture.title,saveImagesLocal:true };

// The production background pipeline must preserve the existing frozen output, not a newly generated golden.
test('后台保存实际输出保持原有飞书排版和图片字节', async () => {
 const expected = JSON.parse(await readFile('tests/fixtures/feishu-format-expected.json','utf8'))[0];
 const writes=[]; const real=globalThis.fetch;
 globalThis.fetch=async (url,o={})=> {
   if(String(url).startsWith(profile.restBaseUrl)) {
     if(o.method !== 'PUT') return new Response('',{status:404});
     writes.push({url,contentType:o.headers['Content-Type'],content:typeof o.body==='string'?o.body:Buffer.from(o.body).toString('base64')}); return new Response('',{status:200});
   }
   return new Response(png,{headers:{'content-type':'image/png'}});
 };
 try {
   const result=await u.runClipSave(input,()=>{},()=>assert.fail('REST 不应调用外部链接'));
   assert.equal(result.kind,'success');
   const note=writes.at(-1);assert.equal(note.content,expected.note);
   assert.deepEqual(writes.slice(0,-1),expected.writes);
 } finally { globalThis.fetch=real; }
});
test('本机保存失败不会显示成功或生成打开回执', async()=>{
 const real=globalThis.fetch;globalThis.fetch=async()=>{throw Error('offline')};
 try {await assert.rejects(u.runClipSave({...input,body:'只有正文'},()=>{},async()=>{}),/无法连接/);}
 finally {globalThis.fetch=real;}
});
test('图片失败时保存正文并报告真实缺失数量', async()=>{
 const real=globalThis.fetch;
 globalThis.fetch=async(url,o={})=>String(url).startsWith(profile.restBaseUrl)?new Response('',{status:o.method==='PUT'?200:404}):new Response('',{status:403});
 try {const r=await u.runClipSave({...input,body:'正文\n\n![x](https://example.com/private.png)'},()=>{},async()=>{});assert.equal(r.kind,'partial');assert.match(r.text,/0\/1/);}
 finally {globalThis.fetch=real;}
});
test('链接方式只报告已发送，不谎称已写入',async()=>{
 let uri;const r=await u.runClipSave({...input,body:'正文',profile:{...profile,saveMethod:'uri'}},()=>{},async value=>{uri=value;});
 assert.match(uri,/^obsidian:\/\/new/);assert.equal(r.kind,'info');
});
test('空内容和未配置飞书不能假保存成功',async()=>{
 await assert.rejects(u.runClipSave({...input,body:' '},()=>{},async()=>{}),/正文/);
 await assert.rejects(u.runClipSave({...input,profile:{...profile,saveMethod:'feishu'}},()=>{},async()=>{}),/App ID/);
});
test('关闭弹窗后后台任务继续并留存结果，重复点击只启动一次',async()=>{
 const store={};let listener, writes=0, release;
 const gate=new Promise(r=>release=r);
 globalThis.chrome={runtime:{id:'extension-test',getURL:p=>'chrome-extension://extension-test/'+p,onMessage:{addListener:fn=>listener=fn},getPlatformInfo:async()=>({})},storage:{session:{get:async key=>({[key]:store[key]}),set:async patch=>Object.assign(store,structuredClone(patch))}},tabs:{onRemoved:{addListener(){}}}};
 u.installSaveJobs(async()=>{writes++;await gate;});
 const send=msg=>new Promise(resolve=>listener(msg,{id:'extension-test',url:'chrome-extension://extension-test/popup.html'},resolve));
 const msg={type:'ZHAOJI_CLIPPER_START_JOB',tabId:1,sourceUrl:page.url,signature:'current-draft',input:{...input,body:'正文',profile:{...profile,saveMethod:'uri'}}};
 const started=await send(msg);assert.equal(started.job.state,'running');
 const duplicate=await send(msg);assert.equal(duplicate.job.id,started.job.id);assert.equal(writes,1);
 release(); await new Promise(r=>setTimeout(r,20));
 const restored=await send({type:'ZHAOJI_CLIPPER_GET_JOB',tabId:1,sourceUrl:page.url});
 assert.equal(restored.job.state,'finished');assert.match(restored.job.result.uri,/^obsidian:/);
 assert.equal(JSON.stringify(store).includes('fixture-key'),false);
});
test('网站脚本不能要求后台写入仓库',async()=>{
 let listener;globalThis.chrome={runtime:{id:'ext',getURL:()=> 'chrome-extension://ext/',onMessage:{addListener:fn=>listener=fn}},tabs:{onRemoved:{addListener(){}}}};
 u.installSaveJobs(async()=>assert.fail('不应执行'));
 const r=await new Promise(resolve=>listener({type:'ZHAOJI_CLIPPER_START_JOB'},{id:'ext',tab:{id:3},url:'https://example.com'},resolve));assert.equal(r.ok,false);
});
test('另一篇文章或另一个目标不能复用正在保存的回执，关闭标签页后清理草稿', async () => {
 const draftKey = 'clipper-draft:1:' + page.url;
 const otherDraft = 'clipper-draft:2:' + page.url;
 const store = { [draftKey]: {}, [otherDraft]: {} };
 let listener;
 let closeTab;
 let release;
 let removed;
 const gate = new Promise(resolve => { release = resolve; });
 const cleaned = new Promise(resolve => { removed = resolve; });
 globalThis.chrome = {
   runtime: {
     id: 'extension-test', getURL: p => 'chrome-extension://extension-test/' + p,
     onMessage: { addListener: fn => { listener = fn; } }, getPlatformInfo: async () => ({}),
   },
   storage: { session: {
     get: async key => key === null ? { ...store } : { [key]: store[key] },
     set: async patch => Object.assign(store, structuredClone(patch)),
     remove: async keys => { for (const key of keys) delete store[key]; removed(); },
   } },
   tabs: { onRemoved: { addListener: fn => { closeTab = fn; } } },
 };
 u.installSaveJobs(async () => { await gate; });
 const send = msg => new Promise(resolve => listener(msg, {
   id: 'extension-test', url: 'chrome-extension://extension-test/popup.html',
 }, resolve));
 const msg = {
   type: 'ZHAOJI_CLIPPER_START_JOB', tabId: 1, sourceUrl: page.url, signature: 'current-draft',
   input: { ...input, body: '正文', profile: { ...profile, saveMethod: 'uri' } },
 };
 try {
   assert.equal((await send(msg)).ok, true);
   const newPage = { ...page, url: page.url + '/another-article' };
   const other = await send({ ...msg, sourceUrl: newPage.url, input: { ...msg.input, page: newPage } });
   assert.equal(other.ok, false);
   const otherTarget = await send({ ...msg, input: { ...msg.input, profile: { ...profile, saveMethod: 'feishu' } } });
   assert.equal(otherTarget.ok, false);
   closeTab(1);
   release();
   const result = await Promise.race([cleaned.then(() => true), new Promise(resolve => setTimeout(() => resolve(false), 100))]);
   assert.equal(result, true);
   assert.equal(store[draftKey], undefined);
   assert.equal(store['clipper-save:1'], undefined);
   assert.ok(otherDraft in store);
 } finally {
   release();
 }
});
test('后台被浏览器终止后明确报中断，保留人工核对提示',async()=>{
 let listener;const old={id:'old',tabId:2,sourceUrl:page.url,state:'running'};
 globalThis.chrome={runtime:{id:'ext',getURL:()=> 'chrome-extension://ext/',onMessage:{addListener:fn=>listener=fn}},storage:{session:{get:async()=>({'clipper-save:2':old}),set:async()=>{}}},tabs:{onRemoved:{addListener(){}}}};
 u.installSaveJobs(async()=>{});
 const r=await new Promise(resolve=>listener({type:'ZHAOJI_CLIPPER_GET_JOB',tabId:2,sourceUrl:page.url},{id:'ext',url:'chrome-extension://ext/popup.html'},resolve));assert.equal(r.job.state,'error');assert.match(r.job.message,/检查目标/);
});
const hashes=await formatProtection();
for(const [file,hash] of Object.entries(hashes)) {
 if (['utils/images.ts','utils/rest.ts','entrypoints/background.ts'].includes(file)) continue;
 test('核对格式保护：'+file,async()=>assert.equal(createHash('sha256').update(await readFile(file)).digest('hex'),hash));
}
test('原四种飞书图片排版样本逐字节一致',async()=>{
 const expected=JSON.parse(await readFile('tests/fixtures/feishu-format-expected.json','utf8'));
 assert.deepEqual(await formatResults(root),expected);
});
test('字数不把图片编码和网址当成正文',async()=>{
 const {countDraftCharacters}=await loadModules(root,['./entrypoints/popup/feedback']);
 assert.equal(countDraftCharacters('正文 ![画板](data:image/png;base64,'+'A'.repeat(10000)+') [说明](https://example.com/very-long-url)'),6);
});

const feedback=await loadModules(root,['./entrypoints/popup/feedback']);
test('大型草稿的保存回执标识保持短小，编辑后会更新', async () => {
 const draft = '长表格正文'.repeat(1_000_000);
 const signature = await feedback.fingerprintDraft(draft);
 assert.match(signature, /^[a-f0-9]{64}$/);
 assert.equal(await feedback.fingerprintDraft(draft), signature);
 assert.notEqual(await feedback.fingerprintDraft(draft + '改'), signature);
});
test('未全部下载的图片不能显示为完整成功',()=>{
 const r=feedback.restSaveFeedback({saved:1,total:2,lastError:'HTTP 403'},true);
 assert.equal(r.kind,'partial');assert.match(r.text,/正文已保存/);assert.match(r.text,/1\/2/);assert.match(r.text,/HTTP 403/);
});
test('全部图片失败仍保留实际数量与原因',()=>{
 const r=feedback.restSaveFeedback({saved:0,total:2,lastError:'未登录'},false);
 assert.equal(r.kind,'partial');assert.match(r.text,/0\/2/);assert.match(r.text,/未登录/);
});
test('全部图片成功时保留图片数量',()=>{
 const r=feedback.restSaveFeedback({saved:2,total:2,lastError:''},true);
 assert.equal(r.kind,'success');assert.match(r.text,/2\/2/);
});
test('无图片的正文能正常报告成功',()=>assert.equal(feedback.restSaveFeedback({saved:0,total:0,lastError:''},true).kind,'success'));
test('后台明确失败时把原因传给用户',()=>assert.throws(()=>feedback.assertBackgroundSaved({ok:false,error:'无法打开 Obsidian'}),/无法打开 Obsidian/));
test('后台没有回执时不能报成功',()=>{for(const r of [null,undefined,{},false,{ok:'true'}])assert.throws(()=>feedback.assertBackgroundSaved(r),/未收到保存结果/);});
test('后台明确接受请求才继续显示协议已发送',()=>assert.doesNotThrow(()=>feedback.assertBackgroundSaved({ok:true})));
test('字数按当前正文计算，忽略空白并正确处理表情',()=>assert.equal(feedback.countDraftCharacters('你 好\n世界 😀'),5));
test('空正文的当前字数为零',()=>assert.equal(feedback.countDraftCharacters(' \n\t '),0));
