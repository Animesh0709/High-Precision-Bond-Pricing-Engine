import { Decimal as BaseDecimal } from 'decimal.js';
/**
 * Configured Decimal constructor for all financial calculations.
 * Uses 50 significant digits of precision and IEEE-754 half-to-even (banker's) rounding.
 */
export declare const Decimal: typeof BaseDecimal;
export type Decimal = InstanceType<typeof Decimal>;
export type DecimalInput = BaseDecimal.Value;
export declare const ZERO: Decimal;
export declare const ONE: Decimal;
/**
 * Converts a string, number, or Decimal instance into a configured Decimal.
 * Rejects NaN, Infinity, and unparseable values.
 */
export declare function toDecimal(value: DecimalInput): Decimal;
/**
 * Raises `base` to the power of `exponent` using configured 50-digit Decimal arithmetic.
 */
export declare function pow(base: DecimalInput, exponent: DecimalInput): Decimal;
/**
 * Computes e^x using configured 50-digit Decimal arithmetic.
 */
export declare function exp(x: DecimalInput): Decimal;
/**
 * Computes natural logarithm ln(x) using configured 50-digit Decimal arithmetic.
 * Throws if x <= 0.
 */
export declare function ln(x: DecimalInput): Decimal;
//# sourceMappingURL=decimal.d.ts.map