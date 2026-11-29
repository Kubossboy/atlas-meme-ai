from typing import Protocol

from pydantic import BaseModel


class ProviderUnavailable(Exception):
    def __init__(self, provider_id: str) -> None:
        self.provider_id = provider_id
        super().__init__(
            f"{provider_id} is not implemented/unavailable"
        )


class AdapterStatus(BaseModel):
    id: str
    kind: str
    status: str
    detail: str


class ProviderAdapter(Protocol):
    id: str
    kind: str

    async def status(self) -> AdapterStatus: ...

    async def fetch(self, query: dict) -> dict: ...


class NotImplementedAdapter:
    """Slot for a later phase. It never invents market or chain data."""

    def __init__(self, adapter_id: str, kind: str) -> None:
        self.id = adapter_id
        self.kind = kind

    async def status(self) -> AdapterStatus:
        return AdapterStatus(
            id=self.id,
            kind=self.kind,
            status="unavailable",
            detail="not implemented/unavailable",
        )

    async def fetch(self, query: dict) -> dict:
        raise ProviderUnavailable(self.id)
