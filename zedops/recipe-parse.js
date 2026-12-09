// Turns a scaled-recipe layout (the text of the weekly PDF) into raw purchase totals.
// A later download can feed the same text. Nothing here talks to Firebase.
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ZedRecipe = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  var MONTHS = { january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12, jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

  function normalizeName(value) {
    return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function nameKey(value) {
    return normalizeName(value).replace(/ /g, '_').slice(0, 80);
  }

  function num(value) {
    var n = Number(String(value || '').replace(/,/g, ''));
    return isFinite(n) ? n : null;
  }

  function round3(n) {
    return Math.round(n * 1000) / 1000;
  }

  function linesOf(text) {
    return String(text || '').replace(/\f/g, '\n').split(/\n/).map(function (line) {
      return line.replace(/\s+$/g, '');
    }).filter(function (line) {
      var t = line.trim();
      if (!t) return false;
      if (/^Colonnade Scaled Recipes\b/i.test(t)) return false;
      if (/^Generated on /i.test(t)) return false;
      return true;
    });
  }

  function parseTitle(line) {
    var match = String(line).trim().match(/^(.+?)\s+(\d+(?:\.\d+)?)\s+Pounds\s+\(lbs\)\s*$/i);
    if (!match) return null;
    return { name: match[1].trim(), pounds: Number(match[2]) };
  }

  function rowFromMeasure(hit) {
    if (!hit) return null;
    var grams = num(hit.grams);
    var pounds = num(hit.pounds);
    if (pounds == null) return null;
    if (!(pounds > 0) && grams > 0) pounds = grams / 453.59237;
    return { name: hit.name, grams: grams, pounds: pounds, ratio: hit.ratio || '' };
  }

  // One PDF line can hold two ingredients when their columns land on the same baseline.
  function splitDataRows(line) {
    var text = String(line || '').trim();
    if (!text) return [];
    var re = /((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s+((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(?:\s+(\d+(?:\.\d+)?%))?/g;
    var marks = [];
    var found;
    while ((found = re.exec(text))) {
      marks.push({ start: found.index, end: found.index + found[0].length, grams: found[1], pounds: found[2], ratio: found[3] || '' });
    }
    var rows = [];
    var cursor = 0;
    marks.forEach(function (mark) {
      var name = text.slice(cursor, mark.start).trim();
      cursor = mark.end;
      if (!/[A-Za-z]/.test(name)) return;
      var row = rowFromMeasure({ name: name, grams: mark.grams, pounds: mark.pounds, ratio: mark.ratio });
      if (row) rows.push(row);
    });
    return rows;
  }

  function parseDataRow(line) {
    var rows = splitDataRows(line);
    if (rows.length === 1) return rows[0];
    var text = String(line).replace(/\s+$/g, '');
    var match = text.match(/^(.*?)\s+([\d,]+(?:\.\d+)?)\s+([\d,]+(?:\.\d+)?)\s+([\d.]+%)\s*$/);
    if (!match) return null;
    var grams = num(match[2]);
    var pounds = num(match[3]);
    if (pounds == null) return null;
    if (!(pounds > 0) && grams > 0) pounds = grams / 453.59237;
    return { name: match[1].trim(), grams: grams, pounds: pounds, ratio: match[4] };
  }

  // The cook date is the "Scaled Recipes for <weekday> <month> <day>, <year>" line.
  // "Generated on" and "Posted" are the print date and are ignored.
  function cookDateFrom(text) {
    var raw = String(text || '');
    var re = /Scaled Recipes for\s+[A-Za-z]+\s+([A-Za-z]+)\s+(\d{1,2}),\s+(\d{4})/ig;
    var match;
    while ((match = re.exec(raw))) {
      var month = MONTHS[match[1].toLowerCase()];
      if (!month) continue;
      return match[3] + '-' + String(month).padStart(2, '0') + '-' + String(match[2]).padStart(2, '0');
    }
    return '';
  }

  function cleanIngredientName(value) {
    return String(value || '').replace(/\s*Preparation Instructions[\s\S]*$/i, '').replace(/\s+/g, ' ').trim();
  }

  function numbersOnlyRow(line) {
    var text = String(line || '').trim();
    if (!text) return null;
    var match = text.match(/^([\d,]+(?:\.\d+)?)\s+([\d,]+(?:\.\d+)?)\s+([\d.]+%?)(?:\s+(.+))?$/);
    if (!match) return null;
    if (match[4] && /[A-Za-z]/.test(match[4]) === false) match[4] = '';
    var grams = num(match[1]);
    var pounds = num(match[2]);
    if (pounds == null) return null;
    if (!(pounds > 0) && grams > 0) pounds = grams / 453.59237;
    return { name: '', grams: grams, pounds: pounds, ratio: match[3], tail: match[4] ? String(match[4]).trim() : '' };
  }

  function isLayoutLine(line) {
    var text = String(line || '').trim();
    if (/^(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\s+station\b/i.test(text)) return true;
    if (/^colonnade scaled recipes\b/i.test(text)) return true;
    if (/^generated on\b/i.test(text)) return true;
    return false;
  }

  function isPrepLine(line) {
    return /Preparation Instructions/i.test(String(line || ''));
  }

  function nextContent(lines, index) {
    for (var j = index; j < lines.length; j++) {
      var text = String(lines[j] || '').trim();
      if (!text || /^\s*Ingredient\b/i.test(text)) continue;
      return { index: j, text: text };
    }
    return null;
  }

  // A wrapped ingredient is: name with no numbers, then a numbers-only row, then an optional
  // numberless tail ("Blends", "grades, cooked, braised"). That tail belongs to this ingredient.
  // It must not be glued onto the previous completed row.
  function absorbContinuation(lines, index, item) {
    while (index < lines.length) {
      var line = String(lines[index] || '').trim();
      if (!line || /^\s*Ingredient\b/i.test(line)) { index++; continue; }
      if (isPrepLine(line) || isLayoutLine(line) || /Pounds\s+\(lbs\)/i.test(line)) break;
      if (splitDataRows(line).length || numbersOnlyRow(line)) break;
      var upcoming = nextContent(lines, index + 1);
      if (upcoming && numbersOnlyRow(upcoming.text)) break;
      item.name = cleanIngredientName((item.name + ' ' + line).trim());
      index++;
    }
    return index;
  }

  function pushIngredient(ingredients, row) {
    if (!row || !row.name) return;
    ingredients.push({
      name: cleanIngredientName(row.name),
      pounds: row.pounds,
      grams: row.grams,
      unit: 'lb'
    });
  }

  function parseIngredients(lines) {
    var ingredients = [];
    var i = 0;
    var skipping = false;
    while (i < lines.length) {
      var line = String(lines[i] || '').trim();
      if (!line || /^\s*Ingredient\b/i.test(line)) { i++; continue; }
      if (isPrepLine(line) || isLayoutLine(line)) { skipping = true; i++; continue; }
      if (skipping) {
        var ahead = nextContent(lines, i + 1);
        var starts = splitDataRows(line).length || numbersOnlyRow(line) || (ahead && numbersOnlyRow(ahead.text));
        if (!starts) { i++; continue; }
        skipping = false;
      }
      var split = splitDataRows(line);
      if (split.length > 1) {
        split.forEach(function (part) { pushIngredient(ingredients, part); });
        i++;
        continue;
      }
      if (split.length === 1) {
        var sameLine = { name: split[0].name, pounds: split[0].pounds, grams: split[0].grams };
        i++;
        i = absorbContinuation(lines, i, sameLine);
        pushIngredient(ingredients, sameLine);
        continue;
      }
      var upcoming = nextContent(lines, i + 1);
      if (upcoming && numbersOnlyRow(upcoming.text)) {
        var wrapped = { name: line, pounds: 0, grams: null };
        var measure = numbersOnlyRow(lines[upcoming.index]);
        wrapped.pounds = measure.pounds;
        wrapped.grams = measure.grams;
        if (measure.tail) wrapped.name = cleanIngredientName(wrapped.name + ' ' + measure.tail);
        i = absorbContinuation(lines, upcoming.index + 1, wrapped);
        pushIngredient(ingredients, wrapped);
        continue;
      }
      i++;
    }
    return ingredients;
  }

  function isSectionHeader(line) {
    var text = String(line || '').trim();
    if (!text || text.length > 80) return false;
    if (/\d/.test(text)) return false;
    if (/^ingredient\b/i.test(text)) return false;
    if (/^items needed from broadline$/i.test(text)) return true;
    return /[A-Za-z]/.test(text);
  }

  function parseBlocks(text) {
    var lines = linesOf(text);
    var blocks = [];
    var current = null;
    lines.forEach(function (line) {
      var title = parseTitle(line);
      if (title) {
        if (current) blocks.push(current);
        current = { name: title.name, pounds: title.pounds, lines: [] };
        return;
      }
      if (current) current.lines.push(line);
    });
    if (current) blocks.push(current);
    var section = 'broadline';
    blocks.forEach(function (block) {
      var before = [];
      var after = [];
      var seen = false;
      block.lines.forEach(function (line) {
        if (!seen && /^\s*Ingredient\b/i.test(line)) { seen = true; return; }
        if (!seen) before.push(line);
        else after.push(line);
      });
      before.forEach(function (line) {
        if (/items needed from broadline/i.test(line)) section = 'broadline';
        else if (isSectionHeader(line)) section = 'recipes';
      });
      block.section = section;
      block.ingredients = parseIngredients(after.length ? after : block.lines);
      // A station name can sit at the end of the previous block, after its ingredients.
      var trailing = [];
      var started = false;
      for (var i = block.lines.length - 1; i >= 0; i--) {
        var row = parseDataRow(block.lines[i]);
        if (row) break;
        if (/Preparation Instructions/i.test(block.lines[i])) break;
        if (isSectionHeader(block.lines[i]) && !/ingredient/i.test(block.lines[i])) trailing.unshift(block.lines[i]);
        else if (trailing.length) break;
        started = true;
      }
      block.nextSection = trailing.some(function (line) { return !/items needed from broadline/i.test(line); }) ? 'recipes' : '';
      if (started && block.nextSection === 'recipes') section = 'recipes';
    });
    return blocks;
  }

  function isPurchasedSeasoningName(name) {
    var text = normalizeName(name);
    if (!text) return false;
    if (/blackened (chicken|mahi|beef|salmon|shrimp)/.test(text) && !/season|spice|blend|magic|cajun|prudhomme/.test(text)) return false;
    if (/blackening/.test(text) || /chef paul/.test(text) || /prudhomme/.test(text)) return true;
    if (/cajun/.test(text) && /season|spice|magic|blend/.test(text)) return true;
    if (/red fish magic|redfish magic|magic seasoning/.test(text)) return true;
    return /blacken/.test(text) && /season|spice|blend|magic|cajun|red fish|redfish/.test(text);
  }

  function findByName(map, name) {
    return map[normalizeName(name)] || null;
  }

  function addTotal(totals, name, pounds, source) {
    var key = normalizeName(name);
    if (!key || /^water\b/.test(key)) return;
    if (!(pounds > 0)) return;
    if (!totals[key]) totals[key] = { key: nameKey(name), name: name, pounds: 0, unit: 'lb', sources: [] };
    totals[key].pounds = round3(totals[key].pounds + pounds);
    if (totals[key].sources.indexOf(source) === -1) totals[key].sources.push(source);
  }

  function parseScaledRecipes(text) {
    var blocks = parseBlocks(text);
    var broadline = [];
    var recipes = [];
    blocks.forEach(function (block) {
      if (block.section === 'broadline') {
        broadline.push({ name: block.name, pounds: block.pounds, unit: 'lb', ingredients: block.ingredients });
      } else {
        recipes.push({ name: block.name, yieldPounds: block.pounds, ingredients: block.ingredients });
      }
    });
    var broadlineByName = {};
    var recipeByName = {};
    broadline.forEach(function (item) { broadlineByName[normalizeName(item.name)] = item; });
    recipes.forEach(function (recipe) { recipeByName[normalizeName(recipe.name)] = recipe; });

    var totals = {};
    var skipped = [];
    broadline.forEach(function (item) { addTotal(totals, item.name, item.pounds, 'broadline'); });
    recipes.forEach(function (recipe) {
      if (isPurchasedSeasoningName(recipe.name)) {
        (recipe.ingredients || []).forEach(function (ingredient) {
          skipped.push({ name: ingredient.name, pounds: ingredient.pounds, reason: 'inside the seasoning blend; the blend itself is the purchase', recipe: recipe.name });
        });
        return;
      }
      recipe.ingredients.forEach(function (ingredient) {
        if (findByName(broadlineByName, ingredient.name)) {
          skipped.push({ name: ingredient.name, pounds: ingredient.pounds, reason: 'already on the broadline list', recipe: recipe.name });
          return;
        }
        if (findByName(recipeByName, ingredient.name) && !isPurchasedSeasoningName(ingredient.name)) {
          skipped.push({ name: ingredient.name, pounds: ingredient.pounds, reason: 'sub-recipe output, not ordered twice', recipe: recipe.name });
          return;
        }
        addTotal(totals, ingredient.name, ingredient.pounds, recipe.name);
      });
    });
    var purchases = Object.keys(totals).map(function (key) { return totals[key]; });
    var biteOnions = 0;
    var biteSources = [];
    recipes.forEach(function (recipe) {
      if (!/egg bite/i.test(recipe.name || '')) return;
      (recipe.ingredients || []).forEach(function (ingredient) {
        if (!/caramelized onion/i.test(ingredient.name || '')) return;
        biteOnions = round3(biteOnions + (Number(ingredient.pounds) || 0));
        if (biteSources.indexOf(recipe.name) === -1) biteSources.push(recipe.name);
      });
    });
    var onionRow = null;
    purchases = purchases.filter(function (row) {
      if (!/caramelized onion/i.test(row.name || '')) return true;
      if (!onionRow) onionRow = row;
      return false;
    });
    if (biteOnions > 0) {
      if (!onionRow) {
        onionRow = { key: nameKey('Sliced Caramelized Onions'), name: 'Sliced Caramelized Onions', pounds: 0, unit: 'lb', sources: [] };
      }
      onionRow.pounds = biteOnions;
      onionRow.sources = biteSources.slice();
      purchases.push(onionRow);
    }
    purchases.sort(function (a, b) { return a.name < b.name ? -1 : 1; });
    return {
      cookDate: cookDateFrom(text),
      broadline: broadline,
      recipes: recipes,
      purchases: purchases,
      skipped: skipped
    };
  }

  function purchaseByName(parsed, name) {
    var key = normalizeName(name);
    var found = null;
    (parsed.purchases || []).forEach(function (row) {
      if (normalizeName(row.name) === key) found = row;
    });
    return found;
  }

  return {
    normalizeName: normalizeName,
    nameKey: nameKey,
    parseScaledRecipes: parseScaledRecipes,
    purchaseByName: purchaseByName
  };
});
