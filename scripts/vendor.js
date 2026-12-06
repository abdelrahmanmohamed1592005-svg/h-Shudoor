'use strict';
// Copies browser libraries (map + fonts) from node_modules into public/vendor so the CDN serves them.
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const out = path.join(root, 'public', 'vendor');
const copies = [
  ['node_modules/leaflet/dist', 'leaflet'],
  ['node_modules/@fontsource/poppins', 'fonts/poppins'],
  ['node_modules/@fontsource/cairo', 'fonts/cairo'],
];
fs.rmSync(out, { recursive: true, force: true });
for (const [from, to] of copies) fs.cpSync(path.join(root, from), path.join(out, to), { recursive: true });
console.log('vendor assets copied to public/vendor');
