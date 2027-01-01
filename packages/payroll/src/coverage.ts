export interface PayrollCoverage {
  health: boolean;
  /** 介護保険第 2 号被保険者 (40〜64 歳). Requires `health`. */
  care: boolean;
  pension: boolean;
  /** 雇用保険. Never for an officer. */
  employment: boolean;
}
