from pathlib import Path
import runpy

globals().update({name: value for name, value in runpy.run_path(str(Path(__file__).resolve().parents[3] / 'services/api/tests/test_review_regressions.py')).items() if not name.startswith('__')})
