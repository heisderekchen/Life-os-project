const START_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const END_PATTERN = /^(?:(?:[01]\d|2[0-3]):[0-5]\d|24:00)$/;
const ROOT_KEYS = Object.freeze(['fast', 'standard']);
const TARIFF_KEYS = Object.freeze(['fen', 'windows']);
const STANDARD_KEYS = Object.freeze(['fen', 'windows', 'bids']);
const BIDS_KEYS = Object.freeze(['meituan', 'dianping']);
const WINDOW_KEYS = Object.freeze(['start', 'end']);

function expectRecord(value, keys, label) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Error(`${label} must be a plain object`);
  }

  const ownKeys = Reflect.ownKeys(value);
  if (
    ownKeys.length !== keys.length ||
    !keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  ) {
    throw new Error(`${label} must have exactly: ${keys.join(', ')}`);
  }

  return value;
}

function expectArray(value, label) {
  if (!Array.isArray(value)) {
    throw new Error(`${label} must be an array`);
  }

  for (const key of Reflect.ownKeys(value)) {
    if (
      key === 'length' ||
      (typeof key === 'string' &&
        /^(?:0|[1-9]\d*)$/.test(key) &&
        Number(key) < value.length)
    ) {
      continue;
    }
    throw new Error(`${label} must not have extra properties`);
  }

  return value;
}

function validateAmount(value, label, { nullable }) {
  if (value === null && nullable) return null;
  if (!Number.isInteger(value) || value < 1 || value > 99_999_999) {
    throw new Error(`${label} must be an integer from 1 to 99999999${nullable ? ' or null' : ''}`);
  }
  return value;
}

function validateFen(value, label) {
  if (value === null) return null;
  if (!Number.isInteger(value) || value < 0 || value > 99_999_999) {
    throw new Error(`${label} must be an integer from 0 to 99999999 or null`);
  }
  return value === 0 ? 0 : value;
}

function toMinutes(value) {
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
}

function validateWindows(value, label) {
  expectArray(value, label);
  if (value.length > 1440) {
    throw new Error(`${label} must contain at most 1440 entries`);
  }

  const normalized = new Array(value.length);
  for (let index = 0; index < value.length; index += 1) {
    const windowLabel = `${label}[${index}]`;
    const hasBudget = Object.hasOwn(value[index] ?? {}, 'fen');
    const window = expectRecord(value[index], hasBudget ? [...WINDOW_KEYS, 'fen'] : WINDOW_KEYS, windowLabel);
    const { start, end } = window;

    if (typeof start !== 'string' || !START_PATTERN.test(start)) {
      throw new Error(`${windowLabel}.start must be zero-padded HH:mm from 00:00 to 23:59`);
    }
    if (typeof end !== 'string' || !END_PATTERN.test(end)) {
      throw new Error(`${windowLabel}.end must be zero-padded HH:mm from 00:00 to 24:00`);
    }

    const startMinutes = toMinutes(start);
    const endMinutes = end === '24:00' ? 1440 : toMinutes(end);
    if (startMinutes >= endMinutes) {
      throw new Error(`${windowLabel} start must be earlier than end`);
    }

    const slot = { start, end };
    if (hasBudget) slot.fen = validateFen(window.fen, `${windowLabel}.fen`);
    normalized[index] = { slot, startMinutes, endMinutes };
  }

  normalized.sort(
    (left, right) =>
      left.startMinutes - right.startMinutes || left.endMinutes - right.endMinutes,
  );

  for (let index = 1; index < normalized.length; index += 1) {
    if (normalized[index].startMinutes < normalized[index - 1].endMinutes) {
      throw new Error(`${label}[${index}] overlaps the preceding window`);
    }
  }

  return normalized.map(({ slot }) => slot);
}

function validateTariff(value, label, includeBids) {
  const tariff = expectRecord(
    value,
    includeBids ? STANDARD_KEYS : TARIFF_KEYS,
    label,
  );
  const result = {
    fen: validateFen(tariff.fen, `${label}.fen`),
    windows: validateWindows(tariff.windows, `${label}.windows`),
  };

  const assigned = result.windows.filter(w => w.fen != null);
  if (assigned.length && (result.fen == null || assigned.reduce((sum, w) => sum + w.fen, 0) > result.fen)) {
    throw new Error(`${label} window budgets require a sufficient daily budget`);
  }

  if (includeBids) {
    const bids = expectRecord(tariff.bids, BIDS_KEYS, `${label}.bids`);
    result.bids = {
      meituan: validateAmount(bids.meituan, `${label}.bids.meituan`, {
        nullable: true,
      }),
      dianping: validateAmount(bids.dianping, `${label}.bids.dianping`, {
        nullable: true,
      }),
    };
  }

  return result;
}

export function validateDraft(rows) {
  const draft = expectRecord(rows, ROOT_KEYS, 'draft');
  return {
    fast: validateTariff(draft.fast, 'fast', false),
    standard: validateTariff(draft.standard, 'standard', true),
  };
}
