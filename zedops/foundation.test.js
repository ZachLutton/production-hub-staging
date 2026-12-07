const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const bek = require('./bek.js');
const catalog = require('./catalog.js');
const schema = require('./schema.js');
const locations = require('./locations.js');
const storage = require('./storage.js');
const weekly = require('./weekly-hidden.js');
const price = require('./price-overlay.js');
const xlsx = require('./xlsx.js');
const pdf = require('./pdf.js');
const store = require('../inventory-store.js');
const backup = require('../scripts/backup-staging.js');

const seed = require('./seed.json');
const root = path.join(__dirname, '..');

function memory() {
  const bag = {};
  return {
    getItem: function (key) { return Object.prototype.hasOwnProperty.call(bag, key) ? bag[key] : null; },
    setItem: function (key, value) { bag[key] = String(value); }
  };
}

test('the guide seed keeps 187 text item numbers, 12 shelf areas, and marsala by the gallon', () => {
  const built = bek.buildCatalog(seed);
  assert.equal(built.shelf.guide.length, 187);
  assert.equal(Object.keys(built.items).filter(function (id) { return built.items[id].kind === 'guide'; }).length, 187);
  assert.equal(built.items.bek__028201.itemNumber, '028201');
  assert.equal(built.items.bek__686207.name, 'Cooking Wine Marsala');
  assert.equal(built.items.bek__686207.countUnit, 'gallon');
  assert.equal(built.items.bek__686207.pack, '4 / 128 OZ');
  const labels = {};
  built.shelf.guide.forEach(function (id) { labels[built.items[id].label] = true; });
  assert.equal(Object.keys(labels).length, 12);
  assert.deepEqual(built.shelf.special.slice(0, 8), [
    'bek__883714', 'bek__563081', 'bek__563091', 'bek__210523', 'bek__155330', 'bek__172359', 'bek__1136442', 'bek__212500'
  ]);
  assert.equal(built.items.bek__local_salmon_4oz.internalKey, 'local_salmon_4oz');
  assert.equal(built.items.bek__local_salmon_4oz.itemNumber, '');
  assert.equal(built.items.bek__local_mahi_8oz.temporary, true);
  assert.equal(built.items.bek__local_mahi_8oz.countUnit, 'pound');
  assert.deepEqual(built.shelf.vendorChecks, [
    'labelmatch__labels', 'cpt__containers', 'airgas__ice_packs', 'michael_fleming__film'
  ]);
  assert.equal(catalog.VENDORS[0].id, 'bek');
  assert.equal(bek.defaultCountUnit('4 / 5 LB', ''), 'pound');
  assert.equal(bek.defaultCountUnit('6 / #10 CAN', ''), 'each');
  const again = bek.diffUpload(built, { kind: 'guide', rows: seed.guide });
  assert.equal(again.empty, true, JSON.stringify({ moved: again.moved.length, added: again.added.length, dropped: again.dropped.length, up: again.priceUp.length, down: again.priceDown.length }));
  const specials = bek.diffUpload(built, { kind: 'special', rows: seed.special });
  assert.equal(specials.empty, true);
});

test('a guide diff shows moves, adds, drops, substitutions, and price changes, and does not reset count units', () => {
  const current = bek.buildCatalog({
    guide: [
      { itemNumber: '747050', name: 'Old Cheese', pack: '1 / 5 LB', price: 10, label: 'Walk-in Cooler', par: 1 },
      { itemNumber: '028201', name: 'Juice Lemon Fresh Squeezed', pack: '6 / .5 GAL', price: 10.24, label: 'Walk-in Cooler', par: 1 }
    ],
    special: []
  });
  current.items.bek__028201.countUnit = 'each';
  const diff = bek.diffUpload(current, {
    kind: 'guide',
    rows: [
      { itemNumber: '555001', name: 'New Cheese', pack: '1 / 5 LB', price: 12, label: 'Walk-in Cooler', par: 1, tempZone: 'Refrigeration Item is replacing item 747050' },
      { itemNumber: '028201', name: 'Juice Lemon Fresh Squeezed', pack: '6 / .5 GAL', price: 9.5, label: 'Produce', par: 1 },
      { itemNumber: '080089', name: 'Broccoli', pack: '4 / 3 LB', price: 4, label: 'Produce', par: 2 }
    ]
  });
  assert.deepEqual(diff.substitutions.map(function (row) { return [row.from.itemNumber, row.to.itemNumber]; }), [['747050', '555001']]);
  assert.equal(diff.added.some(function (row) { return row.itemNumber === '555001' || row.itemNumber === '747050'; }), false);
  assert.equal(diff.dropped.some(function (row) { return row.itemNumber === '747050'; }), false);
  assert.equal(diff.added.some(function (row) { return row.itemNumber === '080089'; }), true);
  assert.equal(diff.moved.some(function (row) { return row.itemNumber === '028201' && row.toLabel === 'Produce'; }), true);
  assert.equal(diff.priceDown.some(function (row) { return row.itemNumber === '028201' && row.from === 10.24 && row.to === 9.5; }), true);
  const writes = bek.planUpload(current, diff);
  assert.equal(writes.some(function (write) { return write.path.indexOf('staging_zedops_counts') === 0; }), false);
  assert.equal(writes.some(function (write) {
    return write.op === 'update' && write.value && Object.prototype.hasOwnProperty.call(write.value, 'countUnit');
  }), false);
  assert.equal(writes.some(function (write) { return write.path === 'staging_zedops_catalog/shelf/guide' && write.value[1] === 'bek__028201'; }), true);
});

