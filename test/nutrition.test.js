import assert from 'node:assert/strict';
import test from 'node:test';
import { GOAL, daysBetween, denverToday, paceLbs, round1 } from '../lib/nutrition.js';

test('the goal window is 70 days and 1.3 lb per week', () => {
  assert.equal(daysBetween(GOAL.startDate, GOAL.targetDate), 70);
  assert.equal(paceLbs('2026-12-21'), 178);
  assert.equal(paceLbs('2026-12-28'), 176.7);
  assert.equal(paceLbs('2027-01-25'), 171.5);
  assert.equal(paceLbs('2027-02-01'), 170.2);
  assert.equal(paceLbs('2027-03-01'), 165);
  assert.equal(paceLbs('2026-12-01'), 178);
  assert.equal(paceLbs('2027-04-01'), 165);
  assert.equal(round1((GOAL.startLbs - GOAL.goalLbs) / (70 / 7)), 1.3);
});

test('Denver dates stay on the mountain-time calendar', () => {
  assert.equal(denverToday(new Date('2026-12-21T23:30:00Z')), '2026-12-21');
  assert.equal(denverToday(new Date('2026-12-22T06:30:00Z')), '2026-12-21');
  assert.equal(denverToday(new Date('2026-12-22T07:30:00Z')), '2026-12-22');
});
