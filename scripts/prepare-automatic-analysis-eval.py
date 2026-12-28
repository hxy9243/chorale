"""Freeze public notation and separate references before the live pilot."""
import csv
import hashlib
import json
import sys
from collections import defaultdict
from fractions import Fraction as F
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "docs/reviews/automatic-analysis-sol61-high-2026-10-28"
FROZEN = Path('/home/kevin/Workspace/chorale_lab/.experiment-cache/sol61-rebenchmark-20261014')
CORPUS = Path('/tmp/chorale-analysis-sol61-corpus-20261028')

def save(name, value):
    (OUT / name).write_text(json.dumps(value, indent=2) + '\n')

def pitch_abc(name):
    from music21 import pitch
    p = pitch.Pitch(name)
    accidental = p.accidental.alter if p.accidental else 0
    prefix = '^' * int(accidental) if accidental > 0 else '_' * int(-accidental) if accidental < 0 else '='
    letter = p.step if p.octave < 5 else p.step.lower()
    return prefix + letter + (',' * (4-p.octave) if p.octave < 4 else "'" * (p.octave-5) if p.octave > 5 else '')

def duration_tokens(prefix, duration, tie=False):
    """Use representable ABC durations, tying split notes without new attacks."""
    odd=duration.denominator
    while odd%2==0:odd//=2
    if odd>1:
        scaled=duration*odd
        # One explicit tuplet member preserves exact rational source timing.
        # The scaled duration is dyadic; do not expand a nonterminating binary fraction.
        chunks=duration_tokens(prefix,scaled,tie).split()
        return ' '.join(f'({odd}:1:1'+chunk for chunk in chunks)
    pieces=[]
    while duration:
        unit=F(1)
        while unit*2<=duration:unit*=2
        while unit>duration:unit/=2
        duration-=unit
        pieces.append(prefix+str(unit)+('-' if prefix!='z' and (duration or tie) else ''))
    return ' '.join(pieces)

def encode_case(case):
    measures = case['measures']
    groups = defaultdict(list)
    for e in case['events']:
        if F(e['duration_qb']) > 0:
            start = F(measures[e['measure']-1]['offset_qb']) + F(e['offset_qb'])
            groups[(e['staff'],e['voice'])].append({**e,'start':start,'end':start+F(e['duration_qb'])})
    lanes = []
    for group, events in sorted(groups.items()):
        tracks = []
        for e in sorted(events,key=lambda e:(e['start'],e['midi'])):
            track = next((t for t in tracks if t[-1]['end'] <= e['start'] and t[-1]['midi']==e['midi']),None)
            if track is None: track = next((t for t in tracks if t[-1]['end'] <= e['start']),None)
            if track is None: track=[];tracks.append(track)
            track.append(e)
        for i, track in enumerate(tracks):lanes.append((f's{group[0]}v{group[1]}n{i+1}',track))
    fifths = measures[0]['key_signature_fifths']
    key = {-7:'Cb',-6:'Gb',-5:'Db',-4:'Ab',-3:'Eb',-2:'Bb',-1:'F',0:'C',1:'G',2:'D',3:'A',4:'E',5:'B',6:'F#',7:'C#'}[fifths]
    lines = ['X:1','T:Untitled study',f"M:{measures[0]['time_signature']}",'L:1/4']
    lines += [f'V:{name} clef=treble' for name,_ in lanes]
    lines += [f'K:{key}']
    for name,events in lanes:
        bars=[]
        for measure in measures:
            start=F(measure['offset_qb']);end=start+F(measure['duration_qb']);at=start;tokens=[]
            for e in events:
                if e['end']<=start or e['start']>=end:continue
                onset=max(start,e['start']);release=min(end,e['end'])
                if onset>at:tokens.append(duration_tokens('z',onset-at))
                continuation=e.get('tie') in ('start','continue') and any(n['start']==e['end'] and n['midi']==e['midi'] for n in events)
                token=duration_tokens(pitch_abc(e['pitch']),release-onset,e['end']>end or continuation)
                tokens.append(token);at=release
            if at<end:tokens.append(duration_tokens('z',end-at))
            bars.append(' '.join(tokens))
        lines.append(f'[V:{name}] '+' | '.join(bars)+' |]')
    return '\n'.join(lines)+'\n'

def controlled(id, voices, expected, meter='4/4', key='C'):
    abc='\n'.join(['X:1','T:Untitled study',f'M:{meter}','L:1/4']+[f'V:{v} clef=treble' for v in voices]+[f'K:{key}']+[f'[V:{v}] {music}' for v,music in voices.items()])+'\n'
    return {'id':id,'abc':abc,'source':'authored controlled diagnostic'}, {'source':'PROVISIONAL authored reference; no independent human adjudication','expected':expected}

