import assert from "node:assert/strict";
import test from "node:test";
import { summarizeRepairs } from "./pilot-worksheet.ts";

test("only complete observation windows count, including a return on the final day", () => {
  const repairs = [
    { closed: 12, returns: [{ after: 30, related: false }, { after: 31, related: true }] },
    { closed: 10, returns: [], missingHistory: true },
    { closed: 42, returns: [{ after: 15, related: true }, { after: 20, related: true }] },
  ];
  assert.deepEqual(summarizeRepairs(repairs, 42, 30), { eligible: 1, incomplete: 1, waiting: 1, any: 1, related: 0 });
  assert.deepEqual(summarizeRepairs(repairs, 42, 90), { eligible: 0, incomplete: 0, waiting: 3, any: 0, related: 0 });
  assert.deepEqual(summarizeRepairs(repairs, 72, 30), { eligible: 2, incomplete: 1, waiting: 0, any: 2, related: 1 });
  assert.deepEqual(summarizeRepairs(repairs, 132, 90), { eligible: 2, incomplete: 1, waiting: 0, any: 2, related: 2 });
});
