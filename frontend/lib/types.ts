export type Check = {
  status: string;
  detail?: string;
  latency_ms?: number;
  last_heartbeat?: string | null;
  age_seconds?: number;
};

export type Health = {
  service: string;
  phase: number;
  version: string;
  execution_mode: string;
  paper_only: boolean;
  live_trading_enabled: boolean;
  status: string;
  checks: {
    database: Check;
    redis: Check;
    worker: Check;
  };
  time: string;
  channel?: string;
};

export type NamedStatus = {
  id: string;
  name?: string;
  kind?: string;
  status: string;
  detail: string;
};

export type Page<T> = {
  items: T[];
  page: number;
  page_size: number;
  total: number;
  status: string;
  detail: string;
};

export type TokenSignal = {
  action: string;
  score: number | null;
  confidence: number | null;
  safety_score: number | null;
  created_at: string;
};

export type TokenRow = {
  mint: string;
  symbol: string | null;
  name: string | null;
  price_usd: string | number | null;
  liquidity_usd: number | string | null;
  market_cap: number | string | null;
  volume_h24: number | string | null;
  price_change_24h: number | string | null;
  dex: string | null;
  signal: TokenSignal | null;
  quality: string;
  provider: string;
  source_id: string | null;
  observed_at: string | null;
  retrieved_at: string;
};

export type TokenDetail = {
  mint: string;
  symbol: string | null;
  name: string | null;
  price_usd: string | number | null;
  liquidity_usd: string | number | null;
  quality: string;
  provider: string | null;
  observed_at: string | null;
  safety: {
    action: string;
    score: number | null;
    risk_score: number | null;
    factors: SignalFactor[] | null;
    reasons: string[] | null;
    evidence: SignalEvidence | null;
  } | null;
};

export type BotState = {
  state: string;
  engines: string;
  detail: string;
};

export type ExecutionState = {
  mode: string;
  live_submission: string;
  signing: string;
  paper_ledger: string;
  detail: string;
};

export type SignalFactor = {
  factor: string;
  weight: number;
  score: number | null;
  used: boolean;
  note: string;
};

export type SignalEvidence = {
  confirmed_facts?: string[];
  risk_indicators?: string[];
  unknown?: string[];
  data_quality?: string;
  snapshot_quality?: string;
};

export type SignalRow = {
  id: number;
  mint: string | null;
  symbol: string | null;
  action: string;
  created_at: string;
  scores: {
    score: number | null;
    confidence: number;
    risk_score: number | null;
    reasons?: string[];
    factors?: SignalFactor[];
    missing_factors?: string[];
    market_recommendation?: string;
  };
  evidence: SignalEvidence | null;
};

export type WalletMetrics = {
  reliable?: boolean;
  classification?: string;
  realized_pnl_usd?: number | null;
  win_rate?: number | null;
  roi?: number | null;
  max_drawdown_usd?: number | null;
  profit_factor?: number | null;
  reputation_score?: number | null;
  reliable_sample_size?: number;
  excluded_uncertain_events?: number;
};

export type WalletRow = {
  address: string;
  chain: string;
  classification: string | null;
  metrics: WalletMetrics | null;
};

export type Regime = {
  regime: string;
  recommendation: string;
  reasons: string[];
  sol_return: number | null;
  sol_volatility?: number | null;
  median_liquidity_usd: number | null;
  tradeable_token_count?: number | null;
  new_token_count?: number;
};

export type MarketRegime = {
  status: string;
  detail: string;
  regime: Regime | null;
  observed_at: string | null;
  wallet_performance_rows: number;
  social_performance_rows: number;
};

export type Overview = {
  username: string;
  health: Health;
  providers: NamedStatus[];
  modules: NamedStatus[];
  execution: ExecutionState;
  bot: BotState;
};

export type Portfolio = {
  status: string;
  detail: string;
  cash: string | null;
  equity: string | null;
  positions_value?: string;
  realized_pnl?: string;
  unrealized_pnl?: string;
  fees?: string;
  slippage?: string;
  exposure_pct?: string;
  open_positions: number;
  daily_pnl?: string;
  peak_equity?: string;
  drawdown_pct?: string;
  starting_capital?: string;
  snapshots: number;
  limits?: Record<string, string | number>;
};

export type PortfolioPoint = {
  captured_at: string | null;
  cash: string | null;
  equity: string | null;
  positions_value: string | null;
  realized_pnl: string | null;
  unrealized_pnl: string | null;
  fees: string | null;
  daily_pnl: string | null;
  drawdown_pct: string | null;
  open_positions: number | null;
};

export type Position = {
  id: number;
  mint: string | null;
  symbol: string | null;
  status: string;
  quantity: string;
  initial_quantity: string;
  entry_price: string | null;
  last_price: string | null;
  last_marked_at: string | null;
  market_value_usd: string | null;
  cost_basis_usd: string;
  unrealized_pnl_usd: string | null;
  realized_pnl_usd: string;
  fees_usd: string;
  slippage_usd: string;
  stop_price: string | null;
  partial_take_profit_price: string | null;
  take_profit_price: string | null;
  trailing_stop_pct: string | null;
  high_water_price: string | null;
  partial_taken: boolean;
  exit_reason: string | null;
  signal_id: number | null;
  opened_at: string | null;
  closed_at: string | null;
};

export type Trade = {
  id: number;
  order_id: number;
  position_id: number;
  mint: string | null;
  symbol: string | null;
  side: string;
  reason: string;
  price: string;
  quantity: string;
  notional_usd: string;
  fee_usd: string;
  slippage_usd: string;
  realized_pnl_usd: string | null;
  executed_at: string | null;
};

export type PaperOrder = {
  id: number;
  mint: string | null;
  symbol: string | null;
  side: string;
  reason: string;
  status: string;
  signal_id: number | null;
  position_id: number | null;
  requested_notional_usd: string | null;
  filled_quantity: string;
  average_price: string | null;
  quote_price: string | null;
  quote_age_seconds: string | null;
  failure_reason: string | null;
  created_at: string;
};

export type RiskEvent = {
  id: number;
  kind: string;
  reason: string;
  signal_id: number | null;
  token_id: number | null;
  created_at: string;
};

export type TradeStats = {
  closed_trades: number;
  wins: number;
  losses: number;
  win_rate: string | null;
  total_realized_pnl: string;
  roi: string | null;
  profit_factor: string | null;
  average_win: string | null;
  average_loss: string | null;
};

export type PaperAnalytics = {
  status: string;
  detail: string;
  overall: TradeStats & { max_drawdown_pct: string | null };
  strategies: (TradeStats & { strategy: string })[];
  exit_reasons: Record<string, number>;
  note: string;
};

export type Strategy = { id: number; name: string; enabled: boolean };

export type StrategyDetail = {
  id: number;
  name: string;
  enabled: boolean;
  versions: { id: number; version: number; config: Record<string, unknown>; approved: boolean; created_at: string }[];
  backtesting: string;
};

export type PaperSettings = Record<string, string | number>;

export type SocialAccount = {
  id: number;
  platform: string;
  handle: string;
  category: string | null;
  enabled: boolean;
  monitored: boolean;
};

export type SocialPost = {
  external_id: string;
  text: string | null;
  published_at: string | null;
  retrieved_at: string;
};

export type SocialCall = {
  mint: string | null;
  ticker: string | null;
  evidence: string | null;
  called_at: string | null;
};

export type LogRow = {
  id: number;
  level: string;
  event_type: string;
  message: string;
  created_at: string;
};
