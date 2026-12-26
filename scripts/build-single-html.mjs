import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const distDir = path.join(root, 'dist');
const distIndex = path.join(distDir, 'index.html');
const outFile = path.join(root, 'public', 'mxhdr-player.html');

if (!fs.existsSync(distIndex)) {
  console.error('dist/index.html not found. Run "vite build" first.');
  process.exit(1);
}

let html = fs.readFileSync(distIndex, 'utf8');

// Inline local stylesheet links (<link rel="stylesheet" ... href="/assets/...">)
html = html.replace(
  /<link\s+[^>]*rel=["']stylesheet["'][^>]*href=["'](\/assets\/[^"']+)["'][^>]*\/?>/gi,
  (_match, assetPath) => {
    const fullPath = path.join(distDir, assetPath.replace(/^\//, ''));
    if (!fs.existsSync(fullPath)) return _match;
    const css = fs.readFileSync(fullPath, 'utf8').replace(/<\/style/gi, '<\\/style');
    return `<style>\n${css}\n</style>`;
  }
);

// Inline local script bundle(s) and place them right before </body> so #root exists
// and inline scripts run reliably in Android WebView / file:// HTML-to-APK wrappers.
const inlinedScripts = [];
html = html.replace(
  /<script\s+[^>]*src=["'](\/assets\/[^"']+)["'][^>]*><\/script>/gi,
  (_match, assetPath) => {
    const fullPath = path.join(distDir, assetPath.replace(/^\//, ''));
    if (!fs.existsSync(fullPath)) return _match;
    const js = fs
      .readFileSync(fullPath, 'utf8')
      .replace(/<\/script/gi, '<\\/script')
      .replace(/<!--/g, '<\\!--');
    inlinedScripts.push(`<script>\n${js}\n</script>`);
    return '';
  }
);

if (inlinedScripts.length === 0) {
  console.error('No /assets/*.js script bundle found in dist/index.html');
  process.exit(1);
}

// Use a replacement callback so "$&" / "$$" inside minified JS aren't interpreted!
const scriptBlock = inlinedScripts.join('\n');
html = html.replace(/<\/body>/i, () => `${scriptBlock}\n</body>`);

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, html, 'utf8');

const bytes = fs.statSync(outFile).size;
console.log(
  `Built standalone HTML: ${path.relative(root, outFile)} (${(bytes / (1024 * 1024)).toFixed(2)} MB / ${bytes.toLocaleString()} bytes)`
);
