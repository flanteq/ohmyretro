// Source-only development overrides. Change source and rebuild; no runtime,
// configuration, environment or user-facing switch may enable these flags.
export const DEV_ALLOW_PAST_ACTION_ITEM_DUE_DATES: boolean = false;

// Enqueue freezes this policy for server-default jobs. Personal overrides are
// outside the daily quota; workers use the persisted policy, not their flag.
export const DEV_BYPASS_SYSTEM_AI_DAILY_QUOTA: boolean = false;

export const DEV_BOARD_CUE_CLICK_THRESHOLD: number = 497;
