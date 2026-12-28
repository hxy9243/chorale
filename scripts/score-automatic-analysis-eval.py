"""Score frozen pilot outputs. No model calls and no model judge."""
import hashlib
import json
import re
import sys
from collections import Counter, defaultdict
from fractions import Fraction as F
from pathlib import Path
from music21 import harmony, pitch

ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'docs/reviews/automatic-analysis-sol61-high-2026-10-28'
if '--directory' in sys.argv:OUT=Path(sys.argv[sys.argv.index('--directory')+1]).resolve()

def load(name):return json.loads((OUT/name).read_text())
def rat(value):return F(value['numerator'],value['denominator'])
def tpc(name):
    p=pitch.Pitch(name)
    return {'C':0,'D':2,'E':4,'F':-1,'G':1,'A':3,'B':5}[p.step]+7*int(p.accidental.alter if p.accidental else 0)

def check_frozen():
    for name,expected in load('frozen-checksums.json').items():
        assert hashlib.sha256((OUT/name).read_bytes()).hexdigest()==expected,name

def roundtrip():
    snapshots=load('preflight-snapshots.json');out={}
    for id,c in load('source-cases.json').items():
        starts={m['measure']:F(m['offset_qb']) for m in c['measures']};total=sum((F(m['duration_qb']) for m in c['measures']),F(0))
        original=[(starts[e['measure']]+F(e['offset_qb']),F(e['duration_qb']),e['midi']) for e in c['events'] if F(e['duration_qb'])>0];converted=[]
        for m in snapshots[id]['measures']:
            for e in m['events']:
                if e['type']!='note':continue
                onset=starts[m['measureNumber']]+4*rat(e['position']['offset']);duration=4*rat(e['duration'])
                for p in e.get('pitches',[]):converted.append((onset,duration,pitch.Pitch(p['step']+p.get('accidental','')+str(p['octave'])).midi))
        times=sorted({t for o,d,p in original+converted for t in (o,o+d) if t<=total});errors=[]
        for time in times[:-1]:
            a=sorted(p for o,d,p in original if o<=time<o+d);b=sorted(p for o,d,p in converted if o<=time<o+d)
            if a!=b:errors.append({'time':str(time),'source':a,'converted':b})
        out[id]={'matching':not errors,'durationQuarterBeats':str(total),'errors':errors[:8],'graceNotesOmitted':sum(1 for e in c['events'] if F(e['duration_qb'])==0)}
    (OUT/'roundtrip.json').write_text(json.dumps(out,indent=2)+'\n')
    assert all(v['matching'] for v in out.values()),out
    return out

QUALITY={'major':'major','minor':'minor','dominant-seventh':'dominant-seventh','major-seventh':'major-seventh','minor-seventh':'minor-seventh','half-diminished-seventh':'half-diminished-seventh','diminished-seventh':'diminished-seventh','diminished':'diminished','augmented':'augmented','Mm7':'dominant-seventh','mm7':'minor-seventh','MM7':'major-seventh','mM7':'minor-major-seventh','o7':'diminished-seventh','%7':'half-diminished-seventh','o':'diminished','+':'augmented'}

def chord_token(symbol):
    symbol=symbol.strip().replace('♭','b').replace('♯','#').replace('Δ','maj').replace('°','dim')
    symbol=re.sub('ø7?','m7b5',symbol)
    symbol=re.sub(r'\((add\d+)\)',r'\1',symbol)
    # Explicit voicing omissions do not change the named chord's root/class.
    symbol=re.sub(r'\(no\d+\)','',symbol)
    try:
        c=harmony.ChordSymbol(symbol)
        kind='half-diminished-seventh' if c.isHalfDiminishedSeventh() else QUALITY.get(c.chordKind,c.chordKind)
        return tpc(c.root().name),kind
    except (ValueError,AttributeError):
        root=re.match(r'^([A-G](?:#{1,2}|b{1,2})?)',symbol)
        return (tpc(root.group(1)),None) if root else (None,None)

