import { adjustDate, compareUtcDates, daysInMonth, formatUtcDate, parseUtcDate, toIsoDateString, } from './calendar.js';
import { yearFraction } from './daycount.js';
import { ONE, ZERO, toDecimal } from './decimal.js';
export const VALID_COUPON_FREQUENCIES = [
    0,
    1,
    2,
    4,
    12,
];
/**
 * Typed domain error thrown when a bond term sheet fails validation.
 */
export class ScheduleValidationError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.name = 'ScheduleValidationError';
        this.code = code;
        Object.setPrototypeOf(this, new.target.prototype);
    }
}
const AMORTIZATION_TOLERANCE = toDecimal('1e-12');
/**
 * Adds `months` (positive or negative integer) to a UTC date, clamping the day
 * to the target month's length (never drifting when computed relative to an anchor).
 */
function addMonthsUtcClamped(anchorIso, months) {
    const { year, month, day } = parseUtcDate(anchorIso);
    const zeroBasedMonth = month - 1 + months;
    const targetYear = year + Math.floor(zeroBasedMonth / 12);
    const targetMonthZeroBased = ((zeroBasedMonth % 12) + 12) % 12;
    const targetMonth = targetMonthZeroBased + 1;
    const maxDay = daysInMonth(targetYear, targetMonth);
    const clampedDay = Math.min(day, maxDay);
    return formatUtcDate({ year: targetYear, month: targetMonth, day: clampedDay });
}
function normalizeStepUpSchedule(stepUp) {
    if (!stepUp) {
        return [];
    }
    const rawEntries = Array.isArray(stepUp)
        ? [...stepUp]
        : Object.entries(stepUp).map(([effectiveDate, couponRate]) => ({
            effectiveDate,
            couponRate,
        }));
    const seenDates = new Set();
    const normalized = [];
    for (const entry of rawEntries) {
        let isoDate;
        try {
            isoDate = toIsoDateString(entry.effectiveDate);
        }
        catch (err) {
            throw new ScheduleValidationError('INVALID_STEP_UP_SCHEDULE', `Invalid step-up effective date: ${err instanceof Error ? err.message : String(err)}`);
        }
        if (seenDates.has(isoDate)) {
            throw new ScheduleValidationError('INVALID_STEP_UP_SCHEDULE', `Duplicate step-up effective date: ${isoDate}`);
        }
        seenDates.add(isoDate);
        let rate;
        try {
            rate = toDecimal(entry.couponRate);
        }
        catch (err) {
            throw new ScheduleValidationError('INVALID_STEP_UP_SCHEDULE', `Invalid step-up coupon rate for ${isoDate}: ${err instanceof Error ? err.message : String(err)}`);
        }
        if (rate.lt(ZERO)) {
            throw new ScheduleValidationError('INVALID_STEP_UP_SCHEDULE', `Step-up coupon rate cannot be negative on ${isoDate}: ${rate.toString()}`);
        }
        normalized.push({ effectiveDate: isoDate, couponRate: rate });
    }
    normalized.sort((a, b) => compareUtcDates(a.effectiveDate, b.effectiveDate));
    return normalized;
}
function resolveCouponRateForPeriod(accrualStart, baseRate, stepUps) {
    let activeRate = baseRate;
    for (const entry of stepUps) {
        if (compareUtcDates(entry.effectiveDate, accrualStart) <= 0) {
            activeRate = entry.couponRate;
        }
        else {
            break;
        }
    }
    return activeRate;
}
/**
 * Generates an ordered array of unadjusted coupon boundary dates [d_0, d_1, ..., d_N]
 * where d_0 === issueDate and d_N === maturityDate.
 */
function buildUnadjustedDateGrid(issueDate, maturityDate, frequency, firstCouponDate, penultimateCouponDate) {
    const monthsPerPeriod = 12 / frequency;
    const bodyStart = firstCouponDate ?? issueDate;
    const bodyEnd = penultimateCouponDate ?? maturityDate;
    // Step backward from bodyEnd to bodyStart to avoid day-of-month drift
    const bodyDatesDesc = [bodyEnd];
    if (compareUtcDates(bodyStart, bodyEnd) < 0) {
        let k = 1;
        while (true) {
            const candidate = addMonthsUtcClamped(bodyEnd, -k * monthsPerPeriod);
            const cmp = compareUtcDates(candidate, bodyStart);
            if (cmp > 0) {
                bodyDatesDesc.push(candidate);
                k += 1;
            }
            else if (cmp === 0) {
                bodyDatesDesc.push(bodyStart);
                break;
            }
            else {
                bodyDatesDesc.push(bodyStart);
                break;
            }
        }
    }
    const dates = bodyDatesDesc.reverse();
    if (firstCouponDate && compareUtcDates(issueDate, firstCouponDate) < 0) {
        dates.unshift(issueDate);
    }
    if (penultimateCouponDate &&
        compareUtcDates(penultimateCouponDate, maturityDate) < 0) {
        dates.push(maturityDate);
    }
    return { dates, regularPeriodMonths: monthsPerPeriod };
}
function isRegularPeriodLength(start, end, monthsPerPeriod) {
    return (compareUtcDates(addMonthsUtcClamped(end, -monthsPerPeriod), start) === 0 ||
        compareUtcDates(addMonthsUtcClamped(start, monthsPerPeriod), end) === 0);
}
/**
 * Generates a deterministic fixed-income cash-flow schedule using 50-digit Decimal arithmetic
 * and pure UTC dates.
 */