test('reordering and re-uploading keeps counts and an edited count unit', async () => {
  const db = store.createInventoryDb({ storage: memory() });
  await bek.prepareDatabase(db, seed);
  await storage.setCountUnit(db, 'bek__028201', 'bottle');
  await storage.setOnHand(db, 'loc-a', '2026-10-27', 'bek__028201', 0.5);
  await storage.setOnHand(db, 'loc-b', '2026-10-27', 'bek__686207', 2);
  const before = (await db.ref('staging_zedops_catalog').once('value')).val();
  const guide = catalog.asList(before.shelf.guide);
  const moved = guide[guide.length - 1];
  const reordered = [moved].concat(guide.slice(0, -1));
  await db.ref('staging_zedops_catalog/shelf/guide').set(reordered);
  await bek.prepareDatabase(db, seed);
  const afterSeed = (await db.ref('staging_zedops_catalog/shelf/guide').once('value')).val();
  assert.equal(catalog.asList(afterSeed)[0], moved);
  assert.equal((await db.ref('staging_zedops_catalog/items/bek__028201/countUnit').once('value')).val(), 'bottle');

  const catalogNow = schema.migrateCatalog((await db.ref('staging_zedops_catalog').once('value')).val());
  const rows = catalog.asList(catalogNow.shelf.guide).map(function (id) {
    const item = catalogNow.items[id];
    return {
      itemNumber: item.itemNumber, name: item.name, brand: item.brand, pack: item.pack,
      tempZone: item.tempZone, price: id === 'bek__028201' ? Number(item.price) + 1 : item.price,
      each: item.each, par: item.guidePar, label: item.label, weeklyCaseAverage: item.weeklyCaseAverage,
      specialPricing: item.specialPricing
    };
  });
  const last = rows.pop();
  rows.unshift(last);
  const diff = bek.diffUpload(catalogNow, { kind: 'guide', rows: rows });
  assert.equal(diff.empty, false);
  await storage.applyWrites(db, bek.planUpload(catalogNow, diff));
  const counts = (await db.ref('staging_zedops_counts').once('value')).val();
  assert.equal(counts['loc-a']['2026-10-27'].bek__028201, 0.5);
  assert.equal(counts['loc-b']['2026-10-27'].bek__686207, 2);
  assert.equal((await db.ref('staging_zedops_catalog/items/bek__028201/countUnit').once('value')).val(), 'bottle');
  assert.equal((await db.ref('staging_zedops_catalog/items/bek__local_mahi_8oz/temporary').once('value')).val(), true);
});

test('two stores can enter different items at the same time without erasing each other', async () => {
  const db = store.createInventoryDb({ storage: memory() });
  await Promise.all([
    storage.setOnHand(db, 'store-a', '2026-10-27', 'bek__111', 1.25),
    storage.setOnHand(db, 'store-a', '2026-10-27', 'bek__222', 4),
    storage.setOnHand(db, 'store-b', '2026-10-27', 'bek__111', 9)
  ]);
  const counts = (await db.ref('staging_zedops_counts').once('value')).val();
  assert.equal(counts['store-a']['2026-10-27'].bek__111, 1.25);
  assert.equal(counts['store-a']['2026-10-27'].bek__222, 4);
  assert.equal(counts['store-b']['2026-10-27'].bek__111, 9);
  assert.throws(function () { storage.assertWritable('staging_zedops_counts'); });
  assert.throws(function () { storage.assertWritable('staging_zedops_counts/store-a/2026-10-27'); });
  assert.throws(function () { storage.assertWritable('staging_inventory/main/items'); });
  assert.throws(function () { storage.assertWritable('staging_weekly_orders/rim/pars'); });
  assert.throws(function () { storage.assertWritable('staging_zedops_count_done'); });
  assert.equal(storage.assertWritable('staging_zedops_count_done/rim/2026-12-02'), 'staging_zedops_count_done/rim/2026-12-02');
});

