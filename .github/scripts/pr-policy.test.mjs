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
test('file cap is greater than 50',()=>{assert.equal(classify(pr(50),Array.from({length:50},(_,i)=>'src/file-'+i+'.js')).lane,'code');assert.equal(classify(pr(51),Array.from({length:51},(_,i)=>'docs/file-'+i+'.md')).lane,'oversize')});
test('changed line cap is greater than 2000',()=>assert.equal(classify(pr(1,2001,0),['a.js']).lane,'oversize'));
test('commit cap is greater than 20',()=>assert.equal(classify(pr(1,1,0,21),['a.js']).lane,'oversize'));
test('no silent size override',()=>assert.equal(classify(pr(1,3000,0,1,{labels:[{name:'ci:oversize-approved'}]}),['a.js']).lane,'oversize'));
test('explicit label and justification override',()=>assert.equal(classify(pr(1,3000,0,1,{labels:[{name:'ci:oversize-approved'}],body:'OVERSIZE-JUSTIFICATION: generated dependency update with review'}),['a.js']).lane,'code'));
test('missing file page fails closed',()=>assert.throws(()=>classify(pr(2),['README.md']),/incomplete/));
test('an empty diff admits docs but inconsistent empty-file statistics fail closed',()=>{
  assert.equal(classify(pr(0,0,0,1),[]).lane,'docs');
  assert.throws(()=>classify(pr(1),[]),/missing PR\/file data/);
  assert.throws(()=>classify(pr(0,0,0,0),[]),/incomplete/);
  for(const [additions,deletions] of [[1,0],[0,1],[1,1]]){
    assert.throws(()=>classify(pr(0,additions,deletions,1),[]),/incomplete/,
      `zero files with +${additions}/-${deletions} must fail closed`);
  }
});
test('nested skill definitions and generated markdown remain code',()=>{
  for (const path of ['docs/SKILL.md','docs/foo/SKILL.md','wiki/SKILL.md','docs/generated-index.md','docs/generated/guide.md','wiki/auto-generated/guide.md','docs/index.md','wiki/manifest.md','docs/build/readme.md']) assert.equal(isDocs(path),false,path);
});
test('missing, null, fractional, negative and string PR statistics fail closed',()=>{
  for(const key of ['changed_files','additions','deletions','commits']){
    for(const value of [null,undefined,-1,1.5,'1']) assert.throws(()=>classify({...pr(),[key]:value},['README.md']),/incomplete/,key+':'+value);
  }
  assert.throws(()=>classify(pr(1,0,0,0),['README.md']),/incomplete/);
});
test('duplicate file pagination fails closed',()=>assert.throws(()=>classify(pr(2),['docs/a.md','docs/a.md']),/repeated/));
test('exact changed line and commit limits remain admitted',()=>{
  assert.equal(classify(pr(1,2000,0,20),['README.md']).lane,'docs');
  assert.equal(classify(pr(1,2001,0,20),['README.md']).lane,'oversize');
  assert.equal(classify(pr(1,2000,0,21),['README.md']).lane,'oversize');
});
test('an oversize approval requires both a maintainer label and a substantive justification',()=>{
  const labeled={labels:[{name:'ci:oversize-approved'}]};
  assert.equal(classify(pr(1,2001,0,1,labeled),['README.md']).lane,'oversize');
  assert.equal(classify(pr(1,2001,0,1,{...labeled,body:'OVERSIZE-JUSTIFICATION: too short'}),['README.md']).lane,'oversize');
  assert.equal(classify(pr(1,2001,0,1,{...labeled,body:'OVERSIZE-JUSTIFICATION: planned generated update explicitly approved'}),['README.md']).lane,'docs');
});
test('missing labels fail closed, not implicitly approved',()=>assert.throws(()=>classify({...pr(),labels:null},['README.md']),/labels/));
