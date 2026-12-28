/**
 * Goal 3 Tests: Action Schema Alignment, Safety Governor & HITL Enforcement
 * Layers: Unit, Contract, Mocked Integration
 */

import { ActionValidator } from '../background/action-validator.js';
import { LLMProviderManager } from '../background/providers.js';
import { createChromeMock } from './helpers/chrome-mock.js';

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
  console.log('  Goal 3: Action Safety, HITL & Schema Alignment Tests');
  console.log('=======================================================\n');

  const validator = new ActionValidator();

  // --- 1. evaluate_script is gated as HIGH risk requiring confirmation ---
  const evalCheck = validator.validate(
    { action: 'evaluate_script', expression: 'document.cookie' },
    [],
    { requireConfirmationForSensitive: true }
  );
  assert(
    evalCheck.valid === true && evalCheck.riskLevel === 'HIGH' && evalCheck.requiresHumanConfirmation === true,
    `evaluate_script requires HITL confirmation with HIGH risk (got risk=${evalCheck.riskLevel}, confirm=${evalCheck.requiresHumanConfirmation})`
  );

  // --- 2. All SYSTEM_PROMPT actions are approved by ActionValidator ---
  const promptActionsMatch = LLMProviderManager.SYSTEM_PROMPT.match(/"action":\s*([^\n]+)/);
  const promptActions = promptActionsMatch
    ? Array.from(promptActionsMatch[1].matchAll(/"([a-z_]+)"/g)).map(m => m[1])
    : [];
  assert(promptActions.length >= 10, `Extracted ${promptActions.length} actions from SYSTEM_PROMPT`);
  for (const act of promptActions) {
    assert(validator.approvedActions.has(act), `SYSTEM_PROMPT action '${act}' is in ActionValidator allowlist`);
  }

  // --- 3. AgentEngine enforces requireSensitiveConfirm (default true) ---
  const mock = createChromeMock({
    initialTab: { id: 202, windowId: 1, url: 'https://shop.example.com/checkout', title: 'Checkout', active: true }
  }).install();

  const origFetch = globalThis.fetch;
  try {
    const events = [];
    mock.setTabMessageHandler(async (tabId, msg) => {
      if (msg.action === 'RUN_LOCAL_PERCEPTION') {
        return {
          perception: {
            dom: { tags: [{ tag: '1', tagName: 'BUTTON', text: 'Pay Now & Complete Purchase', role: 'button' }] },
            ocr: { blocks: [] },
            pii: { entities: [], totalDetected: 0, summaryByType: {} }
          }
        };
      }
      if (msg.action === 'SANITIZE_CONTEXT') {
        return {
          success: true,
          sanitized: {
            sanitizedScreenshot: msg.payload.screenshotDataUrl,
            sanitizedTags: msg.payload.domTags,
            redactionMode: msg.payload.mode
          }
        };
      }
      if (msg.action === 'CAPTURE_PRE_STATE') return { preState: {} };
      if (msg.action === 'VERIFY_EXECUTION') return { verification: { verified: true, status: 'VERIFIED_SUCCESS' } };
      return { success: true };
    });

    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      async json() {
        return {
          candidates: [{
            content: {
              parts: [{ text: JSON.stringify({ thought: 'Click Pay Now button', action: 'click', target_tag: '1' }) }]
            }
          }]
        };
      }
    });

    const { AgentEngine } = await import('../background/agent-engine.js');
    const engine = new AgentEngine();
    engine.subscribe(({ event, state, payload }) => events.push({ event, status: state.status, payload }));

    await engine.startTask({
      goal: 'Complete checkout',
      tabId: 202,
      provider: 'gemini',
      apiKey: 'fake-key',
      model: 'gemini-2.5-flash',
      privacyMode: 'cloud',
      stepDelay: 10,
      requireSensitiveConfirm: true
    });

    // Wait briefly for the async loop to hit HITL gate
    await new Promise(r => setTimeout(r, 400));

    const hitlEvent = events.find(e => e.event === 'human_confirmation_required');
    const actuatedBeforeConfirm = events.find(e => e.event === 'step_actuating');
    assert(Boolean(hitlEvent), 'AgentEngine emits human_confirmation_required for Pay Now button');
    assert(!actuatedBeforeConfirm, 'AgentEngine does NOT actuate sensitive click before confirmation');
    assert(engine.getState().status === 'paused', 'AgentEngine pauses when awaiting HITL confirmation');

    // Test reject/stop clears pendingHumanConfirmation
    await engine.stopTask('User rejected sensitive action');
    assert(engine.getState().pendingHumanConfirmation === null, 'Stopping clears pendingHumanConfirmation');

    // --- 4. ask_user action pauses cleanly without throwing ---
    const askEvents = [];
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      async json() {
        return {
          candidates: [{
            content: {
              parts: [{ text: JSON.stringify({ thought: 'Need MFA code', action: 'ask_user', user_question: 'Enter 6-digit OTP?' }) }]
            }
          }]
        };
      }
    });

    const engine2 = new AgentEngine();
    engine2.subscribe(({ event, payload }) => askEvents.push({ event, payload }));
    await engine2.startTask({
      goal: 'Log into bank',
      tabId: 202,
      provider: 'gemini',
      apiKey: 'fake-key',
      model: 'gemini-2.5-flash',
      privacyMode: 'cloud',
      stepDelay: 10
    });
    await new Promise(r => setTimeout(r, 400));

    const errorEv = askEvents.find(e => e.event === 'step_error' || e.event === 'task_error');
    const pausedForUser = engine2.getState().status === 'paused';
    assert(!errorEv && pausedForUser, 'ask_user pauses agent cleanly for human input instead of crashing in actuator');
    await engine2.stopTask('done');
  } finally {
    globalThis.fetch = origFetch;
    mock.uninstall();
  }

  console.log(`\nGoal 3 Summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
