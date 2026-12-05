"""API keys of providers, kept in the operating system's secret storage.

On Windows this is the Credential Manager (via `keyring`). Keys never go to the project,
settings files or logs. Without a usable keyring backend (e.g. a headless Linux server)
keys are kept in memory only, for the lifetime of the engine, and a warning is logged.
"""

from __future__ import annotations

import contextlib
import logging
from typing import Protocol

log = logging.getLogger(__name__)

SERVICE = "StoryCut"


class SecretStore(Protocol):
    def get(self, name: str) -> str | None: ...
    def set(self, name: str, value: str | None) -> None: ...
    @property
    def persistent(self) -> bool: ...


class MemorySecretStore:
    def __init__(self) -> None:
        self._data: dict[str, str] = {}

    @property
    def persistent(self) -> bool:
        return False

    def get(self, name: str) -> str | None:
        return self._data.get(name)

    def set(self, name: str, value: str | None) -> None:
        if value:
            self._data[name] = value
        else:
            self._data.pop(name, None)


class KeyringSecretStore:
    def __init__(self) -> None:
        import keyring

        self._keyring = keyring

    @property
    def persistent(self) -> bool:
        return True

    def get(self, name: str) -> str | None:
        return self._keyring.get_password(SERVICE, name)

    def set(self, name: str, value: str | None) -> None:
        if value:
            self._keyring.set_password(SERVICE, name, value)
        else:
            with contextlib.suppress(self._keyring.errors.PasswordDeleteError):
                self._keyring.delete_password(SERVICE, name)


def open_secret_store() -> SecretStore:
    try:
        import keyring
        from keyring.backends import fail

        backend = keyring.get_keyring()
        if isinstance(backend, fail.Keyring) or backend.priority <= 0:
            raise RuntimeError(f"no usable keyring backend ({type(backend).__name__})")
        log.info("API keys are stored in %s", type(backend).__name__)
        return KeyringSecretStore()
    except Exception as exc:
        log.warning("System key storage unavailable, keys stay in memory only: %s", exc)
        return MemorySecretStore()
