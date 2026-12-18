"""Check project-relative URLs and published preview downloads without running app code."""
import json
import re
import sys
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / 'site'
ASSETS = {asset['browser_download_url'] for asset in json.loads(
    Path(sys.argv[1]).read_text(encoding='utf-8-sig')
)['assets']}


class Links(HTMLParser):
    def __init__(self):
        super().__init__()
        self.refs = []
        self.ids = set()

    def handle_starttag(self, tag, attrs):
        for key, value in attrs:
            if key in ('href', 'src'):
                self.refs.append(value)
            if key == 'id':
                assert value not in self.ids, f'Duplicate ID {value}'
                self.ids.add(value)


def check(base, urls):
    for ref in urls:
        if '/releases/download/' in ref:
            assert ref in ASSETS, f'Missing published asset {ref}'
        url = urlsplit(ref)
        if url.scheme:
            assert url.scheme == 'https', ref
        elif base == SITE and url.fragment:
            assert url.fragment in html.ids, f'Missing section {ref}'
        else:
            target = (base / unquote(url.path)).resolve()
            assert target.is_relative_to(base) and target.exists(), f'Missing file {ref}'


html = Links()
html.feed((SITE / 'index.html').read_text(encoding='utf8'))
check(SITE, html.refs)
check(SITE, re.findall(r'url\(([^)]+)\)', (SITE / 'style.css').read_text(encoding='utf8')))
check(ROOT, re.findall(r'\]\(([^)]+)\)', (ROOT / 'README.md').read_text(encoding='utf8')))
print('Verified local links, walkthrough assets and published downloads.')
