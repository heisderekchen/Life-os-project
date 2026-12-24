import test from 'node:test';
import assert from 'node:assert/strict';

import { validateDraft } from '../src/daily-operations-draft.mjs';

function makeDraft() {
  return {
    fast: {
      fen: 120,
      windows: [{ start: '08:00', end: '09:00' }],
    },
    standard: {
      fen: 350,
      windows: [{ start: '10:00', end: '11:00' }],
      bids: { meituan: 10, dianping: 20 },
    },
  };
}

function invalid(value) {
  assert.throws(() => validateDraft(value), Error);
}

function minuteLabel(totalMinutes) {
  const hours = String(Math.floor(totalMinutes / 60)).padStart(2, '0');
  const minutes = String(totalMinutes % 60).padStart(2, '0');
  return `${hours}:${minutes}`;
}

test('returns a new normalized object whose windows are sorted and touching', () => {
  const input = {
    fast: {
      fen: 0,
      windows: [
        { start: '12:30', end: '24:00' },
        { start: '00:00', end: '12:30' },
      ],
    },
    standard: {
      fen: null,
      windows: [{ start: '09:15', end: '10:45' }],
      bids: { meituan: null, dianping: 99_999_999 },
    },
  };
  Object.freeze(input.fast.windows[0]);
  Object.freeze(input.fast.windows[1]);
  Object.freeze(input.fast.windows);
  Object.freeze(input.fast);
  Object.freeze(input.standard.windows[0]);
  Object.freeze(input.standard.windows);
  Object.freeze(input.standard.bids);
  Object.freeze(input.standard);
  Object.freeze(input);

  const result = validateDraft(input);

  assert.deepEqual(result, {
    fast: {
      fen: 0,
      windows: [
        { start: '00:00', end: '12:30' },
        { start: '12:30', end: '24:00' },
      ],
    },
    standard: {
      fen: null,
      windows: [{ start: '09:15', end: '10:45' }],
      bids: { meituan: null, dianping: 99_999_999 },
    },
  });
  assert.notEqual(result, input);
  assert.notEqual(result.fast, input.fast);
  assert.notEqual(result.standard, input.standard);
  assert.notEqual(result.fast.windows, input.fast.windows);
  assert.notEqual(result.fast.windows[0], input.fast.windows[0]);
  assert.notEqual(result.standard.windows[0], input.standard.windows[0]);
  assert.notEqual(result.standard.bids, input.standard.bids);
});

test('accepts numeric bounds, null bids, and 1440 full-day minute windows', () => {
  const windows = Array.from({ length: 1440 }, (_, index) => ({
    start: minuteLabel(index),
    end: minuteLabel(index + 1),
  }));
  const input = {
    fast: { fen: 99_999_999, windows: [] },
    standard: {
      fen: 0,
      windows,
      bids: { meituan: 1, dianping: 99_999_999 },
    },
  };

  const result = validateDraft(input);

  assert.equal(result.fast.fen, 99_999_999);
  assert.deepEqual(result.fast.windows, []);
  assert.equal(result.standard.windows.length, 1440);
  assert.deepEqual(result.standard.windows.at(-1), {
    start: '23:59',
    end: '24:00',
  });
  assert.deepEqual(result.standard.bids, {
    meituan: 1,
    dianping: 99_999_999,
  });
});

test('rejects missing, extra, and non-plain fields at every object level', () => {
  const missingFast = makeDraft();
  delete missingFast.fast;

  const missingFen = makeDraft();
  delete missingFen.fast.fen;

  const extraFast = makeDraft();
  extraFast.fast.note = 'extra';

  const missingBids = makeDraft();
  delete missingBids.standard.bids;

  const extraStandard = makeDraft();
  extraStandard.standard.bids = {
    ...extraStandard.standard.bids,
    coupon: 5,
  };

  const extraWindow = makeDraft();
  extraWindow.fast.windows[0].timezone = 'UTC';

  const symbolField = makeDraft();
  symbolField[Symbol('extra')] = true;

  const inheritedField = Object.assign(
    Object.create({ inherited: true }),
    makeDraft(),
  );

  for (const value of [
    null,
    [],
    'draft',
    missingFast,
    missingFen,
    extraFast,
    missingBids,
    extraStandard,
    extraWindow,
    symbolField,
    inheritedField,
  ]) {
    invalid(value);
  }

  const wrongCollection = makeDraft();
  wrongCollection.fast.windows = {};
  invalid(wrongCollection);

  const malformedWindow = makeDraft();
  malformedWindow.fast.windows = [null];
  invalid(malformedWindow);
});