def chord_metrics(case, findings, gold):
    measures={m['measure']:m for m in case['measures']};total=sum((F(m['duration_qb']) for m in case['measures']),F(0));pred=[];invalid=[]
    for f in findings:
        if f['lens']!='chords':continue
        a=f['annotation'];pos=a['position'];start=F(measures[pos['measure']]['offset_qb'])+4*rat(pos['offset']);root,quality=chord_token(a['chordSymbol'])
        pred.append({'start':start,'root':root,'quality':quality,'symbol':a['chordSymbol'],'roman':a.get('romanNumeral')})
        if root is None or quality is None:invalid.append(a['chordSymbol'])
    pred.sort(key=lambda p:p['start'])
    for i,p in enumerate(pred):p['end']=pred[i+1]['start'] if i+1<len(pred) else total
    points=sorted({F(0),total}|{v for p in pred for v in [p['start'],p['end']]}|{F(v) for g in gold for v in [g['start_qb'],g['end_qb']]});counts=defaultdict(F);mismatches=[]
    for start,end in zip(points,points[1:]):
        at=(start+end)/2;g=next((g for g in gold if F(g['start_qb'])<=at<F(g['end_qb'])),None)
        if not g:continue
        d=end-start;counts['reference']+=d;p=next((p for p in reversed(pred) if p['start']<=at<p['end']),None)
        if p:
            counts['covered']+=d
            root=p['root']==g['root_tpc'];quality=p['quality']==QUALITY.get(g['quality'],g['quality'])
            if root:counts['root']+=d
            if root and quality:counts['rootQuality']+=d
            if not(root and quality):mismatches.append({'startQb':str(start),'endQb':str(end),'predicted':p['symbol'],'referenceRootTpc':g['root_tpc'],'referenceQuality':g['quality'],'referenceRoman':g['roman']})
    predicted_boundaries=sorted(set(p['start'] for p in pred if p['start']>0));gold_boundaries=sorted(set(F(g['start_qb']) for g in gold if F(g['start_qb'])>0));unused=set(range(len(gold_boundaries)));matches=0
    for boundary in predicted_boundaries:
        candidates=[i for i in unused if abs(gold_boundaries[i]-boundary)<=F(1,4)]
        if candidates:unused.remove(min(candidates,key=lambda i:abs(gold_boundaries[i]-boundary)));matches+=1
    return {'durationQb':{k:float(v) for k,v in counts.items()},'boundary':{'tp':matches,'fp':len(predicted_boundaries)-matches,'fn':len(gold_boundaries)-matches},'unparsedSymbols':invalid,'mismatches':mismatches}

def cadence_type(text):
    text=text.lower()
    if re.search(r'\b(pac|perfect authentic|perfect cadence)\b',text):return 'PAC'
    if re.search(r'\b(iac|imperfect authentic)\b',text):return 'IAC'
    if re.search(r'\b(hc|half cadence|half-cadence|half-cadential)\b',text):return 'HC'
    if re.search(r'\b(dc|deceptive|interrupted cadence)\b',text):return 'DC'
    if re.search(r'\b(pc|plagal)\b',text):return 'PC'
    if re.search(r'\b(authentic cadence|authentic arrival|authentic close|authentic-type arrival)\b',text):return 'AC'
    return None

def match_events(predicted, expected, compatible):
    unused=set(range(len(expected)));matches=[];extra=[]
    for p in predicted:
        found=next((i for i in sorted(unused) if compatible(p,expected[i])),None)
        if found is None:extra.append(p)
        else:unused.remove(found);matches.append({'prediction':p,'reference':expected[found]})
    return {'tp':len(matches),'fp':len(extra),'fn':len(unused),'matches':matches,'extra':extra,'missed':[expected[i] for i in sorted(unused)]}

