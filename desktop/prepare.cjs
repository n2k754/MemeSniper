// Copies the built web app into app/. Run `npm run build` in ../web first.
const fs = require('fs');
const path = require('path');
const from = path.join(__dirname, '..', 'web', 'dist');
const to = path.join(__dirname, 'app');
if (!fs.existsSync(path.join(from, 'index.html'))) {
  console.error('web/dist is missing: run `npm run build` in web/ first.');
  process.exit(1);
}
fs.rmSync(to, { recursive: true, force: true });
fs.cpSync(from, to, { recursive: true });
