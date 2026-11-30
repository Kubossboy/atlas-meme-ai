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

export type TokenRow = {
  mint: string;
  symbol: string | null;
  name: string | null;
  price_usd: string | null;
  liquidity_usd: number | string | null;
  quality: string;
  provider: string;
  observed_at: string | null;
  retrieved_at: string;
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
    reasons: string[];
    factors: SignalFactor[];
    missing_factors: string[];
  };
  evidence: {
    confirmed_facts?: string[];
    risk_indicators?: string[];
    unknown?: string[];
    data_quality?: string;
  } | null;
};

export type WalletRow = {
  address: string;
  chain: string;
  classification: string | null;
  metrics: {
    reliable?: boolean;
    realized_pnl_usd?: number | null;
    win_rate?: number | null;
    excluded_uncertain_events?: number;
  } | null;
};

export type MarketRegime = {
  status: string;
  detail: string;
  regime: {
    regime: string;
    recommendation: string;
    reasons: string[];
    sol_return: number | null;
    median_liquidity_usd: number | null;
  } | null;
};

export type Overview = {
  username: string;
  health: Health;
  providers: NamedStatus[];
  modules: NamedStatus[];
  execution: ExecutionState;
  bot: BotState;
};