test('rejects malformed amounts and accepts the documented integer ranges', () => {
  for (const amount of [
    -1,
    100_000_000,
    1.5,
    NaN,
    Infinity,
    '100',
    undefined,
    true,
    1n,
  ]) {
    const badFen = makeDraft();
    badFen.fast.fen = amount;
    invalid(badFen);

    const badBid = makeDraft();
    badBid.standard.bids.dianping = amount;
    invalid(badBid);
  }

  const zeroBid = makeDraft();
  zeroBid.standard.bids.meituan = 0;
  invalid(zeroBid);

  const negativeFen = makeDraft();
  negativeFen.standard.fen = -1;
  invalid(negativeFen);
});

test('rejects invalid HH:mm syntax, including 24:00 as a start', () => {
  const badStarts = [
    '0:00',
    '00:0',
    '00:60',
    '23:60',
    '24:00',
    '24:01',
    ' 00:00',
    '00:00:00',
    120,
  ];
  const badEnds = [
    '0:00',
    '00:0',
    '00:60',
    '24:01',
    '24:60',
    '25:00',
    ' 24:00',
    '',
    null,
  ];

  for (const start of badStarts) {
    const input = makeDraft();
    input.fast.windows[0].start = start;
    invalid(input);
  }
  for (const end of badEnds) {
    const input = makeDraft();
    input.fast.windows[0].end = end;
    invalid(input);
  }
});

test('rejects non-increasing and overlapping windows without mutating input', () => {
  for (const window of [
    { start: '10:00', end: '10:00' },
    { start: '12:00', end: '11:00' },
  ]) {
    const single = makeDraft();
    single.fast.windows = [window];
    invalid(single);
  }

  const overlapping = makeDraft();
  overlapping.fast.windows = [
    { start: '00:00', end: '10:00' },
    { start: '09:59', end: '11:00' },
  ];
  Object.freeze(overlapping.fast.windows[0]);
  Object.freeze(overlapping.fast.windows[1]);
  Object.freeze(overlapping.fast.windows);
  const before = structuredClone(overlapping);

  invalid(overlapping);
  assert.deepEqual(overlapping, before);

  const duplicate = makeDraft();
  duplicate.standard.windows = [
    { start: '12:00', end: '13:00' },
    { start: '12:00', end: '13:00' },
  ];
  invalid(duplicate);
});

test('rejects more than 1440 windows and extra array properties', () => {
  const tooMany = makeDraft();
  tooMany.fast.windows = Array.from({ length: 1441 }, () => ({
    start: '00:00',
    end: '00:01',
  }));
  invalid(tooMany);

  const extraProperty = makeDraft();
  extraProperty.fast.windows.version = 1;
  invalid(extraProperty);
});

test('window budgets stay attached during sorting, optional amounts differ from zero, caps are per plan',()=>{
  const draft=makeDraft();
  draft.fast.windows=[
    {start:'21:00',end:'23:00',fen:0},
    {start:'09:00',end:'11:00',fen:120},
    {start:'11:00',end:'14:00'},
  ];
  assert.deepEqual(validateDraft(draft).fast.windows.map(w=>w.fen),[120,undefined,0]);
  for(const fen of [1,1.1,-1,'0',NaN,100000000]){
    draft.fast.windows[0].fen=fen;
    invalid(draft);
  }
  draft.fast.windows[0].fen=null;
  draft.standard.windows[0].fen=351;
  invalid(draft);
  draft.standard.windows[0].fen=350;
  assert.equal(validateDraft(draft).standard.windows[0].fen,350);
  draft.standard.fen=null;
  invalid(draft);
});
