/**
 * Goal 4 Integration Tests: Agent Loop, Double-Typing, Navigation, Abort, Loop Breaker, Verifier & Milestones
 * Layers: Unit, Integration (mocked chrome.*), Fault-Injection
 */

import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { fileURLToPath } from 'url';
import { createChromeMock } from './helpers/chrome-mock.js';
import { TaskPlanner } from '../background/task-planner.js';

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
  console.log('  Goal 4: Agent Loop, Actuation & Verifier Integration');
  console.log('=======================================================\n');

  const mock = createChromeMock({
    initialTab: { id: 101, windowId: 1, url: 'https://tab-one.example.com', title: 'Tab One', active: true }
  }).install();
  mock.addTab({ id: 202, windowId: 1, url: 'https://www.youtube.com', title: 'YouTube', active: false });

  const origFetch = globalThis.fetch;
  try {
    const { AgentEngine } = await import('../background/agent-engine.js');

    // --- 1. startTask uses provided tabId BEFORE generating initialUrl & plan ---
    mock.setTabMessageHandler(async (tabId, msg) => {
      if (msg.action === 'RUN_LOCAL_PERCEPTION') {
        return {
          perception: {
            dom: { tags: [{ tag: '1', tagName: 'INPUT', name: 'search_query', placeholder: 'Search' }] },
            ocr: { blocks: [] },
            pii: { entities: [], totalDetected: 0, summaryByType: {} }
          }
        };
      }
      if (msg.action === 'SANITIZE_CONTEXT') {
        return { success: true, sanitized: { sanitizedScreenshot: msg.payload.screenshotDataUrl, sanitizedTags: msg.payload.domTags, redactionMode: 'blur' } };
      }
      if (msg.action === 'EXECUTE_DOM_ACTION') return { result: { success: true, typedTag: msg.payload.targetTag } };
      if (msg.action === 'CAPTURE_PRE_STATE') return { preState: {} };
      if (msg.action === 'VERIFY_EXECUTION') return { verification: { verified: true, status: 'VERIFIED_SUCCESS' } };
      return { success: true };
    });

    const engine = new AgentEngine();
    // Simulate a previous task having cached tab 101
    engine.activeTabId = 101;
    let callNum = 0;
    globalThis.fetch = async () => {
      callNum++;
      if (callNum === 1) {
        return {
          ok: true, status: 200,
          async json() {
            return {
              candidates: [{ content: { parts: [{ text: JSON.stringify({ thought: 'Type query', action: 'type', target_tag: '1', value: 'cats', press_enter: false }) }] } }]
            };
          }
        };
      }
      return {
        ok: true, status: 200,
        async json() {
          return {
            candidates: [{ content: { parts: [{ text: JSON.stringify({ thought: 'Done', action: 'finish', final_summary: 'Completed' }) }] } }]
          };
        }
      };
    };

    mock.resetCalls();
    const task = await engine.startTask({
      goal: 'search for cats on youtube',
      tabId: 202,
      provider: 'gemini',
      apiKey: 'fake',
      model: 'gemini-2.5-flash',
      stepDelay: 10
    });
    assert(task.url === 'https://www.youtube.com', `startTask reads URL from provided tabId 202 (got: ${task.url})`);
    await new Promise(r => setTimeout(r, 450));
    await engine.stopTask('test complete');

    // --- 2. Standard <input> type does NOT double-type via CDP Input.insertText ---
    const cdpInsertCalls = mock.calls.debuggerSendCommand.filter(c => c.method === 'Input.insertText');
    const domTypeCalls = mock.calls.tabsSendMessage.filter(c => c.message?.action === 'EXECUTE_DOM_ACTION' && c.message?.payload?.actionType === 'type');
    assert(domTypeCalls.length === 1, `DOM type called once for standard input (got: ${domTypeCalls.length})`);
    assert(cdpInsertCalls.length === 0, `CDP Input.insertText NOT called redundantly when DOM type succeeds (got: ${cdpInsertCalls.length})`);

    // --- 3. AbortController cancels in-flight LLM call cleanly ---
    mock.resetCalls();
    let seenAbortSignal = null;
    globalThis.fetch = async (url, opts) => {
      seenAbortSignal = opts.signal;
      return new Promise((_, reject) => {
        if (opts.signal?.aborted) reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        opts.signal?.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })));
      });
    };
    const engineAbort = new AgentEngine();
    const abortEvents = [];
    engineAbort.subscribe(({ event }) => abortEvents.push(event));
    await engineAbort.startTask({
      goal: 'Do something slow',
      tabId: 202,
      provider: 'gemini',
      apiKey: 'fake',
      model: 'gemini-2.5-flash',
      stepDelay: 10
    });
    await new Promise(r => setTimeout(r, 250));
    await engineAbort.stopTask('User clicked stop');
    await new Promise(r => setTimeout(r, 150));

    assert(Boolean(seenAbortSignal) && seenAbortSignal.aborted === true, 'stopTask aborts in-flight fetch AbortSignal');
    assert(!abortEvents.includes('task_error'), 'Aborted task does NOT emit spurious task_error');
    assert(engineAbort.getState().status === 'idle', 'Aborted task ends in idle state');

    // --- 4. Repeated identical action loop breaker stops infinite loop ---
    mock.resetCalls();
    const loopEvents = [];
    globalThis.fetch = async () => ({
      ok: true, status: 200,
      async json() {
        return {
          candidates: [{ content: { parts: [{ text: JSON.stringify({ thought: 'Try clicking 1 again', action: 'click', target_tag: '1' }) }] } }]
        };
      }
    });
    const engineLoop = new AgentEngine();
    engineLoop.subscribe(({ event, payload }) => loopEvents.push({ event, payload }));
    await engineLoop.startTask({
      goal: 'Click stuck button',
      tabId: 101,
      provider: 'gemini',
      apiKey: 'fake',
      model: 'gemini-2.5-flash',
      maxSteps: 15,
      stepDelay: 5
    });
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline && engineLoop.getState().status === 'running') {
      await new Promise(r => setTimeout(r, 100));
    }
    const loopErr = loopEvents.find(e => e.event === 'task_error');
    assert(
      Boolean(loopErr) && engineLoop.stepCount === 3,
      `Loop breaker stopped stuck agent at step 3 before maxSteps=15 (stopped at step ${engineLoop.stepCount})`
    );

    // --- 5. TaskPlanner advances 'perceive' & 'interact' milestones cleanly (no catch-22) ---
    const genericPlan = TaskPlanner.decomposeGoal('do a custom workflow on portal', 'https://portal.example.com');
    const prog1 = TaskPlanner.updateMilestoneProgress(genericPlan, 'https://portal.example.com', [
      { step: 1, action: 'click', target_tag: '1', status: 'ok' }
    ]);
    const perceiveM = prog1.plan.find(m => m.type === 'perceive');
    const interactM = prog1.plan.find(m => m.type === 'interact');
    assert(perceiveM?.status === 'completed', `TaskPlanner marks 'perceive' completed after step execution (got: ${perceiveM?.status})`);
    assert(interactM?.status === 'completed', `TaskPlanner marks 'interact' completed after click/type (got: ${interactM?.status})`);

    // --- 6. Verifier checks real input value on type action ---
    const verifierCode = fs.readFileSync(path.join(root, 'content/verifier.js'), 'utf8');
    let inputEl = { getAttribute: () => '1', value: '', checked: false };
    const vSandbox = {
      window: { location: { href: 'https://example.com' }, scrollY: 0, pageYOffset: 0, __PLUTO__: {} },
      document: {
        title: 'Test',
        body: { innerText: 'hello' },
        querySelectorAll: (sel) => {
          if (sel === 'input, select, textarea') return [inputEl];
          if (sel === '*') return [inputEl];
          return [];
        },
        querySelector: (sel) => (sel.includes('"1"') ? inputEl : null)
      },
      performance: { now: () => 0 },
      Date
    };
    vSandbox.window.window = vSandbox.window;
    vm.runInNewContext(verifierCode, vSandbox);

    // Pre-state: input empty
    vSandbox.window.__AutoBrowserVerifier.capturePreActionState();
    // Simulate silent failure (input value STILL empty after type!)
    const failVerify = await vSandbox.window.__AutoBrowserVerifier.verifyExecution({ actionType: 'type', targetTag: '1', value: 'hello world' });
    assert(failVerify.verified === false, `Verifier detects silent type failure when input stays empty (got: ${failVerify.status})`);

    // Simulate real success (input value updated!)
    inputEl.value = 'hello world';
    const passVerify = await vSandbox.window.__AutoBrowserVerifier.verifyExecution({ actionType: 'type', targetTag: '1', value: 'hello world' });
    assert(passVerify.verified === true, `Verifier confirms type success when input value changed (got: ${passVerify.status})`);

    // Colab completion must be blocked when the notebook still shows a Python runtime error.
    vSandbox.window.location.href = 'https://colab.research.google.com/drive/test-notebook';
    vSandbox.document.body.innerText = 'IndentationError: unexpected indent';
    const colabErrorVerify = await vSandbox.window.__AutoBrowserVerifier.verifyExecution({ actionType: 'check_page_errors' });
    assert(colabErrorVerify.verified === false && colabErrorVerify.status === 'EXECUTION_ERROR', 'Verifier reports visible Colab Python errors instead of treating page presence as success');
    vSandbox.document.body.innerText = '7 is prime: True';
    const colabCleanVerify = await vSandbox.window.__AutoBrowserVerifier.verifyExecution({ actionType: 'check_page_errors' });
    assert(colabCleanVerify.verified === true && colabCleanVerify.status === 'NO_VISIBLE_EXECUTION_ERROR', 'Verifier allows Colab completion checks when no Python error is visible');

    // --- 7. Complex YouTube goal starting on chrome://extensions bootstraps directly to YouTube ---
    mock.resetCalls();
    mock.addTab({ id: 303, windowId: 1, url: 'chrome://extensions/', title: 'Extensions', active: true });
    const ytComplexPlan = TaskPlanner.decomposeGoal(
      'open youtube and fin freecodecamp channel and search for python video like it and comment done',
      'chrome://extensions/'
    );
    assert(ytComplexPlan[0]?.type === 'navigate' && ytComplexPlan[0]?.targetUrl === 'https://www.youtube.com', 'Complex YouTube goal plans navigate to YouTube');
    assert(ytComplexPlan.some(m => m.type === 'open_video'), 'Complex YouTube goal includes open_video milestone');
    assert(ytComplexPlan.some(m => m.type === 'like_video'), 'Complex YouTube goal includes like_video milestone');
    assert(ytComplexPlan.some(m => m.type === 'comment_video' && m.commentText === 'done'), 'Complex YouTube goal includes comment_video milestone with extracted text');

    // Verify history-based milestone gating (cannot mark like/comment DONE after just opening the video!)
    const ytAfterWatch = TaskPlanner.updateMilestoneProgress(
      TaskPlanner.decomposeGoal('open youtube search freecode camp and search for python and open the video and like that and comment good', 'chrome://extensions/'),
      'https://www.youtube.com/watch?v=rfscVS0vtbw',
      [
        { step: 1, action: 'navigate', value: 'https://www.youtube.com', url: 'chrome://extensions/' },
        { step: 2, action: 'type', target_tag: '1', value: 'freecode camp python', url: 'https://www.youtube.com' },
        { step: 3, action: 'click', target_tag: '4', targetLabel: 'Learn Python - Full Course', url: 'https://www.youtube.com/results?search_query=python' }
      ]
    );
    assert(ytAfterWatch.plan.find(m => m.type === 'open_video')?.status === 'completed', 'open_video completes on /watch URL');
    assert(ytAfterWatch.plan.find(m => m.type === 'like_video')?.status !== 'completed', 'like_video stays incomplete until Like button is actually clicked');
    assert(ytAfterWatch.plan.find(m => m.type === 'comment_video')?.status !== 'completed', 'comment_video stays incomplete until comment is typed and submitted');

    const ytAfterLikeAndComment = TaskPlanner.updateMilestoneProgress(
      ytAfterWatch.plan,
      'https://www.youtube.com/watch?v=rfscVS0vtbw',
      [
        { step: 1, action: 'navigate', value: 'https://www.youtube.com', url: 'chrome://extensions/' },
        { step: 2, action: 'type', target_tag: '1', value: 'freecode camp python', url: 'https://www.youtube.com' },
        { step: 3, action: 'click', target_tag: '4', targetLabel: 'Learn Python - Full Course', url: 'https://www.youtube.com/results?search_query=python' },
        { step: 4, action: 'click', target_tag: '12', targetLabel: 'Like this video along with 1.1m other people', url: 'https://www.youtube.com/watch?v=rfscVS0vtbw' },
        { step: 5, action: 'click', target_tag: '18', targetLabel: 'Add a comment...', url: 'https://www.youtube.com/watch?v=rfscVS0vtbw' },
        { step: 6, action: 'type', target_tag: '18', value: 'good', targetLabel: 'Comment input', url: 'https://www.youtube.com/watch?v=rfscVS0vtbw' },
        { step: 7, action: 'click', target_tag: '19', targetLabel: 'Comment', thought: 'Click Comment submit button', url: 'https://www.youtube.com/watch?v=rfscVS0vtbw' }
      ]
    );
    assert(ytAfterLikeAndComment.plan.find(m => m.type === 'like_video')?.status === 'completed', 'like_video completes after clicking Like button');
    assert(ytAfterLikeAndComment.plan.find(m => m.type === 'comment_video')?.status === 'completed', 'comment_video completes after typing "good" and clicking Comment');

    // Verify premature finish rejection on /watch with pending like/comment
    mock.addTab({ id: 305, windowId: 1, url: 'https://www.youtube.com/watch?v=rfscVS0vtbw', title: 'Python', active: true });
    let finishCalls = 0;
    globalThis.fetch = async () => {
      finishCalls++;
      if (finishCalls === 1) {
        return {
          ok: true, status: 200,
          async json() {
            return {
              candidates: [{ content: { parts: [{ text: JSON.stringify({ thought: 'Looks done', action: 'finish', final_summary: 'done' }) }] } }]
            };
          }
        };
      }
      if (finishCalls === 2) {
        return {
          ok: true, status: 200,
          async json() {
            return {
              candidates: [{ content: { parts: [{ text: JSON.stringify({ thought: 'Clicking Like now', action: 'click', target_tag: 'TAG_4' }) }] } }]
            };
          }
        };
      }
      return {
        ok: true, status: 200,
        async json() {
          return {
            candidates: [{ content: { parts: [{ text: JSON.stringify({ thought: 'Done', action: 'finish', final_summary: 'done' }) }] } }]
          };
        }
      };
    };
    const engineNoPremature = new AgentEngine();
    await engineNoPremature.startTask({
      goal: 'open youtube search python and like that video',
      tabId: 305,
      provider: 'gemini',
      apiKey: 'fake',
      model: 'gemini-3.5-flash-lite',
      stepDelay: 10
    });
    const noPremDeadline = Date.now() + 5000;
    while (Date.now() < noPremDeadline && !engineNoPremature.history.some(h => h.action === 'click')) {
      await new Promise(r => setTimeout(r, 100));
    }
    const clickedAfterReject = engineNoPremature.history.find(h => h.action === 'click');
    assert(Boolean(clickedAfterReject), 'Engine rejects hallucinated finish and lets LLM execute missing Like click');
    assert(clickedAfterReject?.target_tag === '4', `target_tag "TAG_4" normalized to "4" (got: ${clickedAfterReject?.target_tag})`);
    await engineNoPremature.stopTask('test done');

    globalThis.fetch = async () => ({
      ok: true, status: 200,
      async json() {
        return {
          candidates: [{ content: { parts: [{ text: JSON.stringify({ thought: 'Reached YouTube', action: 'finish', final_summary: 'Bootstrapped' }) }] } }]
        };
      }
    });
    const engineChrome = new AgentEngine();
    const chromeEvents = [];
    engineChrome.subscribe(({ event }) => chromeEvents.push(event));
    await engineChrome.startTask({
      goal: 'open youtube and fin freecodecamp channel and search for python video like it and comment done',
      tabId: 303,
      provider: 'gemini',
      apiKey: 'fake',
      model: 'gemini-3.5-flash-lite',
      stepDelay: 10
    });
    await new Promise(r => setTimeout(r, 900));
    const navToYt = mock.calls.tabsUpdate.find(c => c.tabId === 303 && c.props?.url === 'https://www.youtube.com');
    assert(Boolean(navToYt), 'Agent navigates directly from chrome://extensions/ to https://www.youtube.com');
    assert(!chromeEvents.includes('task_error'), 'No chrome:// security error when goal starts with open youtube');
    await engineChrome.stopTask('test done');

    // --- 9. Gmail compose goal plans real milestones & does NOT finish after clicking Compose ---
    const gmailPlan = TaskPlanner.decomposeGoal(
      'open gmail and mail to bhuvan context pluto is working',
      'chrome://extensions/'
    );
    assert(gmailPlan[0]?.type === 'navigate' && gmailPlan[0]?.targetUrl === 'https://mail.google.com', 'Gmail goal plans navigate to https://mail.google.com');
    assert(gmailPlan.some(m => m.type === 'gmail_compose'), 'Gmail goal includes gmail_compose milestone');
    assert(gmailPlan.some(m => m.type === 'gmail_recipient' && m.recipientHint === 'bhuvan'), 'Gmail goal includes gmail_recipient milestone with "bhuvan"');
    assert(gmailPlan.some(m => m.type === 'gmail_body'), 'Gmail goal includes gmail_body milestone');

    const gmailAfterCompose = TaskPlanner.updateMilestoneProgress(
      gmailPlan,
      'https://mail.google.com/mail/u/0/#inbox?compose=new',
      [
        { step: 1, action: 'navigate', value: 'https://mail.google.com', url: 'chrome://extensions/' },
        { step: 2, action: 'click', target_tag: '16', targetLabel: 'Compose', url: 'https://mail.google.com/mail/u/0/#inbox' }
      ]
    );
    assert(gmailAfterCompose.plan.find(m => m.type === 'gmail_compose')?.status === 'completed', 'gmail_compose completes once Compose is open');
    assert(gmailAfterCompose.plan.find(m => m.type === 'gmail_recipient')?.status !== 'completed', 'gmail_recipient stays incomplete after only clicking Compose');
    assert(gmailAfterCompose.plan.find(m => m.type === 'gmail_body')?.status !== 'completed', 'gmail_body stays incomplete until message body is typed');

    // Typing "bhuvan" into To with thought mentioning "compose" must NOT mark gmail_body DONE!
    const gmailAfterToOnly = TaskPlanner.updateMilestoneProgress(
      gmailPlan,
      'https://mail.google.com/mail/u/0/#inbox?compose=new',
      [
        { step: 1, action: 'navigate', value: 'https://mail.google.com', url: 'chrome://extensions/' },
        { step: 2, action: 'click', target_tag: '16', targetLabel: 'Compose', url: 'https://mail.google.com/mail/u/0/#inbox' },
        { step: 3, action: 'type', target_tag: '41', targetLabel: 'To recipients', thought: 'Type bhuvan into compose To field', value: 'bhuvan', url: 'https://mail.google.com/mail/u/0/#inbox?compose=new' }
      ]
    );
    assert(gmailAfterToOnly.plan.find(m => m.type === 'gmail_recipient')?.status === 'completed', 'gmail_recipient completes after typing "bhuvan" into To');
    assert(gmailAfterToOnly.plan.find(m => m.type === 'gmail_body')?.status !== 'completed', 'gmail_body stays incomplete when thought merely says "compose"');

    const gmailAfterFill = TaskPlanner.updateMilestoneProgress(
      gmailAfterCompose.plan,
      'https://mail.google.com/mail/u/0/#inbox?compose=new',
      [
        { step: 1, action: 'navigate', value: 'https://mail.google.com', url: 'chrome://extensions/' },
        { step: 2, action: 'click', target_tag: '16', targetLabel: 'Compose', url: 'https://mail.google.com/mail/u/0/#inbox' },
        { step: 3, action: 'type', target_tag: '42', targetLabel: 'To recipients', value: 'bhuvan', url: 'https://mail.google.com/mail/u/0/#inbox?compose=new' },
        { step: 4, action: 'type', target_tag: '45', targetLabel: 'Message Body', value: 'pluto is working', url: 'https://mail.google.com/mail/u/0/#inbox?compose=new' }
      ]
    );
    assert(gmailAfterFill.plan.find(m => m.type === 'gmail_recipient')?.status === 'completed', 'gmail_recipient completes after typing "bhuvan"');
    assert(gmailAfterFill.plan.find(m => m.type === 'gmail_body')?.status === 'completed', 'gmail_body completes after typing message body');

    // --- 9b. User goal with "mail as subject ... to person bhuvan ... cc <email>" ---
    const ccEmail = 'seshank.24mis7354@vitapstudent.ac.in';
    const complexGmailGoal = `open the gmail compose the mail as subject completed and context pluto working is getting enhanced to person bhuvan name mail in the recent select cc ${ccEmail}`;
    const complexGmailPlan = TaskPlanner.decomposeGoal(complexGmailGoal, 'chrome://extensions/');
    assert(
      complexGmailPlan.find(m => m.type === 'gmail_recipient')?.recipientHint === 'bhuvan',
      `Gmail recipientHint extracts "bhuvan" instead of "as" (got: ${complexGmailPlan.find(m => m.type === 'gmail_recipient')?.recipientHint})`
    );

    // Verify end-to-end token vault: raw email never hits fetch(), but IS typed into local DOM
    mock.addTab({ id: 306, windowId: 1, url: 'https://mail.google.com/mail/u/0/#inbox?compose=new', title: 'Gmail', active: true });
    let capturedCloudBody = '';
    let localTypedValue = '';
    mock.setTabMessageHandler(async (tabId, msg) => {
      if (msg.action === 'RUN_LOCAL_PERCEPTION') {
        return {
          perception: {
            dom: { tags: [{ tag: '5', tagName: 'INPUT', ariaLabel: 'Cc recipients', type: 'text' }] },
            ocr: { blocks: [] },
            pii: { entities: [], totalDetected: 0, summaryByType: {} }
          }
        };
      }
      if (msg.action === 'SANITIZE_CONTEXT') {
        return { success: true, sanitized: { sanitizedScreenshot: msg.payload.screenshotDataUrl, sanitizedTags: msg.payload.domTags, redactionMode: 'blur' } };
      }
      if (msg.action === 'EXECUTE_DOM_ACTION' && msg.payload?.actionType === 'type') {
        localTypedValue = msg.payload.value;
        return { result: { success: true, typedTag: msg.payload.targetTag } };
      }
      if (msg.action === 'CAPTURE_PRE_STATE') return { preState: {} };
      if (msg.action === 'VERIFY_EXECUTION') return { verification: { verified: true, status: 'VERIFIED_SUCCESS' } };
      return { success: true };
    });
    let vaultStep = 0;
    globalThis.fetch = async (url, opts) => {
      capturedCloudBody += String(opts?.body || '');
      vaultStep++;
      if (vaultStep === 1) {
        return {
          ok: true, status: 200,
          async json() {
            return {
              candidates: [{ content: { parts: [{ text: JSON.stringify({ thought: 'Typing CC email token', action: 'type', target_tag: '5', value: '[REDACTED_EMAIL_1]', press_enter: true }) }] } }]
            };
          }
        };
      }
      return {
        ok: true, status: 200,
        async json() {
          return {
            candidates: [{ content: { parts: [{ text: JSON.stringify({ thought: 'Done', action: 'finish', final_summary: 'done' }) }] } }]
          };
        }
      };
    };
    const engineVault = new AgentEngine();
    await engineVault.startTask({
      goal: complexGmailGoal,
      tabId: 306,
      provider: 'gemini',
      apiKey: 'fake',
      model: 'gemini-3.5-flash-lite',
      stepDelay: 10
    });
    const vDeadline = Date.now() + 4000;
    while (Date.now() < vDeadline && !localTypedValue) {
      await new Promise(r => setTimeout(r, 100));
    }
    assert(!capturedCloudBody.includes(ccEmail), 'Raw CC email NEVER leaves browser in cloud LLM request');
    assert(capturedCloudBody.includes('[REDACTED_EMAIL_1]'), 'Cloud LLM receives [REDACTED_EMAIL_1] token instead of raw email');
    assert(localTypedValue === ccEmail, `Local DOM actuator detokenizes and types exact CC email (got: ${localTypedValue})`);
    const hijackedToGoogleSearch = mock.calls.tabsUpdate.some(c => String(c.props?.url || '').includes('google.com/search'));
    assert(!hijackedToGoogleSearch, 'Typing with press_enter on mail.google.com does NOT hijack tab to google.com/search');
    await engineVault.stopTask('test done');

    // --- 9c. Multi-recipient + CC goal blocks Send until BOTH To recipients AND CC are entered ---
    const multiEmailGoal = 'open the gmail compose the mail as subject completed and context pluto working is getting enhanced to person bhuvan name mail in the recent select and [REDACTED_EMAIL_1] and cc to [REDACTED_EMAIL_2]';
    const multiPlan = TaskPlanner.decomposeGoal(multiEmailGoal, 'chrome://extensions/');
    const toM = multiPlan.find(m => m.type === 'gmail_recipient');
    const ccM = multiPlan.find(m => m.type === 'gmail_cc');
    assert(
      toM?.requiredRecipients?.includes('bhuvan') && toM?.requiredRecipients?.includes('[REDACTED_EMAIL_1]'),
      `gmail_recipient tracks BOTH bhuvan and [REDACTED_EMAIL_1] (got: ${JSON.stringify(toM?.requiredRecipients)})`
    );
    assert(
      ccM?.requiredCc?.includes('[REDACTED_EMAIL_2]'),
      `gmail_cc tracks [REDACTED_EMAIL_2] (got: ${JSON.stringify(ccM?.requiredCc)})`
    );
    const afterOneTo = TaskPlanner.updateMilestoneProgress(
      multiPlan,
      'https://mail.google.com/mail/u/0/#inbox?compose=new',
      [
        { step: 1, action: 'click', target_tag: '16', targetLabel: 'Compose', url: 'https://mail.google.com/mail/u/0/#inbox' },
        { step: 2, action: 'type', target_tag: '8', targetLabel: 'To recipients', value: '[REDACTED_EMAIL_1]', url: 'https://mail.google.com/mail/u/0/#inbox?compose=new' }
      ]
    );
    assert(afterOneTo.plan.find(m => m.type === 'gmail_recipient')?.status !== 'completed', 'gmail_recipient stays incomplete when only 1 of 2 To recipients entered');
    assert(afterOneTo.plan.find(m => m.type === 'gmail_cc')?.status !== 'completed', 'gmail_cc stays incomplete until CC token entered');

    // --- 9d. Gmail REPLY goal uses open_thread -> reply_open -> body (NOT Compose!) ---
    const replyGoal = 'can u reply to the gmail which have recnelty sent to bhuvan and chandra as context is reply check for sent one';
    const replyPlan = TaskPlanner.decomposeGoal(replyGoal, 'https://mail.google.com/mail/u/0/#sent');
    assert(!replyPlan.some(m => m.type === 'gmail_compose'), 'Gmail reply goal does NOT plan Open Compose Dialog');
    assert(replyPlan.some(m => m.type === 'gmail_open_thread' && m.wantsSent === true), 'Gmail reply goal plans opening thread in Sent');
    assert(replyPlan.some(m => m.type === 'gmail_reply_open'), 'Gmail reply goal plans clicking Reply / Reply all');

    const replyAfterThread = TaskPlanner.updateMilestoneProgress(
      replyPlan,
      'https://mail.google.com/mail/u/0/#sent/KtbxLxgBwfpVNzBBdRxRKnrVmQfpDMtVLq',
      [{ step: 1, action: 'click', target_tag: '12', targetLabel: 'To: Chandra completed', url: 'https://mail.google.com/mail/u/0/#sent' }]
    );
    assert(replyAfterThread.plan.find(m => m.type === 'gmail_open_thread')?.status === 'completed', 'gmail_open_thread completes on #sent/<threadId>');
    assert(replyAfterThread.plan.find(m => m.type === 'gmail_reply_open')?.status !== 'completed', 'gmail_reply_open stays incomplete until Reply clicked');

    const replyAfterClick = TaskPlanner.updateMilestoneProgress(
      replyAfterThread.plan,
      'https://mail.google.com/mail/u/0/#sent/KtbxLxgBwfpVNzBBdRxRKnrVmQfpDMtVLq',
      [
        { step: 1, action: 'click', target_tag: '12', targetLabel: 'To: Chandra completed', url: 'https://mail.google.com/mail/u/0/#sent' },
        { step: 2, action: 'click', target_tag: '20', targetLabel: 'Reply all', url: 'https://mail.google.com/mail/u/0/#sent/KtbxLxgBwfpVNzBBdRxRKnrVmQfpDMtVLq' }
      ]
    );
    assert(replyAfterClick.plan.find(m => m.type === 'gmail_reply_open')?.status === 'completed', 'gmail_reply_open completes after clicking Reply all');

    assert(replyAfterClick.plan.find(m => m.type === 'gmail_reply_open')?.status === 'completed', 'gmail_reply_open completes after clicking Reply all');

    // --- 10. YouTube "open youtube play despacito song" query extraction ---
    const { NLPEngine } = await import('../background/nlp-engine.js');
    assert(
      NLPEngine.extractSearchQuery('open youtube play despacito song') === 'despacito song',
      `Direct play query extracted cleanly (got: "${NLPEngine.extractSearchQuery('open youtube play despacito song')}")`
    );

    // --- 11. captureTabScreenshot retries transient "image readback failed" and degrades gracefully ---
    const origCapture = mock.chrome.tabs.captureVisibleTab;
    let captureAttempts = 0;
    mock.chrome.tabs.captureVisibleTab = async () => {
      captureAttempts++;
      if (captureAttempts === 1) throw new Error('Failed to capture tab: image readback failed');
      return 'data:image/jpeg;base64,/9j/OK';
    };
    const engineCap = new AgentEngine();
    engineCap.status = 'running';
    engineCap.abortController = new AbortController();
    const capOk = await engineCap.captureTabScreenshot(1, 2);
    assert(captureAttempts === 2 && capOk === 'data:image/jpeg;base64,/9j/OK', 'captureTabScreenshot retries and recovers from image readback failed');

    mock.chrome.tabs.captureVisibleTab = async () => {
      throw new Error('Failed to capture tab: image readback failed');
    };
    const capFallback = await engineCap.captureTabScreenshot(1, 1);
    assert(capFallback === null, 'captureTabScreenshot degrades to DOM-only (null) instead of crashing task');
    mock.chrome.tabs.captureVisibleTab = origCapture;

    // --- 12. Google Colab / Notebook planning & non-Search Google apps ---
    const colabPlan = TaskPlanner.decomposeGoal(
      'open google notebook and make a notebook and code there prime numbers in python and give explaination f prime numbers in the text',
      'chrome://extensions/'
    );
    assert(
      colabPlan[0]?.type === 'navigate' && colabPlan[0]?.targetUrl === 'https://colab.research.google.com/',
      `Google notebook goal navigates directly to Colab (got: ${colabPlan[0]?.targetUrl})`
    );
    assert(colabPlan.some(m => m.type === 'colab_create_notebook'), 'Colab plan includes colab_create_notebook');
    assert(colabPlan.some(m => m.type === 'colab_code_cell'), 'Colab plan includes colab_code_cell');
    assert(colabPlan.some(m => m.type === 'colab_text_cell'), 'Colab plan includes colab_text_cell when explanation requested');

    const colabAfterNew = TaskPlanner.updateMilestoneProgress(
      colabPlan,
      'https://colab.research.google.com/drive/1abc123',
      [{ step: 1, action: 'click', target_tag: '6', targetLabel: 'New notebook', url: 'https://colab.research.google.com/' }]
    );
    assert(colabAfterNew.plan.find(m => m.type === 'colab_create_notebook')?.status === 'completed', 'colab_create_notebook completes once notebook opens');
    assert(colabAfterNew.plan.find(m => m.type === 'colab_code_cell')?.status !== 'completed', 'colab_code_cell stays incomplete until code is typed');
    assert(colabAfterNew.plan.find(m => m.type === 'colab_text_cell')?.status !== 'completed', 'colab_text_cell stays incomplete until + Text is clicked and filled');
    const drivePlan = TaskPlanner.decomposeGoal('open google drive and open my folder', 'chrome://extensions/');
    assert(
      !drivePlan.some(m => m.type === 'search' && m.expectedUrl === 'google.com/search'),
      'Google Drive goal is NOT hijacked into Google Search plan'
    );

    // --- 13. dom-indexer querySelectorAllDeep pierces open Shadow DOM ---
    const diCode = fs.readFileSync(path.join(root, 'content/dom-indexer.js'), 'utf8');
    const shadowBtn = { tagName: 'BUTTON', id: 'new-notebook-btn' };
    const shadowRoot = { querySelectorAll: (sel) => (sel.includes('button') ? [shadowBtn] : []) };
    const hostEl = { tagName: 'COLAB-HOME', shadowRoot };
    const diSandbox = {
      window: { innerWidth: 1280, innerHeight: 800, scrollX: 0, scrollY: 0, pageXOffset: 0, pageYOffset: 0, __PLUTO__: {} },
      document: {
        querySelectorAll: (sel) => (sel === '*' ? [hostEl] : []),
        body: { appendChild() {} },
        createElement: () => ({ style: {}, appendChild() {}, remove() {} })
      },
      console
    };
    diSandbox.window.window = diSandbox.window;
    vm.runInNewContext(diCode, diSandbox);
    const deepFound = diSandbox.window.__AutoBrowserDOM.querySelectorAllDeep('button');
    assert(deepFound.includes(shadowBtn), 'dom-indexer querySelectorAllDeep finds buttons inside open Shadow DOM');

    // --- 14. sendCDPText preserves newlines & unescapes literal \\n for Monaco/Colab ---
    mock.resetCalls();
    const engineMono = new AgentEngine();
    engineMono.status = 'running';
    engineMono.abortController = new AbortController();
    await engineMono.sendCDPText(101, 'def is_prime(n):\\n    return True\\nprint(is_prime(7))', false, { preserveNewlines: true });
    const inserted = mock.calls.debuggerSendCommand.find(c => c.method === 'Input.insertText')?.params?.text || '';
    assert(
      inserted.includes('\n    return True\nprint(is_prime(7))'),
      `sendCDPText preserves real newlines & indentation for Monaco (got: ${JSON.stringify(inserted)})`
    );
    await engineMono.detachCDP(101);

    // --- 8. Non-navigation goal on chrome://extensions fails immediately on Step 1 (no pointless retry) ---
    mock.addTab({ id: 304, windowId: 1, url: 'chrome://extensions/', title: 'Extensions', active: true });
    const engineRestricted = new AgentEngine();
    const restrictedEvents = [];
    engineRestricted.subscribe(({ event }) => restrictedEvents.push(event));
    await engineRestricted.startTask({
      goal: 'click the toggle button on this page',
      tabId: 304,
      provider: 'gemini',
      apiKey: 'fake',
      model: 'gemini-3.5-flash-lite',
      stepDelay: 10
    });
    await new Promise(r => setTimeout(r, 300));
    assert(
      restrictedEvents.includes('task_error') && engineRestricted.stepCount === 1,
      `Restricted page with no navigate URL fails immediately at Step 1 (got step ${engineRestricted.stepCount})`
    );
    await engineRestricted.stopTask('test done');

  } finally {
    globalThis.fetch = origFetch;
    mock.uninstall();
  }

  console.log(`\nGoal 4 Summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
