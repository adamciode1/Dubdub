"""Structural audit of downloaded packs. Usage: python3 pack-audit.py <dir containing p*/x unzipped packs>
Needs ffprobe/ffmpeg."""
import json, os, re, subprocess, sys, glob
ROOT = sys.argv[1] if len(sys.argv) > 1 else '/tmp/audit'

def ini(path):
    d = {}
    for line in open(path, encoding='utf-8-sig', errors='replace'):
        line = line.strip()
        if '=' not in line or line.startswith('['): continue
        k, v = line.split('=', 1)
        v = v.strip()
        try: d[k.strip()] = json.loads(v)
        except Exception:
            if v.startswith('['):
                d[k.strip()] = [ (float(x) if re.fullmatch(r'-?[\d.]+', x.strip().strip('"\'')) else x.strip().strip('"\'')) for x in v.strip('[]').split(',') if x.strip()]
            else: d[k.strip()] = v.strip('"')
    return d

def probe(f):
    r = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'stream=codec_name,sample_rate,channels,width,height:format=duration', '-of', 'json', f], capture_output=True, text=True)
    try: return json.loads(r.stdout)
    except Exception: return {}

def lead_silence(f):
    # seconds of leading silence and peak level
    r = subprocess.run(['ffmpeg', '-v', 'info', '-i', f, '-af', 'silencedetect=n=-40dB:d=0.05,volumedetect', '-f', 'null', '-'], capture_output=True, text=True)
    e = r.stderr
    starts = [float(x) for x in re.findall(r'silence_start: ([\d.]+)', e)]
    ends = [float(x) for x in re.findall(r'silence_end: ([\d.]+)', e)]
    lead = ends[0] if starts and starts[0] < 0.01 and ends else 0.0
    peak = re.findall(r'max_volume: ([-\d.]+) dB', e)
    return lead, float(peak[0]) if peak else None

summary = []
for d in sorted(glob.glob(os.path.join(ROOT, 'p*/x'))):
    root = None
    for dp, dn, fn in os.walk(d):
        if any(f.lower() == '_pack_info.ini' for f in fn) or sum(f.endswith(('.ini','.txt')) for f in fn) > 2:
            root = dp; break
    if not root: print('NO ROOT', d); continue
    files = os.listdir(root)
    lines = []
    for f in sorted(files):
        if not f.endswith(('.ini','.txt')) or f.startswith('_') or f.lower().startswith('readme'): continue
        i = ini(os.path.join(root, f))
        base = f[:-4]
        aud = next((os.path.join(root, base + e) for e in ('.ogg', '.wav', '.mp3', '.m4a', '.opus') if os.path.exists(os.path.join(root, base + e))), None)
        dur = float(probe(aud).get('format', {}).get('duration', 0)) if aud else 0
        ts = i.get('dub_timestamps', [])
        ts = ts if isinstance(ts, list) else [ts]
        ch = i.get('dub_characters', [])
        lead, peak = lead_silence(aud) if aud else (0, None)
        lines.append(dict(name=base, ts=ts, ch=ch if isinstance(ch, list) else [ch], dur=dur, lead=lead, peak=peak, audio=bool(aud), keys=sorted(i.keys())))
    vid = next((os.path.join(root, f) for f in files if f.lower().startswith('dub_video')), None)
    back = next((os.path.join(root, f) for f in files if f.lower().startswith('_backing')), None)
    vp = probe(vid) if vid else {}
    bp = probe(back) if back else {}
    vdur = float(vp.get('format', {}).get('duration', 0) or 0)
    bdur = float(bp.get('format', {}).get('duration', 0) or 0)
    multi = [l['name'] for l in lines if len(l['ts']) > 1]
    noch = [l['name'] for l in lines if not l['ch']]
    multich = [l['name'] for l in lines if len(l['ch']) > 1]
    # overlaps (any, and same character), using first timestamp
    occ = sorted([(t, t + l['dur'], l['ch'][0] if l['ch'] else '', l['name']) for l in lines for t in l['ts']])
    ov_any = sum(1 for a, b in zip(occ, occ[1:]) if b[0] < a[1] - 0.05)
    ov_same = 0
    by = {}
    for o in occ: by.setdefault(o[2], []).append(o)
    for k, v in by.items(): ov_same += sum(1 for a, b in zip(v, v[1:]) if b[0] < a[1] - 0.05)
    last_end = max((o[1] for o in occ), default=0)
    sr = set((s.get('codec_name'), s.get('sample_rate'), s.get('channels')) for l in lines[:3] for s in probe(next((os.path.join(root,l['name']+e) for e in ('.ogg','.mp3','.wav') if os.path.exists(os.path.join(root,l['name']+e))),'')).get('streams', []) ) if lines else set()
    print(f"\n== {os.path.basename(root)[:50]}  lines={len(lines)} video={vdur:.1f}s {[(s.get('codec_name'), s.get('width'), s.get('height')) for s in vp.get('streams', []) if s.get('width')]} backing={bdur:.1f}s {[ (s.get('codec_name'),s.get('sample_rate'),s.get('channels')) for s in bp.get('streams',[])]}")
    print(f"   multi-ts={len(multi)} {multi[:4]}  no-char={len(noch)} multi-char={len(multich)}  overlaps any={ov_any} same-char={ov_same}  lastLineEnd={last_end:.1f}")
    print(f"   line audio fmt={sr}  lead-silence max={max((l['lead'] for l in lines), default=0):.2f}s avg={sum(l['lead'] for l in lines)/max(1,len(lines)):.2f}s  peak max={max([l['peak'] or -99 for l in lines] or [-99]):.1f}dB  keys={sorted(set(k for l in lines for k in l['keys']))}")
    if len(multi): print('   multi example', [(l['name'], l['ts']) for l in lines if len(l['ts']) > 1][:2])
    summary.append(dict(name=os.path.basename(root), lines=len(lines), multi=len(multi), ov_same=ov_same, ov_any=ov_any, vdur=vdur, bdur=bdur, last=last_end))
json.dump(summary, open(os.path.join(ROOT, 'summary.json'), 'w'))
