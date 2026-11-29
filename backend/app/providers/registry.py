from app.collectors.jobs import (
    collect_birdeye_only,
    collect_dexscreener,
    collect_helius_only,
    collect_jupiter,
    collect_solana,
    collect_x_only,
)
from app.config import get_settings
from app.providers.base import ProviderAdapter
from app.providers.keyed import NEEDS_CREDENTIALS


class ProviderSlot:
    def __init__(self, provider_id: str, kind: str, key_name: str | None, collect) -> None:
        self.id = provider_id
        self.kind = kind
        self.key_name = key_name
        self.collect = collect

    def blocked(self) -> dict | None:
        if self.key_name and not getattr(get_settings(), self.key_name):
            return {
                "id": self.id,
                "kind": self.kind,
                "status": "unavailable",
                "detail": NEEDS_CREDENTIALS,
            }
        return None

    async def status(self):
        from app.providers.base import AdapterStatus

        blocked = self.blocked()
        if blocked:
            return AdapterStatus(**blocked)
        return AdapterStatus(
            id=self.id,
            kind=self.kind,
            status="unavailable",
            detail="not checked yet",
        )

    async def fetch(self, query: dict) -> dict:
        blocked = self.blocked()
        if blocked:
            from app.providers.base import ProviderUnavailable

            raise ProviderUnavailable(self.id)
        return self.collect()


ADAPTERS: dict[str, ProviderAdapter] = {
    slot.id: slot
    for slot in (
        ProviderSlot("solana_rpc", "chain", None, collect_solana),
        ProviderSlot("helius", "chain", "helius_api_key", collect_helius_only),
        ProviderSlot("birdeye", "market", "birdeye_api_key", collect_birdeye_only),
        ProviderSlot("dexscreener", "market", None, collect_dexscreener),
        ProviderSlot("jupiter", "quote", None, collect_jupiter),
        ProviderSlot("x", "social", "x_bearer_token", collect_x_only),
    )
}


def get_adapter(adapter_id: str) -> ProviderAdapter | None:
    return ADAPTERS.get(adapter_id)
