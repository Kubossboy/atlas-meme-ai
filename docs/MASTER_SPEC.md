ATLAS MEME AI — MASTER ENGINEERING & IMPLEMENTATION PROMPT

ROLE

You are acting as a senior software architect, quantitative developer, blockchain engineer, AI systems engineer, full-stack developer, DevOps engineer and QA engineer.

Your task is to BUILD a complete, functional, advanced Solana memecoin intelligence and autonomous paper-trading platform called ATLAS MEME AI.

This is not a request for a concept, prototype, mockup, tutorial or architectural proposal.

You must implement a real software project with a functional backend, frontend, database, data integrations, autonomous intelligence engine, realistic paper-trading engine and production-oriented deployment configuration.

You have access to a cloud development environment. Use the available filesystem, terminal, development tools and testing capabilities to implement the project.

Do not stop after generating an architecture document.

Do not replace missing functionality with fake data or decorative UI elements.

If a feature cannot be fully implemented because an external API, credential or service is unavailable, implement its provider interface, document the limitation and clearly expose its unavailable status.

⸻

1. PROJECT CONFIGURATION

Project name: ATLAS MEME AI

Blockchain: Solana only for initial release.

Initial virtual trading capital: $500 USD.

Operating schedule: 24/7 continuous operation.

Trading mode: Autonomous paper trading.

Execution mode: PAPER ONLY.

Scope: Advanced.

Interface: Professional hybrid trading terminal with a modern AI command-center design.

The system must independently collect market information, analyze opportunities, generate trading signals, make autonomous trading decisions and simulate trades.

The user must be able to monitor and configure the entire system through a private web dashboard.

The bot must continue operating when the user closes the browser.

CRITICAL SAFETY REQUIREMENT

The initial version must not execute real blockchain transactions.

Do not implement an active live transaction-signing or live order-submission path.

Do not request or store private wallet keys or seed phrases.

Paper trading must be enforced at the backend and execution-engine level, not merely by a frontend toggle.

External data providers may be used for market data, quotes and blockchain observations, but never for actual trade execution.

⸻

2. REQUIRED TECHNOLOGY STACK

Frontend:

* Next.js
* React
* TypeScript
* Tailwind CSS
* Reusable component architecture
* TradingView Lightweight Charts

Backend:

* Python
* FastAPI
* Pydantic
* AsyncIO
* Modular service architecture

Database:

* PostgreSQL
* SQLAlchemy
* Alembic migrations

Background processing:

* Redis
* Celery or an equivalent reliable worker system

Communication:

* REST API
* WebSockets for real-time updates

Infrastructure:

* Docker
* Docker Compose
* GitHub repository
* GitHub Actions
* VPS deployment
* Structured logging
* Health monitoring

Use stable, maintained dependency versions. Verify current compatibility before selecting exact versions.

⸻

3. SYSTEM ARCHITECTURE

Implement the following independent but interconnected modules:

1. Data Collection Engine
2. Smart Wallet Intelligence
3. X / Social Intelligence
4. Token Discovery Engine
5. On-chain Analytics
6. AI Decision Engine
7. Risk Management Engine
8. Paper Trading Execution Engine
9. Portfolio and Performance Analytics
10. Web Dashboard
11. Monitoring and Administration

Use clean interfaces between modules.

External providers must be accessed through provider adapters. Never hardcode business logic directly into a single provider integration.

The system must support provider replacement without rewriting the trading engine.

⸻

4. DATA COLLECTION ENGINE

Create a robust asynchronous data collection architecture.

Investigate and integrate appropriate data providers, including:

* Solana RPC providers.
* Helius.
* Birdeye.
* DexScreener.
* Jupiter market and quote endpoints where appropriate.
* Other reliable Solana market-data providers if necessary.

Verify current API documentation, endpoint availability, rate limits, authentication requirements, pricing and permitted usage.

Do not assume that an API is free or available.

Implement:

* API authentication.
* Rate-limit handling.
* Retry logic.
* Exponential backoff.
* Request timeouts.
* Provider health checks.
* Response validation.
* Data normalization.
* Duplicate event detection.
* Data caching.
* Provider failure handling.

Every collected data point must include:

* Source provider.
* Source identifier.
* Observation timestamp.
* Retrieval timestamp.
* Data quality status.
* Relevant token or wallet identifier.

Never silently replace missing provider data with fabricated values.

The system must visibly distinguish live, delayed, stale, unavailable and simulated data.

