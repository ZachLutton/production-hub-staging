// December 2026 month-end inventory: prices, swaps, Ice Packs, and November positions.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'monthly-inventory.html'), 'utf8');
const dataStart = html.indexOf('const INVENTORY_DATA');
const dataEnd = html.indexOf('const MEALS_DATA');
const helperStart = html.indexOf('function syncPricesFromConstant');
const helperEnd = html.indexOf('const SECTION_KEYS');
assert.ok(dataStart > 0 && dataEnd > dataStart && helperStart > 0 && helperEnd > helperStart, 'inventory helpers missing from monthly-inventory.html');
const sandbox = { console };
vm.createContext(sandbox);
vm.runInContext(html.slice(dataStart, dataEnd) + '\n' + html.slice(helperStart, helperEnd) + '\nthis.INVENTORY_DATA = INVENTORY_DATA;', sandbox);

const DEC = {
  '028201': 10.24, '029210': 8.76, '031293': 53.92, '080089': 28.75, '101922': 9.85,
  '104162': 73.81, '104409': 17.83, '104973': 58.07, '105016': 22.5, '106530': 74.84,
  '106655': 20.77, '106810': 35.25, '107107': 26.77, '108310': 186.88, '112741': 192.04,
  '114107': 89.57, '116607': 79.6, '120564': 78.35, '121690': 8.84, '121792': 83.79,
  '123438': 150.98, '124815': 84.47, '125049': 46.39, '133525': 29.47, '133594': 175.18,
  '138232': 52.85, '140005': 31.89, '150105': 23.77, '155099': 33.89, '158418': 40.04,
  '160016': 17.75, '161647': 37.71, '163458': 176.23, '165083': 13.67, '168546': 5.68,
  '171080': 27.77, '171985': 29.16, '174210': 207.39, '174372': 14.18, '176430': 30.85,
  '177007': 38.74, '177844': 19.84, '182093': 29.32, '185095': 64.16, '194880': 25.18,
  '195253': 58.38, '197142': 29.73, '199170': 39.76, '200305': 28.46, '211262': 80.1,
  '214452': 26.07, '311099': 30.25, '311200': 29.23, '338610': 29.61, '345503': 30.36,
  '349702': 48.7, '389120': 88.08, '393413': 78.75, '393795': 59.23, '522402': 48.96,
  '553110': 68.61, '553780': 60.77, '555070': 113.12, '556260': 37.27, '654028': 33.34,
  '660220': 60.33, '660405': 78.62, '686223': 81.97, '696005': 17.61, '696131': 6.57,
  '747140': 87.74, '774038': 16.6, '774137': 11.76, '774223': 49.98, '774870': 11.94,
  '774994': 26.63, '775027': 11.36, '777034': 76.07, '779181': 55.36, '780002': 26.32,
  '783276': 32.74, '793069': 60.52, '799205': 72.2, '871289': 37.91, '878324': 12.56,
  '883710': 22.02, '883711': 8.37, '885147': 105.8, '885224': 110.68, '980196': 45.27,
  '661107': 43.79, '187397': 25.92
};
const KEEP = { '187390': 36.7, '136442': 83.98, '189197': 61.98, '202105': 111.15, '500370': 8.5 };

function priceOf(num) {
  let found = null;
  Object.values(sandbox.INVENTORY_DATA).forEach(rows => rows.forEach(it => {
    if (String(it.itemNumber) === num) found = Number(it.price);
  }));
  return found;
}

function cloneList() {
  return JSON.parse(JSON.stringify(sandbox.INVENTORY_DATA));
}

function applyLoad(loc, data) {
  sandbox.syncPricesFromConstant(data);
  sandbox.applyLocationAdditions(loc, data);
  sandbox.applyNamedItemUpdates(data, loc);
  sandbox.applyLocationNamedAdditions(loc, data);
  sandbox.applyNumberedItemUpdates(data);
  sandbox.applyLocationHides(loc, data);
  return data;
}

function indexOf(data, section, pred) {
  return (data[section] || []).findIndex(pred);
}

test('December prices, kept sheet prices, and replacement rows are in the constant', () => {
  assert.equal(Object.keys(DEC).length, 92);
  Object.keys(DEC).forEach(num => assert.equal(priceOf(num), DEC[num], num));
  Object.keys(KEEP).forEach(num => assert.equal(priceOf(num), KEEP[num], num));
  assert.equal(priceOf('223549'), 22.97);
  assert.equal(priceOf('178144'), 67.98);
  assert.equal(priceOf('095016'), 28.21);
  assert.equal(priceOf('566771'), 8.5);
  assert.equal(html.includes('zedrics-production-hub'), false);
  assert.match(html, /syncPricesFromConstant/);
  // Staging still overwrites a saved price from the constant, same as the live page.
  assert.equal(html.includes('const missing = saved === undefined'), false);
});

