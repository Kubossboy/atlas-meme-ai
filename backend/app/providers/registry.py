from app.providers.base import NotImplementedAdapter, ProviderAdapter

# Concrete vendor adapters are registered in later phases by replacing these
# slots. Phase 1 does not call external APIs and does not return sample data.
ADAPTERS: dict[str, ProviderAdapter] = {
    adapter.id: adapter
    for adapter in (
        NotImplementedAdapter("chain_reader", "chain"),
        NotImplementedAdapter("market_data", "market"),
        NotImplementedAdapter("social", "social"),
    )
}


def get_adapter(adapter_id: str) -> ProviderAdapter | None:
    return ADAPTERS.get(adapter_id)