def cadence_metrics(findings, reference):
    expected=reference.get('cadences',reference.get('expected',{}).get('cadences'))
    if expected is None:return None
    excluded=[g for g in expected if g['measure']==1 and g.get('offsetWhole')=='0']
    expected=[g for g in expected if g not in excluded]
    predicted=[];candidates=[]
    for f in findings:
        if f['lens']!='cadences':continue
        a=f['annotation']
        if not (a['span']['endMeasure']==1 and excluded):candidates.append({'measure':a['span']['endMeasure'],'label':a['label'],'body':a['body']})
        positive=' '.join(s for s in re.split(r'(?<=[.!?])\s+',a['body']) if not re.search(r'\b(no |not |without |cannot |doesn.t )',s,re.I))
        kind=cadence_type(a['label']) or cadence_type(positive)
        # General phrase commentary and explicit "no cadence" statements are not positive detections.
        if kind and not (a['span']['endMeasure']==1 and excluded) and not re.search(r'\b(no|not a|without a)\s+(?:\w+\s+){0,2}cadence',a['label'],re.I):predicted.append({'measure':a['span']['endMeasure'],'type':kind,'label':a['label'],'body':a['body']})
    result=match_events(predicted,expected,lambda p,g:p['measure']==g['measure'] and (p['type'] in g.get('types',[g.get('type')]) or (p['type']=='AC' and any(t in ['AC','PAC','IAC'] for t in g.get('types',[g.get('type')])))))
    result['exactSubtype']=match_events(predicted,expected,lambda p,g:p['measure']==g['measure'] and p['type'] in g.get('types',[g.get('type')]))
    result['location']=match_events(predicted,expected,lambda p,g:p['measure']==g['measure'])
    result['excludedWithoutPrecedingContext']=excluded
    result['candidateLocation']=match_events(candidates,expected,lambda p,g:p['measure']==g['measure'])
    return result

def nct_metrics(findings,reference):
    expected=reference.get('expected',{}).get('nct')
    if expected is None:return None
    predicted=[]
    for f in findings:
        if f['lens']!='non-chord-tones':continue
        a=f['annotation'];text=a['label']+' '+a['body'];roles=[t for t in ['passing','neighbor','neighbour','suspension','anticipation','appoggiatura','escape','retardation','pedal'] if t in text.lower()]
        if re.search(r'\bnot (?:a |an )?(?:non.chord|suspension|passing|neighbor|neighbour)|\bno (?:separate |clear |supported )?non.chord|\bdo(?:es)? not require an? (?:embellishing )?non.chord',text,re.I):continue
        predicted.append({'label':a['label'],'body':a['body'],'evidence':f['evidence'],'roles':roles})
    # A finding may explicitly explain multiple notes. Expected-event recall and
    # supported-finding precision use separate denominators, without splitting prose heuristically.
    def compatible(p,g):
        return any(e['measure']==g['measure'] and e['voiceId']==g['voice'] and rat(e['offset'])==F(g['offsetWhole']) for e in p['evidence']) and any(t in (p['label']+' '+p['body']).lower() for t in g['types'])
    matched=[g for g in expected if any(compatible(p,g) for p in predicted)];supported=[p for p in predicted if any(compatible(p,g) for g in expected)]
    return {'detectedExpected':len(matched),'expected':len(expected),'supportedFindings':len(supported),'predictedFindings':len(predicted),'missed':[g for g in expected if g not in matched],'unsupported':[p for p in predicted if p not in supported]}

def modulation_metrics(findings,reference):
    expected=reference.get('expected',{}).get('modulation')
    if expected is None:return None
    all_findings=[f for f in findings if f['lens']=='modulation']
    def claims_change(f):
        a=f['annotation'];text=a['label']+' '+a['body']
        negative=re.search(r'modulation (?:unproven|not established|unsupported)|\bno (?:actual |clear |confirmed |secure |demonstrable |established |tonicization or )?modulation|\b(?:not|cannot) (?:be )?(?:demonstrated|established|confirmed)|\b(?:tonal center|key) (?:remains|is retained)|\b(?:not|without) (?:a |an )?(?:actual |clear |confirmed |secure |established )?modulation',text,re.I) or re.search(r'\bretained\b|\bunchanged\b|\b(?:remains|stable)\b',a['label'],re.I)
        explicit_key_pair=re.search(r'\b[A-G][#b]?\s+(?:major|minor)\s+(?:to|→|->)\s+[A-G][#b]?\s+(?:major|minor)\b',a['label'])
        return bool(re.search(r'\bmodulat|key change|new key',text,re.I) or explicit_key_pair) and not negative
    predicted=[f for f in all_findings if claims_change(f)]
    # Score at passage level because alternative pivot locations can be defensible.
    positive=bool(expected);correct_target=any(re.search(r'\bG\s*(?:major|[- ]major)\b',f['annotation']['label']+' '+f['annotation']['body']) for f in predicted)
    return {'expectedPositive':positive,'predictedPositive':bool(predicted),'correctTarget':correct_target,'correct':correct_target if positive else not predicted,'findings':predicted,'allFindingsForAudit':all_findings}