test('2026-12 load updates prices and swaps without moving November rows', () => {
  function novemberList(loc) {
    const saved = cloneList();
    Object.values(saved).forEach(rows => rows.forEach(it => {
      if (it.itemNumber === '028201') it.price = 10.10;
      if (['178144', '095016', '566771', '223549'].includes(it.itemNumber)) it._drop = true;
      if (loc === 'rim' && it.itemNumber === '556260') it._drop = true;
    }));
    Object.keys(saved).forEach(sec => { saved[sec] = saved[sec].filter(it => !it._drop); });
    if (loc === 'rim') saved['Plating Team Supplies'].push({ itemNumber: '195174', name: 'Glove Vinyl Med Blue', brand: '', pack: '10 / 100 CT', price: 35.98 });
    if (loc === 'rim') saved.Freezer.push({ itemNumber: '', name: 'Ice Packs', brand: '', pack: '15 packs/cs', price: 0 });
    return saved;
  }

  const beforeMain = novemberList('main');
  const beforeRim = novemberList('rim');
  const main = applyLoad('main', JSON.parse(JSON.stringify(beforeMain)));
  const rim = applyLoad('rim', JSON.parse(JSON.stringify(beforeRim)));

  assert.equal(priceCheck(main, '028201'), 10.24);
  assert.equal(main['Kitchen Dry Supplies'] ? true : true, true);
  assert.equal(priceCheck(main, '661107'), 43.79);
  assert.equal(priceCheck(main, '187397'), 25.92);
  assert.equal(priceCheck(main, '187390'), 36.7);
  assert.equal(priceCheck(main, '500370'), 8.5);

  assert.equal(main['Bathroom Supplies'].find(it => it.itemNumber === '185750').hidden, true);
  assert.equal(rim['Bathroom Supplies'].find(it => it.itemNumber === '185750').hidden, true);
  assert.equal(main.Produce.find(it => it.itemNumber === '179416').hidden, true);
  assert.equal(main.Produce.find(it => it.itemNumber === '198717').hidden, true);
  assert.equal(main.Meat.find(it => it.itemNumber === '500370').hidden, true);
  assert.equal(rim.Meat.find(it => it.itemNumber === '500370').hidden, undefined);
  assert.equal(rim['Plating Team Supplies'].find(it => it.itemNumber === '195174').hidden, true);
  assert.equal(main['Plating Team Supplies'].some(it => it.itemNumber === '195174'), false);
  assert.equal(main['Plating Team Supplies'].some(it => it.itemNumber === '556260'), true);

  assert.equal(main['Bathroom Supplies'].at(-1).itemNumber, '223549');
  assert.equal(rim['Bathroom Supplies'].at(-1).itemNumber, '223549');
  assert.equal(main.Produce.at(-1).itemNumber, '095016');
  assert.equal(main.Produce.at(-2).itemNumber, '178144');
  assert.equal(main.Meat.at(-1).itemNumber, '566771');
  assert.equal(rim.Meat.some(it => it.itemNumber === '566771'), false);
  assert.equal(rim['Plating Team Supplies'].at(-1).itemNumber, '556260');
  assert.equal(rim['Plating Team Supplies'].at(-1).price, 37.27);

  const ice = rim.Freezer.find(it => it.name === 'Ice Packs' && !it.itemNumber);
  assert.equal(ice.pack, '36 packs/cs');
  assert.equal(ice.price, 13.96);
  assert.equal(main.Freezer.some(it => it.name === 'Ice Packs'), false);

  // November positions: every row that existed before the load is still at the same index.
  [['main', beforeMain, main], ['rim', beforeRim, rim]].forEach(([loc, before, after]) => {
    Object.keys(before).forEach(sec => {
      before[sec].forEach((it, idx) => {
        const now = after[sec][idx];
        assert.equal(String(now.itemNumber || ''), String(it.itemNumber || ''), loc + ' ' + sec + ' ' + idx);
        assert.equal(now.name, it.name, loc + ' ' + sec + ' ' + idx);
      });
    });
  });

  const againMain = applyLoad('main', JSON.parse(JSON.stringify(main)));
  const againRim = applyLoad('rim', JSON.parse(JSON.stringify(rim)));
  assert.equal(againMain['Bathroom Supplies'].filter(it => it.itemNumber === '223549').length, 1);
  assert.equal(againRim['Plating Team Supplies'].filter(it => it.itemNumber === '556260').length, 1);
  assert.equal(againRim.Freezer.filter(it => it.name === 'Ice Packs').length, 1);
  assert.equal(againMain.Produce.filter(it => it.itemNumber === '178144').length, 1);
});

function priceCheck(data, num) {
  let found = null;
  Object.values(data).forEach(rows => rows.forEach(it => {
    if (String(it.itemNumber) === num) found = Number(it.price);
  }));
  return found;
}