⸻

5. SMART WALLET INTELLIGENCE

This is one of the most important modules.

Build an intelligent Solana wallet discovery and tracking engine.

Wallet discovery

Identify potentially successful wallets using observable blockchain activity and historical performance.

Possible discovery signals:

* Early entries into newly launched tokens.
* Consistent profitable swaps.
* Successful exits before significant drawdowns.
* Repeated early participation in tokens with subsequent liquidity growth.
* Consistent risk-adjusted returns.
* Independent trading activity.

Do not automatically classify a wallet as an insider.

Use neutral classifications such as:

* Early trader.
* High-performing wallet.
* Whale.
* Consistent trader.
* Momentum trader.
* Newly discovered wallet.
* Suspicious wallet cluster.

Wallet performance analytics

For every tracked wallet calculate:

* Realized PnL.
* Estimated unrealized PnL.
* Win rate.
* ROI.
* Average winning trade.
* Average losing trade.
* Profit factor.
* Maximum drawdown.
* Average holding duration.
* Trade frequency.
* Early-entry performance.
* Consistency score.
* Recent activity.

Account for:

* Token transfers.
* Wallet funding.
* Token account creation.
* Swaps.
* Partial exits.
* Fees.
* Token price changes.
* Incomplete transaction histories.

Do not classify transfers as purchases or sales without sufficient evidence.

Do not assume every incoming token is a free purchase or every outgoing token is a sale.

When trade attribution is uncertain, mark it as uncertain and exclude it from reliable performance calculations.

Wallet ranking

Build a dynamic wallet reputation score.

Use minimum sample sizes and confidence intervals.

Avoid ranking wallets solely by total ROI.

Account for:

* Sample size.
* Recency.
* Profit consistency.
* Drawdown.
* Risk-adjusted returns.
* Token liquidity.
* Market conditions.
* Potentially coordinated activity.

Wallet monitoring

Implement:

* Real-time or best-available transaction monitoring.
* Watchlists.
* Wallet activity feed.
* New wallet discovery.
* Wallet performance history.
* Wallet alerts.
* Wallet cluster analysis.
* Wallet-to-token relationship analysis.

The dashboard must allow the user to inspect individual wallet histories.

⸻

6. X / SOCIAL INTELLIGENCE

Build an independent social intelligence module focused primarily on X.

Use official X API access or another provider with documented, permitted access.

Respect provider terms, API quotas, licensing and rate limits.

Never assume unrestricted access to X.

Monitored accounts

Support configurable lists of:

* Successful Solana traders.
* Memecoin callers.
* Crypto influencers.
* KOL accounts.
* Founders.
* Public figures.
* Other relevant market participants.

Allow the user to add, remove, disable and categorize accounts.

Social signal detection

Detect:

* New token calls.
* Token ticker mentions.
* Contract address mentions.
* Repeated mentions.
* Increasing mention velocity.
* Rapid engagement growth.
* Positive or negative sentiment.
* Narrative formation.
* Potential coordinated promotion.
* Paid promotion disclosures.
* Possible author conflicts of interest.

Extract token addresses where possible.

Never rely only on tickers because multiple tokens can use the same ticker.

Caller performance tracking

Create a historical database of social calls.

For each author calculate:

* Number of calls.
* Historical token performance after calls.
* Returns at 5, 15, 30 and 60 minutes.
* Returns at 24 hours.
* Maximum favorable excursion.
* Maximum adverse excursion.
* Average call quality.
* Failed-call rate.
* Consistency.
* Confidence based on sample size.

Record the original post, timestamp and token identification evidence.

Prevent look-ahead bias. A call must be evaluated using only information available at its original publication time.

Social intelligence dashboard

Display:

* Live feed.
* Author reputation.
* Trending tokens.
* Emerging narratives.
* Call history.
* Social sentiment.
* Mention velocity.
* Correlated on-chain activity.

⸻

7. TOKEN DISCOVERY ENGINE

Build a continuous Solana token scanner.

Discover new tokens and monitor existing tokens.

Analyze:

* Token mint address.
* Token age.
* Liquidity.
* Market capitalization.
* Fully diluted valuation where available.
* Trading volume.
* Buy/sell ratio.
* Number of unique buyers.
* Holder count.
* Holder concentration.
* Liquidity changes.
* Price momentum.
* Transaction activity.
* Pool information.
* Creator/deployer activity.

