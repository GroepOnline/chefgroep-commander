import json,html
from pathlib import Path
E=html.escape

def text(x,y,t,size=20,color='white',mono=False):
 return f'<text x="{x}" y="{y}" fill="var(--{color})" font-size="{size}" class="{"mono" if mono else "sans"}">{E(t)}</text>'
def node(x,y,w,h,title,sub='',active=False):
 return f'<g class="node"><rect x="{x}" y="{y}" width="{w}" height="{h}" rx="4" fill="var(--surface)" stroke="var(--{"orange" if active else "border"})"/>'+text(x+20,y+33,title,22)+ (text(x+20,y+61,sub,14,'gray',True) if sub else '')+'</g>'
def line(d,label,x,y,active=False):
 return f'<g class="edge"><path d="{d}" fill="none" stroke="var(--{"orange" if active else "muted"})" stroke-width="1.5" marker-end="url(#{"active" if active else "arrow"})"/>'+text(x,y,label,13,'gray',True)+'</g>'
def svg(body):
 return '<svg viewBox="0 0 1168 370" role="img"><defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0 L10 5 L0 10 Z" fill="#CBC5C2"/></marker><marker id="active" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0 L10 5 L0 10 Z" fill="#EE6018"/></marker></defs>'+body+'</svg>'

b=[]
# 01: repo-specific identity topology
b.append(svg(text(0,30,'CHEFGROEP COMMANDER',16,'gray',True)+text(0,100,'Authority.',52)+text(0,165,'Identity.',52)+text(0,230,'Evidence.',52)+text(0,295,'One execution contract across clients.',21,'gray')+node(560,4,245,82,'Agent or operator','intent is not authority')+node(560,137,245,82,'Gateway','authenticate + route',True)+node(560,270,245,82,'Explicit device','device / session / job')+line('M682 86 V137','MCP',703,118,True)+line('M682 219 V270','authorized call',703,251,True)+line('M805 312 H1126 V44 H805','structured result',880,190)))
# 02: architecture map
b.append(svg(node(0,12,235,85,'HTTP clients','MCP /mcp')+node(0,222,235,85,'stdio facade','local transport')+node(382,108,350,98,'commander-gateway','policy + registry + adapters',True)+node(889,12,275,85,'Remote gateway','private device route')+node(889,222,275,85,'commanderd','device-local supervisor')+line('M235 55 H320 V139 H382','HTTP',262,39)+line('M235 265 H320 V181 H382','HTTP',265,290)+line('M732 139 H812 V55 H889','explicit route',748,30,True)+line('M732 181 H812 V265 H889','local adapter',739,320)+line('M1027 97 V222','local execution',1042,171)+text(8,354,'Current gateway also owns transport sessions and local adapter composition.',17,'gray')))
# 03 module grid
mods=[('Contracts','packages/protocol','identity + structured results'),('Transport','packages/gateway','catalog + request lifecycle'),('Execution','packages/jobs · tasks','supervision adapters'),('Mutations','packages/files','pre-images + guarded recovery'),('Authority + records','packages/policy · audit','bounded permission + evidence'),('Native runtime','crates/commanderd','process · search · snapshots')]
g=''
for i,(a,p,s) in enumerate(mods):
 x=(i%3)*394;y=(i//3)*184
 g+=node(x,y,374,154,a,p,i==2)+text(x+20,y+104,s,17,'gray')+text(x+20,y+134,f'0{i+1} / OWNERSHIP BOUNDARY',12,'gray',True)
b.append(svg(g))
# 04 sequence
b.append(svg(text(0,25,'CLIENT',16,'gray',True)+text(379,25,'GATEWAY',16,'gray',True)+text(779,25,'RUNTIME',16,'gray',True)+''.join(f'<path d="M{x} 46 V335" stroke="#342F2D"/>' for x in [60,456,880])+line('M60 75 H456','initialize → Mcp-Session-Id',96,60)+line('M60 149 H456','tools/call + device_id',96,131,True)+line('M456 220 H880','authorize → dispatch',504,204,True)+line('M880 291 H60','structuredContent: address · status · bounded output · references',169,279)+text(0,365,'device_id / session_id / job_id',28)+text(740,365,'PID ≠ cross-device identity',17,'gray',True)))
# 05 supervisor lifecycle with code strip
b.append(svg(node(0,14,318,90,'CommanderdClient','persistent child process')+node(502,14,416,90,'commanderd supervise-json','correlated JSON lines',True)+line('M318 60 H502','stdin / stdout',333,41,True)+''.join(node(i*238,185,216,83,a,s) for i,(a,s) in enumerate([('spawn','start addressed work'),('snapshot','bounded job state'),('stdin','send job input'),('cancel','stop owned work'),('runtime','reconcile state')]))+text(0,326,'RESTART RECOVERY',14,'gray',True)+text(242,326,'Not live-process migration. Not a PID-only handle.',22)))
# 06 file mutation pipeline
b.append(svg(''.join(node(i*237,32,216,101,a,s,i==2) for i,(a,s) in enumerate([('Claim','finite owner lease'),('Check','fingerprint + hash'),('Preserve','pre-image snapshot'),('Replace','atomic file write'),('Recover','guarded revert')]))+''.join(line(f'M{i*237+216} 83 H{(i+1)*237}',str(i+1),i*237+223,64,i==1) for i in range(4))+node(0,204,552,108,'Gateway → Node FileEngine','packages/files/src/engine.js')+node(592,204,572,108,'Native snapshot library → separate','crates/commanderd/src/snapshot.rs')+text(0,359,'Single-file atomicity is not batch-wide atomicity.',23,'gray')))
# 07 DAG verification
b.append(svg(node(0,57,220,90,'apply','effect handler')+node(359,57,236,90,'verify','explicit verifier',True)+node(837,0,326,80,'verified','semantic result confirmed')+node(837,151,326,80,'verify_failed','recovery required')+node(359,266,236,82,'rollback','compensation handler')+node(837,266,326,82,'rollback_verified','recovery itself is checked')+line('M220 102 H359','receipt',255,84,True)+line('M595 83 H717 V40 H837','pass',728,24)+line('M595 122 H717 V191 H837','fail',730,178)+line('M837 195 H690 V305 H595','recover',704,247)+line('M595 321 H837','verify rollback',645,346)+text(0,237,'Library semantics',23)+text(0,269,'Not implicit for every run.',17,'gray')))
# 08 security
b.append(svg(node(0,0,530,111,'Request authority','identity · capabilities · allowed paths',True)+node(0,137,530,111,'Child environment','PATH · HOME · LANG + explicit grants')+text(20,283,'packages/jobs/src/env.js',15,'gray',True)+node(612,0,552,111,'Kernel feature detection','not kernel enforcement')+f'<rect x="612" y="137" width="552" height="165" rx="4" fill="#161413" stroke="#342F2D"/>'+text(637,179,'tryApplyLinuxSandbox()',22,'white',True)+text(637,223,'applied: false',28,'white',True)+text(637,265,'js-path-does-not-enable-kernel-sandbox',15,'gray',True)+text(0,354,'Command filters are not containment. Keypair enrollment remains proposed.',21,'gray')))
# 09 audit chain
b.append(svg(node(0,19,303,121,'previous_hash','prior event identity')+node(429,19,306,121,'canonical event','address + redacted metadata',True)+node(860,19,304,121,'event_hash','current chain link')+line('M303 79 H429','hash input',312,60)+line('M735 79 H860','hash output',748,60,True)+node(0,226,515,106,'Append guards','triggers reject UPDATE and DELETE')+node(645,226,519,106,'FTS5 search index','redacted_summary + safe metadata')+line('M582 140 V185 H903 V226','index',921,191)+text(0,183,'Tamper evidence ≠ protection against every privileged attacker.',20,'gray')))
# 10 targets
b.append(svg(node(0,10,446,94,'Existing device','explicit device_id')+node(0,227,446,94,'Existing runtime','no silent target substitution')+line('M225 104 V227','private route',245,173)+node(614,10,550,94,'target.prepare','normalized provider request',True)+node(614,157,550,78,'TargetFabric → Daytona','separate provisioned compute')+node(614,289,550,78,'Destruction guarded','disposable must be true')+line('M888 104 V157','opt-in',908,137,True)+line('M888 235 V289','lifecycle policy',908,272)+f'<path d="M531 0 V370" stroke="#342F2D" stroke-dasharray="5 7"/>'+text(0,365,'Existing host ≠ provider sandbox',23,'gray')))
# 11 metrics graph
rows=[('JavaScript',20677),('TypeScript',7576),('Rust',4696),('Shell',1965)]
g=text(0,15,'PHYSICAL SOURCE LINES',14,'gray',True)
for i,(label,n) in enumerate(rows):
 y=50+i*70;w=n/20677*618
 g+=text(0,y-9,label,16,'gray')+f'<rect class="bar" x="0" y="{y}" width="{w}" height="32" rx="2" fill="{"#EE6018" if i==0 else "#342F2D"}"/>'+text(8,y+22,f'{n:,}',14,'white',True)
g+=text(726,55,'201',64)+text(726,84,'first-party source files',19,'gray')+text(726,158,'15 / 2',58)+text(726,190,'Node packages / Rust crates',19,'gray')+text(726,266,'35,257',48)+text(726,296,'physical source lines',19,'gray')+text(0,354,'603dc02 · 2026-09-24 · excludes donor and external tests; includes inline Rust tests',14,'gray',True)
b.append(svg(g))
#12 source to retirement evidence
b.append(svg(''.join(node(i*297,12,277,153,a,s,i==0) for i,(a,s) in enumerate([('Source','exact-commit checks'),('Artifact','immutable bytes'),('Runtime','loaded release identity'),('Retirement','canary + rollback proof')]))+''.join(line(f'M{i*297+277} 93 H{(i+1)*297}','≠',i*297+281,75) for i in range(3))+text(0,251,'Explicit authority.',40)+text(390,251,'Durable identity.',40)+text(772,251,'Verifiable recovery.',40)+text(0,326,'Architectural intent is not operational acceptance.',25,'gray')))

scenes=json.loads(Path('timed-scenes.json').read_text()); duration=scenes[-1]['start']+scenes[-1]['duration']
css='''@font-face{font-family:Geist;src:url(assets/fonts/geist-light.woff2);font-weight:300}@font-face{font-family:"Geist Mono";src:url(assets/fonts/geist-mono.woff2);font-weight:400}:root{--orange:#EE6018;--surface:#161413;--border:#342F2D;--gray:#9B8E87;--muted:#CBC5C2;--white:#FFFFFF}*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;background:#000}body{color:white;font-family:Geist,sans-serif;font-weight:300;letter-spacing:-.01em}#root{width:100%;height:100%;position:relative;overflow:hidden;background:#000}.mono{font-family:"Geist Mono",monospace;font-weight:400;letter-spacing:0}.sans{font-family:Geist,sans-serif;font-weight:300}header{position:absolute;left:56px;right:56px;top:29px;height:43px;border-bottom:1px solid var(--border);display:flex;align-items:flex-start;justify-content:space-between}header .brand{font-size:22px;letter-spacing:-.03em}header .context{font-size:13px;color:var(--gray);padding-top:7px}.clip{position:absolute;inset:0}.inner{position:absolute;inset:0}.count{position:absolute;right:56px;top:90px;color:var(--gray);font-size:14px}.kicker{position:absolute;top:103px;left:56px;color:var(--gray);font-size:13px;letter-spacing:.06em}h1{position:absolute;top:128px;left:56px;right:56px;font-size:56px;line-height:1.08;font-weight:300;margin:0;letter-spacing:-.02em}.visual{position:absolute;left:56px;right:56px;top:242px;height:370px}svg{width:100%;height:100%;overflow:visible}.source{position:absolute;left:56px;right:56px;bottom:48px;font-size:12px;color:#948781}.rail{position:absolute;bottom:23px;left:56px;right:56px;height:2px;background:#342F2D}.progress{height:100%;width:100%;background:#EE6018;transform-origin:left center;transform:scaleX(0)}.chapter{position:absolute;left:56px;top:217px;width:42px;height:2px;background:var(--orange)}'''
chunks=[]
for i,(s,vis) in enumerate(zip(scenes,b)):
 # marker ids are namespaced so the assembled composition has no duplicate ids.
 vis=vis.replace('id="arrow"',f'id="arrow{i}"').replace('id="active"',f'id="active{i}"').replace('url(#arrow)',f'url(#arrow{i})').replace('url(#active)',f'url(#active{i})')
 source=next((p for p in s['evidence'] if not p.startswith('droid-wiki')), 'Source inventory · 603dc02 · excludes vendor code')
 chunks.append(f'<section id="{s["id"]}" class="clip" data-start="{s["start"]:.9f}" data-duration="{s["duration"]:.9f}" data-track-index="{1+i%2}"><div class="inner"><div class="count mono">{i+1:02} / 12</div><div class="kicker mono">CHEFGROEP COMMANDER / {s["archetype"].replace("-"," ").upper()}</div><h1>{E(s["title"])}</h1><div class="chapter"></div><div class="visual">{vis}</div><div class="source mono">SOURCE / {E(source)}</div></div></section>')
anims=[]
for s in scenes:
 sel='#'+s['id'];st=s['start'];dur=s['duration']
 anims.append(f'tl.fromTo("{sel} .inner",{{opacity:0}},{{opacity:1,duration:.45}}, {st:.6f});tl.fromTo("{sel} .node",{{opacity:.3,y:8}},{{opacity:1,y:0,duration:.65,stagger:.14}}, {st+.45:.6f});tl.fromTo("{sel} .edge",{{opacity:.1}},{{opacity:1,duration:.7,stagger:.18}}, {st+1:.6f});')
 # A narrow chapter marker travels slowly; the semantic diagram stays readable.
 anims.append(f'tl.fromTo("{sel} .chapter",{{width:42}},{{width:1168,duration:{dur-.5:.6f},ease:"none"}},{st+.25:.6f});')
script='const tl=gsap.timeline({paused:true});'+''.join(anims)+f'tl.fromTo(".progress",{{scaleX:0}},{{scaleX:1,duration:{duration:.9f},ease:"none"}},0);window.__timelines=window.__timelines||{{}};window.__timelines.main=tl;'
# Progress transform is owned exclusively by GSAP.
css=css.replace(';transform:scaleX(0)','')
Path('index.html').write_text('<!doctype html><html lang="en"><head><meta charset="utf-8"><title>ChefGroep Commander</title><style>'+css+'</style></head><body><div id="root" data-composition-id="main" data-start="0" data-width="1280" data-height="720" data-duration="'+str(duration)+'">'+''.join(chunks)+'<header><span class="brand mono">Factory</span><span class="context mono">REPOSITORY WALKTHROUGH / CHEFGROEP COMMANDER</span></header><div class="rail"><div class="progress"></div></div></div><script src="assets/gsap.min.js"></script><script>'+script+'</script></body></html>')
Path('hyperframes.json').write_text(json.dumps({'$schema':'https://hyperframes.heygen.com/schema/hyperframes.json','composition':'index.html','width':1280,'height':720,'fps':24},indent=2)+'\n')
Path('meta.json').write_text(json.dumps({'id':'chefgroep-commander','name':'ChefGroep Commander — repository walkthrough','duration':duration,'sourceSha':'603dc02ef0e2f53e3afc0c7ba91624359d8c4887','brandFallback':'Live guide and official assets returned HTTP 404. Fallback tokens, local Geist fonts and mono Factory label used.'},indent=2)+'\n')
print('Composition',len(chunks),'scenes',round(duration,3),'seconds',Path('index.html').stat().st_size,'bytes')
