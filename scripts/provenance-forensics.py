#!/usr/bin/env python3
"""Reproducible conservative source-line comparison against pinned donor.
Counts exact unchanged multi-line blocks, not semantic/API equivalence.
"""
from pathlib import Path
from collections import defaultdict
import difflib, hashlib, json, re
root = Path(__file__).resolve().parent.parent
donor = root / 'vendor/upstream-desktop-commander/src'
source_extensions = {'.js','.mjs','.cjs','.ts','.tsx','.rs'}
files = sorted(p for base in [root/'packages',root/'crates'] for p in base.rglob('*') if p.is_file() and p.suffix in source_extensions and '/src/' in str(p.relative_to(root)))
donors = sorted(p for p in donor.rglob('*') if p.is_file() and p.suffix in source_extensions)
def rel(p): return p.relative_to(root).as_posix()
def lines(p): return p.read_text(encoding='utf-8', errors='replace').splitlines()
def code(s): return bool(s.strip()) and s.strip() not in {'{','}','};',');','(',')','[',']',',',';'}
def blocks(a,b):
    sm=difflib.SequenceMatcher(None,a,b,autojunk=False)
    return [(z.a,z.b,z.size) for z in sm.get_matching_blocks() if z.size>=3 and sum(len(x.strip()) for x in a[z.a:z.a+z.size] if code(x))>=75]
# Relative-path match is strong evidence; cross-file hashes find moved >=7-line blocks.
by_relative={p.relative_to(donor).as_posix():p for p in donors}
unique_donors=defaultdict(list)
for p in donors:
    content=lines(p)
    for i in range(len(content)-6):
        chunk=content[i:i+7]
        if sum(code(z) for z in chunk)>=5 and sum(len(z.strip()) for z in chunk)>=140:
            unique_donors[hashlib.sha256('\n'.join(chunk).encode()).hexdigest()].append((rel(p),i+1))
results=[]
for p in files:
    original=lines(p)
    relative=rel(p)
    match_path=relative.split('/src/',1)[1]
    partner=by_relative.get(match_path) if relative.startswith('packages/mcp-compat/src/') else None
    same_blocks=blocks(original, lines(partner)) if partner else []
    copied={i for a,b,n in same_blocks for i in range(a,a+n) if code(original[i])}
    moved=set()
    donor_matches=defaultdict(int)
    for i in range(len(original)-6):
        chunk=original[i:i+7]
        if sum(code(z) for z in chunk)<5 or sum(len(z.strip()) for z in chunk)<140: continue
        h=hashlib.sha256('\n'.join(chunk).encode()).hexdigest()
        for dp,di in unique_donors.get(h,[]):
            donor_matches[dp]+=1
            moved.update(j for j in range(i,i+7) if code(original[j]))
    allcopied=copied|moved
    similarity=round(difflib.SequenceMatcher(None,original,lines(partner),autojunk=True).ratio(),4) if partner else None
    exact=bool(partner and p.read_bytes()==partner.read_bytes())
    results.append({'path':relative,'loc_nonblank':sum(bool(x.strip()) for x in original),'loc_substantive':sum(code(x) for x in original),'exact_donor_file':exact,'same_path_donor':rel(partner) if partner else None,'similarity_lines':similarity,'exact_blocks_loc':len(copied),'all_matched_loc':len(allcopied),'cross_file_loc':len(moved),'top_cross_donors':sorted(donor_matches,key=donor_matches.get,reverse=True)[:3],'blocks':[{'ours_start':a+1,'donor_start':b+1,'length':n} for a,b,n in sorted(same_blocks,key=lambda x:-x[2])[:8]]})
summary={'schema':'commander-provenance-forensics/v1','repo_sha':'221e360ae77a62e6a8cb512041564a171dea8745','donor_tag':'v0.2.47','donor_sha':'9bd8422dd676d5ab93d977bcdcafb3ec58788bd3','method':'exact bytes, same-relative-path SequenceMatcher exact runs >=3 lines and >=75 chars, all-donor exact 7-line shingles >=5 substantive lines/140 chars; no fuzzy or semantic copy percentage','scope':'packages/*/src and crates/*/src code only, excluding vendor/tests/docs/deploy/scripts/generated','donor_files':len(donors),'runtime_files':len(results),'same_path_files':sum(x['same_path_donor'] is not None for x in results),'exact_runtime_files':sum(x['exact_donor_file'] for x in results),'runtime_nonblank_loc':sum(x['loc_nonblank'] for x in results),'runtime_substantive_loc':sum(x['loc_substantive'] for x in results),'matched_substantive_loc':sum(x['all_matched_loc'] for x in results),'same_path_block_loc':sum(x['exact_blocks_loc'] for x in results),'matched_runtime_files':sum(x['all_matched_loc']>0 for x in results)}
summary['matched_loc_pct_of_substantive']=round(100*summary['matched_substantive_loc']/max(1,summary['runtime_substantive_loc']),2)
summary['per_package']={}
for x in results:
    unit=x['path'].split('/')[1]
    key=x['path'].split('/')[0]+'/'+unit
    a=summary['per_package'].setdefault(key,{'files':0,'substantive_loc':0,'matched_loc':0,'same_path_files':0,'exact_files':0})
    a['files']+=1
    a['substantive_loc']+=x['loc_substantive']
    a['matched_loc']+=x['all_matched_loc']
    a['same_path_files']+=bool(x['same_path_donor'])
    a['exact_files']+=x['exact_donor_file']
for a in summary['per_package'].values():a['matched_pct']=round(100*a['matched_loc']/max(1,a['substantive_loc']),2)
out=root/'docs/audit/2026-09-19-provenance-forensics.json'
out.write_text(json.dumps({'summary':summary,'files':results},indent=2,ensure_ascii=False)+'\n')
print(json.dumps(summary,indent=2))
print('TOP MATCHED:')
for x in sorted(results,key=lambda z:-z['all_matched_loc'])[:24]: print(x['path'], 'matched',x['all_matched_loc'],'/',x['loc_substantive'],'same',x['same_path_donor'],'similarity',x['similarity_lines'],'exact',x['exact_donor_file'])
