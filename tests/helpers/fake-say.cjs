#!/usr/bin/env node
// Fake macOS `say`: records its arguments and stdin text instead of speaking.
const fs = require('node:fs');
const path = require('node:path');
const out = path.join(require('node:os').tmpdir(), 'friday-fake-say.jsonl');
if (process.argv.includes('?')) {
  console.log('Samantha            en_US    # Hello! My name is Samantha.');
  console.log('Daniel              en_GB    # Hello! My name is Daniel.');
  console.log('Amélie              fr_CA    # Bonjour! Je m’appelle Amélie.');
  process.exit(0);
}
let text = '';
process.stdin.on('data', (d) => (text += d));
process.stdin.on('end', () => {
  fs.appendFileSync(out, JSON.stringify({ args: process.argv.slice(2), text }) + '\n');
  setTimeout(() => process.exit(0), 50);
});
