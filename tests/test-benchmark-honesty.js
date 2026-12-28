/**
 * Goal 5 Tests: Honest Benchmark & Perception Engine Metadata
 */

import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { fileURLToPath } from 'url';
import { PerformanceMonitor } from '../background/performance-monitor.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, '..');

let passed = 0;
let failed = 0;

function assert(cond, name) {
  if (cond) {
    console.log(`  ✅ [PASS] ${name}`);
    passed++;
  } else {
    console.error(`  ❌ [FAIL] ${name}`);
    failed++;
  }
}

async function run() {
  console.log('\n=======================================================');
  console.log('  Goal 5: Benchmark Honesty & Perception Metadata Tests');
  console.log('=======================================================\n');

  const monitor = new PerformanceMonitor();

  // --- 1. Default benchmark counts exact number of test cases evaluated (not hardcoded 50) ---
  const res = monitor.runEvaluationSuite();
  assert(
    Number.isInteger(res.evaluatedCases) && res.evaluatedCases === res.details.length,
    `evaluatedCases matches actual cases run (${res.evaluatedCases} === ${res.details?.length})`
  );
  assert(
    res.isSyntheticRegexBenchmark === true,
    'Benchmark clearly marks itself as synthetic regex evaluation'
  );
  assert(
    res.redactionAccuracy === null || res.redactionAccuracy === 'N/A',
    `redactionAccuracy is not fabricated when no canvas redaction ran (got: ${res.redactionAccuracy})`
  );
  assert(
    res.visualGroundingAccuracy === null || res.visualGroundingAccuracy === 'N/A',
    `visualGroundingAccuracy is not fabricated when no DOM grounding ran (got: ${res.visualGroundingAccuracy})`
  );

  // --- 2. Passing an intentionally undetectable/missed PII case lowers recall honestly ---
  const tricky = monitor.runEvaluationSuite([
    { text: 'Safe clean text with no sensitive fields', expectedPii: [] },
    { text: 'Unlabeled secret phrase: hunter2', expectedPii: ['PASSWORD'] }
  ]);
  assert(
    tricky.evaluatedCases === 2,
    `Custom fixture evaluates exact count (got: ${tricky.evaluatedCases})`
  );
  assert(
    tricky.confusionMatrix?.fn >= 1 && parseFloat(tricky.piiRecall) < 100,
    `Missed secret lowers recall honestly (FN=${tricky.confusionMatrix?.fn}, recall=${tricky.piiRecall}%)`
  );

  // --- 3. Local perception output reports honest engine types ---
  const percCode = fs.readFileSync(path.join(root, 'content/local-perception.js'), 'utf8');
  const sandbox = {
    window: { innerWidth: 1280, innerHeight: 800, __AutoBrowserDOM: { indexAndTagElements: () => ({ url: 'https://x.com', title: 'X', tags: [] }) } },
    performance: { now: () => 0 },
    console
  };
  vm.runInNewContext(percCode, sandbox);
  const p = await sandbox.window.__AutoBrowserPerception.runPerceptionPass();
  assert(
    p.engines?.ocr === 'dom-treewalker' && p.engines?.faceDetection === 'dom-selector-heuristic',
    `Local perception honestly identifies engines: ${JSON.stringify(p.engines)}`
  );

  console.log(`\nGoal 5 Summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
