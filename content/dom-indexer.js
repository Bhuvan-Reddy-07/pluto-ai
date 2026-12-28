/**
 * AutoBrowser AI - DOM Indexer & Set-of-Marks (SoM) Visual Grounder
 */

(function () {
  window.__AutoBrowserDOM = {
    tagMap: new Map(),
    badgeContainer: null,

    /**
     * Queries elements across light DOM AND open Shadow DOM roots
     * (unlocks Google Colab, Material Web, YouTube Polymer, Reddit, etc.)
     */
    querySelectorAllDeep(selector, root = document) {
      const results = [];
      const seen = new Set();
      const visit = (node) => {
        if (!node || typeof node.querySelectorAll !== 'function') return;
        let matched = [];
        try {
          matched = node.querySelectorAll(selector);
        } catch (e) {}
        for (const el of matched) {
          if (!seen.has(el)) {
            seen.add(el);
            results.push(el);
          }
        }
        let all = [];
        try {
          all = node.querySelectorAll('*');
        } catch (e) {}
        for (const el of all) {
          if (el.shadowRoot) {
            visit(el.shadowRoot);
          }
        }
      };
      visit(root);
      return results;
    },

    /**
     * Finds and indexes all interactive elements currently visible in the viewport
     */
    indexAndTagElements() {
      this.cleanupTags();

      // Create overlay container
      this.badgeContainer = document.createElement('div');
      this.badgeContainer.id = 'autobrowser-tag-container';
      this.badgeContainer.style.position = 'absolute';
      this.badgeContainer.style.top = '0';
      this.badgeContainer.style.left = '0';
      this.badgeContainer.style.width = '100%';
      this.badgeContainer.style.height = '100%';
      this.badgeContainer.style.pointerEvents = 'none';
      this.badgeContainer.style.zIndex = '2147483639';
      document.body.appendChild(this.badgeContainer);

      this.tagMap.clear();

      // Target interactive selectors
      const selector = [
        'a[href]',
        'button',
        'input',
        'select',
        'textarea',
        '[role="button"]',
        '[role="link"]',
        '[role="tab"]',
        '[role="checkbox"]',
        '[role="radio"]',
        '[role="switch"]',
        '[role="menuitem"]',
        '[role="option"]',
        '[role="searchbox"]',
        '[role="combobox"]',
        '[role="textbox"]',
        'tr.zA',
        '[role="row"]',
        '[contenteditable="true"]',
        '[contenteditable=""]',
        '.kix-page',
        '.kix-canvas-tile-content',
        '.kix-appview-editor',
        '.docs-editor-container',
        '.notion-page-content',
        '.monaco-editor',
        '[tabindex]:not([tabindex="-1"])',
        '[onclick]',
        '[data-action]',
        '.btn',
        '.button',
        '.clickable'
      ].join(', ');

      // Prioritize high-value interactive targets (Active dialogs/modals, Autocomplete options, Search boxes, Video results, Doc Canvas, Auth fields)
      const openDialog = Array.from(document.querySelectorAll('[role="dialog"]')).find(d => {
        const r = d.getBoundingClientRect();
        const s = window.getComputedStyle(d);
        return r.width > 120 && r.height > 80 && s.display !== 'none' && s.visibility !== 'hidden';
      }) || null;
      const dialogControls = openDialog
        ? Array.from(openDialog.querySelectorAll('input, textarea, [contenteditable="true"], [role="combobox"], [role="textbox"], [role="button"], button, [aria-label*="To" i], [aria-label*="Cc" i], [aria-label*="Bcc" i], [aria-label*="Subject" i], [aria-label*="Message Body" i], [aria-label*="Send" i]'))
        : [];
      const autocompleteOptions = Array.from(document.querySelectorAll('[role="listbox"] [role="option"], [role="option"][aria-selected]'));
      const specialDocCanvas = document.querySelector('.kix-page, .kix-canvas-tile-content, .docs-editor-container, [contenteditable="true"]');
      const ytSearchInput = document.querySelector('ytd-searchbox input#search, input#search, input[name="search_query"]');
      const gSearchInput = document.querySelector('textarea[name="q"], input[name="q"]');
      const ytVideoResults = Array.from(document.querySelectorAll('ytd-video-renderer a#video-title, a#video-title, a[href*="/watch?v="]'));
      const isroAuthFields = Array.from(document.querySelectorAll('input[name="officer_id"], input[name="pwd"], input[type="password"], input[name="pan_number"], .btn-mission-auth, button[type="submit"]'));
      const gmailNavAndRows = Array.from(document.querySelectorAll('[role="navigation"] a[href], [role="navigation"] [role="link"], tr.zA')).slice(0, 40);

      let rawElements = this.querySelectorAllDeep(selector);
      const priorityElements = [
        ...autocompleteOptions,
        ...dialogControls,
        specialDocCanvas,
        ytSearchInput,
        gSearchInput,
        ...isroAuthFields,
        ...ytVideoResults,
        ...gmailNavAndRows
      ].filter(Boolean);

      for (let i = priorityElements.length - 1; i >= 0; i--) {
        const el = priorityElements[i];
        const idx = rawElements.indexOf(el);
        if (idx > -1) rawElements.splice(idx, 1);
        rawElements.unshift(el);
      }
      rawElements = rawElements.slice(0, 180);

      const viewportWidth = window.innerWidth;
      const viewportHeight = window.innerHeight;
      const scrollX = window.scrollX || window.pageXOffset;
      const scrollY = window.scrollY || window.pageYOffset;

      const tagCatalog = [];
      let tagIndex = 1;

      for (const el of rawElements) {
        // Skip sidebar itself and internal containers
        if (el.closest('#autobrowser-sidebar-container') || el.closest('#autobrowser-left-bar-container') || el.closest('#autobrowser-tag-container')) {
          continue;
        }

        // Visibility & layout checks
        const rect = el.getBoundingClientRect();
        if (rect.width <= 4 || rect.height <= 4) continue;
        
        // Element must be inside or immediately adjacent to viewport
        if (
          rect.bottom < 0 ||
          rect.top > viewportHeight ||
          rect.right < 0 ||
          rect.left > viewportWidth
        ) {
          continue;
        }

        const style = window.getComputedStyle(el);
        if (
          style.display === 'none' ||
          style.visibility === 'hidden' ||
          style.opacity === '0' ||
          style.pointerEvents === 'none'
        ) {
          continue;
        }

        // Skip background elements physically occluded behind an open dialog/modal (prevents clicking inbox rows behind Gmail Compose)
        if (openDialog && !openDialog.contains(el) && !el.closest('[role="listbox"]')) {
          const cx = Math.min(viewportWidth - 1, Math.max(0, rect.left + rect.width / 2));
          const cy = Math.min(viewportHeight - 1, Math.max(0, rect.top + rect.height / 2));
          if (typeof document.elementFromPoint === 'function') {
            const topEl = document.elementFromPoint(cx, cy);
            if (topEl && openDialog.contains(topEl)) {
              continue;
            }
          }
        }

        const currentTag = String(tagIndex++);
        this.tagMap.set(currentTag, el);
        el.setAttribute('data-autobrowser-tag', currentTag);

        // Compute badge position (absolute on page)
        const badgeTop = rect.top + scrollY;
        const badgeLeft = rect.left + scrollX;

        // Render visual badge badge
        const badge = document.createElement('div');
        badge.className = 'autobrowser-tag-badge';
        badge.textContent = currentTag;
        badge.style.top = `${badgeTop}px`;
        badge.style.left = `${badgeLeft}px`;
        this.badgeContainer.appendChild(badge);

        const isDocCanvas = el.classList?.contains('kix-page') ||
                            el.classList?.contains('kix-canvas-tile-content') ||
                            el.classList?.contains('kix-appview-editor') ||
                            el.classList?.contains('docs-editor-container') ||
                            el.classList?.contains('notion-page-content');

        const rawFieldValue = (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') ? el.value : '';
        const isSecretInput = el.type === 'password' || el.getAttribute('type') === 'password' || /pwd|password|passcode|cvv|secret|token/i.test(el.name || '') || /pwd|password|passcode|cvv|secret|token/i.test(el.id || '');
        const safeText = isDocCanvas ? 'Google Docs Document Canvas Editor' : this.redactInlinePII(this.cleanText(el.innerText || el.textContent || ''));
        const safeValue = (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')
          ? (isSecretInput ? '[REDACTED_PASSWORD_FIELD]' : this.redactInlinePII(rawFieldValue))
          : '';

        // Extract metadata for the AI
        const tagMeta = {
          tag: currentTag,
          tagName: isDocCanvas ? 'DOCUMENT_EDITOR' : el.tagName,
          text: safeText,
          placeholder: isDocCanvas ? 'Document Body' : (el.placeholder || ''),
          ariaLabel: isDocCanvas ? 'Google Docs Document Editor Canvas' : this.redactInlinePII(el.getAttribute('aria-label') || el.getAttribute('title') || ''),
          name: el.getAttribute('name') || el.getAttribute('id') || (isDocCanvas ? 'docs_editor' : ''),
          id: el.id || '',
          role: isDocCanvas ? 'textbox' : (el.getAttribute('role') || ''),
          ariaPressed: el.getAttribute('aria-pressed') || '',
          type: el.getAttribute('type') || (el.tagName === 'INPUT' ? 'text' : (isDocCanvas ? 'editor' : '')),
          href: el.getAttribute('href') || '',
          isContentEditable: Boolean(el.isContentEditable || isDocCanvas),
          value: safeValue,
          rect: {
            x: Math.round(rect.x),
            y: Math.round(rect.y),
            width: Math.round(rect.width),
            height: Math.round(rect.height)
          }
        };

        tagCatalog.push(tagMeta);
      }

      const dialogTag = openDialog ? 'DIALOG_OPEN' : '';
      return {
        url: window.location.href,
        title: document.title,
        hasOpenDialog: Boolean(dialogTag),
        scrollPosition: { x: scrollX, y: scrollY },
        viewport: { width: viewportWidth, height: viewportHeight },
        tags: tagCatalog
      };
    },

    cleanText(str) {
      if (!str) return '';
      return str.replace(/\s+/g, ' ').trim().slice(0, 100);
    },

    redactInlinePII(str) {
      if (!str || typeof str !== 'string') return '';
      return str
        .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED_JWT]')
        .replace(/\bAIza[0-9A-Za-z-_]{30,40}\b/g, '[REDACTED_API_KEY]')
        .replace(/\bsk-[a-zA-Z0-9_-]{20,}\b/g, '[REDACTED_API_KEY]')
        .replace(/\b(?:\d{4}[-\s]?){3}\d{4}\b/g, '[REDACTED_CARD]')
        .replace(/\b\d{4}\s\d{4}\s\d{4}\b/g, '[REDACTED_AADHAAR]')
        .replace(/\b\d{3}-\d{2}-\d{4}\b/g, '[REDACTED_SSN]')
        .replace(/\b[A-Z]{5}[0-9]{4}[A-Z]{1}\b/g, '[REDACTED_PAN]')
        .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[REDACTED_EMAIL]')
        .replace(/(?:\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b/g, '[REDACTED_PHONE]');
    },

    getElementByTag(tag) {
      if (!tag) return null;
      if (this.tagMap.size === 0) {
        this.indexAndTagElements();
      }

      const cleanTag = String(tag).replace(/^TAG_/i, '').replace(/[\[\]]/g, '').trim();
      let el = this.tagMap.get(cleanTag) || document.querySelector(`[data-autobrowser-tag="${cleanTag}"]`);

      // If element was detached due to dynamic React/Vue re-render, attempt re-indexing
      if (!el || !el.isConnected) {
        this.indexAndTagElements();
        el = this.tagMap.get(cleanTag) || document.querySelector(`[data-autobrowser-tag="${cleanTag}"]`);
      }

      // Fallback 1: ID or CSS selector query
      if (!el) {
        try {
          el = document.getElementById(cleanTag) || document.querySelector(cleanTag);
        } catch (e) {}
      }

      // Fallback 2: Name / Placeholder / Aria-label
      if (!el) {
        try {
          el = document.querySelector(`[name="${cleanTag}"]`) || 
               document.querySelector(`[placeholder*="${cleanTag}"]`) ||
               document.querySelector(`[aria-label*="${cleanTag}"]`);
        } catch (e) {}
      }

      // Fallback 3: Fuzzy text match across clickable elements
      if (!el) {
        const lowerSearch = cleanTag.toLowerCase();
        for (const [_, candidate] of this.tagMap.entries()) {
          const text = (candidate.innerText || candidate.value || candidate.getAttribute('aria-label') || candidate.getAttribute('name') || candidate.id || '').toLowerCase();
          if (text && (text.includes(lowerSearch) || lowerSearch.includes(text))) {
            el = candidate;
            break;
          }
        }
      }

      // Fallback 4: Any input / button on page matching
      if (!el) {
        const allInteractive = Array.from(document.querySelectorAll('input, button, select, textarea, a'));
        const lowerSearch = cleanTag.toLowerCase();
        for (const candidate of allInteractive) {
          const text = (candidate.innerText || candidate.value || candidate.getAttribute('placeholder') || candidate.getAttribute('aria-label') || candidate.getAttribute('name') || candidate.id || '').toLowerCase();
          if (text && (text.includes(lowerSearch) || lowerSearch.includes(text))) {
            el = candidate;
            break;
          }
        }
      }

      return el;
    },

    hideTags() {
      if (this.badgeContainer) {
        this.badgeContainer.style.display = 'none';
      }
    },

    showTags() {
      if (this.badgeContainer) {
        this.badgeContainer.style.display = 'block';
      }
    },

    cleanupTags() {
      if (this.badgeContainer) {
        this.badgeContainer.remove();
        this.badgeContainer = null;
      }
      const existingBadges = document.querySelectorAll('.autobrowser-tag-badge, #autobrowser-tag-container');
      existingBadges.forEach(b => b.remove());
    }
  };

  window.__PLUTO__ = window.__PLUTO__ || {};
  window.__PLUTO__.dom = window.__AutoBrowserDOM;
  window.__PLUTO__.domCondenser = {
    condense: () => window.__AutoBrowserDOM.indexAndTagElements(),
    detectOverlay: () => false
  };
})();
