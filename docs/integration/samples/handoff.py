import base64
import hashlib
import hmac
import html
import json
import os
import secrets
import time


def encode(data):
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


secret = os.environ["NIHO_FINANCE_HANDOFF_SECRET"]
origin = os.environ["NIHO_FINANCE_APP_URL"].rstrip("/")
email = os.environ["SIGNED_IN_EMAIL"]
if not secret or not email or not origin.startswith("https://"):
    raise ValueError("Check sign-in settings")

iat = int(time.time())
header = encode(json.dumps({"alg": "HS256", "typ": "JWT"}).encode())
payload = encode(json.dumps({
    "email": email, "aud": origin, "iat": iat, "exp": iat + 60,
    "jti": secrets.token_hex(16),
}).encode())
data = header + "." + payload
ticket = data + "." + encode(hmac.digest(secret.encode(), data.encode(), hashlib.sha256))

print(f'<form method="post" target="finance" action="{html.escape(origin)}/sign-in/handoff">')
print(f'<input type="hidden" name="ticket" value="{ticket}">')
print('<button type="submit">ログイン</button></form>')