test('schema migrations are idempotent and do not drop an edited count unit', () => {
  const once = schema.migrateAll({
    schemaVersion: 0,
    items: [{ id: 'bek__028201', vendor: 'bek', itemNumber: '028201', name: 'Lemon', kind: 'guide', countUnit: 'gallon' }],
    counts: { a: { '2026-10-27': { '028201': 0.25, bek__999: 3 } } },
    locations: [{ id: 'bitters', name: 'Bitters', isCulinaryCenter: true, isProductionHub: false }]
  });
  once.catalog.items.bek__028201.countUnit = 'bottle';
  const twice = schema.migrateAll(once);
  assert.deepEqual(twice, schema.migrateAll(twice));
  assert.equal(once.counts.a['2026-10-28'].bek__028201, 0.25);
  assert.equal(once.counts.a['2026-10-27'], undefined);
  assert.equal(once.counts.a['2026-10-28'].bek__999, 3);
  assert.equal(twice.catalog.items.bek__028201.countUnit, 'bottle');
  assert.equal(twice.catalog.shelf.guide[0], 'bek__028201');
  assert.equal(twice.locations.locations.bitters.isCulinaryCenter, true);
  assert.equal(twice.locations.locations.bitters.isProductionHub, false);
  assert.throws(function () { schema.migrateAll({ schemaVersion: 99 }); });
});

test('any store can be the culinary center or the production hub', () => {
  const doc = { locations: {} };
  locations.defaultLocations().forEach(function (loc) { doc.locations[loc.id] = loc; });
  const added = locations.addLocation(doc, { name: 'Bitters', isCulinaryCenter: true, countsWeeklyBek: true });
  assert.equal(added.added.id, 'bitters');
  assert.equal(added.locations.bitters.isCulinaryCenter, true);
  assert.equal(added.locations.bitters.isProductionHub, false);
  assert.equal(added.locations[locations.defaultLocations()[0].id].isCulinaryCenter, true);
  const both = locations.withRole(added, 'bitters', 'isProductionHub', true);
  assert.equal(both.locations.bitters.isProductionHub, true);
  assert.equal(both.locations.bitters.isCulinaryCenter, true);
  const src = fs.readFileSync(path.join(__dirname, 'locations.js'), 'utf8');
  const logic = src.slice(0, src.indexOf('var DEFAULT_LOCATIONS')) + src.slice(src.indexOf('var ROLES'));
  assert.equal(/colonnade/i.test(logic), false);
  assert.equal(/\brim\b/i.test(logic), false);
  ['bek.js', 'count-page.js', 'combined-page.js', 'storage.js', 'catalog.js'].forEach(function (file) {
    assert.equal(/colonnade/i.test(fs.readFileSync(path.join(__dirname, file), 'utf8')), false, file);
  });
  ['bek-count.html', 'bek-combined.html'].forEach(function (file) {
    assert.equal(/colonnade/i.test(fs.readFileSync(path.join(root, file), 'utf8')), false, file);
  });
});

