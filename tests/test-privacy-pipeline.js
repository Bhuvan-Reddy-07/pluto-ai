/**
 * Goal 1 Tests: Privacy Redaction Contract, DOM Tag Masking, Firewall & History Integrity
 * Layers: Unit, Contract, Security/Adversarial, Mocked Integration
 */

import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { fileURLToPath } from 'url';
import { PrivacyFirewall } from '../background/privacy-firewall.js';
import { LLMProviderManager } from '../background/providers.js';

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

function loadContentScript(relPath, sandbox) {
  const code = fs.readFileSync(path.join(root, relPath), 'utf8');
  vm.runInNewContext(code, sandbox, { filename: relPath });
}

async function run() {
  console.log('\n=======================================================');
  console.log('  Goal 1: Privacy Pipeline Contract & Security Tests');
  console.log('=======================================================\n');

  // --- 1. Contract test: content.js SANITIZE_CONTEXT <-> privacy-redactor.js ---
  let listenerCount = 0;
  let capturedListener = null;
  const sandbox = {
    window: { innerWidth: 1280, innerHeight: 800, scrollX: 0, scrollY: 0, pageXOffset: 0, pageYOffset: 0, __PLUTO__: {} },
    document: {
      querySelectorAll: () => [],
      querySelector: () => null,
      createElement: () => ({ style: {}, setAttribute() {}, appendChild() {}, remove() {}, getContext: () => null }),
      body: { appendChild() {}, innerText: '' }
    },
    chrome: {
      runtime: {
        onMessage: { addListener: (fn) => { listenerCount++; capturedListener = fn; } }
      }
    },
    console,
    performance: { now: () => 0 },
    setTimeout,
    clearTimeout,
    Promise
  };
  sandbox.window.window = sandbox.window;
  loadContentScript('content/privacy-redactor.js', sandbox);
  loadContentScript('content/content.js', sandbox);
  // Re-inject content.js a second time (simulates SPA step re-injection)
  loadContentScript('content/content.js', sandbox);
  assert(listenerCount === 1, `Re-injecting content.js registers only 1 listener (no duplicate click/type!) (got: ${listenerCount})`);

  const sampleTags = [
    { tag: '1', tagName: 'INPUT', type: 'email', name: 'email', value: 'alice.secret@private.org', text: '' },
    { tag: '2', tagName: 'INPUT', type: 'text', name: 'pan_number', value: 'ABCDE1234F', text: '' },
    { tag: '3', tagName: 'DIV', text: 'Call me at 555-234-5678 or card 4532 8921 4432 9981' },
    { tag: '4', tagName: 'BUTTON', text: 'Submit Order' }
  ];
  const sampleEntities = [
    { type: 'EMAIL', matchedText: 'alice.secret@private.org', maskedToken: '[REDACTED_EMAIL_1]', rect: { x: 10, y: 10, width: 100, height: 24 } }
  ];

  const sanitizeResp = await new Promise((resolve) => {
    capturedListener(
      {
        action: 'SANITIZE_CONTEXT',
        payload: {
          screenshotDataUrl: 'data:image/png;base64,AAAA',
          piiEntities: sampleEntities,
          domTags: sampleTags,
          mode: 'blackout'
        }
      },
      {},
      resolve
    );
  });

  assert(sanitizeResp?.success === true, 'SANITIZE_CONTEXT succeeds');
  assert(
    sanitizeResp?.sanitized?.redactionMode === 'blackout',
    `SANITIZE_CONTEXT preserves mode='blackout' (got: ${sanitizeResp?.sanitized?.redactionMode})`
  );
  assert(
    Array.isArray(sanitizeResp?.sanitized?.sanitizedTags),
    'SANITIZE_CONTEXT returns sanitizedTags array'
  );
  assert(
    sanitizeResp?.sanitized?.sanitizedTags?.[0]?.value !== 'alice.secret@private.org',
    'SANITIZE_CONTEXT redacts raw email from returned domTags'
  );
  assert(
    sanitizeResp?.sanitized?.sanitizedTags?.[1]?.value !== 'ABCDE1234F',
    'SANITIZE_CONTEXT redacts raw PAN from returned domTags'
  );
  assert(
    sanitizeResp?.sanitized?.sanitizedTags?.[2]?.text?.includes('[REDACTED'),
    'SANITIZE_CONTEXT redacts raw card/phone from tag text'
  );
  assert(
    sanitizeResp?.sanitized?.sanitizedTags?.[3]?.text === 'Submit Order',
    'SANITIZE_CONTEXT leaves non-sensitive button label intact'
  );

  // --- 2. Privacy Firewall: inspects tags and history (not just prompt!) ---
  const fw = new PrivacyFirewall();

  let tagBlocked = false;
  try {
    fw.inspectOutboundPayload({
      prompt: 'Click the submit button',
      imageBase64: 'data:image/png;base64,AAAA',
      tags: [{ tag: '1', tagName: 'INPUT', type: 'text', value: 'victim@secret-bank.org', text: '' }],
      history: [],
      piiEntities: [],
      mode: 'cloud'
    });
  } catch {
    tagBlocked = true;
  }
  assert(tagBlocked, 'PrivacyFirewall BLOCKS unmasked email inside DOM tags');

  let historyBlocked = false;
  try {
    fw.inspectOutboundPayload({
      prompt: 'Continue login',
      imageBase64: 'data:image/png;base64,AAAA',
      tags: [],
      history: [{ step: 1, action: 'type', target_tag: '2', value: '4532 8921 4432 9981', thought: 'typed card' }],
      piiEntities: [],
      mode: 'cloud'
    });
  } catch {
    historyBlocked = true;
  }
  assert(historyBlocked, 'PrivacyFirewall BLOCKS unmasked credit card inside session history');

  let jwtBlocked = false;
  try {
    fw.inspectOutboundPayload({
      prompt: 'Read dashboard',
      imageBase64: 'data:image/png;base64,AAAA',
      tags: [{ tag: '1', tagName: 'SPAN', text: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U' }],
      history: [],
      piiEntities: [],
      mode: 'cloud'
    });
  } catch {
    jwtBlocked = true;
  }
  assert(jwtBlocked, 'PrivacyFirewall BLOCKS unmasked JWT token inside DOM tag text');

  // --- 3. Safe redacted payload & history PASS firewall ---
  const cleanRes = fw.inspectOutboundPayload({
    prompt: 'Fill [TAG_1] with [REDACTED_EMAIL_1]',
    imageBase64: 'data:image/png;base64,AAAA',
    tags: [{ tag: '1', tagName: 'INPUT', type: 'password', value: '[REDACTED_PASSWORD_FIELD]', text: '' }],
    history: [{ step: 1, action: 'type', target_tag: '1', value: '[REDACTED_PASSWORD_FIELD]', thought: 'entered password' }],
    piiEntities: [{ type: 'PASSWORD' }],
    mode: 'cloud'
  });
  assert(cleanRes.allowed === true && cleanRes.rawPiiTransmitted === 0, 'Sanitized prompt/tags/history pass PrivacyFirewall');

  // --- 4. Redaction helper on privacy-firewall / agent-engine ---
  assert(typeof fw.redactValueForHistory === 'function', 'PrivacyFirewall exposes redactValueForHistory helper');
  if (typeof fw.redactValueForHistory === 'function') {
    assert(
      fw.redactValueForHistory('SuperSecret#99', { type: 'password', name: 'pwd' }) === '[REDACTED_SECRET]',
      'redactValueForHistory masks password field values'
    );
    assert(
      !fw.redactValueForHistory('My email is bob@private.org', { type: 'text' }).includes('bob@private.org'),
      'redactValueForHistory masks raw emails in non-password fields'
    );
    assert(
      fw.redactValueForHistory('computer networks tutorial', { type: 'search', name: 'q' }) === 'computer networks tutorial',
      'redactValueForHistory keeps non-sensitive search queries readable'
    );
  }

  // --- 5. Reversible Local Token Vault for user-supplied PII in goal ---
  const rawGoal = 'open the gmail compose the mail as subject completed to person bhuvan cc seshank.24mis7354@vitapstudent.ac.in';
  const { tokenizedText, vault } = fw.tokenizeGoalForCloud(rawGoal);
  assert(!tokenizedText.includes('seshank.24mis7354@vitapstudent.ac.in'), 'tokenizeGoalForCloud removes raw email from cloud goal');
  assert(tokenizedText.includes('[REDACTED_EMAIL_1]'), 'tokenizeGoalForCloud substitutes deterministic [REDACTED_EMAIL_1] token');
  const vaultPass = fw.inspectOutboundPayload({
    prompt: tokenizedText,
    imageBase64: 'data:image/png;base64,AAAA',
    tags: [],
    history: [],
    piiEntities: [],
    mode: 'cloud'
  });
  assert(vaultPass.allowed === true && vaultPass.rawPiiTransmitted === 0, 'Tokenized user goal passes PrivacyFirewall with 0 raw PII');
  assert(
    fw.detokenizeValue('[REDACTED_EMAIL_1]', vault) === 'seshank.24mis7354@vitapstudent.ac.in',
    'detokenizeValue restores exact raw email locally on-device for DOM typing'
  );

  // --- 6. CVV regex must NOT flag ordinary years/counts like 2026 or 3837 ---
  const piiSandbox = {
    window: { innerWidth: 1280, innerHeight: 800, scrollX: 0, scrollY: 0, pageXOffset: 0, pageYOffset: 0, __PLUTO__: {} },
    document: { querySelectorAll: () => [], body: { innerText: '' } },
    performance: { now: () => 0 },
    console
  };
  piiSandbox.window.window = piiSandbox.window;
  loadContentScript('content/pii-detector.js', piiSandbox);
  const cvvRegex = piiSandbox.window.__PLUTO__.piiDetector.patterns.cvv.regex;
  cvvRegex.lastIndex = 0;
  assert(!cvvRegex.test('Inbox 3837 emails from 2026 page 141'), 'CVV regex ignores years/inbox counts (2026, 3837, 141)');
  cvvRegex.lastIndex = 0;
  assert(cvvRegex.test('CVV: 782'), 'CVV regex still catches explicit "CVV: 782"');

  const phoneRegex = piiSandbox.window.__PLUTO__.piiDetector.patterns.phone.regex;
  phoneRegex.lastIndex = 0;
  assert(phoneRegex.test('+91 98765 43210'), 'Phone regex catches spaced Indian format "+91 98765 43210"');

  console.log(`\nGoal 1 Summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
