const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const pdf = require('./pdf.js');
const bek = require('./bek.js');
const seed = require('./seed.json');

function pdfText(bytes) {
  return Buffer.from(bytes).toString('latin1');
}

test('BEK order PDF keeps every active guide item in guide order, including zeros', () => {
  const catalog = bek.buildCatalog(seed);
  const guide = catalog.shelf.guide.slice();
  const special = (catalog.shelf.special || []).slice();
  const extras = ['bek__231714', 'bek__137488', 'bek__774477'];
  const ids = pdf.orderPdfIds(guide, special, extras);
  assert.deepEqual(ids.slice(0, guide.length), guide);
  guide.forEach(function (id, index) {
    assert.equal(ids[index], id);
  });
  const rows = ids.map(function (id, index) {
    const item = catalog.items[id] || { itemNumber: '', name: id, pack: '' };
    const orderQty = index % 5 === 0 ? 2 : 0;
    return {
      id: id,
      number: item.itemNumber || '',
      name: item.name || id,
      pack: item.pack || '',
      need: orderQty ? 'Colonnade 4 lb' : 'Colonnade 0',
      order: orderQty ? 'Colonnade 2 cs · The Rim 0' : 'Colonnade 0 · The Rim 0',
      orderQty: orderQty
    };
  }).filter(function (row) {
    const item = catalog.items[row.id];
    return item && bek.isShown(item) && item.kind !== 'vendor_check';
  });
  const zeroRows = rows.filter(function (row) { return row.orderQty === 0; });
  assert.ok(zeroRows.length > 0, 'sample must include 0-order rows');
  assert.ok(rows.length >= guide.length, 'active guide items stay on the sheet');
  const numbers = rows.map(function (row) { return row.number; });
  const guideNumbers = guide.map(function (id) { return catalog.items[id].itemNumber; }).filter(Boolean);
  let cursor = 0;
  guideNumbers.forEach(function (number) {
    const at = numbers.indexOf(number, cursor);
    assert.ok(at >= cursor, number + ' stays in BEK guide order');
    cursor = at + 1;
  });
  const bytes = pdf.buildOrderPdf({
    title: 'Weekly BEK order',
    subtitle: 'Cook date sample',
    note: 'Guide order. Green = order. Red = 0.',
    rows: rows
  });
  const text = pdfText(bytes);
  assert.equal(text.startsWith('%PDF-1.4'), true);
  assert.equal(text.includes('%%EOF'), true);
  const count = text.match(/\/Type \/Pages \/Count (\d+)/);
  assert.ok(count && Number(count[1]) >= 2, 'order sheet spans more than one page');
  assert.equal(text.includes('0.87 0.96 0.89 rg'), true);
  assert.equal(text.includes('0.99 0.89 0.89 rg'), true);
  assert.equal(text.includes('0.08 0.08 0.08 rg'), true);
  zeroRows.slice(0, 3).forEach(function (row) {
    if (row.number) assert.equal(text.includes(row.number), true, row.number + ' zero row is printed');
  });
  assert.equal(pdf.orderTone(2), 'order');
  assert.equal(pdf.orderTone(0), 'skip');
});

test('order rows above zero are green and zero rows are red', () => {
  const bytes = pdf.buildOrderPdf({
    title: 'Weekly BEK order',
    rows: [
      { number: '106810', name: 'Chicken Breast', pack: '4/10 LB', need: 'Colonnade 12 lb', order: 'Colonnade 2 cs', orderQty: 2 },
      { number: '171080', name: 'Zero Item', pack: '1/1 CS', need: 'Colonnade 0', order: 'Colonnade 0', orderQty: 0 }
    ]
  });
  const text = pdfText(bytes);
  const chickenAt = text.indexOf('(Chicken Breast)');
  const zeroAt = text.indexOf('(Zero Item)');
  assert.ok(chickenAt > 0 && zeroAt > chickenAt);
  const beforeChicken = text.slice(0, chickenAt);
  const beforeZero = text.slice(chickenAt, zeroAt);
  assert.equal(beforeChicken.lastIndexOf('0.87 0.96 0.89 rg') > beforeChicken.lastIndexOf('0.99 0.89 0.89 rg'), true);
  assert.equal(beforeZero.lastIndexOf('0.99 0.89 0.89 rg') > beforeZero.lastIndexOf('0.87 0.96 0.89 rg'), true);
  assert.equal(text.includes('0.08 0.08 0.08 rg'), true);
});

test('submit order and the BEK order PDF button download the same highlighted sheet', () => {
  const page = fs.readFileSync(path.join(__dirname, 'weekly-page.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'weekly-order.html'), 'utf8');
  assert.equal(page.includes('function downloadBekOrderPdf'), true);
  assert.equal(page.includes('ZedPdf.buildOrderPdf'), true);
  assert.equal(page.includes('ZedPdf.orderPdfIds'), true);
  assert.equal((page.match(/downloadBekOrderPdf\(\)/g) || []).length >= 3, true);
  assert.equal(page.includes("localStorage.getItem('zedops_orders_placed')"), true);
  assert.equal(page.includes('rememberPlaced(state.weekKey)'), true);
  assert.equal(html.includes('id="submitOrder"') || page.includes('id="submitOrder"'), true);
  assert.equal(html.includes('id="pdfOrder"'), true);
  const submit = page.slice(page.indexOf("getElementById('orderSummary')"), page.indexOf('function chicagoClock'));
  assert.equal(submit.includes('rememberPlaced(state.weekKey)'), true);
  assert.equal(submit.includes('downloadBekOrderPdf()'), true);
  assert.equal(submit.includes('firebase'), false);
  const top = page.slice(page.indexOf("getElementById('pdfOrder')"), page.indexOf("getElementById('pdfSpecial')"));
  assert.equal(top.includes('downloadBekOrderPdf()'), true);
});