test('the count week is the Tuesday it is due, in Chicago, and prices wait for the last Monday', () => {
  assert.equal(bek.countWeekTuesday(new Date('2026-10-26T15:00:00-05:00')), '2026-10-27');
  assert.equal(bek.countWeekTuesday(new Date('2026-10-27T20:00:00-05:00')), '2026-10-27');
  assert.equal(bek.countWeekTuesday(new Date('2026-10-28T09:00:00-05:00')), '2026-10-27');
  assert.equal(bek.weekdayOf('2026-11-03'), 2);
  assert.equal(bek.weekdayOf('2026-11-04'), 3);
  assert.equal(bek.weekdayOf('2026-11-07'), 6);
  assert.equal(bek.weekdayOf('2026-11-11'), 3);
  assert.equal(bek.shortDate('2026-11-03'), 'Tue 11/3');
  assert.equal(bek.shortDate('2026-11-04'), 'Wed 11/4');
  const cycle = bek.cycleForCook('2026-11-11');
  assert.equal(cycle.countsDue, '2026-11-03');
  assert.equal(cycle.orderSubmit, '2026-11-04');
  assert.equal(cycle.delivery, '2026-11-07');
  assert.equal(cycle.cook, '2026-11-11');
  assert.equal(bek.formatCycle('2026-11-11'), 'Counts due end of Tue 11/3 · Order Wed 11/4 · Delivery Sat 11/7 · Cook Wed 11/11');
  assert.equal(bek.deliverySaturday('2026-11-17', '2026-11-01'), '2026-11-21');
  assert.equal(bek.shortDate(bek.deliverySaturday('2026-11-17', '2026-11-01')), 'Sat 11/21');
  assert.equal(bek.deliverySaturday('2026-11-21', '2026-11-17'), '2026-11-21');
  assert.equal(bek.deliverySaturday('2026-11-14', '2026-11-17'), '2026-11-14');
  assert.equal(bek.deliverySaturday('2026-11-20', '2026-11-17'), '2026-11-21');
  assert.equal(bek.deliverySaturday('2026-11-22', '2026-11-17'), '2026-11-28');
  assert.equal(bek.deliverySaturday('', '2026-11-17'), '2026-11-21');
  assert.equal(bek.cycleCookForDay('2026-11-03'), '2026-11-11');
  assert.equal(bek.cycleCookForDay('2026-11-04'), '2026-11-11');
  assert.equal(bek.cycleCookForDay('2026-10-31'), '2026-11-04');
  assert.equal(bek.openCookDate('2026-10-31'), '2026-11-04');
  assert.equal(bek.openCookDate('2026-11-01'), '2026-11-04');
  assert.equal(bek.openCookDate('2026-11-03'), '2026-11-04');
  assert.equal(bek.openCookDate('2026-11-04'), '2026-11-11');
  assert.equal(bek.openCookDate('2026-11-05'), '2026-11-11');
  assert.equal(bek.openCookDate('2026-11-09'), '2026-11-11');
  assert.equal(bek.reminderCookDate('2026-11-16'), '2026-11-25');
  assert.equal(bek.cycleForCook(bek.reminderCookDate('2026-11-16')).delivery, '2026-11-21');
  assert.equal(bek.reminderCookDate('2026-11-23'), '2026-12-02');
  assert.equal(bek.cycleForCook(bek.reminderCookDate('2026-11-23')).delivery, '2026-11-28');
  assert.equal(bek.weeklyLink('?store=rim', '2026-11-23').cook, '2026-12-02');
  assert.equal(bek.weeklyLink('?store=rim', '2026-11-23').store, 'rim');
  assert.equal(bek.weeklyLink('?store=rim', '2026-11-16').cook, '2026-11-25');
  assert.equal(bek.weeklyLink('?store=rim&cook=2026-11-18', '2026-11-23').cook, '2026-11-18');
  assert.equal(bek.weeklyLink('', '2026-11-23').cook, bek.openCookDate('2026-11-23'));
  assert.equal(bek.matchStoreId('rim'), 'rim');
  assert.equal(bek.matchStoreId('The Rim'), 'rim');
  assert.equal(bek.openCookDate('2026-11-10'), '2026-11-11');
  assert.equal(bek.openCookDate('2026-11-11'), '2026-11-18');
  assert.equal(bek.openCookDate('2026-11-12'), '2026-11-18');
  assert.equal(bek.formatCycle(bek.openCookDate('2026-11-11')), 'Counts due end of Tue 11/10 · Order Wed 11/11 · Delivery Sat 11/14 · Cook Wed 11/18');
  assert.equal(bek.workingCookDate('2026-11-05', { weeks: ['2026-11-11'], placed: [] }), '2026-11-11');
  assert.equal(bek.workingCookDate('2026-11-11', { weeks: ['2026-11-11'], placed: [] }), '2026-11-18');
  assert.equal(bek.workingCookDate('2026-11-12', { weeks: ['2026-11-11', '2026-11-04'], placed: [] }), '2026-11-18');
  assert.equal(bek.workingCookDate('2026-11-12', { weeks: ['2026-11-11'], placed: ['2026-11-11'] }), '2026-11-18');
  assert.equal(bek.workingCookDate('2026-11-05', { weeks: [], placed: [] }), '2026-11-11');
  assert.equal(bek.workingCookDate('2026-11-11', { weeks: ['2026-11-25'], placed: [] }), '2026-11-18');
  assert.equal(bek.recipeCycleWarning('2026-11-11', '2026-11-11'), '');
  assert.equal(bek.savedUploadLine('cooklist-1111.pdf', '', '2026-11-04T18:10:00Z'), 'cooklist-1111.pdf · uploaded Nov 4, 2026 12:10 PM CT');
  assert.equal(bek.weekdayOf(bek.openCookDate('2026-10-31')), 3);
  assert.equal(bek.selectCookDate('2026-11-11'), '2026-11-11');
  assert.equal(bek.selectCookDate('2026-11-03'), '2026-11-11');
  assert.equal(bek.selectCookDate('2026-10-27'), '2026-11-04');
  assert.equal(bek.weekdayOf(bek.selectCookDate('2026-10-31')), 3);
  assert.equal(bek.cookKeyFromLegacyWeek('2026-11-03'), '2026-11-04');
  assert.equal(bek.cookKeyFromLegacyWeek('2026-11-04'), '2026-11-04');
  assert.equal(schema.cookKeyFromLegacyWeek('2026-11-03'), '2026-11-04');
  assert.equal(bek.recipeCycleWarning('2026-11-04', '2026-11-11').includes('Wed 11/4'), true);
  assert.equal(bek.recipeCycleWarning('2026-11-11', '2026-11-11'), '');
  const moved = schema.migrateAll({
    schemaVersion: 2,
    catalog: { schemaVersion: 2, items: {}, shelf: { guide: [], special: [], vendorChecks: [] } },
    locations: {},
    counts: { hub: { '2026-11-03': { bek__1: 4 } } },
    recipe: { '2026-11-03': { almond_meal: { name: 'Almond Meal', pounds: 5.2, catalogId: 'bek__flour' } } }
  });
  assert.equal(moved.recipe['2026-11-04'].almond_meal.pounds, 5.2);
  assert.equal(moved.recipe['2026-11-03'], undefined);
  assert.equal(moved.counts.hub['2026-11-04'].bek__1, 4);
  assert.equal(moved.counts.hub['2026-11-03'], undefined);
  assert.equal(schema.migrateAll(moved).recipe['2026-11-04'].almond_meal.pounds, 5.2);
  const page = fs.readFileSync(path.join(root, 'weekly-order.html'), 'utf8');
  const logic = fs.readFileSync(path.join(root, 'zedops', 'weekly-page.js'), 'utf8');
  assert.equal(page.indexOf('id="recipeTools"') < page.indexOf('id="storeView"'), true);
  assert.equal(page.indexOf('id="orderSummary"') < page.indexOf('id="storeView"'), true);
  assert.equal(page.indexOf('id="storeView"') < page.indexOf('id="adminTools"'), true);
  assert.equal(page.includes('Build 20261104bx'), true);
  assert.equal(page.includes('weekly-page.js?v=20261104bx'), true);
  assert.equal(logic.includes('var recipeNeeded'), true);
  assert.equal(page.includes('id="pdfOnHand"'), true);
  assert.equal(page.includes('button:disabled'), true);
  assert.equal(page.includes('id="plateFile"'), true);
  assert.equal(page.includes('id="mealChecks"'), true);
  assert.equal(logic.includes('function showView'), true);
  const onHandPdf = logic.slice(logic.indexOf('function onHandSections'), logic.indexOf("getElementById('pdfPaper')"));
  assert.equal(onHandPdf.includes('zedrics-onhand-'), true);
  assert.equal(onHandPdf.includes('setOnHand'), false);
  assert.equal(onHandPdf.includes('buildSheetPdf'), true);
  assert.equal(onHandPdf.includes('catalogSheetRows'), true);
  assert.equal(onHandPdf.includes('sheetRowsNow'), true);
  assert.equal(onHandPdf.includes('On hand before BEK delivery'), true);
  assert.equal(onHandPdf.includes('deliverySaturday'), true);
  assert.equal(onHandPdf.includes('cycle.delivery'), false);
  assert.equal(onHandPdf.includes('orderFor'), false);
  assert.equal(onHandPdf.includes('needFor'), false);
  assert.equal(typeof require('./order-math.js').countWord, 'function');
  assert.equal(onHandPdf.includes('requireAdmin'), false);
  assert.equal(logic.includes('workingCookDate'), true);
  assert.equal(logic.includes('savedCookText'), true);
  assert.equal(logic.includes('Upload that week'), true);
  assert.equal(bek.isLastMonday(new Date('2026-10-26T21:30:00-05:00')), true);
  assert.equal(bek.isLastMonday(new Date('2026-10-19T12:00:00-05:00')), false);
  assert.equal(bek.isLastMonday(new Date('2026-10-27T12:00:00-05:00')), false);
  assert.equal(bek.isLastMonday(new Date('2026-11-30T12:00:00-06:00')), true);
  const catalogBuilt = bek.buildCatalog({
    guide: [{ itemNumber: '028201', name: 'Lemon', pack: '6 / .5 GAL', price: 11, label: 'Walk-in Cooler', par: 1 }],
    special: []
  });
  assert.throws(function () { bek.buildPriceApproval(catalogBuilt, new Date('2026-10-27T12:00:00-05:00')); });
  const approval = bek.buildPriceApproval(catalogBuilt, new Date('2026-10-26T15:00:00-05:00'));
  assert.equal(approval.month, '2026-10');
  assert.equal(approval.prices['028201'], 11);
  const changes = bek.priceChanges(catalogBuilt, [{ itemNumber: '028201', price: 10 }]);
  assert.equal(changes.up.length, 1);
  assert.equal(price.approvedPrice('028201', 10, null), 10);
  assert.equal(price.monthTotal([{ itemNumber: '028201', price: 10, qty: 2 }, { itemNumber: '1', price: 3, qty: 1, hidden: true }], null), 23);
  assert.equal(price.monthTotal([{ itemNumber: '028201', price: 10, qty: 2 }], approval), 22);
});

