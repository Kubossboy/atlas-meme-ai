from app.providers.base import NotImplementedAdapter, ProviderAdapter

# Provider adapters from the master spec. None of them call a network in Phase 1.
ADAPTERS: dict[str, ProviderAdapter] = {
    adapter.id: adapter
    for adapter in (
        NotImplementedAdapter("solana_rpc", "chain"),
        NotImplementedAdapter("helius", "chain"),
        NotImplementedAdapter("birdeye", "market"),
        NotImplementedAdapter("dexscreener", "market"),
        NotImplementedAdapter("jupiter", "quote"),
        NotImplementedAdapter("x", "social"),
    )
}


def get_adapter(adapter_id: str) -> ProviderAdapter | None:
    return ADAPTERS.get(adapter_id)
