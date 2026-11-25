"""Windows user-scoped data protection; no plaintext storage fallback."""

import ctypes as c
import sys
from ctypes import wintypes as w


class _Blob(c.Structure):
    _fields_ = [("size", w.DWORD), ("data", c.c_void_p)]


def protect(value: bytes, scope: bytes) -> bytes:
    return _transform(value, scope, encrypt=True)


def unprotect(value: bytes, scope: bytes) -> bytes:
    return _transform(value, scope, encrypt=False)


def _transform(value: bytes, scope: bytes, *, encrypt: bool) -> bytes:
    if sys.platform != "win32" or not 0 < len(value) <= 16_384:
        raise OSError("Windows credential storage unavailable")
    crypt = c.WinDLL("crypt32.dll", use_last_error=True, winmode=0x800)
    kernel = c.WinDLL("kernel32.dll", use_last_error=True, winmode=0x800)
    release = kernel.LocalFree
    release.argtypes = [c.c_void_p]
    release.restype = c.c_void_p
    api = crypt.CryptProtectData if encrypt else crypt.CryptUnprotectData
    api.argtypes = [
        c.POINTER(_Blob),
        c.c_void_p,
        c.POINTER(_Blob),
        c.c_void_p,
        c.c_void_p,
        w.DWORD,
        c.POINTER(_Blob),
    ]
    api.restype = w.BOOL
    source, entropy = c.create_string_buffer(value), c.create_string_buffer(scope)
    data = _Blob(len(value), c.addressof(source))
    context = _Blob(len(scope), c.addressof(entropy))
    output = _Blob()
    try:
        # No machine-wide decryption and no prompt-based flow.
        if not api(c.byref(data), None, c.byref(context), None, None, 0x1, c.byref(output)):
            raise OSError("Windows credential operation failed")
        if not output.data or not 0 < output.size <= 16_384:
            raise OSError("Invalid protected credential")
        return c.string_at(output.data, output.size)
    finally:
        c.memset(source, 0, c.sizeof(source))
        if output.data:
            if not encrypt:
                c.memset(output.data, 0, output.size)
            release(output.data)