test('combined totals add partial units by item number and skip hidden monthly rows', () => {
  const built = bek.buildCatalog(seed);
  const items = {
    'Walk-in Cooler': [
      { itemNumber: '028201', name: 'Lemon', hidden: true },
      { itemNumber: '686207', name: 'Marsala' }
    ]
  };
  const key = weekly.getItemKey('Walk-in Cooler', items['Walk-in Cooler'][1], 1);
  const legacy = bek.legacyOnHandByItemNumber(items, {}, { [key]: 1.5 }, {});
  assert.equal(legacy['028201'], undefined);
  assert.equal(legacy['686207'].onHand, 1.5);
  const rows = bek.combineTotals({
    catalog: built,
    locations: [
      { id: 'hub', name: 'Hub', countsWeeklyBek: true, legacyWeekly: false },
      { id: 'rim', name: 'The Rim', countsWeeklyBek: false, legacyWeekly: true }
    ],
    countsByLocation: { hub: { bek__686207: 0.25, bek__local_salmon_4oz: 2 } },
    legacyByItemNumber: legacy
  });
  const marsala = rows.filter(function (row) { return row.id === 'bek__686207'; })[0];
  assert.equal(marsala.cells.hub, 0.25);
  assert.equal(marsala.cells.rim, 1.5);
  assert.equal(marsala.total, 0.25);
  const order = require('./order-math.js');
  const glove = { itemNumber: '126331', name: 'Napkin', pack: '1 / 1 CS', countUnit: 'case', countUnitChosen: true };
  assert.equal(order.parGap(4, 1), 3);
  assert.equal(order.parGap(2, 5), 0);
  assert.equal(order.parGap(2, null), 2);
  assert.equal(order.isListDrivenSource('recipe'), true);
  assert.equal(order.isListDrivenSource('plate list + par'), true);
  assert.equal(order.isListDrivenSource('standing par'), false);
  assert.equal(order.combinedParCases(glove, [0.4, 0.4]), 1);
  assert.deepEqual(order.wholeBekAmount(glove, { listDriven: true, hubAmount: 2, hubUnit: 'cs', parGaps: [9, 9] }), { amount: 2, unit: 'cs', rimUsed: false });
  assert.equal(order.wholeBekAmount(glove, { listDriven: false, parGaps: [0.4, 0.4] }).amount, 1);
  const pageLogic = fs.readFileSync(path.join(__dirname, 'weekly-page.js'), 'utf8');
  const pdfFn = pageLogic.slice(pageLogic.indexOf('function downloadOnHandPdf'), pageLogic.indexOf("getElementById('pdfOnHand')"));
  assert.equal(pageLogic.includes('function catalogStore'), true);
  assert.equal(pageLogic.includes('Colonnade par'), true);
  assert.equal(pageLogic.includes('plus the Rim par gap'), true);
  assert.equal(pdfFn.includes('catalogStore()'), true);
  assert.equal(pdfFn.includes('currentStore()'), false);
  const salmon = rows.filter(function (row) { return row.id === 'bek__local_salmon_4oz'; })[0];
  assert.equal(salmon.total, 2);
  assert.equal(rows.some(function (row) { return row.id === 'labelmatch__labels'; }), false);
  assert.equal(weekly.isRowHidden({ hidden: true }, {}, 'k'), true);
  assert.equal(weekly.isRowHidden({ name: 'Kept' }, { k: true }, 'k'), true);
});

