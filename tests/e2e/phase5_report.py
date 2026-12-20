"""Recompute paired summary statistics from redacted per-trial data. No network."""
import json
from pathlib import Path
from statistics import median
import sys


def summarize(rows):
    groups = {}
    for r in rows:
        if not r.get('cohort'):
            continue
        key = (r['phase'], r['runner'], r['case'], r['side'])
        groups.setdefault(key, []).append(r)
    result = {}
    for key, runs in groups.items():
        reported = [r for r in runs if r['calls'] and r['calls'] == r.get('reported_calls')]
        stats = dict(n=len(runs), complete=sum(r['passed'] for r in runs),
                     timeouts=sum(r.get('timeout', False) for r in runs),
                     metered=len(reported))
        for k in ('calls', 'retries', 'seconds'):
            vals = [r[k] for r in runs if r.get(k) is not None]
            stats[k] = median(vals) if vals else None
        # Include completed provider calls on a failed task. Missing usage
        # stays unknown, including missing partial usage on interrupted turns.
        if reported:
            for v in ('input', 'cached', 'output'):
                stats[v] = median(r[v] for r in reported)
            stats['uncached'] = median(r['input']-r['cached'] for r in reported)
            stats['total'] = median(r['input']+r['output'] for r in reported)
            stats['est'] = median(sum(r['prompt_estimates']) for r in reported) if key[2] != 'chat' else None
        result[key] = stats
    for key, stats in result.items():
        if key[-1] != 'synod':
            continue
        ref = result[(*key[:-1], 'direct')]
        for field in ['input', 'uncached', 'total', 'seconds']:
            if ref.get(field) and stats.get(field) is not None:
                stats[field+'_pct'] = round(100*(stats[field]/ref[field]-1), 3)
        limit = 5 if key[2] == 'chat' else 15
        valid = all(g['n'] == g['complete'] == g['metered'] and g['n'] >= 3 for g in (ref, stats))
        stats['token_target'] = (stats['metered'] >= 3 and ref['metered'] >= 3 and
                                 max(stats['input_pct'], stats['total_pct']) <= limit)
        stats['clean_pass'] = valid and stats['token_target']
    return result


if __name__ == '__main__':
    rows = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))['samples']
    for k, v in sorted(summarize(rows).items()):
        print('/'.join(k), json.dumps(v))
    print('Unpaired and setup attempts:', sum(not r.get('cohort') for r in rows))