def voice_rules(f):
    text=(f['annotation']['label']+' '+f['annotation']['body']).lower();rules=[]
    text=re.sub(r'\b(?:rather than|not) (?:a |an )?(?:large |melodic )*leap\b','',text)
    if any(s in text for s in ['parallel','consecutive']):
        if any(s in text for s in ['fifth','5th','p5','p12','12th']):rules.append('parallel-fifth')
        if any(s in text for s in ['octave','8ve','p8','p15','unison']):rules.append('parallel-octave')
    if 'leap' in text and any(s in text for s in ['octave','large','13','14','15']):rules.append('melodic-large-leap')
    if any(s in text for s in ['augmented','diminished']) and any(s in text for s in ['melodic','leap','interval','unison','step']):rules.append('melodic-altered-interval')
    if 'crossing' in text or 'voice cross' in text:rules.append('crossing')
    if 'overlap' in text:rules.append('overlap')
    if 'spacing' in text and any(s in text for s in ['octave','wide','exceed']):rules.append('spacing')
    if 'range' in text and any(s in text for s in ['outside','exceed','out of','above','below']):rules.append('range')
    return rules

def voice_metrics(findings,computed,full=False):
    expected=computed['fullNamedVoiceReference' if full else 'evidence']['result']['findings'];predicted=[];unclassified=[]
    for f in findings:
        if f['lens']!='voice-leading':continue
        rules=voice_rules(f)
        if not rules:unclassified.append(f);continue
        for rule in rules:
            if not full and rule in ['crossing','overlap','spacing','range']:continue
            predicted.append({'rule':rule,'evidence':f['evidence'],'annotation':f['annotation']})
    def compatible(p,g):
        # Evidence must refer to actual notes involved in the reference fact,
        # rather than arbitrary notes from the right voices in the same bars.
        ids=set(g['sourceEventIds']);support={(e['voiceId'],e['measure'],F(e['measureOffsetQuarterLength'])/4) for e in computed['payload']['events'] if e['id'] in ids}
        matched={(e['voiceId'],e['measure'],rat(e['offset'])) for e in p['evidence']} & support
        voices={e[0] for e in matched};span=p['annotation']['span'];a=g['from']['measure'];b=g.get('to',g['from'])['measure']
        return p['rule']==g['rule'] and set(g['voices']).issubset(voices) and span['startMeasure']<=a<=span['endMeasure'] and span['startMeasure']<=b<=span['endMeasure']
    result=match_events(predicted,expected,compatible);result['unclassified']=unclassified
    result['scope']='Named-voice diagnostic with explicit reference ordering; model was not supplied ordered checks.' if full else 'parallels and melodic core checks only; role-dependent and style advice require separate review'
    return result

def ratio(a,b):return a/b if b else None
def summarize(rows):
    counters=defaultdict(float);counts=defaultdict(int)
    for row in rows:
        counts['jobs']+=1;counts['published']+=row['status']=='current'
        if row.get('chords'):
            for k,v in row['chords']['durationQb'].items():counters['chord.'+k]+=v
            for k,v in row['chords']['boundary'].items():counts['boundary.'+k]+=v
        for key in ['cadences','voiceLeading','fullVoiceLeading']:
            if row.get(key):
                counts[key+'.jobs']+=1
                for k in ['tp','fp','fn']:counts[key+'.'+k]+=row[key][k]
        if row.get('cadences'):
            for sub in ['exactSubtype','location','candidateLocation']:
                for k in ['tp','fp','fn']:counts['cadence'+sub+'.'+k]+=row['cadences'][sub][k]
        if row.get('nct'):
            for k in ['detectedExpected','expected','supportedFindings','predictedFindings']:counts['nct.'+k]+=row['nct'][k]
        if row.get('modulation'):
            m=row['modulation'];counts['modulation.jobs']+=1;counts['modulation.correct']+=m['correct'];counts['modulation.positive']+=m['expectedPositive'];counts['modulation.detectedPositive']+=m['expectedPositive'] and m['correctTarget'];counts['modulation.negative']+=not m['expectedPositive'];counts['modulation.falsePositive']+=not m['expectedPositive'] and m['predictedPositive']
    summary={'counts':dict(counts),'chordDurationQb':dict(counters),'chordRootAgreement':ratio(counters['chord.root'],counters['chord.reference']),'chordRootQualityAgreement':ratio(counters['chord.rootQuality'],counters['chord.reference']),'chordCoverage':ratio(counters['chord.covered'],counters['chord.reference']), 'nctExpectedEventRecall':ratio(counts['nct.detectedExpected'],counts['nct.expected']),'nctSupportedFindingPrecision':ratio(counts['nct.supportedFindings'],counts['nct.predictedFindings']),'modulationCaseAgreement':ratio(counts['modulation.correct'],counts['modulation.jobs'])}
    for key in ['boundary','cadences','cadenceexactSubtype','cadencelocation','cadencecandidateLocation','voiceLeading','fullVoiceLeading']:
        tp,fp,fn=[counts[key+'.'+k] for k in ['tp','fp','fn']];summary[key]={'precision':ratio(tp,tp+fp),'recall':ratio(tp,tp+fn),'f1':ratio(2*tp,2*tp+fp+fn)}
    return summary