test('a downloaded PDF is a real PDF and a spreadsheet keeps a leading zero', async () => {
  const bytes = pdf.buildPdf({ title: 'Weekly BEK count', lines: ['Cooking Wine Marsala #686207 on hand 0.5 gallon'] });
  const text = Buffer.from(bytes).toString('latin1');
  assert.equal(text.startsWith('%PDF-1.4'), true);
  assert.equal(text.includes('Cooking Wine Marsala'), true);
  assert.equal(text.includes('%%EOF'), true);
  const onHandPdfBytes = Buffer.from(pdf.buildSheetPdf({
    title: "Zedric's On-Hand Inventory — Colonnade",
    subtitle: 'Cook Wed 11/18 · On hand before BEK delivery, Sat 11/21',
    generated: 'Generated Nov 4, 2026, 1:52 PM CT',
    sections: [{
      title: 'Walk-in Cooler',
      rows: [
        { number: '393413', name: 'Egg White Liquid', pack: '15 / 2 LB', unit: 'carton', onHand: '12', grams: '10,886 g', entered: '' },
        { number: '881026', name: 'Towel Roll', pack: '', unit: 'cs', onHand: '3', grams: '\u2014', entered: '' },
        { number: '028201', name: 'Juice Lemon', pack: '6 / .5 GAL', unit: 'gal', onHand: '', grams: '', entered: '' },
        { number: '200305', name: 'Squash Spaghetti', pack: '1 / 1 CS', unit: 'lb', onHand: '10', grams: '4,536 g', entered: '' },
        { number: '000000', name: 'Unweighed Food', pack: '', unit: '', onHand: '1', grams: 'no weight set', entered: '' },
        { number: '171985', name: 'Milk 2% Gal', pack: '4 / 1 GAL', unit: 'gal', onHand: '0', grams: '0 g', entered: 'Ada · Nov 4, 1:00 PM CT' }
      ]
    }]
  })).toString('latin1');
  assert.equal(onHandPdfBytes.includes('0.949 0.396 0.129 rg'), true);
  assert.equal(onHandPdfBytes.includes('/MediaBox [0 0 612 792]'), true);
  assert.equal(onHandPdfBytes.includes('Helvetica-Bold'), true);
  assert.equal(onHandPdfBytes.includes("Zedric's On-Hand Inventory"), true);
  assert.equal(onHandPdfBytes.includes('On hand before BEK delivery, Sat 11/21'), true);
  assert.equal(onHandPdfBytes.includes('Cook Wed 11/18'), true);
  assert.equal(onHandPdfBytes.includes('Walk-in Cooler'), true);
  assert.equal(onHandPdfBytes.includes('028201'), true);
  assert.equal(onHandPdfBytes.includes('Juice Lemon'), true);
  assert.equal(onHandPdfBytes.includes('(Grams) Tj'), true);
  assert.equal(onHandPdfBytes.includes('Last entered'), true);
  assert.equal(onHandPdfBytes.includes('not counted'), false);
  assert.equal(onHandPdfBytes.includes('(15 / 2 LB) Tj'), true);
  assert.equal(onHandPdfBytes.includes('(12 carton) Tj'), true);
  assert.equal(onHandPdfBytes.includes('(10,886 g) Tj'), true);
  assert.equal(onHandPdfBytes.includes('(3 cs) Tj'), true);
  assert.equal(onHandPdfBytes.includes('(0 gal) Tj'), true);
  assert.equal(onHandPdfBytes.includes('(0 g) Tj'), true);
  assert.equal(onHandPdfBytes.includes('(no weight set) Tj'), true);
  assert.equal(onHandPdfBytes.includes('(10 lb) Tj'), true);
  assert.equal(onHandPdfBytes.includes('(4,536 g) Tj'), true);
  var spot = /1 0 0 1 (\d+) /g;
  var found;
  while ((found = spot.exec(onHandPdfBytes))) assert.equal(Number(found[1]) < 560, true);
  const towel = onHandPdfBytes.slice(onHandPdfBytes.indexOf('Towel Roll'), onHandPdfBytes.indexOf('Juice Lemon'));
  assert.equal(/\([^)\n]*\/[^)\n]*\) Tj/.test(towel), false);
  assert.equal(onHandPdfBytes.includes('(gal 0) Tj'), false);
  const lemon = onHandPdfBytes.slice(onHandPdfBytes.indexOf('Juice Lemon'), onHandPdfBytes.indexOf('200305'));
  assert.equal(lemon.includes('(gal) Tj'), false);
  const order = require('./order-math.js');
  const built = bek.buildCatalog(seed);
  const egg = built.items.bek__393413;
  const patty = Object.assign({}, built.items.bek__185095, { countUnit: 'each', countUnitChosen: true });
  const breast = Object.assign({}, built.items.bek__211262, { countUnit: 'each', countUnitChosen: true });
  const lemonItem = built.items.bek__028201;
  const milk = built.items.bek__171985;
  const cup = built.items.bek__111634;
  const squash = built.items.bek__200305;
  assert.equal(order.onHandGrams(egg, 12).text, '10,886 g');
  assert.equal(order.onHandGrams(patty, 15).text, '1,701 g');
  assert.equal(order.onHandGrams(breast, 10).text, '1,134 g');
  assert.equal(order.onHandGrams(lemonItem, 2).text, '3,901 g');
  assert.equal(order.onHandGrams(milk, 1).text, '3,901 g');
  assert.equal(order.onHandGrams(milk, 0).text, '0 g');
  assert.equal(order.onHandGrams(cup, 2).text, '\u2014');
  assert.equal(order.onHandGrams(cup, '').text, '');
  assert.equal(order.canonUnit(order.resolvedCountUnit(squash)), 'lb');
  assert.equal(order.canonUnit(order.resolvedCountUnit(Object.assign({}, squash, { countUnit: 'case', countUnitChosen: true }))), 'lb');
  assert.equal(order.resolvedOrderUnit(squash), 'lb');
  assert.equal(order.onHandGrams(squash, '').text, '');
  assert.equal(order.onHandGrams(squash, 10).text, '4,536 g');
  const parsley = built.items.bek__160016;
  assert.equal(order.resolvedCountUnit(parsley), 'bunch');
  assert.equal(order.resolvedCountUnit(Object.assign({}, parsley, { countUnit: 'each', countUnitChosen: true })), 'bunch');
  assert.equal(order.countWord(parsley), 'bunch');
  assert.equal(order.shortUnit('bunch', 3), 'bunch');
  assert.equal(order.onHandGrams(parsley, 1).text, '78 g');
  assert.equal(order.onHandGrams(parsley, 3).text, '234 g');
  const parsleyNeed = order.orderNeed(parsley, { recipe: { quantity: 12 * 78 / 453.6, unit: 'lb' }, countUnit: 'bunch' });
  assert.equal(order.needText(parsleyNeed).includes('bunch'), true);
  assert.equal(order.orderCases(parsley, parsleyNeed, 0), 1);
  assert.equal(order.orderCases(parsley, parsleyNeed, 3), 1);
  assert.equal(order.orderExplain(parsley, parsleyNeed, 3).includes('78 g'), true);
  assert.equal(order.orderExplain(parsley, parsleyNeed, 3).includes('3 bunch'), true);
  assert.equal(order.onHandGrams(parsley, '').text, '');
  assert.equal(order.onHandGrams(Object.assign({}, parsley, { lbPerUnit: 0.25 }), 1).text, '113 g');
  assert.equal(fs.readFileSync(path.join(root, 'zedops', 'weekly-page.js'), 'utf8').includes("itemNumber === '160016'"), true);
  assert.equal(order.onHandGrams(Object.assign({}, squash, { lbPerUnit: 10 }), 1).text, '454 g');
  assert.equal(order.onHandGrams(built.items.bek__483810, 1).text, '1,950 g');
  assert.equal(order.onHandGrams(egg, '').text, '');

  const shared = '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>Item #</t></si><si><t>Item Name</t></si><si><t>Pack / Size</t></si><si><t>Price</t></si><si><t>Label Name</t></si><si><t>028201</t></si><si><t>Juice Lemon</t></si><si><t>6 / .5 GAL</t></si><si><t>Walk-in Cooler</t></si></sst>';
  const sheet = '<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c><c r="E1" t="s"><v>4</v></c></row><row><c r="A2" t="s"><v>5</v></c><c r="B2" t="s"><v>6</v></c><c r="C2" t="s"><v>7</v></c><c r="D2"><v>10.24</v></c><c r="E2" t="s"><v>8</v></c></row></sheetData></worksheet>';
  const matrix = await xlsx.parseXlsx(zipStore({
    'xl/sharedStrings.xml': shared,
    'xl/worksheets/sheet1.xml': sheet
  }));
  const parsed = bek.rowsFromMatrix(matrix);
  assert.equal(parsed.kind, 'guide');
  assert.equal(parsed.rows[0].itemNumber, '028201');
  assert.equal(parsed.rows[0].price, 10.24);
});

