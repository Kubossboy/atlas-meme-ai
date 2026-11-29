from app.modules.base import NotImplementedModule

# Later phases replace a module's body. Until then the status is explicit.
MODULES = {
    module.id: module
    for module in (
        NotImplementedModule("discovery"),
        NotImplementedModule("market_data"),
        NotImplementedModule("social_signals"),
        NotImplementedModule("scoring"),
        NotImplementedModule("paper_ledger"),
        NotImplementedModule("alerts"),
    )
}