def self_test():
    assert chord_token('C')==(0,'major');assert chord_token('Dm7')==(2,'minor-seventh');assert chord_token('G7')==(1,'dominant-seventh')
    assert chord_token('D(add9)')==(2,'major')
    assert chord_token('Dø7')==(2,'half-diminished-seventh')
    assert chord_token('D7/A(no3)')==(2,'dominant-seventh')
    assert cadence_type('Half cadence')=='HC';assert cadence_type('Perfect authentic cadence')=='PAC'
    exact=match_events([{'m':1}],[{'m':1}],lambda p,g:p==g);bad=match_events([{'m':2}],[{'m':1}],lambda p,g:p==g)
    assert (exact['tp'],exact['fp'],exact['fn'])==(1,0,0);assert (bad['tp'],bad['fp'],bad['fn'])==(0,1,1)
    case={'measures':[{'measure':1,'offset_qb':'0','duration_qb':'4'}]}
    gold=[{'start_qb':'0','end_qb':'4','root_tpc':0,'quality':'major','roman':'I'}]
    finding={'lens':'chords','annotation':{'position':{'measure':1,'offset':{'numerator':0,'denominator':1}},'chordSymbol':'C'}}
    assert chord_metrics(case,[finding],gold)['durationQb']['rootQuality']==4
    finding['annotation']['chordSymbol']='G'
    assert chord_metrics(case,[finding],gold)['durationQb'].get('rootQuality',0)==0
    negative={'lens':'modulation','annotation':{'label':'Modulation unproven','body':'G is a local center; an actual change cannot be demonstrated.'}}
    assert modulation_metrics([negative],{'expected':{'modulation':[]}})['correct']
    positive={'lens':'modulation','annotation':{'label':'C major to G major','body':'The later cadences confirm sustained G-major function.'}}
    assert modulation_metrics([positive],{'expected':{'modulation':[{'target':'G major'}]}})['correct']
    nct={'lens':'non-chord-tones','annotation':{'label':'Lower neighbor D4','body':'D4 returns to E4.'},'evidence':[{'measure':1,'voiceId':'S','offset':{'numerator':1,'denominator':4}}]}
    ref={'expected':{'nct':[{'measure':1,'offsetWhole':'1/4','voice':'S','pitch':'D4','types':['neighbor']}]}}
    assert nct_metrics([nct],ref)['detectedExpected']==1
    nct['evidence'][0]['offset']['numerator']=0
    assert nct_metrics([nct],ref)['detectedExpected']==0
    assert voice_rules({'annotation':{'label':'Chromatic augmented unison','body':'A melodic augmented unison, rather than a large melodic leap.'}})==['melodic-altered-interval']

