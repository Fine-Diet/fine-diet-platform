"""Hidden prompt for the manual Production dispatch credential.

Accepts exactly 64 lowercase hexadecimal characters. A single AppleScript
output terminator is removed and is not treated as part of the secret.
Any other whitespace, trimming, or cancellation is rejected. The secret is
never printed.
"""

import getpass
import re
import sys
import warnings

HEX = re.compile(r"^[0-9a-f]{64}$")


def parse_dispatch_secret(raw: str) -> str:
    if raw.endswith("\r\n"):
        body = raw[:-2]
    elif raw.endswith("\n") or raw.endswith("\r"):
        body = raw[:-1]
    else:
        body = raw
    if body.strip() != body or HEX.fullmatch(body) is None:
        raise ValueError("invalid")
    return body


def main() -> int:
    try:
        if "--stdin" in sys.argv:
            raw = sys.stdin.read()
        else:
            warnings.simplefilter("error", getpass.GetPassWarning)
            raw = getpass.getpass("Production EMAIL_CANARY_DISPATCH_SECRET: ")
        secret = parse_dispatch_secret(raw)
    except (EOFError, KeyboardInterrupt, getpass.GetPassWarning, OSError, ValueError):
        return 2
    del secret
    sys.stdout.write("ok\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