test('monthly and Rim weekly data shapes stay put, and September uses saved prices unless that month was approved', () => {
  const monthly = fs.readFileSync(path.join(root, 'monthly-inventory.html'), 'utf8');
  const weeklyLogic = fs.readFileSync(path.join(root, 'zedops', 'weekly-page.js'), 'utf8');
  assert.equal(monthly.includes('const total = price * onHand'), true);
  assert.equal(monthly.includes("db.ref('staging_inventory/' + loc + '/items')"), true);
  assert.equal(monthly.includes("const path = 'staging_inventory/' + location + '/' + monthKey;"), true);
  assert.equal(monthly.includes("return 's_' + sectionId + '_' + sanitized + '_' + idx;"), true);
  assert.equal(monthly.includes('staging_zedops_counts'), false);
  assert.equal(monthly.includes('staging_zedops_price_approvals'), true);
  assert.equal(weeklyLogic.includes('staging_weekly_orders/'), true);
  assert.equal(weeklyLogic.includes('staging_inventory/'), true);
  assert.equal(weeklyLogic.includes('getItemKey'), true);
  const config = JSON.parse(fs.readFileSync(path.join(root, 'firebase.json'), 'utf8'));
  assert.equal(config.database.rules, 'database.rules.json');
  const rc = fs.readFileSync(path.join(root, '.firebaserc'), 'utf8');
  assert.equal(rc.includes('zedops-staging'), false);
  // No approval for September: the total is the saved price times the saved count.
  assert.equal(price.monthTotal([{ itemNumber: '106810', price: 35.33, qty: 4 }], null), 141.32);
});

