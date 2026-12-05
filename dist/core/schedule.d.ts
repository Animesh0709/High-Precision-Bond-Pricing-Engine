import { type DateInput, type HolidaySet, type RollConvention } from './calendar.js';
import { type DayCountConvention } from './daycount.js';
import { type Decimal, type DecimalInput } from './decimal.js';
export type CouponFrequency = 0 | 1 | 2 | 4 | 12;
export declare const VALID_COUPON_FREQUENCIES: readonly CouponFrequency[];
export type ScheduleErrorCode = 'INVALID_DATE_RANGE' | 'INVALID_FACE_VALUE' | 'INVALID_COUPON_RATE' | 'INVALID_FREQUENCY' | 'INVALID_STUB_DATE' | 'INVALID_STEP_UP_SCHEDULE' | 'INVALID_AMORTIZATION_SCHEDULE';
/**
 * Typed domain error thrown when a bond term sheet fails validation.
 */
export declare class ScheduleValidationError extends Error {
    readonly code: ScheduleErrorCode;
    constructor(code: ScheduleErrorCode, message: string);
}
export interface StepUpEntry {
    readonly effectiveDate: DateInput;
    readonly couponRate: DecimalInput;
}
export type StepUpScheduleInput = ReadonlyArray<StepUpEntry> | Readonly<Record<string, DecimalInput>>;
export interface BondScheduleInput {
    readonly issueDate: DateInput;
    readonly maturityDate: DateInput;
    readonly settlementDate: DateInput;
    readonly faceValue: DecimalInput;
    readonly couponRate: DecimalInput;
    readonly frequency: CouponFrequency;
    readonly dayCountConvention: DayCountConvention;
    readonly rollConvention: RollConvention;
    readonly holidays?: HolidaySet;
    readonly firstCouponDate?: DateInput;
    readonly penultimateCouponDate?: DateInput;
    readonly stepUpSchedule?: StepUpScheduleInput;
    readonly amortizationSchedule?: ReadonlyArray<DecimalInput>;
}
export interface SchedulePeriod {
    readonly periodIndex: number;
    readonly accrualStart: string;
    readonly accrualEnd: string;
    readonly paymentDate: string;
    readonly yearFraction: Decimal;
    readonly couponRate: Decimal;
    readonly openingNotional: Decimal;
    readonly couponAmount: Decimal;
    readonly principalRedemption: Decimal;
    readonly totalCashFlow: Decimal;
    readonly remainingNotional: Decimal;
    readonly isStub: boolean;
}
export interface CashFlowSchedule {
    readonly issueDate: string;
    readonly maturityDate: string;
    readonly settlementDate: string;
    readonly faceValue: Decimal;
    readonly baseCouponRate: Decimal;
    readonly frequency: CouponFrequency;
    readonly dayCountConvention: DayCountConvention;
    readonly rollConvention: RollConvention;
    readonly periods: readonly SchedulePeriod[];
}
/**
 * Generates a deterministic fixed-income cash-flow schedule using 50-digit Decimal arithmetic
 * and pure UTC dates.
 */
export declare function generateSchedule(input: BondScheduleInput): CashFlowSchedule;
//# sourceMappingURL=schedule.d.ts.map