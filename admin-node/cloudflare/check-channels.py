import json, requests, concurrent.futures, pathlib, urllib.parse
root=pathlib.Path(__file__).parent
output=root/'channels.json'
previous=json.loads(output.read_text()) if output.exists() else {}
def probe(channel):
    try:
        url=channel['url']
        for _ in range(3):
            r=requests.get(url,timeout=8)
            r.raise_for_status()
            if not r.text.strip().startswith('#EXTM3U'):
                return False
            links=[urllib.parse.urljoin(r.url,line.strip()) for line in r.text.splitlines() if line.strip() and not line.startswith('#')]
            if '#EXTINF:' in r.text:
                break
            url=links[0]
        else:
            return False
        with requests.get(links[-1],stream=True,timeout=8) as segment:
            segment.raise_for_status()
            b=next(segment.iter_content(1024))
            return len(b)>376 and (b[0]==b[188]==b[376]==71 or b[4:8] in (b'styp',b'moof',b'ftyp'))
    except (requests.RequestException,IndexError,StopIteration,ValueError):
        return False

rows=json.loads((root/'broadcasters.json').read_text(encoding='utf-8-sig'))
with concurrent.futures.ThreadPoolExecutor(6) as pool:
    checks=list(pool.map(probe,rows))
if not any(checks):
    raise SystemExit('All checks failed. Retaining previous catalog.')
old={c['id'] for c in previous.get('channels',[])}
misses={}
channels=[]
for row,ok in zip(rows,checks):
    key=row['id']
    print(key,'verified' if ok else 'unavailable')
    if not ok:
        misses[key]=min(3,previous.get('misses',{}).get(key,0)+1)
        # La 1 and La 2 play locally but may reject GitHub's runner region.
        if key not in old or (misses[key]>=3 and key not in {'la-1','la-2'}):
            continue
    channels.append(row)
output.write_text(json.dumps(dict(channels=channels,misses=misses),indent=2)+'\n')
