"""Cross-check our SigV4 signer against botocore for the same requests. Needs a throwaway venv with: pip install botocore httpx

    python tools/dev/check-sigv4.py
"""
import datetime as dt, hashlib, sys
import pathlib; sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2] / 'services' / 'api'))
import botocore.auth as bauth
from botocore.awsrequest import AWSRequest
from botocore.credentials import Credentials
from app.s3 import sign, uri_encode

FIXED = dt.datetime(2026, 11, 19, 3, 4, 5)
class Frozen(dt.datetime):
    @classmethod
    def utcnow(cls): return FIXED
    @classmethod
    def now(cls, tz=None): return FIXED.replace(tzinfo=tz) if tz else FIXED
bauth.datetime.datetime = Frozen

AK, SK = 'AKIAEXAMPLEKEY0001', 'super-secret-key-0123456789'
cases = [
    ('PUT', 'https://s3.example.com/yixu-bucket/' + uri_encode('u/abc123/blob-1'), b'hello ciphertext', {'Content-Type': 'application/octet-stream'}),
    ('GET', 'https://s3.example.com/yixu-bucket/' + uri_encode('u/abc123/blob-1'), b'', {}),
    ('DELETE', 'https://s3.example.com/yixu-bucket/' + uri_encode('prefix/u/用户 1/照片$1.bin'), b'', {}),
    ('HEAD', 'https://yixu-bucket.s3.eu-west-1.amazonaws.com/' + uri_encode('a b/c~d_e-f.g'), b'', {}),
    ('PUT', 'http://minio.lan:9000/yixu-bucket/' + uri_encode('x/y'), b'x' * 5000, {'Content-Type': 'application/octet-stream'}),
]
ok = True
for method, url, body, headers in cases:
    req = AWSRequest(method=method, url=url, data=body, headers=dict(headers))
    req.headers['x-amz-content-sha256'] = hashlib.sha256(body).hexdigest()
    bauth.S3SigV4Auth(Credentials(AK, SK), 's3', 'us-east-1').add_auth(req)
    theirs = req.headers['Authorization']
    from urllib.parse import urlparse
    u = urlparse(url)
    mine = sign(method, u.netloc, u.path, {}, headers, hashlib.sha256(body).hexdigest(), FIXED.replace(tzinfo=dt.timezone.utc), AK, SK, 'us-east-1')['Authorization']
    same = theirs.split('Signature=')[1] == mine.split('Signature=')[1]
    ok &= same
    print('MATCH' if same else 'DIFFER', method, u.netloc, u.path[:50])
    if not same: print(' botocore:', theirs, '\n mine    :', mine)
print('ALL MATCH' if ok else 'MISMATCH')