def main():
    OUT.mkdir(parents=True,exist_ok=True)
    selection=json.loads((FROZEN/'frozen-selection.json').read_text())['dcml']
    gold=json.loads((FROZEN/'private/gold.json').read_text())
    inputs=[];references={};source_cases={}
    for id in ['wide-a01','wide-a02','wide-a03','wide-a06','wide-a08','wide-a10']:
        case=json.loads((FROZEN/f'staging/cases/{id}.json').read_text());chosen=next(x for x in selection if x['case_id']==id)
        rows=list(csv.DictReader((CORPUS/f"harmonies/{chosen['movement']}.harmonies.tsv").open(),delimiter='\t'))
        selected=[r for r in rows if chosen['start_mc']<=int(r['mc'])<=chosen['end_mc']]
        cadence=[{'measure':int(r['mc'])-chosen['start_mc']+1,'offsetWhole':str(F(r['mc_onset'])),'type':r['cadence'],'sourceLabel':r['label']} for r in selected if r.get('cadence')]
        references[id]={**gold[id], 'selection':chosen,'cadences':cadence,'sourceRows':selected,
            'source':'DCML Mozart v2.3 commit 5337257a5318711e6302cfe85c3f1a6ade3c6271; CC BY-NC-SA 4.0',
            'modulationNote':'Local-key annotation agreement is diagnostic; local-key changes alone do not certify modulation.',
            'nctNote':'Chord-membership agreement only; no independent note-role/type reference.'}
        inputs.append({'id':id,'abc':encode_case(case),'source':'DCML frozen public note events; no analysis labels'});source_cases[id]=case
    controls=[
        controlled('control-01',{'S':'E4 | A4 | D4 | G4 | E4 | A4 | B4 | c4 |]','A':'C4 | F4 | B,4 | D4 | C4 | F4 | F4 | E4 |]','B':'C,4 | F,4 | G,4 | G,4 | C,4 | F,4 | G,4 | C,4 |]'},
            {'modulation':[], 'cadences':[{'measure':4,'types':['HC']},{'measure':8,'types':['PAC','IAC','AC']}], 'nct':[]}),
        controlled('control-02',{'S':'E4 | A4 | B4 | c4 || =F4 | ^F4 | A4 | G4 || E4 | ^F4 | A4 | G4 |]','A':'C4 | F4 | F4 | E4 | D4 | D4 | ^F4 | D4 | C4 | D4 | ^F4 | D4 |]','B':'C,4 | F,4 | G,4 | C,4 | D,4 | D,4 | D,4 | G,4 | C,4 | D,4 | D,4 | G,4 |]'},
            {'modulation':[{'target':'G major','startMeasure':5,'endMeasure':12}], 'cadences':[{'measure':4,'types':['PAC','IAC','AC']},{'measure':8,'types':['PAC','IAC','AC']},{'measure':12,'types':['PAC','IAC','AC']}], 'nct':[]}),
        controlled('control-03',{'S':'E D E G | A G A c | e d c B | c4 |]','A':'C4 | F4 | E4 | E4 |]','B':'C,4 | F,4 | C,4 | C,4 |]'},
            {'modulation':[],'nct':[{'measure':1,'offsetWhole':'1/4','voice':'S','pitch':'D4','types':['neighbor','neighbour']},{'measure':2,'offsetWhole':'1/4','voice':'S','pitch':'G4','types':['neighbor','neighbour']},{'measure':3,'offsetWhole':'1/4','voice':'S','pitch':'D5','types':['passing']},{'measure':3,'offsetWhole':'3/4','voice':'S','pitch':'B4','types':['passing','neighbor','neighbour']}]}),
        controlled('control-04',{'S':'G4- | G F3 | c4- | c B3 |]','A':'E4 | C4 | A4 | D4 |]','B':'C,4 | F,4 | F,4 | G,4 |]'},
            {'modulation':[],'nct':[{'measure':2,'offsetWhole':'0','voice':'S','pitch':'G4','types':['suspension','9-8']},{'measure':4,'offsetWhole':'0','voice':'S','pitch':'C5','types':['suspension','4-3']}]}),
    ]
    old=json.loads((ROOT/'docs/reviews/deterministic-analysis-core-2026-10-25/inputs.json').read_text())
    for id,oldid in [('control-05','astra-02'),('control-06','astra-03')]:
        item=next(x for x in old if x['id']==oldid)
        controls.append(({'id':id,'abc':item['abc'].replace(item['title'],'Untitled study').replace('C:GPT-6 Astra High\n',''),'source':'Previously authored controlled SATB diagnostic'},
                         {'source':'Previously frozen provisional reference, backed by computed core checks','oldId':oldid,'expected':{'modulation':[]}}))
    for item,ref in controls:inputs.append(item);references[item['id']]=ref
    save('inputs.json',inputs);save('references.json',references);save('source-cases.json',source_cases)
    protocol={'model':'gpt-6.1-sol','reasoning':'high','lenses':'all five together','repetitions':3,'cases':len(inputs),
      'frozenBeforeInference':True,'referenceStatus':'Six published DCML harmony/cadence references; six provisional authored controls. No independent human review.',
      'metrics':{'chords':'duration weighted root/root+quality; report boundary and gaps separately; carry each predicted chord to next onset',
      'cadences':'one-to-one type and ending-measure matches; no tolerance beyond stated measure; extra explicit cadences count false positives',
      'modulation':'controlled target-key detection plus false claims in negative controls; real-score local key comparison is not modulation truth',
      'non-chord-tones':'located pitch-role detection on controls; published chord-membership diagnostic on real music, without claiming note-role truth',
      'voice-leading':'located supported factual claims against deterministic core; style advice excluded and claim spans must match'},
      'failurePolicy':'No retry for invalid musical output. Preserve failed jobs; report completion and conditional quality separately.',
      'limits':'Unchanged 16-measure windows, 8192 output tokens, 180-second deadline; explicit high effort added only in experiment bundle.'}
    save('protocol.json',protocol)
    save('frozen-checksums.json',{name:hashlib.sha256((OUT/name).read_bytes()).hexdigest() for name in ['inputs.json','references.json','source-cases.json','protocol.json']})
    print(f'Frozen {len(inputs)} cases in {OUT}')

if __name__=='__main__':main()
