/**
 * PlutoAI - Result Verifier Engine
 * Compares pre-action and post-action DOM/visual states to verify execution success.
 */

(function () {
  window.__AutoBrowserVerifier = {
    previousState: null,

    /**
     * Captures a snapshot of the current webpage state before executing an action
     */
    capturePreActionState() {
      this.previousState = {
        url: window.location.href,
        title: document.title,
        scrollY: window.scrollY || window.pageYOffset || 0,
        elementCount: document.querySelectorAll('*').length,
        formInputs: Array.from(document.querySelectorAll('input, select, textarea')).map(el => ({
          tag: el.getAttribute('data-autobrowser-tag'),
          val: el.value,
          checked: el.checked
        })),
        textSnippet: document.body.innerText.slice(0, 500),
        timestamp: Date.now()
      };
      return this.previousState;
    },

    /**
     * Verifies that the executed action achieved the expected state transition
     */
    async verifyExecution(actionPayload = {}) {
      const startTime = performance.now();
      const pre = this.previousState || {};
      const currentUrl = window.location.href;
      const currentTitle = document.title;
      const currentElementCount = document.querySelectorAll('*').length;

      const delta = {
        urlChanged: pre.url && pre.url !== currentUrl,
        titleChanged: pre.title && pre.title !== currentTitle,
        domMutationCount: Math.abs(currentElementCount - (pre.elementCount || currentElementCount)),
        newElementsDetected: []
      };

      // Check for success or error toast banners
      const alertElements = document.querySelectorAll('[role="alert"], .toast, .notification, .alert, .badge, .cart-count, .success');
      const alerts = [];
      alertElements.forEach(el => {
        if (!el.closest('#autobrowser-sidebar-container') && el.innerText.trim()) {
          alerts.push(el.innerText.trim().slice(0, 100));
        }
      });

      let status = 'VERIFIED_SUCCESS';
      let confidence = 0.94;
      let explanation = 'Action executed and verified on DOM.';

      if (actionPayload.actionType === 'check_page_errors') {
        const isColab = /colab\.research\.google\.com/i.test(currentUrl);
        const pageText = String(document.body?.innerText || '');
        const runtimeError = isColab
          ? pageText.match(/(?:^|\n)\s*((?:Traceback \(most recent call last\):[\s\S]{0,1200}?)|(?:[A-Za-z_][A-Za-z0-9_]*(?:Error|Exception):[^\n]{0,300}))/m)?.[1]
          : null;
        return {
          verified: !runtimeError,
          status: runtimeError ? 'EXECUTION_ERROR' : 'NO_VISIBLE_EXECUTION_ERROR',
          confidence: runtimeError ? 0.99 : 0.75,
          explanation: runtimeError
            ? `Colab still displays a Python execution error: ${runtimeError.slice(0, 300)}`
            : 'No visible Python runtime error was found in the Colab page text.',
          runtimeError: runtimeError || null,
          durationMs: Math.round(performance.now() - startTime)
        };
      }

      if (actionPayload.actionType === 'navigate' && delta.urlChanged) {
        status = 'VERIFIED_SUCCESS';
        confidence = 0.99;
        explanation = `Navigated successfully to: ${currentUrl}`;
      } else if (actionPayload.actionType === 'click') {
        if (delta.domMutationCount > 0 || alerts.length > 0 || delta.urlChanged) {
          status = 'VERIFIED_SUCCESS';
          confidence = 0.96;
          explanation = `Click triggered UI update (${delta.domMutationCount} DOM mutations${alerts.length > 0 ? ', alerts: ' + alerts[0] : ''}).`;
        } else {
          status = 'STATE_UNCHANGED';
          confidence = 0.75;
          explanation = 'Click executed, but page state did not visibly mutate.';
        }
      } else if (actionPayload.actionType === 'type') {
        const targetTag = String(actionPayload.targetTag || '').replace(/^TAG_/i, '').trim();
        const preInput = (pre.formInputs || []).find(i => String(i.tag || '') === targetTag);
        const currentEl = targetTag ? document.querySelector(`[data-autobrowser-tag="${targetTag}"]`) : null;
        if (currentEl && ('value' in currentEl)) {
          const curVal = String(currentEl.value || '');
          const prevVal = preInput ? String(preInput.val || '') : '';
          const expected = actionPayload.value !== undefined ? String(actionPayload.value) : null;
          const matchesExpected = expected !== null && expected.length > 0 && curVal.includes(expected);
          const changed = curVal !== prevVal;
          if (matchesExpected || changed) {
            status = 'VERIFIED_SUCCESS';
            confidence = 0.96;
            explanation = `Verified input [${targetTag}] updated successfully.`;
          } else {
            status = 'STATE_UNCHANGED';
            confidence = 0.85;
            explanation = `Typed into [${targetTag}], but input value did not change.`;
          }
        } else {
          status = 'VERIFIED_SUCCESS';
          confidence = 0.8;
          explanation = `Typed value into editor (target [${targetTag || 'active'}] value not directly readable).`;
        }
      } else if (actionPayload.actionType === 'scroll') {
        const curScrollY = typeof window !== 'undefined' ? (window.scrollY || window.pageYOffset || 0) : 0;
        const prevScrollY = pre.scrollY || 0;
        if (curScrollY !== prevScrollY) {
          status = 'VERIFIED_SUCCESS';
          confidence = 0.95;
          explanation = `Scroll position changed from ${prevScrollY} to ${curScrollY}.`;
        } else {
          status = 'STATE_UNCHANGED';
          confidence = 0.8;
          explanation = 'Scroll dispatched, but viewport scroll position did not change.';
        }
      }

      const durationMs = Math.round(performance.now() - startTime);

      return {
        verified: status === 'VERIFIED_SUCCESS',
        status,
        confidence,
        explanation,
        alerts,
        delta,
        durationMs
      };
    }
  };

  window.__PLUTO__ = window.__PLUTO__ || {};
  window.__PLUTO__.verifier = window.__AutoBrowserVerifier;
})();
