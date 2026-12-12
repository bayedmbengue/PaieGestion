// Script d'installation PaieGestion_schema.sql : chaque INSERT a autant de valeurs que de colonnes
// (deux lignes de rubriques égarées dans les paramètres légaux faisaient échouer une installation neuve).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

test('schéma : INSERT cohérents (nombre de valeurs = nombre de colonnes)', () => {
  const s = fs.readFileSync(path.join(__dirname, '..', 'PaieGestion_schema.sql'), 'utf8');
  const re = /INSERT INTO\s+([\w.]+)\s*\(([^)]*)\)\s*VALUES\s*([\s\S]*?);/g;
  const fautes = []; let m; let n = 0;
  while ((m = re.exec(s))) {
    const cols = m[2].split(',').length;
    for (const t of m[3].split(/\),\s*\n/)) {
      n++;
      const k = t.replace(/^[\s(]+|[)\s]+$/g, '').replace(/N?'(?:[^']|'')*'/g, 'x').split(',').length;
      if (k !== cols) fautes.push(`${m[1]} : ${t.trim().slice(0, 60)}`);
    }
  }
  assert.ok(n > 30);
  assert.deepEqual(fautes, []);
});
