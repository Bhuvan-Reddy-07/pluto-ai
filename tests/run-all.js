/**
 * PlutoAI Unified Test Runner
 * Runs all single/unit, contract, privacy/security, fault-injection, and integration suites.
 */

import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const candidateSuites = [
  'tests/verify-all-features.js',
  'tests/test-multistep-execution.js',
  'tests/test-nlp-engine.js',
  'tests/test-query-extraction.js',
  'tests/test-forms-and-quiz.js',
  'tests/test-devtools-integration.js',
  'tests/test-core.js',
  'tests/test-privacy-pipeline.js',
  'tests/test-providers.js',
  'tests/test-action-safety.js',
  'tests/test-agent-loop-integration.js',
  'tests/test-benchmark-honesty.js'
];

const suites = candidateSuites.filter(rel => fs.existsSync(path.join(rootDir, rel)));

let passedSuites = 0;
let failedSuites = 0;

for (const suite of suites) {
  console.log(`\n▶ Running ${suite}`);
  const result = spawnSync(process.execPath, [path.join(rootDir, suite)], {
    cwd: rootDir,
    stdio: 'inherit'
  });

  if (result.status === 0) {
    passedSuites++;
  } else {
    failedSuites++;
    console.error(`✖ FAILED SUITE: ${suite} (exit ${result.status})`);
  }
}

console.log('\n=======================================================');
console.log(`  SUITE SUMMARY: ${passedSuites} passed, ${failedSuites} failed (${suites.length} total)`);
console.log('=======================================================');

if (failedSuites > 0) {
  process.exit(1);
}
