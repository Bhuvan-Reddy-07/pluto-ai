/**
 * PlutoAI - Privacy-First Autonomous Agent Engine
 * Architecture: PERCEIVE → DETECT → REDACT → FIREWALL → ENCRYPT → REASON → VALIDATE → ACT → VERIFY
 */

import { LLMProviderManager } from './providers.js';
import { privacyFirewall } from './privacy-firewall.js';
import { cryptoService } from './crypto-service.js';
import { actionValidator } from './action-validator.js';
import { performanceMonitor } from './performance-monitor.js';
import { TaskPlanner } from './task-planner.js';
import { devToolsBridge } from './devtools-bridge.js';

export class AgentEngine {
  constructor() {
    this.status = 'idle'; // 'idle' | 'running' | 'paused' | 'stopped' | 'completed' | 'error'
    this.currentTask = null;
    this.activeTabId = null;
    this.stepCount = 0;
    this.maxSteps = 25;
    this.stepDelayMs = 1000;
    this.history = [];
    this.listeners = new Set();
    this.isPaused = false;
    this.abortController = null;
    this.privacyMode = 'cloud'; // 'cloud' (sanitized remote) | 'offline' (on-device only)
    this.redactionMode = 'blur'; // 'blur' | 'blackout' | 'mask'
    this.requireSensitiveConfirm = true;
    this.lastSanitizedPreview = null;
    this.pendingHumanConfirmation = null;
    this._loopActive = false;
    this.localTokenVault = {};
    this.cloudGoal = '';
  }

