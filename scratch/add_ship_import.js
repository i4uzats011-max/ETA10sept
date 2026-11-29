const fs = require('fs');
let code = fs.readFileSync('app/admin/page.tsx', 'utf8');
code = code.replace(/Anchor,(\r?\n)/, 'Anchor,$1  Ship,$1');
fs.writeFileSync('app/admin/page.tsx', code, 'utf8');
console.log('Ship added successfully!');
