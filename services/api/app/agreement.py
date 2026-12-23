import json
from pathlib import Path

VERSION = '2026-11-26'
SECTIONS = json.loads((Path(__file__).with_name('agreements') / f'{VERSION}.json').read_text(encoding='utf-8'))
