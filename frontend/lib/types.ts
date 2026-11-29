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

export type Overview = {
  username: string;
  health: Health;
  providers: NamedStatus[];
  modules: NamedStatus[];
  execution: ExecutionState;
  bot: BotState;
};
