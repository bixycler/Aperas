#!/usr/bin/env python3
"""Seeded synthetic Aperas mirror writer (scale survey, 2026-12-12).

Writes ArtifactNode.jsonld, BlockNode.jsonld, FolderNode.jsonld (and aperas.graph.json) into --out, in the
mirror format (JSON array, 2-space indent, as the engine's dump writes it), imitating the shape measured on
a copy of the real mirror (see shape.py): blocks by type, text length (lognormal, median 208 B, p95 766 B),
blocks per artifact (lognormal, median 58, p95 ~1800, capped), nesting depth ~7 from the folder root, 23% of
blocks holding a link (1.6 per linked block), 28% of list items carrying the orderedList/startIndex props,
0.05% tombstoned leaves.

  gengraph.py --out DIR --text-mb 10 [--seed 1] [--graph-index 0] [--graph-id g2] [--fixed-artifacts N]

--text-mb is the target of bytes of block text (the `text` fields, as shape.py counts them).
--graph-index sets the high bits of every id, so graphs of one project never share an id.
--fixed-artifacts N makes N artifacts of equal size instead of the lognormal spread (a threads graph: 2).
Prints one JSON line with the counts. Deterministic: the same arguments give the same bytes.
"""
import argparse, json, math, os, random, sys

ALPHA = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'


