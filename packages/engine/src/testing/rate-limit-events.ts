/**
 * rate_limit_info payloads from the Agent SDK's rate_limit_event.
 * `warning` was recorded in spike A2 on 2026-11-28. `allowed` uses the
 * numbers A7 recorded (7% of the 5-hour window) in the same shape. The SDK
 * hasn't sent a real rejected or seven-day warning yet, so `rejected` and
 * `sevenDayWarning` are built on the recorded shape.
 */
export const warning = {
  status: "allowed_warning",
  resetsAt: 1795891200,
  rateLimitType: "five_hour",
  utilization: 0.92,
  overageStatus: "rejected",
  overageDisabledReason: "org_level_disabled",
  isUsingOverage: false,
  surpassedThreshold: 0.9,
  unifiedWindows: {
    five_hour: { utilization: 0.92, resetsAt: 1795891200, status: "allowed_warning", surpassedThreshold: 0.9 },
    seven_day: { utilization: 0.72, resetsAt: 1795935600, status: "allowed" },
  },
  overageEnabled: false,
};

export const allowed = {
  status: "allowed",
  resetsAt: 1795909200,
  rateLimitType: "five_hour",
  utilization: 0.07,
  unifiedWindows: {
    five_hour: { utilization: 0.07, resetsAt: 1795909200, status: "allowed" },
    seven_day: { utilization: 0.74, resetsAt: 1795935600, status: "allowed" },
  },
};

export const rejected = {
  status: "rejected",
  resetsAt: 1795891200,
  rateLimitType: "five_hour",
  utilization: 1,
  unifiedWindows: {
    five_hour: { utilization: 1, resetsAt: 1795891200, status: "rejected" },
    seven_day: { utilization: 0.75, resetsAt: 1795935600, status: "allowed" },
  },
};

export const sevenDayWarning = {
  status: "allowed_warning",
  resetsAt: 1795935600,
  rateLimitType: "seven_day",
  utilization: 0.91,
  surpassedThreshold: 0.9,
  unifiedWindows: {
    five_hour: { utilization: 0.2, resetsAt: 1795909200, status: "allowed" },
    seven_day: { utilization: 0.91, resetsAt: 1795935600, status: "allowed_warning", surpassedThreshold: 0.9 },
  },
};