test('the staging backup refuses the live project and never invents a database url', () => {
  const live = ['zedrics', 'production-hub'].join('-');
  assert.throws(function () { backup.assertStagingTarget('', ''); });
  assert.throws(function () { backup.assertStagingTarget('https://' + live + '-default-rtdb.firebaseio.com', 'zedops-staging'); });
  assert.throws(function () { backup.assertStagingTarget('https://zedops-staging-default-rtdb.firebaseio.com', live); });
  const url = backup.assertStagingTarget('https://zedops-staging-default-rtdb.firebaseio.com', 'zedops-staging');
  const envelope = backup.buildEnvelope({ databaseURL: url, projectId: 'zedops-staging', data: { staging_zedops_schema: { schemaVersion: 1 } }, rules: {}, exportedAt: '2026-10-30T00:00:00.000Z' });
  assert.equal(envelope.databaseURL.includes(live), false);
  assert.equal(envelope.counts.staging_zedops_schema.leaves, 1);
  assert.equal(envelope.data.staging_zedops_schema.schemaVersion, 1);
});

function zipStore(files) {
  const parts = [];
  Object.keys(files).forEach(function (name) {
    const data = Buffer.from(files[name]);
    const comp = zlib.deflateRawSync(data);
    const nameBuf = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    parts.push(local, nameBuf, comp);
  });
  return Buffer.concat(parts);
}
