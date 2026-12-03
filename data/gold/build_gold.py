"""Resolve the hand-written annotations to verbatim slices and write the gold file.

Paths are resolved from this file, not from the shell's cwd: running the script
from `data/raw` used to drop a second gold file next to the sources.
"""
import json, re, sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from annotations import GOLD

GOLD_DIR = Path(__file__).resolve().parent
RAW_DIR = GOLD_DIR.parent / 'raw'
OUT = GOLD_DIR / 'gold-50.jsonl'

DIAC = re.compile(r'[\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06ed\u0640]')
PUNCT = re.compile(r'[\u060c\u061b\u061f.,:;!?()\[\]{}"\'«»\u2013\u2014\u2026|/\\-]')


def unified(ch):
    if ch in '\u0622\u0623\u0625\u0671':
        return '\u0627'
    if ch == '\u0649':
        return '\u064a'
    if ch == '\u0629':
        return '\u0647'
    if ch == '\u0624':
        return '\u0648'
    if ch == '\u0626':
        return '\u064a'
    if ch == '\u0621':
        return ''
    return ch


def view_with_map(text):
    """Diacritic-free unified view plus map[i] -> index in text."""
    chars, idx = [], []
    for i, ch in enumerate(text):
        if DIAC.match(ch):
            continue
        ch = unified(ch)
        if not ch:
            continue
        if PUNCT.match(ch):
            ch = ' '
        if ch == ' ' and chars and chars[-1] == ' ':
            continue
        chars.append(ch)
        idx.append(i)
    return ''.join(chars), idx


def norm(s):
    chars = []
    for ch in s:
        if DIAC.match(ch):
            continue
        ch = unified(ch)
        if not ch:
            continue
        if PUNCT.match(ch):
            ch = ' '
        chars.append(ch)
    return re.sub(r'\s+', ' ', ''.join(chars)).strip()


def find(view, idx, needle, start=0, what='name'):
    pos = view.find(needle, start)
    if pos < 0:
        raise ValueError(f'{what} not found: {needle!r}')
    return pos, pos + len(needle)


ARABIC_LETTER = re.compile(r'[\u0621-\u063a\u0641-\u064a]')


def whole_word(text, start, end):
    """Widen [start, end) to the whole printed word.

    `unified()` drops the hamza and matching ignores diacritics, so a name
    annotated as «أنس» resolves to «أَنَس» inside «أَنَسًا» and the slice would
    cut the tanwin off. A raw_name must be the complete printed word (D4), so
    the slice is extended over contiguous letters and hamzas — a space ends it.
    """
    while True:
        k = end
        while k < len(text) and DIAC.match(text[k]):
            k += 1
        if k < len(text) and ARABIC_LETTER.match(text[k]):
            end = k + 1
        else:
            break
    return start, end


def build(rec, ann):
    text = rec['text']
    view, idx = view_with_map(text)
    anchor = norm(ann['anchor'])
    a0, _ = find(view, idx, anchor, 0, 'anchor')
    cut = idx[a0]

    chains = []
    for chain in ann['chains']:
        links = []
        cursor = 0
        for order, (name, term) in enumerate(chain):
            n = norm(name)
            s, e = find(view, idx, n, cursor, f'link {order} {name!r}')
            if idx[s] >= cut:
                raise ValueError(f'link {name!r} starts after the boundary')
            w0, w1 = whole_word(text, idx[s], idx[e - 1] + 1)
            raw = text[w0:w1].strip()
            links.append({'position': len(links), 'rawName': raw, 'transmissionTerm': term})
            cursor = e
        chains.append({'kind': chain_kind(ann), 'links': links})

    isnad = text[:cut].strip()
    matn = text[cut:].strip()
    if not matn:
        raise ValueError('empty matn')
    if view.find(anchor) < 0:
        raise ValueError('anchor vanished')
    return {
        'schemaVersion': 1,
        'hadithId': rec['id'],
        'book': rec['book'],
        'refNumber': rec['refNumber'],
        'refLabel': rec['refLabel'],
        'sourceNumber': rec['sourceNumber'],
        'arabicText': text,
        'isnadText': isnad,
        'matnText': matn,
        'chains': chains,
        'strata': ann['strata'],
        'reviewer': 'omar',
        'reviewedAt': '2026-12-03',
        'notes': ann.get('notes', ''),
        'needsReview': bool(ann.get('review')),
        'reviewReasons': list(ann.get('review', [])),
    }


def chain_kind(ann):
    for k in ('muallaq', 'mursal', 'tahwil'):
        if k in ann['strata']:
            return k
    return 'main'


def load(path, book):
    """Read the normalized `data/raw/<book>.json` written by `ingest`.

    The raw file is `{book, source, fetchedAt, count, records:[RawHadith]}`;
    the gold set is keyed by the printed reference label, not by array index.
    """
    d = json.load(open(path))
    rows = {}
    for h in d['records']:
        text = re.sub(r'\s+', ' ', h['arabicText']).strip()
        if not text:
            continue
        label = str(h['refLabel'])
        rows[label] = {
            'id': h['id'], 'book': h['book'], 'refLabel': label,
            'refNumber': h['refNumber'],
            'sourceNumber': h['sourceNumber'],
            'text': text,
        }
    return rows


B = load(RAW_DIR / 'bukhari.json', 'bukhari')
M = load(RAW_DIR / 'muslim.json', 'muslim')

out, errors = [], []
for ann in GOLD:
    rows = B if ann['book'] == 'bukhari' else M
    rec = rows.get(ann['label'])
    if not rec:
        errors.append(f"{ann['book']}:{ann['label']} missing")
        continue
    try:
        row = build(rec, ann)
        # invariants
        for chain in row['chains']:
            for link in chain['links']:
                assert link['rawName'] in row['isnadText'], (row['hadithId'], link)
        out.append(row)
    except Exception as exc:  # noqa: BLE001
        errors.append(f"{ann['book']}:{ann['label']} -> {exc}")

print('gold rows:', len(out), 'errors:', len(errors))
for e in errors:
    print('ERR', e)
if errors:
    sys.exit(1)

out.sort(key=lambda r: (r['book'], r['refNumber'] or 0))
with open(OUT, 'w', encoding='utf-8') as fh:
    for row in out:
        fh.write(json.dumps(row, ensure_ascii=False) + '\n')

kinds = {}
for row in out:
    for chain in row['chains']:
        kinds[chain['kind']] = kinds.get(chain['kind'], 0) + 1
print('rows', len(out), 'bukhari', sum(1 for r in out if r['book'] == 'bukhari'),
      'muslim', sum(1 for r in out if r['book'] == 'muslim'))
print('chains', sum(len(r['chains']) for r in out), kinds)