Support relevant Solana launch and liquidity ecosystems.

Investigate current data availability for Pump.fun and other relevant launch platforms.

Token safety analysis

Create risk detection for:

* Excessive holder concentration.
* Suspicious creator allocations.
* Liquidity withdrawal risk.
* Abnormal supply distribution.
* Freeze authority.
* Mint authority.
* Suspicious token metadata.
* Unusual transfer patterns.
* Wash-trading indicators.
* Low-liquidity conditions.
* Possible coordinated wallet activity.
* Honeypot-like or sellability risks.

Distinguish confirmed facts from risk indicators.

Do not claim that a token is safe simply because no warning was found.

Every token must have a safety assessment and data-quality indicator.

⸻

8. MARKET INTELLIGENCE

Analyze the broader Solana memecoin environment.

Track:

* SOL price.
* SOL volatility.
* Overall memecoin market momentum.
* Trading volume.
* Liquidity trends.
* New token creation activity.
* Market-wide risk appetite.
* Social activity.
* Changes in market participation.

Identify:

* Strong market conditions.
* Weak market conditions.
* High-volatility conditions.
* Low-liquidity periods.
* Potential market-wide selloffs.

The market intelligence module must be capable of recommending NO TRADE.

⸻

9. AI DECISION ENGINE

This module combines information from all intelligence modules.

Implement a transparent, reproducible signal scoring system.

Initial proposed weights:

* Smart wallet intelligence: 25%.
* X intelligence: 20%.
* On-chain momentum: 20%.
* Token safety: 20%.
* Market conditions: 15%.

These are initial configuration values, not proven optimal parameters.

The system must allow the weights to be calibrated using historical and out-of-sample testing.

Signal generation

For each candidate token generate:

* Token score from 0 to 100.
* Confidence score.
* Risk score.
* Wallet activity score.
* Social activity score.
* Momentum score.
* Liquidity score.
* Market condition score.
* Suggested action.
* Explanation of the decision.
* Data freshness.
* Supporting evidence.

Possible actions:

BUY
WAIT
AVOID
SELL
HOLD

Decision requirements

Never execute a trade solely because one wallet bought a token.

Never execute a trade solely because an influencer mentioned a token.

Require sufficient independent evidence.

Use:

* Signal correlation.
* Signal freshness.
* Independent source verification.
* Risk checks.
* Liquidity checks.
* Entry timing.
* Momentum confirmation.

Avoid buying after extreme price expansion.

Implement an anti-FOMO mechanism.

The engine must be capable of rejecting an otherwise attractive signal when the risk/reward ratio is poor.

AI usage

Use AI models for:

* Social text analysis.
* Narrative classification.
* Entity extraction.
* Unstructured information analysis.
* Research assistance.

Use deterministic code for:

* Position sizing.
* Risk limits.
* Order validation.
* Portfolio accounting.
* Final execution authorization.

An LLM must never bypass the risk engine.

Log every decision with its input features and strategy version.

⸻

10. AUTONOMOUS PAPER TRADING ENGINE

Initial balance: $500 USD.

Implement an actual stateful paper-trading ledger.

The engine must automatically:

* Identify opportunities.
* Evaluate entry conditions.
* Calculate position size.
* Validate risk limits.
* Simulate orders.
* Open positions.
* Monitor open positions.
* Manage exits.
* Close positions.
* Update the portfolio.
* Record every transaction.

Position management

Support:

* Stop Loss.
* Take Profit.
* Trailing Stop.
* Partial exits.
* Position sizing.
* Maximum open positions.
* Maximum portfolio exposure.
* Maximum daily loss.
* Maximum risk per trade.
* Maximum token concentration.

Initial configurable defaults:

* Starting capital: $500.
* Risk per trade: 1%.
* Maximum risk per trade: 2%.
* Maximum portfolio exposure: 50%.
* Maximum simultaneous positions: 5.
* Maximum position size: 10% of equity.
* Daily loss limit: 5%.

All values must be adjustable in the dashboard.

Realistic execution simulation

Do not use simplistic last-price execution.

Build a configurable execution simulator considering:

* Market quote.
* Available liquidity.
* Slippage.
* Price impact.
* Transaction fees.
* Priority fees.
* Network latency.
* Delayed execution.
* Partial fills.
* Failed fills.
* Stale market data.
* Sell-side liquidity.

Where possible, use provider quotes and market snapshots to estimate executable prices.