export function generateSchedule(input) {
    // 1. Parse and validate dates
    let issueDate;
    let maturityDate;
    let settlementDate;
    try {
        issueDate = toIsoDateString(input.issueDate);
        maturityDate = toIsoDateString(input.maturityDate);
        settlementDate = toIsoDateString(input.settlementDate);
    }
    catch (err) {
        throw new ScheduleValidationError('INVALID_DATE_RANGE', `Invalid date input: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (compareUtcDates(issueDate, maturityDate) >= 0) {
        throw new ScheduleValidationError('INVALID_DATE_RANGE', `issueDate (${issueDate}) must be strictly before maturityDate (${maturityDate})`);
    }
    if (compareUtcDates(settlementDate, maturityDate) > 0) {
        throw new ScheduleValidationError('INVALID_DATE_RANGE', `settlementDate (${settlementDate}) cannot be after maturityDate (${maturityDate})`);
    }
    if (compareUtcDates(settlementDate, issueDate) < 0) {
        throw new ScheduleValidationError('INVALID_DATE_RANGE', `settlementDate (${settlementDate}) cannot be before issueDate (${issueDate})`);
    }
    // 2. Validate numeric term sheet fields
    let faceValue;
    try {
        faceValue = toDecimal(input.faceValue);
    }
    catch (err) {
        throw new ScheduleValidationError('INVALID_FACE_VALUE', `Invalid faceValue: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (faceValue.lte(ZERO)) {
        throw new ScheduleValidationError('INVALID_FACE_VALUE', `faceValue must be strictly positive, received: ${faceValue.toString()}`);
    }
    let baseCouponRate;
    try {
        baseCouponRate = toDecimal(input.couponRate);
    }
    catch (err) {
        throw new ScheduleValidationError('INVALID_COUPON_RATE', `Invalid couponRate: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (baseCouponRate.lt(ZERO)) {
        throw new ScheduleValidationError('INVALID_COUPON_RATE', `couponRate cannot be negative, received: ${baseCouponRate.toString()}`);
    }
    if (!VALID_COUPON_FREQUENCIES.includes(input.frequency)) {
        throw new ScheduleValidationError('INVALID_FREQUENCY', `Unsupported coupon frequency: ${String(input.frequency)}. Expected one of 0, 1, 2, 4, 12.`);
    }
    // 3. Parse and validate stub dates
    let firstCouponDate;
    let penultimateCouponDate;
    if (input.firstCouponDate !== undefined) {
        try {
            firstCouponDate = toIsoDateString(input.firstCouponDate);
        }
        catch (err) {
            throw new ScheduleValidationError('INVALID_STUB_DATE', `Invalid firstCouponDate: ${err instanceof Error ? err.message : String(err)}`);
        }
        if (compareUtcDates(firstCouponDate, issueDate) <= 0 ||
            compareUtcDates(firstCouponDate, maturityDate) > 0) {
            throw new ScheduleValidationError('INVALID_STUB_DATE', `firstCouponDate (${firstCouponDate}) must satisfy issueDate < firstCouponDate <= maturityDate`);
        }
    }
    if (input.penultimateCouponDate !== undefined) {
        try {
            penultimateCouponDate = toIsoDateString(input.penultimateCouponDate);
        }
        catch (err) {
            throw new ScheduleValidationError('INVALID_STUB_DATE', `Invalid penultimateCouponDate: ${err instanceof Error ? err.message : String(err)}`);
        }
        if (compareUtcDates(penultimateCouponDate, issueDate) < 0 ||
            compareUtcDates(penultimateCouponDate, maturityDate) >= 0) {
            throw new ScheduleValidationError('INVALID_STUB_DATE', `penultimateCouponDate (${penultimateCouponDate}) must satisfy issueDate <= penultimateCouponDate < maturityDate`);
        }
    }
    if (firstCouponDate !== undefined &&
        penultimateCouponDate !== undefined &&
        compareUtcDates(firstCouponDate, penultimateCouponDate) > 0) {
        throw new ScheduleValidationError('INVALID_STUB_DATE', `firstCouponDate (${firstCouponDate}) cannot be after penultimateCouponDate (${penultimateCouponDate})`);
    }
    if (input.frequency === 0) {
        if (baseCouponRate.gt(ZERO)) {
            throw new ScheduleValidationError('INVALID_COUPON_RATE', `Zero-coupon bond (frequency = 0) must have couponRate of 0, received: ${baseCouponRate.toString()}`);
        }
        if (firstCouponDate !== undefined || penultimateCouponDate !== undefined) {
            throw new ScheduleValidationError('INVALID_STUB_DATE', 'Zero-coupon bond (frequency = 0) cannot specify firstCouponDate or penultimateCouponDate');
        }
    }
    // 4. Normalize step-up schedule
    const stepUps = normalizeStepUpSchedule(input.stepUpSchedule);
    if (input.frequency === 0 && stepUps.length > 0) {
        throw new ScheduleValidationError('INVALID_STEP_UP_SCHEDULE', 'Zero-coupon bond (frequency = 0) cannot have a step-up coupon schedule');
    }
    // 5. Build unadjusted accrual boundaries
    let boundaries;
    let regularPeriodMonths = 0;
    if (input.frequency === 0) {
        boundaries = [issueDate, maturityDate];
    }
    else {
        const grid = buildUnadjustedDateGrid(issueDate, maturityDate, input.frequency, firstCouponDate, penultimateCouponDate);
        boundaries = grid.dates;
        regularPeriodMonths = grid.regularPeriodMonths;
    }
    const periodCount = boundaries.length - 1;
    // 6. Validate amortization schedule (decimal percentages summing to 1)
    let amortWeights;
    if (input.amortizationSchedule !== undefined) {
        if (input.amortizationSchedule.length !== periodCount) {
            throw new ScheduleValidationError('INVALID_AMORTIZATION_SCHEDULE', `amortizationSchedule length (${input.amortizationSchedule.length}) must match number of periods (${periodCount})`);
        }
        amortWeights = [];
        let weightSum = ZERO;
        for (let i = 0; i < input.amortizationSchedule.length; i++) {
            const rawWeight = input.amortizationSchedule[i];
            let weight;
            try {
                weight = toDecimal(rawWeight);
            }
            catch (err) {
                throw new ScheduleValidationError('INVALID_AMORTIZATION_SCHEDULE', `Invalid amortization weight at index ${i}: ${err instanceof Error ? err.message : String(err)}`);
            }
            if (weight.lt(ZERO) || weight.gt(ONE)) {
                throw new ScheduleValidationError('INVALID_AMORTIZATION_SCHEDULE', `Amortization weight at index ${i} must be in [0, 1], received: ${weight.toString()}`);
            }
            amortWeights.push(weight);
            weightSum = weightSum.add(weight);
        }
        if (weightSum.sub(ONE).abs().gt(AMORTIZATION_TOLERANCE)) {
            throw new ScheduleValidationError('INVALID_AMORTIZATION_SCHEDULE', `Amortization weights must sum to 1 (100%), received sum: ${weightSum.toString()}`);
        }
    }
    // 7. Compute period cash flows
    const periods = [];
    let runningNotional = faceValue;
    for (let i = 0; i < periodCount; i++) {
        const accrualStart = boundaries[i];
        const accrualEnd = boundaries[i + 1];
        const paymentDate = adjustDate(accrualEnd, input.rollConvention, input.holidays);
        const alpha = yearFraction(accrualStart, accrualEnd, input.dayCountConvention);
        const effectiveRate = input.frequency === 0
            ? ZERO
            : resolveCouponRateForPeriod(accrualStart, baseCouponRate, stepUps);
        const openingNotional = runningNotional;
        const couponAmount = input.frequency === 0
            ? ZERO
            : openingNotional.mul(effectiveRate).mul(alpha);
        const isLast = i === periodCount - 1;
        let principalRedemption;
        if (amortWeights) {
            principalRedemption = isLast
                ? openingNotional
                : faceValue.mul(amortWeights[i]);
        }
        else {
            principalRedemption = isLast ? openingNotional : ZERO;
        }
        const remainingNotional = openingNotional.sub(principalRedemption);
        runningNotional = remainingNotional;
        const totalCashFlow = couponAmount.add(principalRedemption);
        const isStub = input.frequency === 0
            ? false
            : !isRegularPeriodLength(accrualStart, accrualEnd, regularPeriodMonths);
        periods.push({
            periodIndex: i + 1,
            accrualStart,
            accrualEnd,
            paymentDate,
            yearFraction: alpha,
            couponRate: effectiveRate,
            openingNotional,
            couponAmount,
            principalRedemption,
            totalCashFlow,
            remainingNotional,
            isStub,
        });
    }
    return {
        issueDate,
        maturityDate,
        settlementDate,
        faceValue,
        baseCouponRate,
        frequency: input.frequency,
        dayCountConvention: input.dayCountConvention,
        rollConvention: input.rollConvention,
        periods,
    };
}
//# sourceMappingURL=schedule.js.map