// Script d'installation PaieGestion_schema.sql : chaque INSERT a autant de valeurs que de colonnes
// (deux lignes de rubriques égarées dans les paramètres légaux faisaient échouer une installation neuve).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

test('schéma : INSERT cohérents (nombre de valeurs, dates entre apostrophes)', () => {
  const s = fs.readFileSync(path.join(__dirname, '..', 'PaieGestion_schema.sql'), 'utf8');
  const re = /INSERT INTO\s+([\w.]+)\s*\(([^)]*)\)\s*VALUES\s*([\s\S]*?);/g;
  const fautes = []; let m; let n = 0;
  while ((m = re.exec(s))) {
    const cols = m[2].split(',').length;
    for (const t of m[3].split(/\),\s*\n/)) {
      n++;
      const noms = m[2].split(',').map((c) => c.trim());
      const vals = t.replace(/^[\s(]+|[)\s]+$/g, '').replace(/N?'(?:[^']|'')*'/g, (x) => x.replace(/,/g, '\u0001')).split(',').map((v) => v.trim());
      if (vals.length !== cols) fautes.push(`${m[1]} : ${t.trim().slice(0, 60)}`);
      noms.forEach((c, i) => { if (/^Date/.test(c) && vals[i] && !/^'\d{4}-\d{2}-\d{2}'$|^NULL$/i.test(vals[i])) fautes.push(`${m[1]}.${c} = ${vals[i]} : ${t.trim().slice(0, 40)}`); });
    }
  }
  assert.ok(n > 30);
  assert.deepEqual(fautes, []);
});