Clearly document limitations when historical pool-state information or exact execution simulation is unavailable.

Do not allow trades when required data is stale or missing.

Accounting

Maintain a consistent portfolio ledger.

Track:

* Cash balance.
* Open positions.
* Closed positions.
* Realized PnL.
* Unrealized PnL.
* Total equity.
* Fees.
* Slippage.
* Exposure.
* Daily PnL.
* Drawdown.

Use decimal-safe monetary calculations.

Every trade must be reproducible from its recorded events.

Implement idempotency so a restarted worker cannot accidentally open duplicate positions.

⸻

11. STRATEGY LAB AND SELF-EVALUATION

Create a strategy research module.

Support independent strategy configurations and versioning.

Examples:

* Smart wallet following.
* Early token momentum.
* Social catalyst strategy.
* Multi-signal confirmation.
* Liquidity expansion strategy.
* Hybrid strategy.

Implement:

* Historical backtesting.
* Out-of-sample testing.
* Walk-forward validation.
* Parameter optimization.
* Strategy comparison.
* Risk-adjusted performance analysis.
* Drawdown analysis.
* Trade distribution analysis.

Avoid look-ahead bias, survivorship bias and unrealistic execution assumptions.

Do not automatically deploy an optimized strategy into production trading.

A strategy must first pass independent validation and then be explicitly approved for paper deployment through the dashboard.

The system may recommend strategy changes but must preserve existing strategy versions and their results.

⸻

12. WEB DASHBOARD

Build a complete responsive web application.

Design direction:

Professional hybrid trading terminal.

Visual characteristics:

* Dark graphite background.
* Clean typography.
* Restrained green and red indicators.
* Modern charts.
* Compact information cards.
* Professional data tables.
* Real-time updates.
* Clear status indicators.
* Desktop-first layout with responsive mobile support.

Do not overuse gradients, animations or decorative effects.

Required pages

Overview

* Virtual balance.
* Total equity.
* Realized PnL.
* Unrealized PnL.
* Daily PnL.
* Win rate.
* Active positions.
* Recent trades.
* Current AI signals.
* System health.

Token Scanner

* Live token discovery.
* Search.
* Filters.
* Sorting.
* Token details.
* Safety scores.
* Liquidity.
* Volume.
* Market cap.
* Holder distribution.
* Momentum.

Smart Wallets

* Wallet leaderboard.
* Performance rankings.
* Wallet profiles.
* Historical trades.
* Activity feed.
* Watchlists.
* Wallet clusters.

Trader Intelligence

* Tracked traders.
* Historical performance.
* Caller rankings.
* Reliability scores.

X Intelligence

* Live social feed.
* Trending calls.
* Account reputation.
* Narrative tracking.
* Social sentiment.
* Call history.

AI Decision Engine

* Current candidate tokens.
* Signal scores.
* Confidence.
* Risk assessments.
* Decision explanations.
* Data freshness.
* Rejected opportunities.

Live Paper Trades

* Open positions.
* Entry price.
* Current price.
* Position size.
* Unrealized PnL.
* Stop Loss.
* Take Profit.
* Trade status.

Portfolio

* Virtual equity.
* Cash balance.
* Exposure.
* Position allocation.
* Portfolio history.

Performance Analytics

* Win rate.
* ROI.
* Profit factor.
* Maximum drawdown.
* Average winning trade.
* Average losing trade.
* Strategy comparisons.
* Performance over time.

Strategy Lab

* Strategy configurations.
* Backtesting.
* Version history.
* Performance comparisons.

Activity Logs

* System events.
* Data-provider failures.
* Trading decisions.
* Risk rejections.
* Paper execution events.
* Worker errors.

Settings

* Risk parameters.
* Wallet watchlists.
* Social accounts.
* Data providers.
* Strategy configuration.
* Notification preferences.
* System controls.

Dashboard controls

Implement real functionality for:

* Start bot.
* Pause bot.
* Resume bot.
* Stop new entries.
* Close paper positions.
* Reset paper portfolio with confirmation.
* Enable/disable strategies.
* Edit risk settings.
* Manage wallet watchlists.
* Manage monitored X accounts.

The interface must display the actual backend state.

Do not create buttons that only change frontend state.

⸻

13. DATABASE DESIGN

Create normalized database models and migrations.

At minimum implement:

* wallets
* wallet_transactions
* wallet_performance
* wallet_clusters
* tracked_social_accounts
* social_posts
* social_calls
* social_performance
* tokens
* token_snapshots
* liquidity_snapshots
* market_events
* trading_signals
* signal_evidence
* trading_strategies
* strategy_versions
* paper_orders
* paper_positions
* paper_trades
* portfolio_snapshots
* risk_events
* provider_status
* system_logs
* user_settings

Add appropriate:

* Foreign keys.
* Indexes.
* Unique constraints.
* Timestamps.
* Database migrations.
* Data retention policies.

Keep a durable audit trail for every simulated trade and every important decision.

⸻

14. BACKEND API

Create a documented REST API.

Example endpoints:

GET /api/v1/system/status

POST /api/v1/system/start

POST /api/v1/system/pause

POST /api/v1/system/stop

GET /api/v1/portfolio

GET /api/v1/portfolio/history

GET /api/v1/tokens

GET /api/v1/tokens/{mint}

GET /api/v1/wallets

GET /api/v1/wallets/{address}

GET /api/v1/social/feed

GET /api/v1/social/calls

GET /api/v1/signals

GET /api/v1/trades

GET /api/v1/positions

GET /api/v1/analytics/performance

GET /api/v1/strategies

POST /api/v1/strategies

GET /api/v1/logs

GET /api/v1/providers/status

Use proper validation, pagination, authentication, authorization and error responses.

Implement WebSocket events for:

* Token updates.
* Wallet activity.
* Social calls.
* New signals.
* Paper trade events.
* Portfolio changes.
* System health.

⸻

15. SECURITY

Implement:

* Private user authentication.
* Secure password hashing.
* Session management.
* Secure HTTP-only cookies.
* CSRF protection where applicable.
* API rate limiting.
* Server-side authorization.
* Environment-based secrets.
* No hardcoded API keys.
* No secrets committed to GitHub.
* Input validation.
* Secure error handling.
* Database access controls.
* Audit logging.

Paper-only restrictions must exist in the backend architecture.

No endpoint may submit real Solana transactions.

⸻

16. MONITORING AND 24/7 OPERATIONS

The application must operate continuously.

Implement:

* Worker health checks.
* API health checks.
* Database monitoring.
* Redis monitoring.
* Provider availability tracking.
* Automatic worker recovery.
* Structured logs.
* Error alerts.
* Job retry policies.
* Duplicate job protection.
* Graceful shutdown.
* Database backups.
* Persistent storage.
* Restart recovery.

The trading engine must recover its paper portfolio correctly after a restart.

Never reset the portfolio because a worker crashes.

If critical market data is unavailable, disable new entries and preserve existing positions and their risk controls as far as the available data permits.

⸻

17. TESTING REQUIREMENTS

Write automated tests.

At minimum:

Unit tests

* Wallet performance calculations.
* Token risk scoring.
* Signal scoring.
* Position sizing.
* Portfolio accounting.
* Slippage calculations.
* Fee calculations.
* Stop Loss logic.
* Take Profit logic.
* Risk-limit enforcement.

Integration tests

* Provider adapters.
* Database persistence.
* REST endpoints.
* WebSocket events.
* Background jobs.
* Paper execution.

End-to-end tests

* User authentication.
* Dashboard loading.
* Bot start/pause.
* Token discovery.
* Signal generation.
* Paper order creation.
* Position closing.
* Portfolio updates.

Reliability tests

* Provider outage.
* API rate limiting.
* Worker restart.
* Duplicate events.
* Stale market data.
* Database reconnection.
* Partial data availability.

Financial correctness tests

Verify that:

* Cash balance cannot become inconsistent.
* A paper trade cannot be executed twice.
* Fees are accounted for.
* Position quantities reconcile.
* Realized and unrealized PnL are correct.
* Equity matches cash plus marked-to-market positions.

Use deterministic fixtures and historical datasets.

Never use fabricated performance results as proof of profitability.

⸻

18. DEPLOYMENT

Create a complete deployment setup.

Required deliverables:

* Dockerfile for frontend.
* Dockerfile for backend.
* Docker Compose configuration.
* PostgreSQL service.
* Redis service.
* Worker service.
* API service.
* Frontend service.
* Environment template.
* Database migration scripts.
* GitHub Actions CI workflow.
* VPS deployment instructions.
* Reverse proxy configuration.
* HTTPS setup instructions.
* Backup instructions.
* Recovery instructions.

GitHub is the source repository and CI/CD platform.

The VPS is the continuous runtime environment.