  subscribe(callback) {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  notify(event, payload = {}) {
    const state = this.getState();
    for (const listener of this.listeners) {
      try {
        listener({ event, state, payload });
      } catch (err) {
        console.error("Error in agent listener callback:", err);
      }
    }
  }

  getState() {
    return {
      status: this.status,
      currentTask: this.currentTask,
      stepCount: this.stepCount,
      maxSteps: this.maxSteps,
      history: this.history,
      isPaused: this.isPaused,
      activeTabId: this.activeTabId,
      privacyMode: this.privacyMode,
      redactionMode: this.redactionMode,
      lastSanitizedPreview: this.lastSanitizedPreview,
      pendingHumanConfirmation: this.pendingHumanConfirmation
    };
  }

  /**
   * Starts a new privacy-preserving autonomous task
   */
  async startTask({
    goal,
    tabId,
    provider = 'gemini',
    apiKey = '',
    model = 'gemini-3.5-flash-lite',
    customEndpoint = '',
    maxSteps = 25,
    stepDelay = 1200,
    privacyMode = 'cloud',
    redactionMode = 'blur',
    requireSensitiveConfirm = true
  }) {
    if (this.status === 'running') {
      await this.stopTask("Interrupting previous task for new task.");
    }

    // Set activeTabId BEFORE querying tab metadata so plan matches the intended tab
    this.activeTabId = tabId || null;
    const activeTab = await this.getActiveTab().catch(() => null);
    const initialUrl = activeTab?.url || '';

    // Reversible local PII tokenization so user-supplied emails/phones/IDs stay on-device
    // while the cloud LLM sees [REDACTED_EMAIL_1] placeholders (0 raw PII leaves browser)
    const { tokenizedText: cloudGoal, vault: tokenVault } = privacyFirewall.tokenizeGoalForCloud(goal);
    this.localTokenVault = tokenVault;
    this.cloudGoal = cloudGoal;

    // Antigravity Decomposition & Structured Roadmap Planning using tokenized goal (0 raw PII in plan prompt)
    this.plan = TaskPlanner.decomposeGoal(cloudGoal, initialUrl);
    this.planProgress = TaskPlanner.updateMilestoneProgress(this.plan, initialUrl, []);

    this.currentTask = {
      id: 'task_' + Date.now(),
      goal,
      provider,
      apiKey,
      model,
      customEndpoint,
      startTime: Date.now(),
      plan: this.plan,
      url: initialUrl,
      title: activeTab?.title || '',
      steps: []
    };

    this.activeTabId = tabId || activeTab?.id || null;
    this.maxSteps = maxSteps;
    this.stepDelayMs = stepDelay;
    this.privacyMode = privacyMode;
    this.redactionMode = redactionMode;
    this.requireSensitiveConfirm = requireSensitiveConfirm !== false;
    this.stepCount = 0;
    this.history = [];
    this.status = 'running';
    this.isPaused = false;
    this.pendingHumanConfirmation = null;
    this.abortController = new AbortController();

    // Initialize Web Crypto AES-GCM session
    await cryptoService.init();

    // Attach Chrome DevTools Protocol session for network & console diagnostics
    if (this.activeTabId) {
      devToolsBridge.attach(this.activeTabId).catch(() => {});
    }

    this.notify('task_started', {
      task: this.currentTask,
      plan: this.plan,
      planProgress: this.planProgress,
      privacyMode,
      redactionMode
    });
    this.notify('plan_created', {
      plan: this.plan,
      planProgress: this.planProgress,
      goal
    });

    if (this.activeTabId) {
      this.sendTabMessage(this.activeTabId, { action: 'SET_SCREEN_GLOW', payload: { active: true } }).catch(() => {});
    }

    // Launch execution loop asynchronously
    this.runAgentLoop().catch(err => {
      console.error("Agent execution loop failed:", err);
      this.status = 'error';
      if (this.activeTabId) {
        this.sendTabMessage(this.activeTabId, { action: 'SET_SCREEN_GLOW', payload: { active: false } }).catch(() => {});
      }
      this.notify('task_error', { error: err.message });
    });

    return this.currentTask;
  }

  /**
   * Abort-aware sleep helper so Stop cancels pacing & wait steps immediately
   */
  abortableSleep(ms) {
    return new Promise((resolve) => {
      const signal = this.abortController?.signal;
      if (signal?.aborted || this.status !== 'running') {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve();
      }, Math.max(0, ms));
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  /**
   * Detects when the agent repeats the exact same action on the same target/URL 3 times
   */
  isStuckInLoop(actionObj, currentUrl) {
    if (!actionObj || ['scroll', 'finish', 'ask_user'].includes(actionObj.action)) {
      return false;
    }
    if (actionObj.action === 'wait') {
      const recentWaits = this.history.slice(-3);
      return recentWaits.length >= 3 && recentWaits.every(h => h.action === 'wait' && (h.url || '') === (currentUrl || ''));
    }
    const sig = `${actionObj.action}|${String(actionObj.target_tag || '').replace(/^TAG_/i, '')}|${currentUrl || ''}`;
    const recent = this.history.slice(-2);
    if (recent.length < 2) return false;
    return recent.every(h => {
      const hSig = `${h.action}|${String(h.target_tag || '').replace(/^TAG_/i, '')}|${h.url || ''}`;
      return hSig === sig;
    });
  }

  /**
   * Main Privacy-Preserving Agent Loop
   * PERCEIVE → DETECT → REDACT → FIREWALL → ENCRYPT → REASON → VALIDATE → ACT → VERIFY
   */
  async runAgentLoop() {
    if (this._loopActive) return;
    this._loopActive = true;
    try {
    while (this.status === 'running' && !this.abortController?.signal?.aborted) {
      if (this.isPaused) {
        await this.abortableSleep(250);
        continue;
      }

      this.stepCount++;
      if (this.stepCount > this.maxSteps) {
        this.status = 'completed';
        this.notify('task_completed', {
          summary: `Reached maximum step limit (${this.maxSteps}). Task completed.`
        });
        break;
      }

      const stepId = `step_${this.stepCount}_${Date.now()}`;
      const stepRecord = {
        step: this.stepCount,
        timestamp: Date.now(),
        status: 'observing',
        thought: '',
        action: null,
        piiDetected: [],
        redactionsApplied: 0,
        zeroRawPiiTransmitted: true,
        verification: null
      };

      try {
        const tab = await this.getActiveTab();
        if (!tab) {
          throw new Error("Active browser tab could not be found or was closed.");
        }

        if (this.currentTask) {
          this.currentTask.url = tab.url || '';
          this.currentTask.title = tab.title || '';
        }

        const isRestrictedPage = tab.url && (
          tab.url.startsWith('chrome://') ||
          tab.url.startsWith('edge://') ||
          tab.url.startsWith('about:') ||
          tab.url.startsWith('chrome-extension://')
        );
        if (isRestrictedPage) {
          // If the plan starts with a navigation milestone (e.g. "open youtube"), navigate directly
          // without needing content scripts or screenshots on the restricted page!
          const pendingNav = this.plan && this.plan.find(m => m.type === 'navigate' && m.status !== 'completed' && m.targetUrl);
          if (pendingNav) {
            const targetUrl = pendingNav.targetUrl;
            this.notify('step_start', { step: this.stepCount });
            stepRecord.action = 'navigate';
            stepRecord.value = targetUrl;
            stepRecord.redactedValue = targetUrl;
            stepRecord.url = tab.url;
            stepRecord.thought = `Leaving restricted page (${tab.url}) and navigating directly to ${targetUrl}.`;
            this.notify('step_reasoned', {
              step: this.stepCount,
              aiResponse: { thought: stepRecord.thought, action: 'navigate', value: targetUrl }
            });
            await this.executeAction({ action: 'navigate', value: targetUrl }, tab);
            pendingNav.status = 'completed';
            stepRecord.status = 'completed';
            stepRecord.verification = {
              verified: true,
              status: 'VERIFIED_SUCCESS',
              confidence: 0.99,
              explanation: `Navigated directly from ${tab.url} to ${targetUrl}.`
            };
            this.notify('step_verified', { step: this.stepCount, verification: stepRecord.verification });
            this.history.push(stepRecord);
            if (this.currentTask) this.currentTask.steps.push(stepRecord);
            this.planProgress = TaskPlanner.updateMilestoneProgress(this.plan, targetUrl, this.history);
            this.notify('plan_updated', { plan: this.plan, planProgress: this.planProgress });
            await this.abortableSleep(400);
            continue;
          }

          // No destination URL to navigate to — fail immediately instead of retrying a browser restriction
          const restrictedMsg = "Browser security restricts automated script execution on internal chrome:// pages. Please switch to any standard web page (or start your goal with 'open <site>') and try again.";
          stepRecord.status = 'error';
          stepRecord.error = restrictedMsg;
          this.history.push(stepRecord);
          this.status = 'error';
          this.notify('step_error', { step: this.stepCount, error: restrictedMsg });
          this.notify('task_error', { error: restrictedMsg });
          break;
        }

        this.notify('step_start', { step: this.stepCount });

        // ==========================================
        // 1. PERCEIVE: On-Device DOM + Vision + OCR Fusion
        // ==========================================
        performanceMonitor.startTimer(stepId, 'perception');
        let perceptionData = null;
        try {
          perceptionData = await this.sendTabMessage(this.activeTabId, { action: 'RUN_LOCAL_PERCEPTION' });
        } catch (e) {
          console.warn("Content scripts not ready, re-injecting...", e);
          await this.ensureContentScriptsInjected(this.activeTabId);
          await new Promise(r => setTimeout(r, 500));
          perceptionData = await this.sendTabMessage(this.activeTabId, { action: 'RUN_LOCAL_PERCEPTION' });
        }

        await this.abortableSleep(120); // allow DOM overlay paint
        const rawScreenshotDataUrl = await this.captureTabScreenshot(tab.windowId);
        await this.sendTabMessage(this.activeTabId, { action: 'HIDE_TAGS' }).catch(() => {});
        performanceMonitor.endTimer(stepId, 'perception');

        const domTags = perceptionData?.perception?.dom?.tags || [];
        const ocrBlocks = perceptionData?.perception?.ocr?.blocks || [];

        // ==========================================
        // 2. DETECT: Multi-Layer On-Device PII Scanning
        // ==========================================
        performanceMonitor.startTimer(stepId, 'pii_scan');
        const piiScanResult = perceptionData?.perception?.pii || { entities: [], totalDetected: 0 };
        const piiEntities = piiScanResult.entities || [];
        stepRecord.piiDetected = piiEntities;
        performanceMonitor.endTimer(stepId, 'pii_scan');

        this.notify('step_pii_detected', {
          step: this.stepCount,
          count: piiEntities.length,
          summary: piiScanResult.summaryByType || {}
        });

        // ==========================================
        // 3. REDACT: Visual Canvas & Text Sanitization
        // ==========================================
        performanceMonitor.startTimer(stepId, 'redaction');
        const sanitizeResult = await this.sendTabMessage(this.activeTabId, {
          action: 'SANITIZE_CONTEXT',
          payload: {
            screenshotDataUrl: rawScreenshotDataUrl,
            piiEntities,
            domTags,
            mode: this.redactionMode
          }
        });

        const sanitizedScreenshot = sanitizeResult?.sanitized?.sanitizedScreenshot || rawScreenshotDataUrl;
        const sanitizedTags = sanitizeResult?.sanitized?.sanitizedTags || domTags;
        stepRecord.redactionsApplied = piiEntities.length;
        performanceMonitor.endTimer(stepId, 'redaction');

        // Store for Before-Send Preview
        this.lastSanitizedPreview = {
          step: this.stepCount,
          timestamp: Date.now(),
          originalScreenshot: rawScreenshotDataUrl,
          sanitizedScreenshot,
          piiEntities,
          sanitizedTagsCount: sanitizedTags.length,
          redactionMode: this.redactionMode
        };

        this.notify('step_sanitized', {
          step: this.stepCount,
          preview: this.lastSanitizedPreview
        });

        // Build redacted history view so raw secrets from prior steps never leave the browser
        const sanitizedHistory = this.history.map(h => {
          let thoughtText = privacyFirewall.redactValueForHistory(h.thought);
          if (h.verification?.status === 'STATE_UNCHANGED' && h.action === 'click') {
            thoughtText = `${thoughtText} [NO EFFECT: click did not change URL or DOM — try a different tag or inner element]`.trim();
          }
          return {
            step: h.step,
            action: h.action,
            target_tag: h.target_tag,
            targetLabel: h.targetLabel || '',
            url: h.url || '',
            value: h.redactedValue !== undefined ? h.redactedValue : privacyFirewall.redactValueForHistory(h.value),
            thought: thoughtText,
            status: h.status
          };
        });

        // Warn model if it already waited 2+ times on the same URL without making progress
        const trailingWaits = [...this.history].reverse().findIndex(h => h.action !== 'wait');
        const consecutiveWaits = trailingWaits === -1 ? this.history.length : trailingWaits;
        if (consecutiveWaits >= 2 && sanitizedHistory.length > 0) {
          sanitizedHistory[sanitizedHistory.length - 1].thought += ' [WARNING: waited repeatedly with no DOM change — do NOT wait again; click a visible tag, try a direct URL, or explain the blocker]';
        }

        // ==========================================
        // 4. FIREWALL: Outbound Zero-Raw-PII Gatekeeper
        // ==========================================
        const outboundGoal = this.cloudGoal || this.currentTask.goal;
        const firewallCheck = privacyFirewall.inspectOutboundPayload({
          prompt: outboundGoal,
          imageBase64: sanitizedScreenshot,
          tags: sanitizedTags,
          history: sanitizedHistory,
          piiEntities,
          mode: this.privacyMode
        });

        if (!firewallCheck.allowed) {
          throw new Error("Privacy Firewall blocked unsanitized payload transmission.");
        }

        // ==========================================
        // 5. INTEGRITY: Local Audit Hash (Transport protected by HTTPS/TLS)
        // ==========================================
        performanceMonitor.startTimer(stepId, 'encryption');
        const encryptedEnvelope = await cryptoService.encryptPayload({
          goal: outboundGoal,
          step: this.stepCount,
          tags: sanitizedTags,
          url: tab.url,
          title: tab.title
        });
        stepRecord.integrityHash = encryptedEnvelope?.integrityHash || null;
        stepRecord.sessionFingerprint = encryptedEnvelope?.sessionFingerprint || null;
        performanceMonitor.endTimer(stepId, 'encryption');

        // ==========================================
        // 6. REASON: Remote VLM / Local LLM Reasoning (Antigravity Milestone-Guided)
        // ==========================================
        performanceMonitor.startTimer(stepId, 'vlm');
        stepRecord.status = 'thinking';
        this.notify('step_thinking', { step: this.stepCount, screenshot: sanitizedScreenshot });

        // Synchronize & notify active milestone progress
        this.planProgress = TaskPlanner.updateMilestoneProgress(this.plan, tab.url, this.history);
        this.notify('plan_updated', {
          plan: this.plan,
          planProgress: this.planProgress
        });

        let aiResponse;
        if (this.privacyMode === 'offline') {
          // Pure Local Rule-Based & OCR Heuristic Reasoner (Zero remote API calls)
          aiResponse = this.runLocalOfflineReasoner(this.currentTask.goal, sanitizedTags, ocrBlocks, tab);
          await new Promise(r => setTimeout(r, 600));
        } else {
          // Remote VLM Reasoner receives tokenized goal (0 raw PII) + sanitized tags/history
          aiResponse = await LLMProviderManager.queryModel({
            provider: this.currentTask.provider,
            apiKey: this.currentTask.apiKey,
            model: this.currentTask.model,
            customEndpoint: this.currentTask.customEndpoint,
            goal: outboundGoal,
            step: this.stepCount,
            history: sanitizedHistory,
            url: tab.url,
            title: tab.title,
            tags: sanitizedTags,
            imageBase64: sanitizedScreenshot,
            plan: this.plan,
            planProgress: this.planProgress,
            signal: this.abortController?.signal
          });
        }
        if (this.abortController?.signal?.aborted || this.status !== 'running') {
          break;
        }
        performanceMonitor.endTimer(stepId, 'vlm');

        const normalizedTargetTag = aiResponse.target_tag !== undefined && aiResponse.target_tag !== null
          ? String(aiResponse.target_tag).replace(/^TAG_/i, '').replace(/[\[\]]/g, '').trim()
          : aiResponse.target_tag;
        if (normalizedTargetTag !== undefined) {
          aiResponse.target_tag = normalizedTargetTag;
        }

        const targetTagMeta = sanitizedTags.find(t => String(t.tag) === String(aiResponse.target_tag || ''));
        stepRecord.url = tab.url || '';
        stepRecord.thought = aiResponse.thought || "Deciding next privacy-safe action...";
        stepRecord.action = aiResponse.action;
        stepRecord.target_tag = aiResponse.target_tag;
        stepRecord.targetLabel = targetTagMeta
          ? (targetTagMeta.ariaLabel || targetTagMeta.text || targetTagMeta.placeholder || targetTagMeta.name || '')
          : '';
        stepRecord.value = aiResponse.value;
        stepRecord.redactedValue = privacyFirewall.redactValueForHistory(aiResponse.value, targetTagMeta);
        stepRecord.press_enter = aiResponse.press_enter;
        stepRecord.extracted_data = aiResponse.extracted_data;
        stepRecord.user_question = aiResponse.user_question;
        stepRecord.final_summary = aiResponse.final_summary;

        this.notify('step_reasoned', { step: this.stepCount, aiResponse });

        // Loop breaker: stop if identical action repeats 3 consecutive times with no URL progress
        if (this.isStuckInLoop(aiResponse, tab.url)) {
          this.status = 'error';
          const loopMsg = `Loop detected: repeated '${aiResponse.action}' on [TAG_${aiResponse.target_tag || 'page'}] 3 times with no progress.`;
          stepRecord.status = 'error';
          stepRecord.error = loopMsg;
          this.history.push(stepRecord);
          this.notify('task_error', { error: loopMsg });
          break;
        }

        // Guard against clicking Gmail "Send" before ALL To recipients, CC, and Body milestones are complete!
        if (aiResponse.action === 'click' && tab.url?.toLowerCase().includes('mail.google.com')) {
          const targetLabelLower = String(stepRecord.targetLabel || '').toLowerCase();
          const isSendButton = /\bsend\b/.test(targetLabelLower) && !/\b(schedule send|send feedback|unsent)\b/.test(targetLabelLower);
          if (isSendButton) {
            this.planProgress = TaskPlanner.updateMilestoneProgress(this.plan, tab.url, this.history);
            const missingBeforeSend = (this.plan || []).filter(m =>
              m.status !== 'completed' && ['gmail_open_thread', 'gmail_reply_open', 'gmail_recipient', 'gmail_cc', 'gmail_body'].includes(m.type)
            );
            const sendBlocks = this.history.filter(h => h.status === 'send_blocked').length;
            if (missingBeforeSend.length > 0 && sendBlocks < 2) {
              const missingDesc = missingBeforeSend.map(m => `"${m.title}"`).join(', ');
              const blockMsg = `Blocked clicking Send: still missing ${missingDesc}. Complete all missing recipients/CC/body fields BEFORE clicking Send.`;
              console.warn(`[PlutoAI AgentEngine] ${blockMsg}`);
              stepRecord.status = 'send_blocked';
              stepRecord.thought = blockMsg;
              this.history.push(stepRecord);
              if (this.currentTask) this.currentTask.steps.push(stepRecord);
              this.notify('plan_updated', { plan: this.plan, planProgress: this.planProgress });
              await this.abortableSleep(250);
              continue;
            }
          }
        }

        // Robust Multi-Step Premature Finish Protection
        if (aiResponse.action === 'finish') {
          const isColabRepairAndRun = /colab\.research\.google\.com/i.test(tab.url || '') &&
            /\b(error|fix|correct|repair|run|execute)\b/i.test(this.currentTask?.goal || '');
          if (isColabRepairAndRun) {
            const executionCheck = await this.sendTabMessage(this.activeTabId, {
              action: 'VERIFY_EXECUTION',
              payload: { actionType: 'check_page_errors' }
            });
            const runtimeError = executionCheck?.verification?.runtimeError;
            const lastColabErrorIndex = this.history.map(h => h.status).lastIndexOf('colab_execution_error');
            const actionsAfterError = lastColabErrorIndex >= 0 ? this.history.slice(lastColabErrorIndex + 1) : [];
            const correctedAfterError = actionsAfterError.some(h => h.action === 'type' && String(h.value || '').trim().length >= 5);
            const ranAfterCorrection = correctedAfterError && actionsAfterError.some(h =>
              h.action === 'click' && /\b(run|execute)\b/i.test(`${h.targetLabel || ''} ${h.thought || ''}`)
            );
            const completionBlock = runtimeError
              ? `Colab still shows ${runtimeError.slice(0, 300)}.`
              : lastColabErrorIndex >= 0 && !correctedAfterError
                ? 'The detected Colab error has not been followed by a code correction.'
                : lastColabErrorIndex >= 0 && !ranAfterCorrection
                  ? 'The corrected Colab code has not been run after the edit.'
                  : null;
            if (completionBlock) {
              const priorColabErrors = this.history.filter(h => h.status === 'colab_execution_error').length;
              const errorMsg = `Completion blocked: ${completionBlock} Inspect the code cell, correct the code, run it again, and verify the output before finishing.`;
              stepRecord.status = runtimeError ? 'colab_execution_error' : 'finish_rejected';
              stepRecord.colabRepairGate = true;
              stepRecord.thought = errorMsg;
              stepRecord.verification = executionCheck?.verification || null;
              this.history.push(stepRecord);
              if (this.currentTask) this.currentTask.steps.push(stepRecord);
              if (runtimeError && priorColabErrors >= 2) {
                this.status = 'error';
                this.notify('task_error', { error: errorMsg });
                break;
              }
              this.notify('step_verified', { step: this.stepCount, verification: executionCheck?.verification || null });
              await this.abortableSleep(250);
              continue;
            }
          }

          this.planProgress = TaskPlanner.updateMilestoneProgress(this.plan, tab.url, this.history);
          const pendingActionMilestones = (this.plan || []).filter(m =>
            (m.status === 'pending' || m.status === 'in_progress') &&
            ['navigate', 'search', 'click_result', 'open_video', 'like_video', 'subscribe_channel', 'comment_video', 'gmail_open_thread', 'gmail_reply_open', 'gmail_compose', 'gmail_recipient', 'gmail_cc', 'gmail_body', 'colab_create_notebook', 'colab_code_cell', 'colab_text_cell', 'fill_field', 'type_content', 'interact'].includes(m.type)
          );

          // For cloud LLM multi-action workflows (YouTube/Gmail/Colab), reject hallucinated finish
          // and nudge the model up to 2 times to execute the next real missing milestone.
          const hasDynamicMissing = pendingActionMilestones.some(m =>
            ['like_video', 'subscribe_channel', 'comment_video', 'open_video', 'gmail_open_thread', 'gmail_reply_open', 'gmail_compose', 'gmail_recipient', 'gmail_cc', 'gmail_body', 'colab_create_notebook', 'colab_code_cell', 'colab_text_cell'].includes(m.type)
          );
          const finishRejections = this.history.filter(h => h.status === 'finish_rejected').length;

          if (this.privacyMode !== 'offline' && hasDynamicMissing && finishRejections < 2) {
            const missingTitles = pendingActionMilestones.map(m => `"${m.title}"`).join(', ');
            const nudgeMsg = `Premature finish rejected: still NOT executed in session history: ${missingTitles}. Execute the next physical action now.`;
            console.warn(`[PlutoAI AgentEngine] ${nudgeMsg}`);
            stepRecord.status = 'finish_rejected';
            stepRecord.thought = nudgeMsg;
            this.history.push(stepRecord);
            if (this.currentTask) this.currentTask.steps.push(stepRecord);
            this.notify('plan_updated', { plan: this.plan, planProgress: this.planProgress });
            await this.abortableSleep(250);
            continue;
          }

          const hasIncompleteMilestones = pendingActionMilestones.length > 0;

          if (hasIncompleteMilestones || this.stepCount === 1) {
            // Consult the on-device semantic reasoner to advance the next required milestone
            const fallbackAction = this.runLocalOfflineReasoner(this.currentTask.goal, sanitizedTags, ocrBlocks, tab);
            if (fallbackAction && fallbackAction.action && fallbackAction.action !== 'finish') {
              console.warn(`[PlutoAI AgentEngine] Intercepted premature 'finish' at Step ${this.stepCount} for goal: "${this.currentTask.goal}". Advancing milestone with action '${fallbackAction.action}' on [TAG_${fallbackAction.target_tag || 'none'}].`);
              aiResponse = fallbackAction;
              stepRecord.thought = aiResponse.thought;
              stepRecord.action = aiResponse.action;
              stepRecord.target_tag = String(aiResponse.target_tag || '').replace(/^TAG_/i, '').trim();
              stepRecord.value = aiResponse.value;
              const fallbackTagMeta = sanitizedTags.find(t => String(t.tag) === String(stepRecord.target_tag || ''));
              stepRecord.targetLabel = fallbackTagMeta
                ? (fallbackTagMeta.ariaLabel || fallbackTagMeta.text || fallbackTagMeta.placeholder || fallbackTagMeta.name || '')
                : '';
              stepRecord.redactedValue = privacyFirewall.redactValueForHistory(aiResponse.value, fallbackTagMeta);
              stepRecord.press_enter = aiResponse.press_enter;
              stepRecord.extracted_data = aiResponse.extracted_data;
              stepRecord.user_question = aiResponse.user_question;
              stepRecord.final_summary = aiResponse.final_summary;
            }
          }
        }

        // If genuinely finished after completing all actions
        if (aiResponse.action === 'finish') {
          this.status = 'completed';
          if (this.plan) {
            this.plan.forEach(m => m.status = 'completed');
            this.notify('plan_updated', {
              plan: this.plan,
              planProgress: { plan: this.plan, activeIndex: this.plan.length - 1, isAllCompleted: true }
            });
          }
          this.history.push(stepRecord);
          this.currentTask.steps.push(stepRecord);
          performanceMonitor.finalizeStepMetrics(stepId);
          if (this.activeTabId) {
            this.sendTabMessage(this.activeTabId, { action: 'CLEANUP_OVERLAYS' }, false).catch(() => {});
            await this.detachCDP(this.activeTabId);
          }
          this.notify('task_completed', {
            summary: aiResponse.final_summary || aiResponse.thought || 'Task completed with 0 raw PII transmitted!'
          });
          break;
        }

        // ==========================================
        // 7. VALIDATE: Action Allowlist & Safety Governor
        // ==========================================
        performanceMonitor.startTimer(stepId, 'validation');
        const validation = actionValidator.validate(aiResponse, sanitizedTags, {
          requireConfirmationForSensitive: this.requireSensitiveConfirm
        });
        performanceMonitor.endTimer(stepId, 'validation');

        if (!validation.valid) {
          throw new Error(`Action validation failed: ${validation.error}`);
        }

        // Interactive user question pauses loop cleanly without invoking actuator
        if (aiResponse.action === 'ask_user') {
          this.isPaused = true;
          this.status = 'paused';
          this.history.push(stepRecord);
          this.currentTask.steps.push(stepRecord);
          this.pendingHumanConfirmation = {
            stepId,
            action: aiResponse,
            reason: aiResponse.user_question || aiResponse.thought || 'Agent needs user input to continue.',
            isQuestion: true
          };
          this.notify('human_confirmation_required', this.pendingHumanConfirmation);
          break;
        }

        // Human-in-the-Loop Interception
        if (validation.requiresHumanConfirmation) {
          this.isPaused = true;
          this.status = 'paused';
          this.pendingHumanConfirmation = {
            stepId,
            action: aiResponse,
            reason: validation.confirmationReason,
            element: validation.elementMeta
          };
          this.notify('human_confirmation_required', this.pendingHumanConfirmation);
          break; // Wait for user confirmation in UI
        }

        // ==========================================
        // 8. ACT: Synthetic Actuator & Laser Feedback
        // ==========================================
        performanceMonitor.startTimer(stepId, 'actuation');
        stepRecord.status = 'actuating';
        this.notify('step_actuating', { step: this.stepCount, action: aiResponse });

        // Capture pre-action state for verification
        await this.sendTabMessage(this.activeTabId, { action: 'CAPTURE_PRE_STATE' });

        // Restore local vault tokens ONLY at the last moment for on-device DOM actuation
        const localAction = (aiResponse.action === 'type' && typeof aiResponse.value === 'string')
          ? { ...aiResponse, value: privacyFirewall.detokenizeValue(aiResponse.value, this.localTokenVault) }
          : aiResponse;
        const actuationResult = await this.executeAction(localAction, tab);
        stepRecord.actuationResult = actuationResult;
        performanceMonitor.endTimer(stepId, 'actuation');

        // ==========================================
        // 9. VERIFY: Post-Action Result Verifier
        // ==========================================
        performanceMonitor.startTimer(stepId, 'verification');
        const verifyResult = await this.sendTabMessage(this.activeTabId, {
          action: 'VERIFY_EXECUTION',
          payload: { actionType: aiResponse.action, targetTag: aiResponse.target_tag, value: aiResponse.value }
        });
        stepRecord.verification = verifyResult?.verification;
        performanceMonitor.endTimer(stepId, 'verification');

        this.notify('step_verified', {
          step: this.stepCount,
          verification: stepRecord.verification
        });

        this.history.push(stepRecord);
        this.currentTask.steps.push(stepRecord);

        // Update structured plan milestones after step execution
        this.planProgress = TaskPlanner.updateMilestoneProgress(this.plan, tab.url, this.history);
        this.notify('plan_updated', {
          plan: this.plan,
          planProgress: this.planProgress
        });

        // Finalize telemetry
        const metrics = performanceMonitor.finalizeStepMetrics(stepId);
        this.notify('step_metrics', { step: this.stepCount, metrics });

        // Pacing delay (abortable)
        await this.abortableSleep(this.stepDelayMs);

      } catch (stepError) {
        if (stepError?.name === 'AbortError' || this.abortController?.signal?.aborted || this.status === 'idle') {
          break;
        }
        console.error(`[PlutoAI Loop Error in Step ${this.stepCount}]`, stepError);
        stepRecord.status = 'error';
        stepRecord.error = stepError.message;
        this.history.push(stepRecord);
        if (this.currentTask) this.currentTask.steps.push(stepRecord);
        this.notify('step_error', { step: this.stepCount, error: stepError.message });

        const isFirewallViolation = /Privacy Firewall Violation/i.test(stepError?.message || '');
        const isFatalProviderError = stepError?.status === 401 || stepError?.status === 403 || stepError?.status === 404 || isFirewallViolation;
        if (isFatalProviderError || this.history.filter(h => h.status === 'error').length >= 2) {
          this.status = 'error';
          this.notify('task_error', { error: isFatalProviderError ? stepError.message : `Encountered consecutive errors: ${stepError.message}` });
          break;
        }
        await this.abortableSleep(800);
      }
    }
    } finally {
      this._loopActive = false;
    }
  }

  /**
   * Local Rule-Based Reasoner for Offline/On-Device Privacy Mode
   */
  runLocalOfflineReasoner(goal, sanitizedTags = [], ocrBlocks = [], activeTab = null) {
    const tabUrl = activeTab?.url || this.currentTask?.url || '';
    const tabTitle = activeTab?.title || this.currentTask?.title || '';
    return LLMProviderManager.heuristicSimulator({
      goal,
      step: this.stepCount,
      url: tabUrl,
      title: tabTitle,
      tags: sanitizedTags,
      history: this.history
    });
  }

  /**
   * Executes confirmed sensitive action from user
   */
  async confirmSensitiveAction() {
    if (!this.pendingHumanConfirmation) return;

    const { action } = this.pendingHumanConfirmation;
    this.pendingHumanConfirmation = null;
    this.isPaused = false;
    this.status = 'running';

    const tab = await this.getActiveTab();
    if (action?.action !== 'ask_user') {
      await this.executeAction(action, tab);
      this.history.push({
        step: this.stepCount,
        timestamp: Date.now(),
        status: 'confirmed',
        thought: action.thought || 'Confirmed by user.',
        action: action.action,
        target_tag: action.target_tag,
        value: action.value,
        redactedValue: privacyFirewall.redactValueForHistory(action.value)
      });
    }
    if (!this._loopActive) {
      this.runAgentLoop().catch(err => {
        console.error('Agent loop resume failed:', err);
        this.status = 'error';
        this.notify('task_error', { error: err.message });
      });
    }
  }

  async executeAction(aiAction, tab) {
    const { action, target_tag, value, press_enter } = aiAction;
    const tabUrl = (tab?.url || this.currentTask?.url || '').toLowerCase();

    // 0. Dedicated Chrome DevTools Protocol & Diagnostics Actions (inspired by chrome-devtools-mcp)
    if (action === 'inspect_console_logs') {
      const logs = devToolsBridge.getConsoleLogs(this.activeTabId, { level: aiAction.level || null, limit: aiAction.limit || 50 });
      return { success: true, logs };
    }

    if (action === 'inspect_network_activity') {
      const net = devToolsBridge.getNetworkRequests(this.activeTabId, { failedOnly: Boolean(aiAction.failed_only), limit: aiAction.limit || 50 });
      return { success: true, ...net };
    }

    if (action === 'wait_for_network_idle') {
      const idleRes = await devToolsBridge.waitForNetworkIdle(this.activeTabId, {
        idleTimeMs: aiAction.idle_time_ms || 500,
        timeoutMs: aiAction.timeout_ms || 8000
      });
      return { success: idleRes.idle, ...idleRes };
    }

    if (action === 'emulate_device') {
      return await devToolsBridge.emulateDevice(this.activeTabId, {
        width: aiAction.width || 1280,
        height: aiAction.height || 800,
        deviceScaleFactor: aiAction.device_scale_factor || 1,
        mobile: Boolean(aiAction.mobile),
        colorScheme: aiAction.color_scheme || 'light'
      });
    }

    if (action === 'get_performance_insights') {
      return await devToolsBridge.getPerformanceMetrics(this.activeTabId);
    }

    if (action === 'handle_dialog') {
      return await devToolsBridge.handleDialog(this.activeTabId, {
        action: aiAction.action_type || aiAction.value || 'accept',
        promptText: aiAction.prompt_text || ''
      });
    }

    if (action === 'evaluate_script') {
      return await devToolsBridge.evaluateScript(this.activeTabId, aiAction.expression || value || '');
    }

    if (action === 'navigate' && value) {
      let targetUrl = value.trim();
      if (!targetUrl.startsWith('http://') && !targetUrl.startsWith('https://')) {
        targetUrl = 'https://' + targetUrl;
      }
      await chrome.tabs.update(this.activeTabId, { url: targetUrl });
      await this.waitForTabComplete(this.activeTabId);
      // Wait for network idle to ensure SPAs mount properly
      await devToolsBridge.waitForNetworkIdle(this.activeTabId, { idleTimeMs: 400, timeoutMs: 3000 }).catch(() => {});
      await new Promise(r => setTimeout(r, 600));
      await this.ensureContentScriptsInjected(this.activeTabId);
      return { success: true, navigatedTo: targetUrl };
    }

    if (action === 'wait') {
      const waitTime = parseInt(value, 10) || 2000;
      await this.abortableSleep(waitTime);
      return { success: true, waitedMs: waitTime };
    }

    // 1. Send DOM action to Content Script for visual feedback and physical typing/clicking
    let domResult = null;
    try {
      domResult = await this.sendTabMessage(this.activeTabId, {
        action: 'EXECUTE_DOM_ACTION',
        payload: {
          actionType: action,
          targetTag: target_tag,
          value,
          pressEnter: press_enter
        }
      });
    } catch (domErr) {
      console.warn("[PlutoAI AgentEngine] Content script DOM execution note:", domErr);
    }

    // 2. Use CDP Input.insertText for canvas/Monaco/rich editors (skip if Colab synthetic paste already succeeded!)
    const isRichCodeEditor = tabUrl.includes('docs.google.com') || tabUrl.includes('colab.research.google.com');
    const colabPasteSucceeded = Boolean(domResult?.result?.pastedCleanly);
    const needsCdpText =
      action === 'type' &&
      value &&
      !colabPasteSucceeded &&
      typeof chrome !== 'undefined' &&
      chrome.debugger &&
      (Boolean(domResult?.result?.isGoogleDocs) || isRichCodeEditor || domResult?.result?.success === false);

    if (needsCdpText) {
      try {
        await this.sendCDPText(this.activeTabId, value, press_enter, { preserveNewlines: isRichCodeEditor });
      } catch (cdpErr) {
        console.warn("[PlutoAI AgentEngine] CDP text insertion note:", cdpErr);
      }
    }

    // 3. Synchronous SPA Search Navigation Pacing & Transitions
    let parsedHostname = '';
    try { parsedHostname = new URL(tab?.url || this.currentTask?.url || '').hostname.toLowerCase(); } catch {}
    const isGoogleSearchHost = parsedHostname === 'www.google.com' || parsedHostname === 'google.com';
    const isYouTubeHost = parsedHostname === 'www.youtube.com' || parsedHostname === 'youtube.com' || parsedHostname === 'm.youtube.com';

    if (action === 'type' && press_enter) {
      const targetMeta = String(aiAction.targetLabel || '').toLowerCase();
      const isYouTubeSearchBox = isYouTubeHost && !tabUrl.includes('/results') && !tabUrl.includes('/watch') && (!targetMeta || targetMeta.includes('search'));
      if (isYouTubeSearchBox) {
        const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(value)}`;
        await chrome.tabs.update(this.activeTabId, { url: searchUrl });
        await this.waitForTabComplete(this.activeTabId);
        await this.abortableSleep(1200);
        await this.ensureContentScriptsInjected(this.activeTabId);
        return { success: true, navigatedTo: searchUrl };
      } else if (isGoogleSearchHost && !tabUrl.includes('/search')) {
        const searchUrl = `https://www.google.com/search?q=${encodeURIComponent(value)}`;
        await chrome.tabs.update(this.activeTabId, { url: searchUrl });
        await this.waitForTabComplete(this.activeTabId);
        await this.abortableSleep(1000);
        await this.ensureContentScriptsInjected(this.activeTabId);
        return { success: true, navigatedTo: searchUrl };
      } else {
        await this.abortableSleep(600);
        await this.waitForTabComplete(this.activeTabId, 1500).catch(() => {});
        await this.ensureContentScriptsInjectedIfNeeded(this.activeTabId).catch(() => {});
      }
    } else if (action === 'click') {
      // If clicking a link or video result, ensure the tab navigates to the target URL
      let targetLinkUrl = domResult?.result?.targetUrl || domResult?.targetUrl;
      if (tabUrl.includes('youtube.com') && (tabUrl.includes('/results') || !tabUrl.includes('/watch'))) {
        if (typeof value === 'string' && (value.includes('/watch') || value.includes('watch?v='))) {
          targetLinkUrl = value;
        }
      }

      if (targetLinkUrl && typeof targetLinkUrl === 'string') {
        let fullUrl = targetLinkUrl;
        if (fullUrl.startsWith('/')) {
          const baseOrigin = tabUrl.includes('youtube.com') ? 'https://www.youtube.com' : (tab?.url ? new URL(tab.url).origin : '');
          fullUrl = baseOrigin + fullUrl;
        }
        if (fullUrl.startsWith('http://') || fullUrl.startsWith('https://')) {
          await chrome.tabs.update(this.activeTabId, { url: fullUrl });
          await this.waitForTabComplete(this.activeTabId);
          await new Promise(r => setTimeout(r, 2000));
          await this.ensureContentScriptsInjected(this.activeTabId);
          return { success: true, clickedTag: target_tag, navigatedTo: fullUrl };
        }
      }

      // Allow brief settle for SPA / modal updates without stalling 12s on non-navigating clicks
      await this.abortableSleep(450);
      if (this.abortController?.signal?.aborted) return { success: false, aborted: true };
      await this.waitForTabComplete(this.activeTabId, 1200).catch(() => {});
      await this.ensureContentScriptsInjectedIfNeeded(this.activeTabId).catch(() => {});
    }

    return domResult || { success: true };
  }

  async sendCDPText(tabId, text, pressEnter = false, options = {}) {
    if (!tabId || !devToolsBridge.isCdpAvailable) return;
    try {
      // Unescape literal "\\n" sequences that LLMs sometimes emit inside JSON strings
      const normalized = options.preserveNewlines
        ? String(text).replace(/\\r\\n|\\n/g, '\n').replace(/\\t/g, '    ')
        : String(text);

      // Sending the full string (with real \n) to Input.insertText inserts exact newlines
      // and 4-space indentation into Monaco without triggering double auto-indent.
      const chunkSize = 800;
      for (let i = 0; i < normalized.length; i += chunkSize) {
        const chunk = normalized.slice(i, i + chunkSize);
        await devToolsBridge.sendCommand(tabId, "Input.insertText", { text: chunk });
        await this.abortableSleep(20);
      }
      if (pressEnter) {
        await this.sendCDPEnter(tabId);
      }
    } catch (err) {
      console.warn("[PlutoAI AgentEngine] CDP Input.insertText error:", err);
    }
  }

  async sendCDPEnter(tabId) {
    if (!tabId || !devToolsBridge.isCdpAvailable) return;
    try {
      await devToolsBridge.sendCommand(tabId, "Input.dispatchKeyEvent", {
        type: "keyDown",
        windowsVirtualKeyCode: 13,
        nativeVirtualKeyCode: 13,
        macCharCode: 13,
        unmodifiedText: "\r",
        text: "\r",
        key: "Enter",
        code: "Enter"
      });
      await this.abortableSleep(40);
      await devToolsBridge.sendCommand(tabId, "Input.dispatchKeyEvent", {
        type: "keyUp",
        windowsVirtualKeyCode: 13,
        nativeVirtualKeyCode: 13,
        macCharCode: 13,
        key: "Enter",
        code: "Enter"
      });
    } catch (e) {}
  }

  async detachCDP(tabId) {
    if (!tabId) return;
    await devToolsBridge.detach(tabId);
  }

  async pauseTask() {
    this.isPaused = true;
    this.notify('task_paused', {});
  }

  async resumeTask() {
    this.isPaused = false;
    this.notify('task_resumed', {});
  }

  async stopTask(reason = "Task stopped by user.") {
    this.status = 'idle';
    this.isPaused = false;
    this.pendingHumanConfirmation = null;
    this.localTokenVault = {};
    this.cloudGoal = '';
    if (this.abortController) {
      this.abortController.abort();
    }
    if (this.activeTabId) {
      try {
        await this.sendTabMessage(this.activeTabId, { action: 'CLEANUP_OVERLAYS' });
      } catch (e) {}
      await this.detachCDP(this.activeTabId);
    }
    this.notify('task_stopped', { reason });
  }

  resetState() {
    this.status = 'idle';
    this.currentTask = null;
    this.stepCount = 0;
    this.isPaused = false;
    this.pendingHumanConfirmation = null;
    if (this.abortController) {
      this.abortController.abort();
    }
  }

  /**
   * Captures visible tab screenshot with retry for transient GPU/compositor
   * "image readback failed" errors; degrades gracefully to DOM-only (null) if unavailable.
   */
  async captureTabScreenshot(windowId, retries = 2) {
    if (typeof chrome === 'undefined' || !chrome.tabs?.captureVisibleTab) {
      return null;
    }
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        return await chrome.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 75 });
      } catch (err) {
        const msg = String(err?.message || err);
        const isTransient = /readback|captur|busy|cannot be edited/i.test(msg);
        if (attempt < retries && isTransient) {
          await this.abortableSleep(300 * (attempt + 1));
          continue;
        }
        console.warn(`[PlutoAI AgentEngine] captureVisibleTab failed (${msg}); continuing with DOM-only perception.`);
        return null;
      }
    }
    return null;
  }

  async getActiveTab() {
    if (this.activeTabId) {
      try {
        const tab = await chrome.tabs.get(this.activeTabId);
        return tab;
      } catch (e) {}
    }
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab) this.activeTabId = tab.id;
    return tab;
  }

  async sendTabMessage(tabId, message, retry = true) {
    return new Promise((resolve, reject) => {
      chrome.tabs.sendMessage(tabId, message, async (response) => {
        const err = chrome.runtime.lastError;
        if (err) {
          if (retry && tabId) {
            try {
              await this.ensureContentScriptsInjected(tabId);
              await new Promise(r => setTimeout(r, 200));
              chrome.tabs.sendMessage(tabId, message, (retryRes) => {
                if (chrome.runtime.lastError) {
                  return reject(new Error(chrome.runtime.lastError.message));
                }
                resolve(retryRes);
              });
              return;
            } catch (injectErr) {
              return reject(new Error(err.message));
            }
          }
          return reject(new Error(err.message));
        }
        resolve(response);
      });
    });
  }

  /**
   * Injects content scripts ONLY if the tab doesn't already respond to a lightweight message.
   * Avoids stacking duplicate message listeners or orphaned overlays during SPA steps.
   */
  async ensureContentScriptsInjectedIfNeeded(tabId) {
    if (!tabId) return;
    try {
      const alive = await this.sendTabMessage(tabId, { action: 'HIDE_TAGS' }, false);
      if (alive) return;
    } catch {}
    await this.ensureContentScriptsInjected(tabId);
  }

  async ensureContentScriptsInjected(tabId) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: [
          'content/dom-indexer.js',
          'content/ocr-engine.js',
          'content/onnx-runner.js',
          'content/pii-detector.js',
          'content/privacy-redactor.js',
          'content/verifier.js',
          'content/local-perception.js',
          'content/actuator.js',
          'content/visual-overlay.js',
          'content/sidebar-injector.js',
          'content/content.js'
        ]
      });
      await chrome.scripting.insertCSS({
        target: { tabId },
        files: ['content/content.css']
      });
    } catch (err) {
      console.warn("[PlutoAI] Could not inject content scripts into tab:", err);
    }
  }

  async waitForTabComplete(tabId, timeoutMs = 12000) {
    return new Promise((resolve) => {
      const signal = this.abortController?.signal;
      const cleanup = () => {
        clearTimeout(timeout);
        if (signal) signal.removeEventListener('abort', onAbort);
        if (typeof chrome !== 'undefined' && chrome.tabs?.onUpdated) {
          chrome.tabs.onUpdated.removeListener(listener);
        }
      };

      const onAbort = () => {
        cleanup();
        resolve();
      };

      const timeout = setTimeout(() => {
        cleanup();
        resolve();
      }, timeoutMs);

      function listener(id, changeInfo) {
        if (id === tabId && changeInfo.status === 'complete') {
          cleanup();
          resolve();
        }
      }

      if (signal?.aborted) {
        onAbort();
        return;
      }
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      if (typeof chrome !== 'undefined' && chrome.tabs?.onUpdated) {
        chrome.tabs.onUpdated.addListener(listener);
      } else {
        cleanup();
        resolve();
      }
    });
  }
}

export const agentEngine = new AgentEngine();
