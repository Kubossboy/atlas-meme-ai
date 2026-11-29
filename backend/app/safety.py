"""Paper-only guards. There is no signing or live-submission implementation."""

import os

FORBIDDEN_ENV_MARKERS = (
    "PRIVATE_KEY",
    "SEED_PHRASE",
    "MNEMONIC",
    "WALLET_SECRET",
    "SOLANA_KEYPAIR",
    "SECRET_KEY_BASE58",
)

FORBIDDEN_BODY_KEYS = {
    "private_key",
    "privatekey",
    "seed",
    "seed_phrase",
    "seedphrase",
    "mnemonic",
    "keypair",
    "secret_key",
    "wallet_secret",
}


class SecretMaterialRefused(Exception):
    """Raised when a caller tries to supply a key or seed."""


class LiveTradingDisabled(Exception):
    """Raised when any code path attempts to sign or submit a live order."""


def forbidden_env_names() -> list[str]:
    found: list[str] = []
    for name in os.environ:
        upper = name.upper()
        if any(marker in upper for marker in FORBIDDEN_ENV_MARKERS):
            found.append(name)
    return sorted(found)


def assert_safe_environment() -> None:
    found = forbidden_env_names()
    if found:
        names = ", ".join(found)
        raise SecretMaterialRefused(
            "Refusing to start: environment contains secret-material variables "
            f"({names}). ATLAS never reads private keys or seed phrases."
        )


def contains_secret_material(value: object) -> bool:
    if isinstance(value, dict):
        for key, item in value.items():
            if str(key).strip().lower().replace("-", "_") in FORBIDDEN_BODY_KEYS:
                return True
            if contains_secret_material(item):
                return True
        return False
    if isinstance(value, list):
        return any(contains_secret_material(item) for item in value)
    return False