Do not rely on GitHub Actions or GitHub Pages as a permanent 24/7 trading runtime.

⸻

19. IMPLEMENTATION WORKFLOW

Work in stages.

Do not attempt to generate the entire project as one unverified code dump.

Phase 1 — Foundation

* Inspect the development environment.
* Create the repository structure.
* Initialize frontend and backend.
* Configure database and Redis.
* Implement authentication.
* Implement Docker Compose.
* Start all services.
* Verify health endpoints.

Phase 2 — Data infrastructure

* Implement provider interfaces.
* Integrate available Solana data providers.
* Implement token discovery.
* Implement wallet monitoring.
* Implement social data provider.
* Add health checks and error handling.

Phase 3 — Intelligence

* Implement wallet performance analytics.
* Implement social call extraction.
* Implement token risk analysis.
* Implement market intelligence.
* Implement signal scoring.

Phase 4 — Paper trading

* Implement portfolio ledger.
* Implement execution simulator.
* Implement position management.
* Implement risk engine.
* Implement persistence and recovery.

Phase 5 — Dashboard

* Build all required pages.
* Connect every page to backend endpoints.
* Implement WebSockets.
* Implement dashboard controls.
* Verify responsive layouts.

Phase 6 — Testing

* Run automated tests.
* Fix all critical errors.
* Verify financial accounting.
* Test restart recovery.
* Test provider failures.
* Test complete trading lifecycle.

Phase 7 — Deployment

* Finalize Docker configuration.
* Finalize GitHub Actions.
* Prepare VPS deployment.
* Document environment variables.
* Document startup and recovery.

After every phase:

1. Run relevant tests.
2. Fix discovered issues.
3. Verify that the implementation actually works.
4. Document completed functionality.
5. Continue to the next phase.

⸻

20. PROJECT ACCEPTANCE CRITERIA

The project is not considered complete until:

1. Frontend builds successfully.
2. Backend starts successfully.
3. Database migrations work.
4. Redis and background workers operate.
5. Authentication works.
6. At least one real Solana market-data provider is integrated and verified.
7. Token discovery works using real data.
8. Wallet monitoring works using real blockchain observations.
9. Social integration works when valid credentials and access are configured.
10. AI scoring produces reproducible results.
11. Risk controls reject invalid trades.
12. Paper trading opens and closes positions.
13. Portfolio accounting is correct.
14. Dashboard reflects actual backend state.
15. WebSocket updates work.
16. Restart recovery works.
17. Automated tests pass.
18. Deployment instructions are complete.
19. Paper-only restrictions are enforced.
20. No critical UI controls are decorative or nonfunctional.

Do not claim success for an integration that has not been tested.

Do not claim that the system is profitable without statistically credible, out-of-sample evidence.

⸻

21. FINAL DELIVERABLES

When implementation is finished, provide:

1. Complete source code.
2. Full project directory structure.
3. Database models and migrations.
4. Frontend implementation.
5. Backend implementation.
6. Provider integrations.
7. Intelligence modules.
8. AI decision engine.
9. Paper trading engine.
10. Automated test suite.
11. Docker configuration.
12. GitHub Actions configuration.
13. Deployment documentation.
14. Environment variable template.
15. API documentation.
16. System architecture documentation.
17. Known limitations.
18. Test results.
19. Exact startup commands.

Create a detailed README.md.

Include a section explaining:

* How to run locally.
* How to configure API credentials.
* How to connect data providers.
* How to deploy to a VPS.
* How to monitor the bot.
* How to configure trading risk.
* How to interpret performance statistics.

At the end, provide an implementation report:

* What was implemented.
* What was tested.
* Which tests passed.
* Which integrations are operational.
* Which integrations require credentials.
* Which features remain incomplete.
* How to start the application.
* How to access the dashboard.
* What infrastructure is still required.

FINAL INSTRUCTION

Build ATLAS MEME AI as a real, integrated, modular software platform.

Prioritize correctness, data quality, reliable infrastructure, realistic execution simulation, security and maintainability over superficial feature count.

The goal is not to produce an impressive-looking demo.

The goal is to deliver a functioning autonomous Solana memecoin intelligence and paper-trading platform that can continuously monitor the market, discover opportunities, evaluate signals, simulate trades and report its performance through a professional web dashboard.

Start by inspecting the available environment and then begin Phase 1.

Do not stop at planning. Implement, run, test, fix and document the actual project.
