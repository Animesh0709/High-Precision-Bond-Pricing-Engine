import { Decimal as BaseDecimal } from 'decimal.js';

/**
 * Configured Decimal constructor for all financial calculations.
 * Uses 50 significant digits of precision and IEEE-754 half-to-even (banker's) rounding.
 */
export const Decimal = BaseDecimal.clone({
  precision: 50,
  rounding: BaseDecimal.ROUND_HALF_EVEN,
});

export type Decimal = InstanceType<typeof Decimal>;
export type DecimalInput = BaseDecimal.Value;

export const ZERO: Decimal = new Decimal(0);
export const ONE: Decimal = new Decimal(1);

/**
 * Converts a string, number, or Decimal instance into a configured Decimal.
 * Rejects NaN, Infinity, and unparseable values.
 */
export function toDecimal(value: DecimalInput): Decimal {
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new RangeError(`Cannot convert non-finite number to Decimal: ${value}`);
  }
  const result = new Decimal(value);
  if (!result.isFinite()) {
    throw new RangeError(`Cannot convert non-finite value to Decimal: ${String(value)}`);
  }
  return result;
}

/**
 * Raises `base` to the power of `exponent` using configured 50-digit Decimal arithmetic.
 */
export function pow(base: DecimalInput, exponent: DecimalInput): Decimal {
  return toDecimal(base).pow(toDecimal(exponent));
}

/**
 * Computes e^x using configured 50-digit Decimal arithmetic.
 */
export function exp(x: DecimalInput): Decimal {
  return toDecimal(x).exp();
}

/**
 * Computes natural logarithm ln(x) using configured 50-digit Decimal arithmetic.
 * Throws if x <= 0.
 */
export function ln(x: DecimalInput): Decimal {
  const d = toDecimal(x);
  if (d.lte(ZERO)) {
    throw new RangeError(`ln(x) requires x > 0, received: ${d.toString()}`);
  }
  return d.ln();
}
