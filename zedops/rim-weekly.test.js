const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const weekly = require('./weekly-hidden.js');
const bek = require('./bek.js');
const store = require('../inventory-store.js');

const tables = require('./weekly-location-items.json');

function memory() {
  const bag = {};
  return {
    getItem: function (key) { return Object.prototype.hasOwnProperty.call(bag, key) ? bag[key] : null; },
    setItem: function (key, value) { bag[key] = String(value); }
  };
}

test('the Rim weekly list is the inventory list, not the BEK catalog', () => {
  const sections = weekly.sectionsFromSnapshot(tables.rim);
  assert.equal(Object.keys(sections).length, 6);
  assert.equal(Array.isArray(sections['Bathroom Supplies']), true);
  assert.equal(sections['Bathroom Supplies'][0].itemNumber, '881026');
  assert.equal(sections['Bathroom Supplies'][0].eachPerCase, 6);
  const count = Object.values(sections).reduce(function (sum, rows) { return sum + rows.length; }, 0);
  assert.equal(count, 47);
  assert.equal(sections['Front of House Supplies'].some(function (item) { return item.name === 'Cranberry Mix'; }), false);
  const towel = sections['Bathroom Supplies'][0];
  const towelKey = weekly.getItemKey('Bathroom Supplies', towel, weekly.itemIndex(towel, 99));
  assert.equal(towelKey, 'i_Bathroom_Supplies_881026_0');
  const catalog = bek.buildCatalog(require('./seed.json'));
  assert.ok(count !== catalog.shelf.guide.length);
  assert.equal(weekly.mapRimParUnit('Rolls'), 'each');
  assert.equal(weekly.mapRimParUnit('gallon'), 'gal');
  assert.equal(weekly.mapRimParUnit('case'), 'case');
  assert.equal(weekly.mapRimParUnit('boxes'), 'each');
  assert.equal(weekly.mapRimParUnit('full stack'), 'each');
  const main = weekly.sectionsFromSnapshot(tables.main);
  assert.equal(main['Walk-in Cooler'][0].itemNumber, '106810');
  const ice = sections.Freezer.filter(function (item) { return item.name === 'Ice Packs'; });
  assert.equal(ice.length, 1);
  assert.equal(ice[0].itemNumber, '');
  assert.equal(ice[0].countUnit, 'case');
  assert.equal(ice[0].eachPerCase, 36);
  assert.equal(ice[0].pack, '36 packs/cs');
  assert.equal(ice[0].price, 13.96);
  assert.equal((main.Freezer || []).some(function (item) { return item.name === 'Ice Packs'; }), false);
  assert.equal(fs.readFileSync(path.join(__dirname, 'weekly-page.js'), 'utf8').includes("name || '').trim() === 'Ice Packs'"), true);
  const logic = fs.readFileSync(path.join(__dirname, 'weekly-page.js'), 'utf8');
  assert.equal(logic.includes('staging_inventory/'), true);
  assert.equal(logic.includes('weekly-location-items.json'), true);
  assert.equal(logic.includes("listSourceOf(loc) === 'catalog'"), true);
  assert.equal(fs.readFileSync(path.join(__dirname, '..', 'weekly-order.html'), 'utf8').includes('weekly-page.js'), true);
});

test('a list saved as an object still shows, and an existing list is not replaced', async () => {
  assert.deepEqual(weekly.itemList({ '1': { name: 'B' }, '0': { name: 'A' } }).map(function (item) { return item.name; }), ['A', 'B']);
  assert.equal(weekly.itemsNodeEmpty(null), true);
  assert.equal(weekly.itemsNodeEmpty({}), true);
  assert.equal(weekly.itemsNodeEmpty({ 'Walk-in Cooler': [] }), false);
  const chemicals = weekly.sectionsFromSnapshot({
    'Chemicals__SLASH__Janitorial Supplies': { '0': { itemNumber: '885818', name: 'Degreaser' } }
  });
  assert.equal(chemicals['Chemicals/Janitorial Supplies'][0].name, 'Degreaser');

  const db = store.createInventoryDb({ storage: memory() });
  const ref = db.ref('staging_inventory/rim/items');
  assert.equal(weekly.itemsNodeEmpty((await ref.once('value')).val()), true);
  await ref.transaction(function (current) {
    return weekly.itemsNodeEmpty(current) ? tables.rim : undefined;
  });
  await ref.child('Walk-in Cooler/0/name').set('Kept name');
  const second = await ref.transaction(function (current) {
    return weekly.itemsNodeEmpty(current) ? { wiped: true } : undefined;
  });
  assert.equal(second.committed, false);
  const saved = weekly.sectionsFromSnapshot((await ref.once('value')).val());
  assert.equal(saved['Walk-in Cooler'][0].name, 'Kept name');
  assert.equal((await db.ref('staging_inventory/rim/2026-10').once('value')).val(), null);
});

test('Rim weekly on-hand stays in its own column and is not added to the hub total', () => {
  const sections = weekly.sectionsFromSnapshot(tables.rim);
  const item = sections['Bathroom Supplies'][0];
  const key = weekly.getItemKey('Bathroom Supplies', item, 0);
  const legacy = bek.legacyOnHandByItemNumber(
    { 'Bathroom Supplies': sections['Bathroom Supplies'] },
    {},
    { [key]: 2 },
    {}
  );
  const catalog = bek.buildCatalog(require('./seed.json'));
  const id = 'bek__' + item.itemNumber;
  const rows = bek.combineTotals({
    catalog: catalog,
    locations: [
      { id: 'colonnade', name: 'Colonnade', countsWeeklyBek: true, legacyWeekly: false },
      { id: 'rim', name: 'The Rim', countsWeeklyBek: false, legacyWeekly: true }
    ],
    countsByLocation: { colonnade: { [id]: 0.5 } },
    legacyByItemNumber: legacy
  });
  const row = rows.filter(function (entry) { return entry.id === id; })[0];
  assert.equal(row.cells.colonnade, 0.5);
  assert.equal(row.cells.rim, 2);
  assert.equal(row.total, 0.5);
});
