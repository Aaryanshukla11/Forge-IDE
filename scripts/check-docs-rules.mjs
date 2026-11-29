import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const IGNORED_DIRS = new Set(['node_modules', 'dist', '.turbo', '.git']);

const errors = [];
const docsMarkdownFiles = [];

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      walk(path.join(dir, entry.name));
      continue;
    }

    if (!entry.name.endsWith('.md')) continue;

    const fullPath = path.join(dir, entry.name);
    const relPath = path.relative(ROOT, fullPath).replaceAll('\\', '/');

    const isInsideDocs = relPath.startsWith('docs/');
    const isAgentRule = /^\.agents\/rules\/[^/]+\.md$/.test(relPath);

    if (!isInsideDocs && !isAgentRule) {
      errors.push(`Disallowed Markdown file outside docs/ (DOCUMENTATION_RULES.md): ${relPath}`);
    } else if (isInsideDocs) {
      docsMarkdownFiles.push(fullPath);
    }
  }
}

walk(ROOT);

const linkPattern = /\]\((\.\.?\/[^)#\s]+\.md)(?:#[^)]*)?\)/g;
for (const mdFile of docsMarkdownFiles) {
  const content = fs.readFileSync(mdFile, 'utf8');
  let match;
  while ((match = linkPattern.exec(content)) !== null) {
    const relLink = match[1];
    const target = path.resolve(path.dirname(mdFile), relLink);
    if (!fs.existsSync(target)) {
      errors.push(`Broken relative Markdown link in ${path.relative(ROOT, mdFile)}: ${relLink}`);
    }
  }
}

if (errors.length > 0) {
  console.error('Documentation rules check failed:');
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log(
  `Documentation rules verified: ${docsMarkdownFiles.length} docs checked, 0 misplaced .md files, 0 broken links.`,
);
