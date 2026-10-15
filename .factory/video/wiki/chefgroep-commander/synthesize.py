import json, re, math
from pathlib import Path
import numpy as np
import soundfile as sf
import onnxruntime as ort
from kokoro_onnx import Kokoro
opts=ort.SessionOptions(); opts.intra_op_num_threads=2; opts.inter_op_num_threads=1
session=ort.InferenceSession('assets/tts/kokoro-v1.0.onnx',sess_options=opts,providers=['CPUExecutionProvider'])
k=Kokoro.from_session(session,'assets/tts/voices-v1.0.bin')
scenes=json.loads(Path('scenes.json').read_text()); rate=24000; wave=[]; clock=0; cues=[]; sentence_times=[]
def silence(s):
 global clock
 wave.append(np.zeros(round(s*rate),dtype=np.float32)); clock+=s

def fmt(s):
 m=round(s*1000); return f'{m//3600000:02}:{m//60000%60:02}:{m//1000%60:02}.{m%1000:03}'

for sc in scenes:
 sc['start']=clock
 silence(.7)
 for j,text in enumerate(re.split(r'(?<=[.!?])\s+',sc['narration'])):
  p=Path(f'assets/tts/{sc["id"]}-{j:02}.wav')
  if p.exists(): audio,sr=sf.read(p,dtype='float32')
  else:
   audio,sr=k.create(text,voice='af_heart',speed=.92,lang='en-us'); sf.write(p,audio,sr)
  assert sr==rate
  begin=clock; duration=len(audio)/rate; wave.append(audio); clock+=duration
  sentence_times.append(dict(scene=sc['id'],text=text,start=begin,end=clock))
  words=text.split(); groups=[]; group=[]
  for word in words:
   if group and (len(' '.join(group+[word]))>41 or len(group)>=7): groups.append(group); group=[]
   group.append(word)
  if group: groups.append(group)
  weight=sum(max(2,len(w.strip('.,;:!?'))) for w in words)
  pos=begin
  for group in groups:
   end=pos+duration*sum(max(2,len(w.strip('.,;:!?'))) for w in group)/weight
   cues.append((pos,end,' '.join(group))); pos=end
  silence(.24)
 silence(.85)
 sc['duration']=clock-sc['start']
 print(sc['id'],round(sc['start'],2),round(sc['duration'],2),flush=True)
end=math.ceil(clock*24)/24; silence(end-clock)
scenes[-1]['duration']=end-scenes[-1]['start']
sf.write('assets/narration.wav',np.concatenate(wave),rate)
Path('timed-scenes.json').write_text(json.dumps(scenes,indent=2)+'\n')
Path('sentence-timings.json').write_text(json.dumps(sentence_times,indent=2)+'\n')
Path('assets/captions.en.vtt').write_text('WEBVTT\n\n'+'\n\n'.join(f'{i+1}\n{fmt(a)} --> {fmt(b)}\n{t}' for i,(a,b,t) in enumerate(cues))+'\n')
print('duration',end,'cues',len(cues),flush=True)
