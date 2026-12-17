import type {
  AccountType,
  CreditBillingMode,
  TransactionType,
} from "@/domain/accounts";
import type { CategoryKind } from "@/domain/categories";
import type { CreditSummary } from "@/domain/credit";
import type { EffectiveRateResult } from "@/domain/exchange";
import type {
  CategorySpendingSummary,
  NetWorthHistory,
  PeriodSavingsRateRow,
  StreakSummary,
  WeeklyRecapSummary,
} from "@/domain/insights";
import type { NotificationSettings } from "@/domain/notifications";
import type {
  GoalProjection,
  LateSalaryState,
  PotEntryKind,
  SafeToSpendBreakdown,
} from "@/domain/plan";
import type {
  RecurringIntervalUnit,
  RecurringKind,
  SubscriptionBurnTotals,
  SubscriptionMetrics,
  UpcomingItem,
} from "@/domain/recurring";

export interface ApiAccountOption {
  id: string;
  name: string;
  type: AccountType;
  currency: string;
  archived: boolean;
  customRateToHome: string | null;
  includeInSpendable?: boolean;
}

export interface ApiAccount extends ApiAccountOption {
  openingBalanceMinor: number;
  includeInSpendable: boolean;
  sortOrder: number;
  creditBillingMode: CreditBillingMode | null;
  creditLimitMinor: number | null;
  creditDueDay: number | null;
  creditDueAfterDays: number | null;
  certificateAmountMinor: number | null;
  certificatePercentage: string | null;
  certificateEndDate: string | null;
  balanceMinor: number;
  balanceHomeMinor: number | null;
  effectiveRate: EffectiveRateResult | null;
  creditSummary: CreditSummary | null;
}

export interface ApiCategory {
  id: string;
  name: string;
  kind: CategoryKind;
  icon: string;
  isSystem: boolean;
}

export interface ApiTransaction {
  id: string;
  accountId: string;
  accountName: string;
  type: TransactionType;
  amountMinor: number;
  currency: string;
  categoryId: string | null;
  categoryName: string | null;
  categoryIcon: string | null;
  categoryIsSystem?: boolean;
  occurredOn: string;
  occurredAt: string;
  note: string | null;
  destinationAccountId: string | null;
  destinationAccountName: string | null;
  destinationCurrency: string | null;
  destinationAmountMinor: number | null;
  exchangeRate: string | null;
  originalAmountMinor: number | null;
  originalCurrency: string | null;
  recurringItemId: string | null;
}

export interface ApiRate {
  base: string;
  quote: string;
  rate: string;
  date: string;
  stale: boolean;
}

export interface ApiCurrencyCatalogItem {
  code: string;
  name: string;
  symbol: string | null;
}

export interface ApiRecurringItem {
  id: string;
  kind: RecurringKind;
  name: string;
  amountMinor: number;
  currency: string;
  isVariable: boolean;
  startsPeriod: boolean;
  intervalUnit: RecurringIntervalUnit;
  intervalCount: number;
  anchorDay: number;
  nextDueDate: string;
  defaultAccountId: string | null;
  categoryId: string | null;
  active: boolean;
  lastPaidDate: string | null;
  expectedAmountMinor: number;
  homeAmountMinor: number | null;
  accountCurrency: string | null;
  accountName: string | null;
  accountType: AccountType | null;
  expectedAccountAmountMinor: number | null;
  categoryName: string | null;
  walletBalanceMinor: number | null;
  walletTopUpNeededMinor: number | null;
  walletTopUpHomeMinor: number | null;
  subscriptionMetrics: SubscriptionMetrics | null;
}

export type ApiSubscriptionBurn = SubscriptionBurnTotals;
export type ApiUpcomingItem = UpcomingItem;

export interface ApiPotEntry {
  id: string;
  kind: PotEntryKind;
  amountMinor: number;
  occurredOn: string;
  periodId: string | null;
  note: string | null;
}

