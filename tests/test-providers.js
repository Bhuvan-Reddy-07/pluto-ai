/**
 * Goal 2 Tests: LLM Provider Layer
 * Tests: configured model honoring, MIME detection, AbortSignal wiring,
 * fault injection (401/404/429/timeout), strict JSON schema validation, no silent fallback.
 */

import { LLMProviderManager } from '../background/providers.js';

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
  console.log('  Goal 2: LLM Provider Layer & Fault-Injection Tests');
  console.log('=======================================================\n');

  const origFetch = globalThis.fetch;

  try {
    // --- 1. Gemini honors configured model & detects image/png MIME ---
    let capturedUrl = '';
    let capturedBody = null;
    globalThis.fetch = async (url, opts) => {
      capturedUrl = String(url);
      capturedBody = JSON.parse(opts.body);
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            candidates: [{
              content: {
                parts: [{ text: JSON.stringify({ thought: 'Click login', action: 'click', target_tag: '1' }) }]
              }
            }]
          };
        }
      };
    };

    const res = await LLMProviderManager.queryModel({
      provider: 'gemini',
      apiKey: 'test-key',
      model: 'gemini-3.5-flash-lite',
      goal: 'Click login',
      step: 1,
      history: [],
      url: 'https://example.com',
      title: 'Test',
      tags: [{ tag: '1', tagName: 'BUTTON', text: 'Login' }],
      imageBase64: 'data:image/png;base64,iVBORw0KGgo='
    });

    assert(capturedUrl.includes('models/gemini-3.5-flash-lite:generateContent'), `Gemini uses configured model (URL: ${capturedUrl.split('?')[0]})`);
    assert(
      capturedBody?.contents?.[0]?.parts?.[1]?.inlineData?.mimeType === 'image/png',
      `Gemini sends image/png MIME for PNG data URL (got: ${capturedBody?.contents?.[0]?.parts?.[1]?.inlineData?.mimeType})`
    );
    assert(res.action === 'click' && res.target_tag === '1', 'Gemini valid JSON action parsed cleanly');

    // --- 2. Gemini detects image/jpeg MIME correctly & honors model override ---
    await LLMProviderManager.queryModel({
      provider: 'gemini',
      apiKey: 'test-key',
      model: 'gemini-3.5-pro',
      goal: 'Click login',
      step: 1,
      history: [],
      url: 'https://example.com',
      title: 'Test',
      tags: [],
      imageBase64: 'data:image/jpeg;base64,/9j/4AAQ='
    });
    assert(capturedUrl.includes('models/gemini-3.5-pro:generateContent'), 'Gemini honors custom model override');
    assert(
      capturedBody?.contents?.[0]?.parts?.[1]?.inlineData?.mimeType === 'image/jpeg',
      'Gemini detects image/jpeg MIME from data URI'
    );

    // --- 3. Cloud API error (401/404) throws immediately; 429 retries then throws ---
    for (const status of [401, 404, 429]) {
      globalThis.fetch = async () => ({
        ok: false,
        status,
        async text() { return `HTTP ${status} failure`; }
      });

      let threw = false;
      let errMsg = '';
      try {
        await LLMProviderManager.queryModel({
          provider: 'gemini',
          apiKey: 'bad-key',
          model: 'gemini-3.5-flash-lite',
          goal: 'Search for puppies on youtube',
          step: 1,
          history: [],
          url: 'https://www.youtube.com',
          title: 'YouTube',
          tags: [{ tag: '1', name: 'search_query', tagName: 'INPUT' }],
          imageBase64: 'data:image/png;base64,AAAA',
          maxRetries: 0
        });
      } catch (err) {
        threw = true;
        errMsg = err.message;
      }
      assert(threw && errMsg.includes(String(status)), `Cloud error ${status} surfaces explicitly (no silent heuristic fallback)`);
    }

    // --- 3b. Transient 503 retries and recovers on next attempt ---
    let retryAttempts = 0;
    globalThis.fetch = async () => {
      retryAttempts++;
      if (retryAttempts === 1) {
        return { ok: false, status: 503, async text() { return 'UNAVAILABLE'; } };
      }
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            candidates: [{ content: { parts: [{ text: JSON.stringify({ thought: 'Recovered', action: 'click', target_tag: '2' }) }] } }]
          };
        }
      };
    };
    const recovered = await LLMProviderManager.queryModel({
      provider: 'gemini',
      apiKey: 'test-key',
      model: 'gemini-3.5-flash-lite',
      goal: 'Click compose',
      step: 1,
      history: [],
      url: 'https://mail.google.com',
      title: 'Gmail',
      tags: [],
      imageBase64: 'data:image/png;base64,AAAA',
      maxRetries: 1
    });
    assert(retryAttempts === 2 && recovered.action === 'click', 'Transient 503 retries automatically and succeeds on recovery');

    // --- 4. Malformed LLM response throws schema error instead of silent wait ---
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      async json() {
        return { candidates: [{ content: { parts: [{ text: 'Sorry I cannot help with that.' }] } }] };
      }
    });
    let schemaFailed = false;
    try {
      await LLMProviderManager.queryModel({
        provider: 'gemini',
        apiKey: 'test-key',
        model: 'gemini-3.5-flash-lite',
        goal: 'Click login',
        step: 1,
        history: [],
        url: 'https://example.com',
        title: 'Test',
        tags: [],
        imageBase64: 'data:image/png;base64,AAAA'
      });
    } catch {
      schemaFailed = true;
    }
    assert(schemaFailed, 'Non-JSON LLM response throws instead of silently returning wait');

    // --- 5. Missing action field rejected ---
    let badSchema = false;
    try {
      LLMProviderManager.parseJSONResponse('{"thought": "missing action field"}');
    } catch {
      badSchema = true;
    }
    assert(badSchema, 'JSON missing required action field is rejected');

    // --- 6. AbortSignal cancels in-flight fetch immediately ---
    const ac = new AbortController();
    let signalSeen = false;
    globalThis.fetch = async (url, opts) => {
      signalSeen = Boolean(opts?.signal);
      return new Promise((_, reject) => {
        if (opts.signal?.aborted) {
          reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
          return;
        }
        opts.signal?.addEventListener('abort', () => {
          reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        });
      });
    };

    const pending = LLMProviderManager.queryModel({
      provider: 'openai',
      apiKey: 'test-key',
      model: 'gpt-4o',
      goal: 'Click button',
      step: 1,
      history: [],
      url: 'https://example.com',
      title: 'Test',
      tags: [],
      imageBase64: 'data:image/png;base64,AAAA',
      signal: ac.signal
    });
    ac.abort();
    let abortedProperly = false;
    try {
      await pending;
    } catch (err) {
      abortedProperly = err.name === 'AbortError' || /abort/i.test(err.message);
    }
    assert(signalSeen && abortedProperly, 'AbortSignal is forwarded to fetch() and aborts OpenAI call');

    // --- 7. Explicit simulator mode still works ---
    const simRes = await LLMProviderManager.queryModel({
      provider: 'simulator',
      goal: 'search for cats on youtube',
      step: 1,
      history: [],
      url: 'https://www.youtube.com',
      title: 'YouTube',
      tags: [{ tag: '1', name: 'search_query', tagName: 'INPUT' }]
    });
    assert(simRes.action === 'type' && simRes.target_tag === '1', 'Explicit simulator mode still runs heuristicSimulator');

  } finally {
    globalThis.fetch = origFetch;
  }

  console.log(`\nGoal 2 Summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
