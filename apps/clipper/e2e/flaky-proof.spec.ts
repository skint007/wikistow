import { expect, test } from '@playwright/test';

// Deliberately flaky, to show CI's flaky report (#842). Removed before merging.
test('fails on its first attempt only (#842 proof)', ({}, info) => {
  expect(info.retry, 'the first attempt fails on purpose').toBe(1);
});
