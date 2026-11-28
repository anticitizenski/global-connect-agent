'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { findMoney, guard, renderPrices, toNumber } = require('../src/price-guard');
const quotes = [{ id: 'Q1', price: 149, currency: 'USD', discount_percent: 10 }];

test('all requested price/percent evasions are blocked without authoritative quotes', () => {
  for (const text of ['%15 indirim', '20% off', 'price 149', 'fiyat 149', 'цена 149', '$99', '1.500 TL', '2 bin lira', '1,2k',
    'yüzde 15 indirim', '15 percent discount', 'сто долларов', 'five hundred dollars', '1,200.50 USD', '₺99', '149 EUR',
    'price 1.2', 'price 1,2', '99 CAD', '¥99', 'yüzde on indirim', 'fifteen percent off', 'on beş dolar']) {
    assert.equal(guard(text, []).ok, false, text);
    assert.ok(findMoney(text).length > 0, text);
  }
});

test('quantities, dates and durations are not prices, even in a price sentence', () => {
  for (const text of ['4 people', '21 days', 'day 3', 'The price is for 4 people and 21 days.',
    'Quote on day 3', 'Price valid on 2026-11-28.', 'Price on 28/11/2026 at 14:30.', '4 kişi', '21 gün']) {
    assert.equal(guard(text).ok, true, text);
  }
});

test('markers render only stored quotes; currency, decimals and percentages retain their meaning', () => {
  assert.equal(renderPrices('Price: [[PRICE:Q1]]', quotes), 'Price: 149 USD group total (1 person)');
  assert.deepEqual(guard('Price: [[PRICE:Q1]]', quotes), { ok: true, text: 'Price: 149 USD group total (1 person)' });
  assert.equal(guard('149 USD group total and 10% off', quotes).ok, true);
  assert.equal(guard('149% off', quotes).ok, false);
  assert.equal(guard('Price [[PRICE:Q1]] and $99 extra', quotes).ok, false);
  assert.equal(guard('149 USD plus 99', quotes).ok, false);
  assert.equal(guard('[[PRICE:other]]', quotes).ok, false);
  assert.equal(guard('[[PRICE:Q1]', quotes).ok, false);
  assert.equal(toNumber('1,2'), 1.2); assert.equal(toNumber('1.500'), 1500);
  assert.equal(toNumber('1,200.50'), 1200.5); assert.equal(toNumber('1.200,50'), 1200.5);
  assert.equal(findMoney('1,2k')[0].value, 1200);
  assert.equal(guard('1.500 TL group total', [{ price: 1500, currency: 'TRY' }]).ok, true);
  assert.equal(guard('price -149 USD', quotes).ok, false);
});
