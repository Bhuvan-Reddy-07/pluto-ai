/**
 * PlutoAI - Task Planner & Execution Organizer
 * Decomposes natural language prompts into sequential, verifiable milestones.
 * Powered by centralized NLPEngine semantic parser and intent classifier.
 */

import { NLPEngine } from './nlp-engine.js';

export class TaskPlanner {
  /**
   * Decomposes a user goal into an organized, sequential execution plan.
   * @param {string} goal - The raw user instruction
   * @param {string} currentUrl - Current active browser URL
   * @returns {Array<Object>} List of structured milestones
   */
  static decomposeGoal(goal, currentUrl = '') {
    const rawGoal = (goal || '').trim();
    const normalizedGoal = NLPEngine.normalizeText(rawGoal);
    const goalLower = normalizedGoal.toLowerCase();
    const currentHref = (currentUrl || '').toLowerCase();
    const milestones = [];
    let milestoneId = 1;

    const platformInfo = NLPEngine.extractPlatformAndTargetUrl(rawGoal, currentUrl);
    const query = NLPEngine.extractSearchQuery(rawGoal);
    const ordinal = NLPEngine.extractTargetOrdinal(rawGoal);
    const entities = NLPEngine.extractFormEntities(rawGoal);

    // =========================================================================
    // PLAN TYPE A: YouTube Search & Video Playback Flow
    // =========================================================================
    if (platformInfo.platform === 'youtube' || goalLower.includes('youtube')) {
      const isAlreadyOnYt = currentHref.includes('youtube.com');

      milestones.push({
        id: milestoneId++,
        title: "Navigate to YouTube",
        description: "Open YouTube homepage in active browser tab",
        type: "navigate",
        targetUrl: "https://www.youtube.com",
        status: isAlreadyOnYt ? "completed" : "pending",
        expectedUrl: "youtube.com"
      });

      if (goalLower === "open youtube" || goalLower === "youtube" || goalLower === "go to youtube") {
        milestones.push({
          id: milestoneId++,
          title: "Verify YouTube Homepage",
          description: "Confirm YouTube loaded successfully",
          type: "verify",
          status: "pending"
        });
        return milestones;
      }

      // Complex multi-action YouTube workflows (channel, like, comment, subscribe, etc.)
      // Build explicit, history-verified milestones so the agent cannot mark actions DONE before doing them.
      if (/\b(channel|like|comment|subscribe|share|playlist|dislike)\b/i.test(rawGoal)) {
        const wantsLike = /\blike\b/i.test(rawGoal);
        const wantsSubscribe = /\bsubscribe\b/i.test(rawGoal);
        const commentMatch = rawGoal.match(/\bcomment\s+(?:["']([^"']+)["']|(.+?))(?:\s+(?:and|then)\b|$)/i);
        const commentText = commentMatch ? (commentMatch[1] || commentMatch[2] || '').trim() : '';

        milestones.push({
          id: milestoneId++,
          title: "Search & Open Target Video",
          description: "Search YouTube and open the matching target video watch page (/watch?v=...)",
          type: "open_video",
          expectedUrl: "youtube.com/watch",
          status: currentHref.includes('youtube.com/watch') ? "completed" : "pending"
        });

        if (wantsLike) {
          milestones.push({
            id: milestoneId++,
            title: "Like the Video",
            description: "Click the video's Like button (thumbs up) and verify aria-pressed becomes true",
            type: "like_video",
            status: "pending"
          });
        }

        if (wantsSubscribe) {
          milestones.push({
            id: milestoneId++,
            title: "Subscribe to Channel",
            description: "Click the Subscribe button for the channel",
            type: "subscribe_channel",
            status: "pending"
          });
        }

        if (commentMatch) {
          milestones.push({
            id: milestoneId++,
            title: commentText ? `Comment "${commentText}"` : "Post a Comment",
            description: commentText
              ? `Click "Add a comment...", type "${commentText}", and click the Comment submit button`
              : `Click "Add a comment...", type the requested comment, and click the Comment submit button`,
            type: "comment_video",
            commentText,
            status: "pending"
          });
        }

        milestones.push({
          id: milestoneId++,
          title: "Verify Requested Actions",
          description: "Confirm every requested YouTube action appears in session history before finishing",
          type: "verify",
          status: "pending"
        });

        return milestones;
      }

      milestones.push({
        id: milestoneId++,
        title: `Search for "${query}"`,
        description: `Locate search input, type "${query}" and press Enter`,
        type: "search",
        query,
        targetInput: "search_query",
        pressEnter: true,
        status: "pending",
        expectedUrl: "youtube.com/results"
      });

      milestones.push({
        id: milestoneId++,
        title: `Open ${ordinal.label} Video`,
        description: `Locate search result #${ordinal.index + 1} and click video title/thumbnail`,
        type: "click_result",
        ordinalIndex: ordinal.index,
        ordinalLabel: ordinal.label,
        isLast: ordinal.isLast || false,
        status: "pending",
        expectedUrl: "youtube.com/watch"
      });

      milestones.push({
        id: milestoneId++,
        title: "Verify Video Playback",
        description: "Confirm video player mounted and streaming content",
        type: "verify_playback",
        status: "pending"
      });

      return milestones;
    }

    // =========================================================================
    // PLAN TYPE A2: Gmail Compose & Send Flow
    // =========================================================================
    if (platformInfo.platform === 'gmail' || goalLower.includes('gmail')) {
      const isAlreadyOnGmail = currentHref.includes('mail.google.com');
      const isComposeOpen = currentHref.includes('compose=');

      milestones.push({
        id: milestoneId++,
        title: "Navigate to Gmail",
        description: "Open Gmail inbox at https://mail.google.com",
        type: "navigate",
        targetUrl: "https://mail.google.com",
        status: isAlreadyOnGmail ? "completed" : "pending",
        expectedUrl: "mail.google.com"
      });

      const isReply = /\b(reply|respond)\b/i.test(rawGoal) && !/\bcompose\b/i.test(rawGoal);
      const wantsMail = /\b(mail|email|send|compose|write|message|reply|respond)\b/i.test(rawGoal);

      if (isReply) {
        const wantsSent = /\bsent\b/i.test(rawGoal);
        const isThreadOpen = /#(?:inbox|sent|all|starred|drafts|search|label)\/[a-zA-Z0-9_-]{10,}/i.test(currentHref);

        milestones.push({
          id: milestoneId++,
          title: wantsSent ? "Open Target Thread in Sent" : "Open Target Email Thread",
          description: wantsSent
            ? 'Click "Sent" in the left sidebar (if not already viewing Sent), then open the matching email thread — do NOT click Compose'
            : "Locate and click the matching email thread to open it — do NOT click Compose",
          type: "gmail_open_thread",
          wantsSent,
          status: isThreadOpen ? "completed" : "pending"
        });

        milestones.push({
          id: milestoneId++,
          title: "Click Reply / Reply All",
          description: 'Inside the opened email thread, click "Reply" or "Reply all" to open the reply box',
          type: "gmail_reply_open",
          status: "pending"
        });

        milestones.push({
          id: milestoneId++,
          title: "Draft & Type Reply Body",
          description: "Write a clean, polite, properly formatted reply inside the reply message body box",
          type: "gmail_body",
          status: "pending"
        });

        milestones.push({
          id: milestoneId++,
          title: "Confirm & Complete Reply",
          description: "Verify the reply recipient and drafted body before sending or finishing",
          type: "verify",
          status: "pending"
        });
      } else if (wantsMail) {
        milestones.push({
          id: milestoneId++,
          title: "Open Compose Dialog",
          description: 'Click the "Compose" button to open a New Message window',
          type: "gmail_compose",
          status: isComposeOpen ? "completed" : "pending"
        });

        // Split goal around "cc" so To recipients vs CC recipients are tracked separately
        const ccSplitMatch = rawGoal.match(/\bcc\b(?:\s+to)?\s+(.+)$/i);
        const beforeCc = ccSplitMatch ? rawGoal.slice(0, ccSplitMatch.index) : rawGoal;
        const ccPart = ccSplitMatch ? ccSplitMatch[1] : '';

        const tokenOrEmailRegex = /\[REDACTED_EMAIL_\d+\]|[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
        const toEmails = Array.from(new Set(beforeCc.match(tokenOrEmailRegex) || []));
        const ccEmails = Array.from(new Set(ccPart.match(tokenOrEmailRegex) || []));

        // Require explicit "to <person|recipient>"; ignore filler like "mail as subject"
        const stopWords = /^(a|an|the|my|new|as|with|about|subject|body|context|this|that|person|someone|him|her|them|it|cc|bcc|and|select|recent|mail|email)$/i;
        const toPersonMatch = beforeCc.match(/\bto\s+(?:person\s+)?([a-zA-Z][a-zA-Z0-9._-]*)/i);
        const toNameHint = (toPersonMatch && toPersonMatch[1] && !stopWords.test(toPersonMatch[1]) && !toPersonMatch[1].startsWith('['))
          ? toPersonMatch[1]
          : '';

        const requiredTo = [];
        if (toNameHint) requiredTo.push(toNameHint);
        for (const em of toEmails) {
          if (!requiredTo.some(r => r.toLowerCase() === em.toLowerCase())) {
            requiredTo.push(em);
          }
        }
        const recipientHint = requiredTo[0] || '';

        milestones.push({
          id: milestoneId++,
          title: requiredTo.length > 0 ? `Fill Recipients (${requiredTo.join(', ')})` : 'Fill Recipient ("To")',
          description: requiredTo.length > 0
            ? `Enter ALL requested recipients into the "To" field: ${requiredTo.join(', ')} (click autocomplete suggestion for names like "${toNameHint || 'contact'}")`
            : 'Click the "To" field, type the recipient email or name, and select the matching contact',
          type: "gmail_recipient",
          recipientHint,
          requiredRecipients: requiredTo,
          status: "pending"
        });

        if (ccEmails.length > 0 || ccSplitMatch) {
          milestones.push({
            id: milestoneId++,
            title: ccEmails.length > 0 ? `Add CC (${ccEmails.join(', ')})` : "Add CC Recipient",
            description: ccEmails.length > 0
              ? `Click "Cc" in the Compose header and enter: ${ccEmails.join(', ')}`
              : 'Click "Cc" in the Compose header and enter the requested CC recipient',
            type: "gmail_cc",
            requiredCc: ccEmails,
            status: "pending"
          });
        }

        milestones.push({
          id: milestoneId++,
          title: "Fill Subject & Message Body",
          description: "Enter the email Subject (if needed) and type the requested message text into the Compose body",
          type: "gmail_body",
          status: "pending"
        });

        milestones.push({
          id: milestoneId++,
          title: "Confirm & Complete Email",
          description: "Verify To, Subject, and Body are filled before sending or finishing",
          type: "verify",
          status: "pending"
        });
      } else {
        milestones.push({
          id: milestoneId++,
          title: "Verify Gmail Loaded",
          description: "Confirm Gmail inbox loaded successfully",
          type: "verify",
          status: "pending"
        });
      }

      return milestones;
    }

    // =========================================================================
    // PLAN TYPE B: Google Forms & Quiz Answering Flow
    // =========================================================================
    const isFormQuiz = platformInfo.platform === 'google_forms' || goalLower.includes('quiz') || goalLower.includes('google forms') || goalLower.includes('forms.gle') || goalLower.includes('forms.google.com');
    if (isFormQuiz) {
      const isInsideForm = currentHref.includes('docs.google.com/forms') || currentHref.includes('forms.gle') || currentHref.includes('forms.google.com');

      milestones.push({
        id: milestoneId++,
        title: "Navigate to Google Form / Quiz",
        description: `Open Google Form at ${platformInfo.targetUrl || 'active URL'}`,
        type: "navigate",
        targetUrl: platformInfo.targetUrl,
        status: isInsideForm ? "completed" : "pending",
        expectedUrl: "docs.google.com/forms"
      });

      milestones.push({
        id: milestoneId++,
        title: "Perceive Quiz Questions & Fields",
        description: "Identify all multiple-choice radio options, text inputs, and question stems",
        type: "perceive_quiz",
        status: "pending"
      });

      milestones.push({
        id: milestoneId++,
        title: "Select Answers & Populate Responses",
        description: "Select accurate options and populate short-answer fields with zero PII leaks",
        type: "answer_quiz",
        status: "pending"
      });

      milestones.push({
        id: milestoneId++,
        title: "Submit Form & Verify Confirmation",
        description: "Click submission button and confirm response recorded",
        type: "submit_and_verify",
        status: "pending"
      });

      return milestones;
    }

    // =========================================================================
    // PLAN TYPE C: Google Sheets / Spreadsheet Data Flow
    // =========================================================================
    const isSheetTask = platformInfo.platform === 'google_sheets' || goalLower.includes('google sheets') || goalLower.includes('spreadsheet') || goalLower.includes('sheets.new') || goalLower.includes('sheets.google.com');
    if (isSheetTask) {
      const isInsideSheet = currentHref.includes('docs.google.com/spreadsheets') || currentHref.includes('sheets.google.com');

      milestones.push({
        id: milestoneId++,
        title: "Initialize Google Spreadsheet",
        description: "Open Google Sheets workbook at https://sheets.new",
        type: "navigate",
        targetUrl: platformInfo.targetUrl || "https://sheets.new",
        status: isInsideSheet ? "completed" : "pending",
        expectedUrl: "docs.google.com/spreadsheets"
      });

      milestones.push({
        id: milestoneId++,
        title: "Mount Spreadsheet Grid Canvas",
        description: "Focus Google Sheets formula bar and cell coordinate grid",
        type: "focus_editor",
        status: "pending"
      });

      milestones.push({
        id: milestoneId++,
        title: "Enter Data & Formulas",
        description: "Populate tabular data entries and functions with privacy protection",
        type: "type_content",
        status: "pending"
      });

      milestones.push({
        id: milestoneId++,
        title: "Verify Spreadsheet State",
        description: "Confirm workbook updated and calculations saved",
        type: "verify_doc",
        status: "pending"
      });

      return milestones;
    }

    // =========================================================================
    // PLAN TYPE D: Google Docs Authoring Flow
    // =========================================================================
    const isDocTask = platformInfo.platform === 'google_docs' || (/\b(doc|docs|document|textbook|essay|article|draft|notes|leave letter|permission letter|sop|resume)\b/i.test(rawGoal) && !goalLower.includes('doctor') && !goalLower.includes('pan') && !isFormQuiz && !isSheetTask);
    if (isDocTask) {
      const isInsideDoc = currentHref.includes('docs.google.com/document/d/') || currentHref.includes('/edit');

      milestones.push({
        id: milestoneId++,
        title: "Initialize Google Document",
        description: "Open Google Docs editor at https://docs.new",
        type: "navigate",
        targetUrl: platformInfo.targetUrl || "https://docs.new",
        status: isInsideDoc ? "completed" : "pending",
        expectedUrl: "docs.google.com"
      });

      milestones.push({
        id: milestoneId++,
        title: "Mount Document Canvas Editor",
        description: "Focus Google Docs kix-canvas typography surface",
        type: "focus_editor",
        status: "pending"
      });

      milestones.push({
        id: milestoneId++,
        title: "Author Structured Content",
        description: "Generate and type comprehensive structured chapters with zero privacy leaks",
        type: "type_content",
        status: "pending"
      });

      milestones.push({
        id: milestoneId++,
        title: "Finalize & Verify Document",
        description: "Verify document body saved and formatted cleanly",
        type: "verify_doc",
        status: "pending"
      });

      return milestones;
    }

    // =========================================================================
    // PLAN TYPE C: Google Scholar Research Papers Flow
    // =========================================================================
    if (platformInfo.platform === 'google_scholar') {
      const isAlreadyOnScholar = currentHref.includes('scholar.google.com');

      milestones.push({
        id: milestoneId++,
        title: "Navigate to Google Scholar",
        description: "Open Google Scholar at https://scholar.google.com",
        type: "navigate",
        targetUrl: "https://scholar.google.com",
        status: isAlreadyOnScholar ? "completed" : "pending",
        expectedUrl: "scholar.google.com"
      });

      milestones.push({
        id: milestoneId++,
        title: `Search Academic Papers for "${query}"`,
        description: `Search peer-reviewed papers for "${query}"`,
        type: "search",
        query,
        targetInput: "q",
        pressEnter: true,
        status: "pending",
        expectedUrl: "scholar.google.com/scholar"
      });

      milestones.push({
        id: milestoneId++,
        title: `Explore ${ordinal.label} Research Paper`,
        description: `Navigate to paper #${ordinal.index + 1} and extract citation telemetry`,
        type: "click_result",
        ordinalIndex: ordinal.index,
        ordinalLabel: ordinal.label,
        status: "pending"
      });

      milestones.push({
        id: milestoneId++,
        title: "Synthesize Academic Literature",
        description: "Extract findings and abstract with zero privacy leaks",
        type: "verify",
        status: "pending"
      });

      return milestones;
    }

    // =========================================================================
    // PLAN TYPE D: Wikipedia Encyclopedia Flow
    // =========================================================================
    if (platformInfo.platform === 'wikipedia') {
      const isAlreadyOnWiki = currentHref.includes('wikipedia.org');

      milestones.push({
        id: milestoneId++,
        title: "Navigate to Wikipedia",
        description: "Open Wikipedia encyclopedia at https://www.wikipedia.org",
        type: "navigate",
        targetUrl: "https://www.wikipedia.org",
        status: isAlreadyOnWiki ? "completed" : "pending",
        expectedUrl: "wikipedia.org"
      });

      milestones.push({
        id: milestoneId++,
        title: `Lookup "${query}"`,
        description: `Search encyclopedic article for "${query}"`,
        type: "search",
        query,
        targetInput: "search",
        pressEnter: true,
        status: "pending"
      });

      milestones.push({
        id: milestoneId++,
        title: "Verify Encyclopedia Article",
        description: "Confirm article content rendered and accessible",
        type: "verify",
        status: "pending"
      });

      return milestones;
    }

    // =========================================================================
    // PLAN TYPE E: GitHub Repository Exploration Flow
    // =========================================================================
    if (platformInfo.platform === 'github') {
      const isAlreadyOnGithub = currentHref.includes('github.com');

      milestones.push({
        id: milestoneId++,
        title: `Navigate to GitHub`,
        description: `Open ${platformInfo.targetUrl}`,
        type: "navigate",
        targetUrl: platformInfo.targetUrl,
        status: isAlreadyOnGithub ? "completed" : "pending",
        expectedUrl: "github.com"
      });

      if (query && query !== "Trending" && !platformInfo.targetUrl.includes('/')) {
        milestones.push({
          id: milestoneId++,
          title: `Search Repositories for "${query}"`,
          description: `Search open-source repositories matching "${query}"`,
          type: "search",
          query,
          pressEnter: true,
          status: "pending"
        });
      }

      milestones.push({
        id: milestoneId++,
        title: "Inspect Codebase & README",
        description: "Verify repository source tree and project specifications",
        type: "verify",
        status: "pending"
      });

      return milestones;
    }

    // =========================================================================
    // PLAN TYPE E2: Google Colab / Notebook Coding Flow
    // =========================================================================
    if (platformInfo.platform === 'google_colab') {
      const isOnColab = currentHref.includes('colab.research.google.com');
      const isNotebookOpen = isOnColab && (/\/drive\/|#fileid=|#create=true/i.test(currentHref));
      const wantsTextCell = /\b(text|explain|explanation|markdown|description|notes?)\b/i.test(rawGoal);

      milestones.push({
        id: milestoneId++,
        title: "Navigate to Google Colab",
        description: "Open Google Colab at https://colab.research.google.com/",
        type: "navigate",
        targetUrl: platformInfo.targetUrl || "https://colab.research.google.com/",
        status: isOnColab ? "completed" : "pending",
        expectedUrl: "colab.research.google.com"
      });

      milestones.push({
        id: milestoneId++,
        title: "Create New Notebook",
        description: 'Click "+ New notebook" or open the Colab notebook editor',
        type: "colab_create_notebook",
        status: isNotebookOpen ? "completed" : "pending"
      });

      milestones.push({
        id: milestoneId++,
        title: "Write Code Cell",
        description: "Click inside the code cell editor and type the requested Python code (preserving newlines and indentation)",
        type: "colab_code_cell",
        status: "pending"
      });

      if (wantsTextCell) {
        milestones.push({
          id: milestoneId++,
          title: "Add & Fill Text Explanation Cell",
          description: 'Click "+ Text" in the toolbar. Once the markdown toolbar (B / I / </> / Close) is visible, the text cell editor on the LEFT is ALREADY open — immediately call action "type" with the explanation (do NOT keep clicking "Double-click (or enter) to edit")',
          type: "colab_text_cell",
          status: "pending"
        });
      }

      milestones.push({
        id: milestoneId++,
        title: "Verify Notebook Content",
        description: "Confirm code cell (and text cell if requested) contain real content before finishing",
        type: "verify",
        status: "pending"
      });

      return milestones;
    }

    // =========================================================================
    // PLAN TYPE F: Google Search & Link Exploration Flow
    // (Only trigger when user actually wants Google Search — NOT Google Colab/Drive/Calendar/Keep/etc.)
    // =========================================================================
    const isOtherGoogleApp = /\bgoogle\s+(?:drive|calendar|keep|maps|translate|meet|photos|classroom|notebook|colab|mail|docs?|sheets?|forms?|slides?|scholar|cloud|analytics|play)\b/i.test(goalLower);
    const isGoogleSearchIntent = !isOtherGoogleApp && (goalLower.includes('search for') || goalLower.includes('look up') || (goalLower.includes('google') && /\b(search|find|lookup|look up|query)\b/i.test(goalLower)) || (goalLower.includes('search') && !goalLower.includes('youtube')));
    if (isGoogleSearchIntent) {
      const isAlreadyOnGoogle = currentHref.includes('google.com');

      milestones.push({
        id: milestoneId++,
        title: "Navigate to Google Search",
        description: "Open Google search engine at https://www.google.com",
        type: "navigate",
        targetUrl: "https://www.google.com",
        status: isAlreadyOnGoogle ? "completed" : "pending",
        expectedUrl: "google.com"
      });

      milestones.push({
        id: milestoneId++,
        title: `Search for "${query}"`,
        description: `Type "${query}" into Google search box and submit query`,
        type: "search",
        query,
        targetInput: "q",
        pressEnter: true,
        status: "pending",
        expectedUrl: "google.com/search"
      });

      milestones.push({
        id: milestoneId++,
        title: `Open ${ordinal.label} Search Result`,
        description: `Locate search result link #${ordinal.index + 1} and navigate`,
        type: "click_result",
        ordinalIndex: ordinal.index,
        ordinalLabel: ordinal.label,
        status: "pending"
      });

      milestones.push({
        id: milestoneId++,
        title: "Verify Destination Page",
        description: "Confirm destination web page loaded successfully",
        type: "verify",
        status: "pending"
      });

      return milestones;
    }

    // =========================================================================
    // PLAN TYPE G: Authentication / Multi-Step Form Submission Flow
    // =========================================================================
    const isAuth = /\b(auth|authenticate|authorized|authorization|login|signin|sign in|password|pan|officer|credentials)\b/i.test(goalLower);
    if (isAuth) {
      milestones.push({
        id: milestoneId++,
        title: `Locate & Fill Officer / Username (${entities.officer_id || 'ID'})`,
        description: "Identify user ID input field and enter verified credentials",
        type: "fill_field",
        field: "officer_id",
        status: "pending"
      });

      milestones.push({
        id: milestoneId++,
        title: "Apply Zero-Leak Password Mask",
        description: "Populate password field with on-device cryptographic protection",
        type: "fill_field",
        field: "password",
        status: "pending"
      });

      milestones.push({
        id: milestoneId++,
        title: "Populate Verification ID (PAN / Card)",
        description: "Enter sanitized personal identifier record",
        type: "fill_field",
        field: "pan",
        status: "pending"
      });

      milestones.push({
        id: milestoneId++,
        title: "Submit Authorization & Verify",
        description: "Click submission button and verify telemetry confirmation",
        type: "submit_and_verify",
        status: "pending"
      });

      return milestones;
    }

    // =========================================================================
    // PLAN TYPE: Page Inspection & On-Device Sanitization Flow
    // =========================================================================
    const isInspectSanitize = /\b(inspect|sanitize|scan|redact|pii|privacy audit)\b/i.test(goalLower) && (goalLower.includes('page') || goalLower.includes('present') || goalLower.includes('current') || goalLower.includes('sanitize') || goalLower.includes('inspect'));
    if (isInspectSanitize) {
      milestones.push({
        id: milestoneId++,
        title: "Perceive & Index Page DOM",
        description: "Extract Set-of-Marks tags and visual hierarchy on current tab",
        type: "perceive",
        status: "pending"
      });

      milestones.push({
        id: milestoneId++,
        title: "Scan On-Device for Sensitive PII",
        description: "Detect credentials, financial tokens, identity records, and sensitive forms",
        type: "scan_pii",
        status: "pending"
      });

      milestones.push({
        id: milestoneId++,
        title: "Apply Privacy Firewall & Redactions",
        description: "Sanitize visual canvas and mask DOM nodes locally",
        type: "sanitize_page",
        status: "pending"
      });

      milestones.push({
        id: milestoneId++,
        title: "Verify Sanitization & Finalize Audit",
        description: "Confirm zero raw PII leaks and display sanitized preview",
        type: "verify",
        status: "pending"
      });

      return milestones;
    }

    // =========================================================================
    // PLAN TYPE I: General Autonomous Web Flow (Default Fallback)
    // =========================================================================
    if (platformInfo.targetUrl && platformInfo.platform !== 'general_web') {
      milestones.push({
        id: milestoneId++,
        title: `Navigate to ${platformInfo.targetUrl}`,
        description: `Open destination ${platformInfo.targetUrl}`,
        type: "navigate",
        targetUrl: platformInfo.targetUrl,
        status: platformInfo.isCurrent ? "completed" : "pending"
      });
    }

    milestones.push({
      id: milestoneId++,
      title: "Perceive & Ground Visual State",
      description: "Extract Set-of-Marks tags and scan for on-device sensitive PII",
      type: "perceive",
      status: "pending"
    });

    milestones.push({
      id: milestoneId++,
      title: "Execute Target Actions",
      description: `Autonomously perform interactions to achieve: "${rawGoal}"`,
      type: "interact",
      status: "pending"
    });

    milestones.push({
      id: milestoneId++,
      title: "Verify Task Outcome",
      description: "Confirm completion state with 0 raw PII leaked",
      type: "verify",
      status: "pending"
    });

    return milestones;
  }

  /**
   * Synchronizes and updates milestone statuses based on current execution history and browser state.
   */
  static updateMilestoneProgress(plan, currentUrl = '', history = []) {
    if (!plan || plan.length === 0) return { plan: [], activeIndex: 0, activeMilestone: null, isAllCompleted: false };

    const currentHref = (currentUrl || '').toLowerCase();
    const hasNavigated = history.some(h => h.action === 'navigate');
    const hasTyped = history.some(h => h.action === 'type');
    const hasClicked = history.some(h => h.action === 'click');

    for (let i = 0; i < plan.length; i++) {
      const m = plan[i];

      if (m.type === 'navigate') {
        if (m.expectedUrl && currentHref.includes(m.expectedUrl.toLowerCase())) {
          m.status = 'completed';
        } else if (hasNavigated) {
          m.status = 'completed';
        }
      } else if (m.type === 'search') {
        if (m.expectedUrl && currentHref.includes(m.expectedUrl.toLowerCase())) {
          m.status = 'completed';
        } else if (currentHref.includes('/results') || currentHref.includes('/search')) {
          m.status = 'completed';
        }
      } else if (m.type === 'click_result') {
        if (m.expectedUrl && currentHref.includes(m.expectedUrl.toLowerCase())) {
          m.status = 'completed';
        } else if (currentHref.includes('/watch')) {
          m.status = 'completed';
        } else if (hasClicked && !currentHref.includes('google.com') && !currentHref.includes('youtube.com') && currentHref.startsWith('http')) {
          m.status = 'completed';
        }
      } else if (m.type === 'type_content') {
        if (hasTyped) {
          m.status = 'completed';
        }
      } else if (m.type === 'fill_field') {
        const fieldTyped = history.some(h => h.action === 'type' && (h.thought?.toLowerCase().includes(m.field || '') || h.details?.toLowerCase().includes(m.field || '')));
        if (fieldTyped) {
          m.status = 'completed';
        }
      } else if (m.type === 'perceive_quiz') {
        if (hasClicked || hasTyped) {
          m.status = 'completed';
        }
      } else if (m.type === 'answer_quiz') {
        if (hasClicked || hasTyped) {
          m.status = 'completed';
        }
      } else if (m.type === 'submit_and_verify') {
        if (hasClicked) {
          m.status = 'completed';
        }
      } else if (m.type === 'colab_create_notebook') {
        const clickedNew = history.some(h =>
          h.action === 'click' && /\bnew\s+notebook\b/i.test(`${h.targetLabel || ''} ${h.thought || ''}`)
        );
        if (/colab\.research\.google\.com\/(?:drive\/|#fileid=|#create=true)/i.test(currentHref) || clickedNew) {
          m.status = 'completed';
        }
      } else if (m.type === 'colab_code_cell') {
        const typedCode = history.some(h =>
          h.action === 'type' &&
          (!h.url || h.url.toLowerCase().includes('colab.research.google.com')) &&
          String(h.value || '').trim().length >= 5
        );
        if (typedCode) {
          m.status = 'completed';
        }
      } else if (m.type === 'colab_text_cell') {
        const textBtnIdx = history.findIndex(h =>
          h.action === 'click' && /\btext\b/i.test(`${h.targetLabel || ''} ${h.thought || ''}`) &&
          (!h.url || h.url.toLowerCase().includes('colab.research.google.com'))
        );
        const typedAfterTextBtn = textBtnIdx !== -1 && history.slice(textBtnIdx + 1).some(h =>
          h.action === 'type' && String(h.value || '').trim().length >= 5
        );
        if (typedAfterTextBtn) {
          m.status = 'completed';
        }
      } else if (m.type === 'perceive' || m.type === 'scan_pii' || m.type === 'focus_editor') {
        if (history.length >= 1) {
          m.status = 'completed';
        }
      } else if (m.type === 'sanitize_page') {
        if (history.length >= 1) {
          m.status = 'completed';
        }
      } else if (m.type === 'open_video') {
        if (currentHref.includes('youtube.com/watch') || currentHref.includes('/watch')) {
          m.status = 'completed';
        }
      } else if (m.type === 'like_video') {
        const didLike = history.some(h => {
          if (h.action !== 'click') return false;
          const label = `${h.targetLabel || ''} ${h.thought || ''}`.toLowerCase();
          return /\blike\b/.test(label) && !/\bdislike\b/.test(label) && !/\blook\s+like\b/.test(label);
        });
        if (didLike) {
          m.status = 'completed';
        }
      } else if (m.type === 'subscribe_channel') {
        const didSub = history.some(h => {
          if (h.action !== 'click') return false;
          const label = `${h.targetLabel || ''} ${h.thought || ''}`.toLowerCase();
          return /\bsubscribe\b/.test(label) && !/\bunsubscribe\b/.test(label);
        });
        if (didSub) {
          m.status = 'completed';
        }
      } else if (m.type === 'comment_video') {
        const typedComment = history.some(h => {
          if (h.action !== 'type') return false;
          if (h.url && !h.url.toLowerCase().includes('/watch')) return false;
          if (m.commentText) {
            return String(h.value || '').toLowerCase().includes(m.commentText.toLowerCase());
          }
          const ctx = `${h.targetLabel || ''} ${h.thought || ''}`.toLowerCase();
          return ctx.includes('comment');
        });
        const submittedComment = history.some(h => {
          if (h.action !== 'click') return false;
          if (h.url && !h.url.toLowerCase().includes('/watch')) return false;
          const label = `${h.targetLabel || ''} ${h.thought || ''}`.toLowerCase();
          return /\bcomment\b/.test(label) && !label.includes('add a comment');
        });
        if (typedComment && submittedComment) {
          m.status = 'completed';
        }
      } else if (m.type === 'gmail_open_thread') {
        const isThreadOpen = /#(?:inbox|sent|all|starred|drafts|search|label)\/[a-zA-Z0-9_-]{10,}/i.test(currentHref);
        const clickedSent = history.some(h => h.action === 'click' && /\bsent\b/i.test(`${h.targetLabel || ''} ${h.thought || ''}`));
        if (isThreadOpen && (!m.wantsSent || currentHref.includes('#sent/') || clickedSent)) {
          m.status = 'completed';
        }
      } else if (m.type === 'gmail_reply_open') {
        const clickedReply = history.some(h =>
          h.action === 'click' && /\breply\b/i.test(`${h.targetLabel || ''} ${h.thought || ''}`)
        );
        if (clickedReply) {
          m.status = 'completed';
        }
      } else if (m.type === 'gmail_compose') {
        const clickedCompose = history.some(h =>
          h.action === 'click' && /\bcompose\b/i.test(`${h.targetLabel || ''} ${h.thought || ''}`)
        );
        if (currentHref.includes('compose=') || clickedCompose) {
          m.status = 'completed';
        }
      } else if (m.type === 'gmail_recipient') {
        const toActions = history.filter(h => {
          if (h.action !== 'type') return false;
          if (h.url && !h.url.toLowerCase().includes('mail.google.com')) return false;
          const label = String(h.targetLabel || '').toLowerCase();
          if (/\b(cc|bcc|subject|body|message body|search mail)\b/.test(label)) return false;
          return true;
        });
        const required = Array.isArray(m.requiredRecipients) && m.requiredRecipients.length > 0
          ? m.requiredRecipients
          : (m.recipientHint ? [m.recipientHint] : []);

        if (required.length > 0) {
          const allEntered = required.every(req =>
            toActions.some(h => String(h.value || '').toLowerCase().includes(req.toLowerCase()) ||
                                String(h.thought || '').toLowerCase().includes(req.toLowerCase()))
          );
          if (allEntered) {
            m.status = 'completed';
          }
        } else {
          const typedTo = toActions.some(h => /\b(to|recipient|recipients|address|email)\b/i.test(`${h.targetLabel || ''} ${h.thought || ''}`));
          if (typedTo) m.status = 'completed';
        }
      } else if (m.type === 'gmail_cc') {
        const ccActions = history.filter(h => {
          if (h.action !== 'type') return false;
          if (h.url && !h.url.toLowerCase().includes('mail.google.com')) return false;
          const ctx = `${h.targetLabel || ''} ${h.thought || ''}`.toLowerCase();
          return /\bcc\b/.test(ctx);
        });
        const requiredCc = Array.isArray(m.requiredCc) ? m.requiredCc : [];
        if (requiredCc.length > 0) {
          const allCcEntered = requiredCc.every(req =>
            ccActions.some(h => String(h.value || '').toLowerCase().includes(req.toLowerCase())) ||
            history.some(h => h.action === 'type' && String(h.value || '').toLowerCase().includes(req.toLowerCase()) && !/\b(to recipients|subject|message body)\b/i.test(String(h.targetLabel || '')))
          );
          if (allCcEntered) m.status = 'completed';
        } else if (ccActions.length > 0) {
          m.status = 'completed';
        }
      } else if (m.type === 'gmail_body') {
        const typedBody = history.some(h => {
          if (h.action !== 'type') return false;
          if (h.url && !h.url.toLowerCase().includes('mail.google.com')) return false;
          const label = String(h.targetLabel || '').toLowerCase();
          if (/\b(to|recipient|recipients|cc|bcc|search mail)\b/.test(label)) return false;
          // Do NOT match the word "compose" in thought ("into the compose To field") — require body/subject target!
          return /\b(body|message body|subject)\b/.test(label) ||
                 /\b(typed|entering|filling)\s+(?:the\s+)?(?:subject|message\s+body|email\s+body)\b/i.test(String(h.thought || ''));
        });
        if (typedBody) {
          m.status = 'completed';
        }
      } else if (m.type === 'interact') {
        if (hasClicked || hasTyped) {
          m.status = 'completed';
        }
      } else if (m.type === 'verify_playback') {
        if (currentHref.includes('/watch') && history.some(h => h.action === 'finish')) {
          m.status = 'completed';
        }
      } else if (m.type === 'verify_doc' || m.type === 'verify') {
        if (history.some(h => h.action === 'finish')) {
          m.status = 'completed';
        }
      }
    }

    let activeIndex = plan.findIndex(m => m.status === 'pending' || m.status === 'in_progress');
    if (activeIndex === -1) {
      activeIndex = plan.length - 1;
    } else {
      plan[activeIndex].status = 'in_progress';
    }

    const isAllCompleted = plan.every(m => m.status === 'completed');

    return {
      plan,
      activeIndex,
      activeMilestone: plan[activeIndex] || null,
      isAllCompleted
    };
  }

  /**
   * Generates a structured prompt block for LLM providers detailing the roadmap.
   */
  static formatPlanForPrompt(plan, activeIndex = 0) {
    if (!plan || plan.length === 0) return '';

    const lines = [
      "=== STRUCTURED EXECUTION PLAN & ACTIVE MILESTONES ===",
      "You MUST follow this roadmap sequentially. Do NOT return \"finish\" while any non-verify milestone is still [ACTIVE 🔄] or [PENDING ⏳]."
    ];

    plan.forEach((m, idx) => {
      const statusSymbol = m.status === 'completed' ? '[COMPLETED ✅]' : (idx === activeIndex ? '[ACTIVE 🔄]' : '[PENDING ⏳]');
      lines.push(`${idx + 1}. ${statusSymbol} ${m.title} — ${m.description}`);
    });

    const current = plan[activeIndex];
    if (current) {
      lines.push(`\nCURRENT ACTIVE MILESTONE: #${activeIndex + 1} "${current.title}"`);
      lines.push(`GOAL FOR THIS STEP: Execute the single next immediate action to make progress on Milestone #${activeIndex + 1}.`);
    }

    lines.push("====================================================\n");
    return lines.join('\n');
  }
}
