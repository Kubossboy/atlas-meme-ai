from app.modules.base import NotImplementedModule

# Section 3 of the master spec. Phase 1 exposes the interfaces only.
MODULES = {
    module.id: module
    for module in (
        NotImplementedModule("data_collection", "Data Collection Engine"),
        NotImplementedModule("smart_wallet_intelligence", "Smart Wallet Intelligence"),
        NotImplementedModule("social_intelligence", "X / Social Intelligence"),
        NotImplementedModule("token_discovery", "Token Discovery Engine"),
        NotImplementedModule("onchain_analytics", "On-chain Analytics"),
        NotImplementedModule("ai_decision", "AI Decision Engine"),
        NotImplementedModule("risk_management", "Risk Management Engine"),
        NotImplementedModule("paper_execution", "Paper Trading Execution Engine"),
        NotImplementedModule("portfolio_analytics", "Portfolio and Performance Analytics"),
        NotImplementedModule("web_dashboard", "Web Dashboard"),
        NotImplementedModule("monitoring", "Monitoring and Administration"),
    )
}
