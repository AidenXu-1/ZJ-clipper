import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadModules } from './bundle.mjs';
import { formatResults } from './format-fixture.mjs';
import { formatProtection } from './format-protection.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const feedback=await loadModules(root,['./entrypoints/popup/feedback']);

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
const protection=await formatProtection();
// These transport modules are covered by output and background-task behavior tests.
for(const [file,hash]of Object.entries(protection).filter(([file])=>!['utils/images.ts','utils/rest.ts','entrypoints/background.ts'].includes(file)))test('格式保护：'+file,async()=>assert.equal(createHash('sha256').update(await readFile(path.join(root,file))).digest('hex'),hash));
test('飞书格式样本的正文、图片字节、位置和宽度与修改前完全一致',async()=>{
 const expected=JSON.parse(await readFile(new URL('./fixtures/feishu-format-expected.json',import.meta.url),'utf8'));
 assert.deepEqual(await formatResults(root),expected);
});