export interface ApiPeriod {
  id: string;
  startDate: string;
  salaryTransactionId: string | null;
  spendableBeforeMinor: number | null;
  salaryAmountHomeMinor: number;
  billsReservedMinor: number;
  creditOwedMinor: number;
  setAsidesMinor: number;
  savingMinor: number;
  sweptMinor: number;
  safeToSpendAfterMinor: number;
  safeToSpendAfterIncomplete: boolean;
  sweepSkippedIncomplete: boolean;
  missingRatePairs: string[];
}

export interface ApiPaydayPlan {
  period: ApiPeriod;
  spendableBeforeMinor: number | null;
  salaryAmountHomeMinor: number;
  salaryOriginalAmountMinor?: number | null;
  salaryOriginalCurrency?: string | null;
  billsReservedMinor: number;
  creditOwedMinor: number;
  setAsidesMinor: number;
  savingMinor: number;
  sweptMinor: number;
  safeToSpendAfterMinor: number;
  safeToSpendAfterIncomplete: boolean;
  sweepSkippedIncomplete: boolean;
  missingRatePairs: string[];
}

export interface ApiPlanSummary {
  homeCurrency: string;
  todayIso: string;
  minimumMonthlySavingMinor: number;
  lastCatchUpAt: string | null;
  needsCatchUp: boolean;
  daysSinceLastActivity: number | null;
  safeToSpendMinor: number;
  perDayMinor: number | null;
  daysUntilSalary: number | null;
  incomplete: boolean;
  missingRatePairs: string[];
  breakdown: SafeToSpendBreakdown;
  nextSalary: {
    id: string;
    name: string;
    nextDueDate: string;
    amountMinor: number;
    currency: string;
    expectedHomeMinor: number | null;
  } | null;
  lateSalary: LateSalaryState;
  usualDailySpendMinor: number | null;
  usualDailySpendIncomplete: boolean;
  usualDailySpendMissingRatePairs: string[];
  overspendGoalDays: number | null;
  pot: {
    balanceMinor: number;
    investedTotalMinor: number;
    averageMonthlyGrowthMinor: number;
    entries: ApiPotEntry[];
  };
  goal: GoalProjection | null;
  currentPeriod: ApiPeriod | null;
  missingRateCurrencies: string[];
}

export interface ApiTransactionPreview {
  currentSafeToSpendMinor: number;
  safeToSpendAfterMinor: number;
  incomplete: boolean;
  missingRatePairs: string[];
}

export interface ApiCelebrationsState {
  pendingGoalMilestone: 25 | 50 | 75 | 100 | null;
  pendingStreakMilestone: 4 | 12 | 26 | 52 | null;
  lastCelebratedGoalMilestone: number;
  lastCelebratedStreakMilestone: number;
}

export interface ApiHomeCheckInState {
  todayIso: string;
  hasTransactionToday: boolean;
  hasCheckInToday: boolean;
  showEveningPrompt: boolean;
}

export interface ApiHomeRetentionData {
  weeklyRecap: WeeklyRecapSummary;
  streak: StreakSummary;
  celebrations: ApiCelebrationsState;
  checkIn: ApiHomeCheckInState;
}

export interface ApiPushDevice {
  id: string;
  endpoint: string;
  userAgentLabel: string;
  createdAt: string;
  lastSuccessAt: string | null;
  failureCount: number;
}

export interface ApiNotificationState {
  configured: boolean;
  vapidPublicKey: string | null;
  effectiveTimezone: string;
  settings: NotificationSettings;
  devices: ApiPushDevice[];
}

export interface ApiInsightsData {
  homeCurrency: string;
  todayIso: string;
  categorySpending: CategorySpendingSummary;
  savingsRate: PeriodSavingsRateRow[];
  netWorth: NetWorthHistory;
  goal: {
    projection: GoalProjection;
    averageMonthlyPotGrowthMinor: number;
  } | null;
  weeklyRecap: WeeklyRecapSummary;
  streak: StreakSummary;
  celebrations: ApiCelebrationsState;
}
