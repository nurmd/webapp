import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const SRC_ROOT = path.resolve(__dirname, '..');
const COMPONENTS_DIR = path.join(SRC_ROOT, 'components');
const CORE_DIR = path.join(SRC_ROOT, 'core');
const SERVICES_DIR = path.join(SRC_ROOT, 'services');
const MODELS_DIR = path.join(SRC_ROOT, 'models');

function collectTsFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectTsFiles(fullPath));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      files.push(fullPath);
    }
  }
  return files;
}

function extractModuleSpecifiers(content: string): string[] {
  const specifiers: string[] = [];
  // Matches static `import ... from '...'` and `export ... from '...'` (single or multiline)
  // as well as side-effect `import '...'`.
  const fromRegex = /(?:^|\n)\s*(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  let match: RegExpExecArray | null;
  while ((match = fromRegex.exec(content)) !== null) {
    specifiers.push(match[1]);
  }
  return specifiers;
}

function isInsideDir(targetPath: string, parentDir: string): boolean {
  const rel = path.relative(parentDir, targetPath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function findViolations(dirs: string[], forbiddenDirs: string[]): Array<{ file: string; specifier: string; resolved: string }> {
  const violations: Array<{ file: string; specifier: string; resolved: string }> = [];

  for (const dir of dirs) {
    for (const file of collectTsFiles(dir)) {
      const content = fs.readFileSync(file, 'utf8');
      const specifiers = extractModuleSpecifiers(content);

      for (const specifier of specifiers) {
        if (!specifier.startsWith('.')) continue;
        const resolved = path.resolve(path.dirname(file), specifier);
        if (forbiddenDirs.some((forbidden) => isInsideDir(resolved, forbidden))) {
          violations.push({
            file: path.relative(SRC_ROOT, file),
            specifier,
            resolved: path.relative(SRC_ROOT, resolved),
          });
        }
      }
    }
  }

  return violations;
}

describe('Architecture dependency direction', () => {
  it('src/core, src/services, and src/models never import from src/components', () => {
    const violations = findViolations([CORE_DIR, SERVICES_DIR, MODELS_DIR], [COMPONENTS_DIR]);
    expect(violations).toEqual([]);
  });

  it('src/models never imports from src/core, src/services, or src/components', () => {
    const violations = findViolations([MODELS_DIR], [CORE_DIR, SERVICES_DIR, COMPONENTS_DIR]);
    expect(violations).toEqual([]);
  });
});
