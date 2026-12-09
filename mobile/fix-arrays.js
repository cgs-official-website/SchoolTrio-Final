// Usage (mobile folder-la):
//   node fix-arrays.js          -> DRY RUN: edha edha maarum nu line numbers kaattum (file maaradhu)
//   node fix-arrays.js --write  -> App.tsx.bak backup eduthutu apply pannum
const fs = require('fs');
const file = 'App.tsx';
const write = process.argv.includes('--write');
const src = fs.readFileSync(file, 'utf8');
const nl = src.includes('\r\n') ? '\r\n' : '\n';
const lines = src.split(/\r?\n/);

const patterns = [
  'Array.isArray(res) ? res : (res.data || [])',
  'Array.isArray(res) ? res : (res?.data || [])',
];
let count = 0;
const out = lines.map((line, i) => {
  let l = line;
  for (const p of patterns) {
    if (l.includes(p)) {
      const before = l.trim();
      l = l.split(p).join('toArr(res)');
      count++;
      console.log(`L${i + 1}: ${before}\n   -> ${l.trim()}`);
    }
  }
  return l;
});

let result = out.join(nl);
const oldImport = "import { apiFetch } from './src/api';";
const newImport = "import { apiFetch, toArr } from './src/api';";
if (result.includes(oldImport)) {
  console.log(`\nimport: ${oldImport}\n   -> ${newImport}`);
  result = result.replace(oldImport, newImport);
} else if (!result.includes('toArr')) {
  console.log('\n! apiFetch import line kedaikala, "toArr" import-a neeye add pannu.');
}
console.log(`\nTotal replacements: ${count}`);
if (write) {
  fs.copyFileSync(file, file + '.bak');
  fs.writeFileSync(file, result);
  console.log('Applied. Backup: App.tsx.bak');
} else {
  console.log('Dry run mattum. Apply panna: node fix-arrays.js --write');
}