def enc(v):
    s = ''
    for _ in range(13):
        s = ALPHA[v & 31] + s
        v >>= 5
    return s


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', required=True)
    ap.add_argument('--text-mb', type=float, required=True)
    ap.add_argument('--seed', type=int, default=1)
    ap.add_argument('--graph-index', type=int, default=0)
    ap.add_argument('--graph-id', default=None)
    ap.add_argument('--fixed-artifacts', type=int, default=0)
    ap.add_argument('--mean-text', type=float, default=326.0, help='mean bytes of text per block, to turn the budget into a block count')
    a = ap.parse_args()
    rnd = random.Random(a.seed * 1000003 + a.graph_index)
    os.makedirs(a.out, exist_ok=True)

    # ---- text pool: pseudo-words, so a slice is a plausible run of words
    letters = 'etaoinshrdlucmfwypvbgkjqxz'
    vocab = []
    for _ in range(4000):
        n = min(12, max(2, int(rnd.gauss(5.5, 2.2))))
        vocab.append(''.join(letters[min(25, int(rnd.expovariate(0.18)))] for _ in range(n)))
    pool = ' '.join(vocab[min(len(vocab) - 1, int(rnd.paretovariate(0.8)) - 1 + rnd.randrange(0, 3000) * (rnd.random() < 0.5))] for _ in range(700000)) + ' '
    PL = len(pool)

    def words(nbytes):
        off = pool.find(' ', rnd.randrange(0, PL - nbytes - 20)) + 1
        s = pool[off:off + nbytes]
        cut = s.rfind(' ')
        return s[:cut] if cut > 8 else s

    # lognormal text length: median 208, p95 766
    SIG_T = math.log(766 / 208) / 1.645
    def text_len():
        return min(12000, max(12, int(208 * math.exp(rnd.gauss(0, SIG_T)))))

    TYPES = [('listItem', 0.864), ('heading', 0.054), ('paragraph', 0.052), ('code', 0.024), ('thematicBreak', 0.003), ('blockquote', 0.002), ('table', 0.001)]
    def pick_type():
        r = rnd.random()
        acc = 0
        for t, p in TYPES:
            acc += p
            if r < acc:
                return t
        return 'listItem'

    base = (a.graph_index + 1) << 44
    counter = [0]
    def nid():
        counter[0] += 1
        return enc(base + counter[0])

    total_blocks = max(8, int(a.text_mb * 1048576 / a.mean_text))
    # ---- artifact sizes
    sizes = []
    if a.fixed_artifacts:
        per = total_blocks // a.fixed_artifacts
        sizes = [per] * a.fixed_artifacts
    else:
        sig = math.log(1827 / 58) / 1.645
        cap = max(4000, int(total_blocks ** 0.5 * 12))
        left = total_blocks
        while left > 0:
            n = min(cap, max(2, int(58 * math.exp(rnd.gauss(0, sig)))))
            n = min(n, left)
            sizes.append(n)
            left -= n
    n_art = len(sizes)

    # ---- folders: root + sections, subfolders every ~60 artifacts
    root_id = 'FolderNode:' + nid()
    sections = ['design', 'issues', 'planning', 'history', 'discussion', 'concepts', 'archive']
    folders = [{'@id': root_id, '@type': 'FolderNode', 'title': 'Artifacts', 'text': words(150), 'root': True, 'children': []}]
    folder_children = {root_id: []}
    leaf_folders = []
    nf = max(1, min(len(sections) * 4, (n_art + 59) // 60)) if not a.fixed_artifacts else 1
    for i in range(nf):
        fid = 'FolderNode:' + nid()
        name = sections[i % len(sections)] + ('' if i < len(sections) else '-%d' % (i // len(sections)))
        folders.append({'@id': fid, '@type': 'FolderNode', 'title': name, 'text': words(120), 'parent': root_id, 'children': []})
        folder_children[fid] = []
        leaf_folders.append(fid)
        folder_children[root_id].append(fid)
    fold_by_id = {f['@id']: f for f in folders}

    art_f = open(os.path.join(a.out, 'ArtifactNode.jsonld'), 'w')
    blk_f = open(os.path.join(a.out, 'BlockNode.jsonld'), 'w')
    art_f.write('[\n')
    blk_f.write('[\n')
    first_art = [True]
    first_blk = [True]
    def put(f, first, obj):
        s = json.dumps(obj, indent=2, ensure_ascii=False)
        s = '\n'.join('  ' + l for l in s.split('\n'))
        if not first[0]:
            f.write(',\n')
        first[0] = False
        f.write(s)

    biggest = {'blocks': 0}
    stats = {'blocks': 0, 'text_bytes': 0, 'links': 0, 'linked': 0, 'tomb': 0, 'maxdepth': 0}
    # a block id of the graph is enc(base + k) for the k that a block took; to pick a link target we keep a
    # compact list of the block counters (not strings): ints in an array('Q')
    from array import array
    block_ctr = array('Q')

    for ai, nb in enumerate(sizes):
        aid = 'ArtifactNode:' + nid()
        fh = '%064x' % rnd.getrandbits(256)
        fid = leaf_folders[ai % len(leaf_folders)] if not a.fixed_artifacts else leaf_folders[0]
        folder_children[fid].append(aid)
        art_blocks = []   # ids of the blocks in this artifact (block-id strings), for local link targets
        # structure: stack of (id, kind, depth) open containers
        h1 = nid()
        first_child_ids = {}
        children_of = {}   # id -> list
        parent_of = {}
        recs = []          # (id, type, parent, text, title, props?) held until children are known: artifact-sized, bounded
        stack = [(h1, 1)]   # (id, depth below artifact)
        children_of[h1] = []
        recs.append([h1, 'heading', aid, 1, False])
        art_children = [h1]
        remaining = nb - 1
        last_heading = (h1, 1)
        list_stack = []     # open list items [(id, depth)]
        while remaining > 0:
            t = pick_type()
            bid = nid()
            tomb = t in ('paragraph', 'code', 'thematicBreak', 'blockquote', 'table') and rnd.random() < 0.0008
            if not tomb:
                block_ctr.append(counter[0])
            if t == 'heading':
                # pop to a heading level 2..4
                lvl = min(4, 2 + int(rnd.expovariate(1.2)))
                while len(stack) > 1 and stack[-1][1] >= lvl:
                    stack.pop()
                par = stack[-1][0]
                list_stack = []
                depth = stack[-1][1] + 1
                stack.append((bid, depth))
            elif t == 'listItem':
                # continue a list: sibling, nested child, or pop up
                r = rnd.random()
                if list_stack and r < 0.40:
                    # nest under the last item
                    par = list_stack[-1][0]
                    depth = list_stack[-1][1] + 1
                    if depth > 10:
                        list_stack.pop()
                        par = list_stack[-1][0] if list_stack else stack[-1][0]
                        depth = (list_stack[-1][1] + 1) if list_stack else stack[-1][1] + 1
                elif list_stack and r < 0.75:
                    # sibling of last item
                    list_stack.pop()
                    par = list_stack[-1][0] if list_stack else stack[-1][0]
                    depth = (list_stack[-1][1] + 1) if list_stack else stack[-1][1] + 1
                    if rnd.random() < 0.25 and list_stack:
                        list_stack.pop()
                        par = list_stack[-1][0] if list_stack else stack[-1][0]
                        depth = (list_stack[-1][1] + 1) if list_stack else stack[-1][1] + 1
                else:
                    list_stack = []
                    par = stack[-1][0]
                    depth = stack[-1][1] + 1
                list_stack.append((bid, depth))
            else:
                list_stack = []
                par = stack[-1][0]
                depth = stack[-1][1] + 1
            if not tomb:
                children_of.setdefault(par, []).append(bid)
            children_of.setdefault(bid, [])
            recs.append([bid, t, par, depth, tomb])
            if depth > stats['maxdepth']:
                stats['maxdepth'] = depth
            remaining -= 1

        # emit the artifact and its blocks
        for rec in recs:
            bid, t, par, depth, tomb = rec
            parent_ref = aid if par == aid else 'BlockNode:' + par
            tl = text_len()
            body = words(tl)
            if t == 'listItem':
                lead = words(rnd.randrange(6, 30))
                title = '**' + lead + '**'
                body = title + ': ' + body
            elif t == 'heading':
                title = '#' * min(4, depth) + ' ' + words(rnd.randrange(10, 50))
            else:
                title = bid
            node = {'@id': 'BlockNode:' + bid, '@type': 'BlockNode'}
            links = []
            if rnd.random() < 0.232:
                nl = 1
                while rnd.random() < 0.38 and nl < 12:
                    nl += 1
                for _ in range(nl):
                    # target: 70% an earlier block of this artifact's neighbourhood, 24% any earlier block of the graph, 6% an artifact
                    r = rnd.random()
                    if not block_ctr:
                        tgt = None
                    elif r < 0.76:
                        lo = max(0, len(block_ctr) - 400)
                        tgt = 'BlockNode:' + enc(base + block_ctr[rnd.randrange(lo, len(block_ctr))])
                    else:
                        tgt = 'BlockNode:' + enc(base + block_ctr[rnd.randrange(0, len(block_ctr))])
                    if tgt is None:
                        continue
                    ltitle = words(rnd.randrange(14, 60))
                    pos = len(body) + (1 if body else 0)
                    # append the link to the text at the end of the text (a position is the offset of the '[')
                    body = body + ' [' + ltitle + '](aperas://id/' + tgt + ')'
                    lid = nid(); pid = nid()
                    links.append({'@id': 'BlockNode:%s:links:Link:%s' % (bid, lid), '@type': 'Link', 'target': tgt,
                                  'props': [{'@id': 'BlockNode:%s:links:Link:%s:props:StringProp:%s' % (bid, lid, pid), '@type': 'StringProp', 'key': 'position', 'value': str(pos)}]})
                stats['linked'] += 1
                stats['links'] += len(links)
            if links:
                node['links'] = links
            if t == 'listItem' and rnd.random() < 0.28:
                p1 = nid(); p2 = nid()
                node['props'] = [
                    {'@id': 'BlockNode:%s:props:StringProp:%s' % (bid, p1), '@type': 'StringProp', 'key': 'orderedList', 'value': 'true' if rnd.random() < 0.15 else 'false'},
                    {'@id': 'BlockNode:%s:props:StringProp:%s' % (bid, p2), '@type': 'StringProp', 'key': 'startIndex', 'value': '1'},
                ]
            node['title'] = title
            node['text'] = body
            node['parent'] = parent_ref
            node['type'] = t
            kids = children_of.get(bid, [])
            # a tombstoned leaf: no parent, formerParent, and not among the parent's children
            if tomb:
                node['tombstonedAt'] = '2026-12-12T12:00:00.000Z'
                node['formerParent'] = parent_ref
                del node['parent']
                stats['tomb'] += 1
            node['children'] = ['BlockNode:' + k for k in children_of.get(bid, [])] if not kids else ['BlockNode:' + k for k in kids]
            put(blk_f, first_blk, node)
            stats['blocks'] += 1
            stats['text_bytes'] += len(body.encode())
        if nb > biggest['blocks']:
            biggest.update(artifact=aid, h1='BlockNode:' + h1, blocks=nb, title='doc-%06d.md' % ai, folder=fid, path=fold_by_id[fid]['title'] + '/doc-%06d.md' % ai)
        art = {'@id': aid, '@type': 'ArtifactNode',
               'props': [{'@id': '%s:props:StringProp:%s' % (aid, nid()), '@type': 'StringProp', 'key': 'description', 'value': words(150)}],
               'title': 'doc-%06d.md' % ai, 'text': words(160), 'parent': fid, 'children': ['BlockNode:' + h1],
               'fileHash': fh, 'lastTrackedAt': '2026-12-12T12:00:00.000Z', 'ingestedHash': fh, 'lastIngestedAt': '2026-12-12T12:00:00.000Z'}
        put(art_f, first_art, art)

    art_f.write('\n]\n')
    blk_f.write('\n]\n')
    art_f.close(); blk_f.close()
    # folder-level paragraph blocks are skipped; folders carry their text themselves
    for fid, kids in folder_children.items():
        fold_by_id[fid]['children'] = kids
    with open(os.path.join(a.out, 'FolderNode.jsonld'), 'w') as f:
        f.write(json.dumps(folders, indent=2, ensure_ascii=False) + '\n')
    meta = {'storedShape': 2}
    if a.graph_id:
        meta = {'graphId': a.graph_id, 'storedShape': 2}
    with open(os.path.join(a.out, 'aperas.graph.json'), 'w') as f:
        json.dump(meta, f, indent=2); f.write('\n')
    stats.update(biggest=biggest, mid_block='BlockNode:' + enc(base + block_ctr[len(block_ctr) // 2]), artifacts=n_art, folders=len(folders), file_bytes={k: os.path.getsize(os.path.join(a.out, k + '.jsonld')) for k in ['ArtifactNode', 'BlockNode', 'FolderNode']})
    print(json.dumps(stats))


if __name__ == '__main__':
    main()
