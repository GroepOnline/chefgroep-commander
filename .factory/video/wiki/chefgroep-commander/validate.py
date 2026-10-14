import json,re,subprocess,datetime
from pathlib import Path
workdir=Path(__file__).resolve().parent
repo=Path(subprocess.check_output(['git','-C',str(workdir),'rev-parse','--show-toplevel'],text=True).strip())
video=workdir/'out/overview.mp4';vtt=workdir/'assets/captions.en.vtt'
assert video.is_file(), f'Missing render: {video}. Materialize git LFS assets.'
assert vtt.is_file(), f'Missing captions: {vtt}'
assert video.stat().st_size>0 and video.stat().st_size<100_000_000
with video.open('rb') as f: assert f.read(8)[4:8]==b'ftyp', 'Invalid MP4 or git LFS pointer; run git lfs pull'
p=json.loads(subprocess.check_output(['ffprobe','-v','error','-show_format','-show_streams','-of','json',str(video)]))
assert 'mp4' in p['format']['format_name']
assert sorted(s['codec_type'] for s in p['streams'])==['audio','video']
v=next(s for s in p['streams'] if s['codec_type']=='video');a=next(s for s in p['streams'] if s['codec_type']=='audio')
assert (v['width'],v['height'],v['r_frame_rate'],v['pix_fmt'])==(1280,720,'24/1','yuv420p')
dur=float(p['format']['duration']);assert dur>=270
assert abs(float(v['duration'])-float(a['duration']))<.15
raw=vtt.read_text();assert raw.startswith('WEBVTT\n\n') and vtt.stat().st_size>0
pattern=r'(\d{2}:\d{2}:\d{2}\.\d{3}) --> (\d{2}:\d{2}:\d{2}\.\d{3})'
def seconds(t):
 h,m,s=t.split(':');return int(h)*3600+int(m)*60+float(s)
prev=0;count=0
for block in raw.strip().split('\n\n')[1:]:
 lines=block.splitlines();assert re.fullmatch(pattern,lines[1]);m=re.fullmatch(pattern,lines[1]);start,end=map(seconds,m.groups())
 assert start>=prev-.0001 and end>start and end<=dur
 assert len(lines[2])<=42
 prev=end;count+=1
assert count>100
script=(workdir/'script.txt').read_text().split()
cue_words=[]
for block in raw.strip().split('\n\n')[1:]:cue_words.extend(block.splitlines()[2].split())
assert cue_words==script
# Sentence-derived cue timing transitions: initial, middle, final.
st=json.loads((workdir/'sentence-timings.json').read_text())
checks=[st[1],st[len(st)//2],st[-1]]
for entry in checks:
 nearest=min(abs(seconds(x[0])-entry['start']) for x in re.findall(pattern,raw));assert nearest<=.001
print('Caption transition checks',json.dumps(checks,indent=2))
subprocess.run(['ffmpeg','-v','error','-i',str(video),'-f','null','-'],check=True)
assert not subprocess.check_output(['git','-C',str(repo),'diff','--name-only','--','package.json','package-lock.json','packages','crates','.github/workflows','wiki']).strip()
(workdir/'out/validation.json').write_text(json.dumps({'streams':[{'type':s['codec_type'],'codec':s['codec_name']} for s in p['streams']],'duration':dur,'width':v['width'],'height':v['height'],'fps':24,'bytes':video.stat().st_size,'cues':count,'scriptTextMatches':True,'mp4Decoded':True,'captionTransitionsChecked':checks},indent=2)+'\n')
warnings=[
'GSAP emitted harmless empty-selector warnings for scene archetypes without node or edge groups; all 12 scene midpoint layout checks passed and rendered frames were inspected.',
'HyperFrames lint passed with no errors and two timeline_track_too_dense advisories (six sequential scenes per track).',
'The live Factory Brand System and all six official asset URLs returned HTTP 404. Used the specified fallback palette, local Geist Light / Geist Mono fonts, and a white mono Factory header label; no replacement logo was invented.',
'Captions preserve the original script. Cue timing uses exact locally synthesized sentence boundaries with proportional within-sentence interpolation, not forced word-level alignment.',
'HyperFrames 0.4.44 was retained as pinned by the wiki-video-gen procedure; doctor reported the newer 0.8.73 release. The initially missing Chrome prerequisite was installed inside the isolated workspace.',
'The isolated render-tool dependency installation reported 6 high-severity npm advisories. No tooling is included in the canonical MP4/VTT artifacts.',
'HyperFrames telemetry was disabled after its first doctor invocation. Narration was synthesized entirely locally with Kokoro ONNX; no cloud TTS or upload was used.',
'Visuals describe source snapshot 603dc02ef0e2f53e3afc0c7ba91624359d8c4887, not a live fleet, release, approval, or vendor-retirement claim.'
]
meta={'status':'ready','sizeBytes':video.stat().st_size,'contentType':'video/mp4','generatedAt':datetime.datetime.now(datetime.timezone.utc).isoformat().replace('+00:00','Z'),'durationSeconds':dur,'captionTracks':[{'language':'en','label':'English','sizeBytes':vtt.stat().st_size,'contentType':'text/vtt'}],'warnings':warnings}
(workdir/'videoOverview.json').write_text(json.dumps(meta,indent=2)+'\n')
print(json.dumps(meta,indent=2))
