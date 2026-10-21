import test from 'node:test';
import assert from 'node:assert/strict';
import {classify,isDocs} from './pr-policy.mjs';
const pr=(n=1,add=8,del=2,commits=1,more={})=>({changed_files:n,additions:add,deletions:del,commits,body:'',labels:[],...more});
test('docs allowlist excludes code, skills and generated indexes',()=>{
  for(const f of ['README.md','docs/PRODUCT-VISION.md','wiki/Guide.md']) assert.equal(isDocs(f),true,f);
  for(const f of ['chatgpt-skills/x/SKILL.md','docs/graph/agent-graph.md','docs/COMMANDER-DOCS-INDEX.md','wiki/Agent-Graph.md','.github/workflows/ci.yml','package.json','docs/test.py','docs/example.mdx']) assert.equal(isDocs(f),false,f);
});
test('docs-only passes without full CI',()=>assert.equal(classify(pr(2),['README.md','docs/a.md']).lane,'docs'));
test('mixed docs plus lockfile requires full CI',()=>assert.equal(classify(pr(2),['README.md','package-lock.json']).lane,'code'));
test('SKILL.md is product code',()=>assert.equal(classify(pr(),['chatgpt-skills/test/SKILL.md']).lane,'code'));
test('file cap is greater than 50',()=>{assert.equal(classify(pr(50),Array(50).fill('a.js')).lane,'code');assert.equal(classify(pr(51),Array(51).fill('docs/a.md')).lane,'oversize')});
test('changed line cap is greater than 2000',()=>assert.equal(classify(pr(1,2001,0),['a.js']).lane,'oversize'));
test('commit cap is greater than 20',()=>assert.equal(classify(pr(1,1,0,21),['a.js']).lane,'oversize'));
test('no silent size override',()=>assert.equal(classify(pr(1,3000,0,1,{labels:[{name:'ci:oversize-approved'}]}),['a.js']).lane,'oversize'));
test('explicit label and justification override',()=>assert.equal(classify(pr(1,3000,0,1,{labels:[{name:'ci:oversize-approved'}],body:'OVERSIZE-JUSTIFICATION: generated dependency update with review'}),['a.js']).lane,'code'));
test('missing file page fails closed',()=>assert.throws(()=>classify(pr(2),['README.md']),/incomplete/));
