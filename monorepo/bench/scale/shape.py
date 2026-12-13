import json,sys,collections,statistics
def pct(a,p):
    a=sorted(a); return a[min(len(a)-1,int(len(a)*p))] if a else 0
def shape(d):
    out={}
    nodes={}
    for k in ['ArtifactNode','BlockNode','FolderNode']:
        try: nodes[k]=json.load(open(f'{d}/{k}.jsonld'))
        except FileNotFoundError: nodes[k]=[]
    B=nodes['BlockNode']; A=nodes['ArtifactNode']; F=nodes['FolderNode']
    print(d,'folders',len(F),'artifacts',len(A),'blocks',len(B))
    byid={n['@id']:n for k in nodes for n in nodes[k]}
    # keys seen
    kc=collections.Counter(k for n in B for k in n); print(' block keys',dict(kc))
    kc=collections.Counter(k for n in A for k in n); print(' artifact keys',dict(kc))
    tomb=sum(1 for n in B if n.get('tombstonedAt') or any(p.get('key')=='tombstonedAt' for p in n.get('props',[]))); print(' tombstoned blocks',tomb)
    types=collections.Counter(n.get('type') for n in B); print(' types',dict(types.most_common()))
    tl=[len((n.get('text') or '').encode()) for n in B]
    print(' text bytes total',sum(tl),'mean %.0f median %d p95 %d p99 %d max %d'%(statistics.mean(tl),statistics.median(tl),pct(tl,.95),pct(tl,.99),max(tl)))
    nz=[x for x in tl if x]; print(' nonempty',len(nz),'mean %.0f median %d p95 %d'%(statistics.mean(nz),statistics.median(nz),pct(nz,.95)))
    # per artifact: count blocks by root walk
    depth={}
    def dep(i):
        if i in depth: return depth[i]
        n=byid.get(i); 
        if not n or not n.get('parent'): depth[i]=0; return 0
        depth[i]=-1  # cycle guard
        depth[i]=1+dep(n['parent']); return depth[i]
    def art(i):
        while i in byid and not i.startswith('ArtifactNode'):
            p=byid[i].get('parent'); 
            if not p: return None
            i=p
        return i if i in byid else None
    cnt=collections.Counter(); sz=collections.Counter(); links=0; lb=0; lpb=[]
    for n in B:
        a=art(n['@id']); cnt[a]+=1; sz[a]+=len((n.get('text') or '').encode())
        L=len(n.get('links',[])); 
        if L: lb+=1; links+=L; lpb.append(L)
    cs=list(cnt.values()); print(' artifacts with blocks',len(cs),'blocks/art mean %.1f median %d p95 %d max %d'%(statistics.mean(cs),statistics.median(cs),pct(cs,.95),max(cs)))
    ss=list(sz.values()); print(' bytes/art mean %.0f median %d p95 %d max %d'%(statistics.mean(ss),statistics.median(ss),pct(ss,.95),max(ss)))
    ds=[dep(n['@id']) for n in B]; print(' depth (root=0) mean %.1f median %d p95 %d max %d'%(statistics.mean(ds),statistics.median(ds),pct(ds,.95),max(ds)))
    ch=[len(n.get('children',[])) for n in B]; print(' children per block mean %.2f p95 %d max %d, blocks with children %d'%(statistics.mean(ch),pct(ch,.95),max(ch),sum(1 for c in ch if c)))
    ach=[len(n.get('children',[])) for n in A]; 
    if ach: print(' top-level children per artifact mean %.1f median %d p95 %d max %d'%(statistics.mean(ach),statistics.median(ach),pct(ach,.95),max(ach)))
    print(' blocks with link',lb,'(%.1f%%)'%(100*lb/max(1,len(B))),'links total',links,'links per linked block mean %.2f max %d'%(links/max(1,lb),max(lpb) if lpb else 0),'links per block %.3f'%(links/max(1,len(B))))
    al=sum(len(n.get('links',[])) for n in A); print(' artifact-level links',al)
    # props
    pc=collections.Counter(p.get('key') for n in B for p in n.get('props',[])); print(' block props',dict(pc))
    pa=collections.Counter(p.get('key') for n in A for p in n.get('props',[])); print(' artifact props',dict(pa))
    # file sizes
    import os
    print(' file bytes',{k:os.path.getsize(f'{d}/{k}.jsonld') for k in nodes if os.path.exists(f'{d}/{k}.jsonld')})
    tb=sum(len(json.dumps(n)) for n in B); print(' json bytes/block %.0f'%(tb/len(B)))
for d in sys.argv[1:]: shape(d)
