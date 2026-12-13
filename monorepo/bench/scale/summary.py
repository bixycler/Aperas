import json,sys
r=json.load(open(sys.argv[1]))
for k in ['mirror_mb','start','after_ready','probe_heap_limit_mb','account','peak_heapUsed_mb','peak_heapTotal_mb','status_resident','after_ops','peak_heapUsed_after_ops_mb','killed','still_alive','real_before','real_after','log_tail_service.log']:
    if k in r: print(k, r[k] if k!='start' else {x:r['start'][x] for x in ['wall_s','rc','err']})
for k,v in r.get('ops',{}).items(): print(' ',k,v if not isinstance(v,dict) else {a:b for a,b in v.items() if a!='out'})