def main():
    self_test();check_frozen();roundtrip()
    if '--preflight' in sys.argv:print('Frozen inputs, score roundtrip and scorer probes passed.');return
    references=load('references.json');cases=load('source-cases.json');computed=load('computed-references.json');rows=[]
    for correction in load('reference-corrections.json'):
        g=next(g for g in references[correction['case']]['expected']['nct'] if all(g[k]==correction[k] for k in ['measure','offsetWhole','voice','pitch']))
        assert g['types'] in [correction['oldTypes'],correction['newTypes']]
        g['types']=correction['newTypes']
    for file in sorted((OUT/'runs').glob('*/state.json')):
        state=json.loads(file.read_text());id=state['documentId'];findings=state.get('result',{}).get('findings',[]) if state.get('result') else []
        row={'run':file.parent.name,'case':id,'status':state['status'],'latencySeconds':state['latencySeconds'],'findingCount':len(findings),'message':state.get('message')}
        # Publication failures have no usable returned findings. They remain in
        # completion counts; conditional musical metrics use completed jobs.
        if state['status']=='current':
            if id in cases:row['chords']=chord_metrics(cases[id],findings,references[id]['gold'])
            row['cadences']=cadence_metrics(findings,references[id]);row['modulation']=modulation_metrics(findings,references[id]);row['nct']=nct_metrics(findings,references[id]);row['voiceLeading' if id.startswith('control-') else 'voiceLeadingDiagnostic']=voice_metrics(findings,computed[id])
            if 'fullNamedVoiceReference' in computed[id]:row['fullVoiceLeading']=voice_metrics(findings,computed[id],True)
        delivered={}
        if id in cases:delivered['chords']=chord_metrics(cases[id],findings,references[id]['gold'])
        delivered['cadences']=cadence_metrics(findings,references[id]);delivered['nct']=nct_metrics(findings,references[id]);delivered['modulation']=modulation_metrics(findings,references[id])
        if delivered['modulation'] and state['status']!='current':delivered['modulation']['correct']=False
        if id.startswith('control-'):delivered['voiceLeading']=voice_metrics(findings,computed[id])
        if 'fullNamedVoiceReference' in computed[id]:delivered['fullVoiceLeading']=voice_metrics(findings,computed[id],True)
        row['deliveryAdjusted']=delivered
        rows.append(row)
    metrics={'version':1,'rows':rows,'all':summarize(rows),'publishedCorpus':summarize([r for r in rows if r['case'].startswith('wide-')]),'controlled':summarize([r for r in rows if not r['case'].startswith('wide-')]),'limitations':['Six real pieces and six provisional authored examples; repeated samples are not independent repertoire.','No independent human review of authored labels or free-text extraction.','Cadence endpoint measure/type extraction and voice-leading prose classification need audit.','Voice-leading metrics cover only parallels/melodic core findings; additional claims retained for review.','Published chord metrics use label carry-forward to next predicted onset, not an explicit predicted duration contract.','NCT figures on authored controls only; omitted grace notes and lane normalization are recorded.']}
    metrics['deliveryAdjusted']={group:summarize([{**r,**r['deliveryAdjusted']} for r in rows if predicate(r)]) for group,predicate in [('publishedCorpus',lambda r:r['case'].startswith('wide-')),('controlled',lambda r:not r['case'].startswith('wide-'))]}
    metrics['evaluatorSha256']=hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
    reasons=Counter()
    for r in rows:
        message=r.get('message') or ''
        if r['status']=='current':reasons['published']+=1
        elif 'time limit' in message.lower():reasons['deadline']+=1
        elif 'overloaded' in message.lower():reasons['providerOverloaded']+=1
        elif any(s in message for s in ['JSON','double-quoted','Unexpected token','Expected property']):reasons['invalidJson']+=1
        else:reasons[r['status']]+=1
    latencies=sorted(r['latencySeconds'] for r in rows)
    metrics['execution']={'completedJobs':len(rows),'plannedJobs':load('protocol.json').get('repetitions',3)*len(load('inputs.json')),'outcomes':dict(reasons),'publicationRate':ratio(reasons['published'],len(rows)),'medianLatencySeconds':(latencies[(len(latencies)-1)//2]+latencies[len(latencies)//2])/2 if latencies else None}
    (OUT/'metrics.json').write_text(json.dumps(metrics,indent=2)+'\n');print(json.dumps({k:v for k,v in metrics.items() if k in ['publishedCorpus','controlled']},indent=2))

if __name__=='__main__':main()
