/**
 * HelaCore JavaScript SDK
 * A lightweight payment modal for accepting payments via HelaCore
 * 
 * Usage:
 *   const handler = HelaCore.setup({
 *     key: 'key_checkout_identifier_from_create_response',
 *     clientSecret: 'pi_xxx_secret_xxx',
 *     amount: 10000,
 *     currency: 'KES',
 *     email: 'customer@example.com',
 *     onSuccess: function(response) { ... },
 *     onClose: function() { ... },
 *     onError: function(error) { ... }
 *   });
 *   
 *   handler.openModal();
 */
(function(window, document) {
  'use strict';

  // SDK Configuration
  const SDK_VERSION = '1.0.0';
  const DEFAULT_API_BASE_URL = 'https://api.helacore.com/api/v1/external';
  const POLL_INTERVAL = 3000; // 3 seconds
  const MAX_POLL_ATTEMPTS = 60; // 3 minutes max
  const SDK_SCRIPT_SRC = document.currentScript && document.currentScript.src ? document.currentScript.src : '';

  function normalizeApiBaseUrl(url) {
    if (!url || typeof url !== 'string') return null;
    return url.replace(/\/+$/, '');
  }

  function deriveApiBaseUrlFromScript() {
    if (!SDK_SCRIPT_SRC) return null;

    try {
      const scriptUrl = new URL(SDK_SCRIPT_SRC, window.location.href);
      return `${scriptUrl.origin}/api/v1/external`;
    } catch (error) {
      return null;
    }
  }

  function resolveApiBaseUrl(config) {
    return normalizeApiBaseUrl(config && config.apiBaseUrl)
      || normalizeApiBaseUrl(window.HELACORE_API_BASE_URL)
      || deriveApiBaseUrlFromScript()
      || DEFAULT_API_BASE_URL;
  }

  function resolveEnvironmentMode(config) {
    const mode = config && typeof config.environmentMode === 'string'
      ? config.environmentMode.toLowerCase()
      : null;

    if (mode === 'live' || mode === 'test') {
      return mode;
    }

    const key = config && typeof config.key === 'string' ? config.key : '';
    if (key.startsWith('pk_live_')) return 'live';
    if (key.startsWith('pk_test_')) return 'test';

    return 'test';
  }

  function pruneObject(value) {
    return Object.fromEntries(
      Object.entries(value).filter(([, entry]) => {
        if (entry === undefined || entry === null) {
          return false;
        }

        if (Array.isArray(entry)) {
          return entry.length > 0;
        }

        if (typeof entry === 'string') {
          return entry.trim() !== '';
        }

        return true;
      })
    );
  }

  function detectBrowser(userAgent) {
    const matchers = [
      { name: 'Edge', pattern: /edg\/([\d.]+)/i },
      { name: 'Chrome', pattern: /chrome\/([\d.]+)/i },
      { name: 'Firefox', pattern: /firefox\/([\d.]+)/i },
      { name: 'Safari', pattern: /version\/([\d.]+).*safari/i },
    ];

    for (const matcher of matchers) {
      const match = userAgent.match(matcher.pattern);
      if (match) {
        return { name: matcher.name, version: match[1] };
      }
    }

    return {};
  }

  function detectOs(userAgent, platform) {
    const normalizedPlatform = String(platform || '').toLowerCase();

    if (/windows/i.test(userAgent)) {
      const version = userAgent.match(/windows nt ([\d.]+)/i);
      return { name: 'Windows', version: version ? version[1] : undefined };
    }

    if (/android/i.test(userAgent)) {
      const version = userAgent.match(/android ([\d.]+)/i);
      return { name: 'Android', version: version ? version[1] : undefined };
    }

    if (/iphone|ipad|ipod/i.test(userAgent)) {
      const version = userAgent.match(/os ([\d_]+)/i);
      return { name: 'iOS', version: version ? version[1].replace(/_/g, '.') : undefined };
    }

    if (/mac/i.test(userAgent) || normalizedPlatform.includes('mac')) {
      const version = userAgent.match(/mac os x ([\d_]+)/i);
      return { name: 'macOS', version: version ? version[1].replace(/_/g, '.') : undefined };
    }

    if (/linux/i.test(userAgent) || normalizedPlatform.includes('linux')) {
      return { name: 'Linux' };
    }

    return {};
  }

  function detectAutomation() {
    const windowFlags = [
      '_phantom',
      '__nightmare',
      '__selenium_unwrapped',
      '__webdriver_script_fn',
      'domAutomation',
      'domAutomationController',
    ];

    return navigator.webdriver === true || windowFlags.some((flag) => flag in window);
  }

  function fallbackHash(value) {
    let hash = 0;

    for (let index = 0; index < value.length; index += 1) {
      hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
    }

    return hash.toString(16).padStart(8, '0');
  }

  async function sha256Hex(value) {
    if (!window.crypto || !window.crypto.subtle || typeof TextEncoder === 'undefined') {
      return fallbackHash(value);
    }

    const digest = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
    return Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
  }

  async function collectDeviceFingerprintPayload() {
    try {
      const userAgent = navigator.userAgent || '';
      const platform = navigator.platform || '';
      const browser = detectBrowser(userAgent);
      const os = detectOs(userAgent, platform);
      const plugins = Array.from(navigator.plugins || []).map((plugin) => plugin.name).filter(Boolean);
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
      const maxTouchPoints = navigator.maxTouchPoints || 0;
      const screenResolution = window.screen ? `${window.screen.width}x${window.screen.height}` : undefined;
      const viewport = `${window.innerWidth}x${window.innerHeight}`;
      const colorDepth = window.screen ? window.screen.colorDepth : undefined;
      const hardwareConcurrency = navigator.hardwareConcurrency;
      const deviceMemory = navigator.deviceMemory;

      const deviceData = pruneObject({
        user_agent: userAgent || undefined,
        screen_resolution: screenResolution,
        viewport,
        timezone,
        language: navigator.language || (navigator.languages && navigator.languages[0]) || undefined,
        platform: platform || undefined,
        color_depth: colorDepth,
        hardware_concurrency: hardwareConcurrency,
        device_memory: deviceMemory,
        max_touch_points: maxTouchPoints,
        touch_support: maxTouchPoints > 0 || 'ontouchstart' in window,
        webdriver: navigator.webdriver === true,
        automation: detectAutomation(),
        browser_name: browser.name,
        browser_version: browser.version,
        os_name: os.name,
        os_version: os.version,
        current_url: window.location.href,
        referrer: document.referrer || undefined,
        plugins,
      });

      const fingerprintSeed = [
        deviceData.user_agent || '',
        deviceData.screen_resolution || '',
        deviceData.timezone || '',
        deviceData.language || '',
        deviceData.platform || '',
        deviceData.color_depth || '',
        deviceData.hardware_concurrency || '',
      ].join('|');

      return pruneObject({
        device_fingerprint: fingerprintSeed ? await sha256Hex(fingerprintSeed) : undefined,
        user_agent: userAgent || undefined,
        device_data: deviceData,
      });
    } catch (error) {
      console.warn('Unable to collect device fingerprint payload', error);
      return {};
    }
  }

  // Cached payment methods per payment intent client secret
  let cachedPaymentMethods = {};
  // Country phone prefixes
  const COUNTRY_PREFIXES = {
    KE: '+254',
    TZ: '+255',
    UG: '+256',
    GH: '+233',
    NG: '+234',
    ET: '+251',
    RW: '+250',
    ZA: '+27',
  };

  /**
   * HelaCore Handler Class
   */
  class HelaCoreHandler {
    constructor(config) {
      this.validateConfig(config);
      
      this.config = {
        key: config.key,
        clientSecret: config.clientSecret,
        amount: config.amount,
        currency: config.currency || 'KES',
        email: config.email || '',
        phone: config.phone || '',
        redirectUrl: config.redirectUrl || '',
        metadata: config.metadata || {},
        onSuccess: config.onSuccess || function() {},
        onClose: config.onClose || function() {},
        onError: config.onError || function() {},
        customizations: config.customizations || {},
      };
      this.apiBaseUrl = resolveApiBaseUrl(config);
      this.environmentMode = resolveEnvironmentMode(config);

      this.modal = null;
      this.overlay = null;
      this.selectedOption = null;
      this.paymentMethods = [];
      this.pollAttempts = 0;
      this.pollTimer = null;
      this.isProcessing = false;
    }

    validateConfig(config) {
      if (!config.key) {
        throw new Error('HelaCore: checkout_key is required');
      }
      if (!config.clientSecret) {
        throw new Error('HelaCore: clientSecret is required');
      }
      if (!config.amount || config.amount <= 0) {
        throw new Error('HelaCore: Valid amount is required');
      }
    }

    /**
     * Open the payment modal
     */
    openModal() {
      this.injectStyles();
      this.createModal();
      this.showPaymentMethodSelection();
    }

    /**
     * Close the modal
     */
    closeModal() {
      if (this.pollTimer) {
        clearInterval(this.pollTimer);
        this.pollTimer = null;
      }
      
      if (this.overlay) {
        this.overlay.classList.add('helacore-fade-out');
        setTimeout(() => {
          if (this.overlay && this.overlay.parentNode) {
            this.overlay.parentNode.removeChild(this.overlay);
          }
          this.overlay = null;
          this.modal = null;
        }, 200);
      }
      
      this.config.onClose();
    }

    /**
     * Inject SDK styles
     */
    injectStyles() {
      if (document.getElementById('helacore-styles')) return;

      const styles = document.createElement('style');
      styles.id = 'helacore-styles';
      styles.textContent = `
        .helacore-overlay {
          position: fixed;
          top: 0;
          left: 0;
          right: 0;
          bottom: 0;
          background: rgba(0, 0, 0, 0.6);
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 16px;
          box-sizing: border-box;
          overflow-y: auto;
          z-index: 999999;
          animation: helacore-fade-in 0.2s ease-out;
        }
        
        .helacore-fade-out {
          animation: helacore-fade-out 0.2s ease-out forwards;
        }
        
        @keyframes helacore-fade-in {
          from { opacity: 0; }
          to { opacity: 1; }
        }
        
        @keyframes helacore-fade-out {
          from { opacity: 1; }
          to { opacity: 0; }
        }
        
        .helacore-modal {
          background: #ffffff;
          border-radius: 12px;
          width: 100%;
          max-width: 420px;
          max-height: min(90vh, 760px);
          max-height: min(90dvh, 760px);
          display: flex;
          flex-direction: column;
          overflow: hidden;
          box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.25);
          animation: helacore-slide-up 0.3s ease-out;
        }
        
        @keyframes helacore-slide-up {
          from { transform: translateY(20px); opacity: 0; }
          to { transform: translateY(0); opacity: 1; }
        }
        
        .helacore-header {
          padding: 20px 24px;
          border-bottom: 1px solid #e5e7eb;
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-shrink: 0;
        }
        
        .helacore-logo {
          font-size: 20px;
          font-weight: 700;
          color: #1f2937;
        }
        
        .helacore-close {
          background: none;
          border: none;
          font-size: 24px;
          cursor: pointer;
          color: #9ca3af;
          padding: 0;
          line-height: 1;
        }
        
        .helacore-close:hover {
          color: #6b7280;
        }
        
        .helacore-amount {
          padding: 20px 24px;
          background: #f9fafb;
          text-align: center;
          flex-shrink: 0;
        }
        
        .helacore-amount-label {
          font-size: 14px;
          color: #6b7280;
          margin-bottom: 4px;
        }
        
        .helacore-amount-value {
          font-size: 32px;
          font-weight: 700;
          color: #1f2937;
        }
        
        .helacore-content {
          padding: 24px;
          flex: 1 1 auto;
          overflow-y: auto;
          min-height: 0;
          -webkit-overflow-scrolling: touch;
        }
        
        .helacore-section-title {
          font-size: 14px;
          font-weight: 600;
          color: #374151;
          margin-bottom: 12px;
        }
        
        .helacore-providers {
          display: grid;
          gap: 8px;
        }
        
        .helacore-provider {
          display: flex;
          align-items: center;
          padding: 16px;
          border: 2px solid #e5e7eb;
          border-radius: 8px;
          cursor: pointer;
          transition: all 0.15s ease;
          background: #ffffff;
        }
        
        .helacore-provider:hover {
          border-color: #3b82f6;
          background: #f0f9ff;
        }
        
        .helacore-provider.selected {
          border-color: #3b82f6;
          background: #eff6ff;
        }
        
        .helacore-provider-icon {
          width: 40px;
          height: 40px;
          border-radius: 8px;
          background: #f3f4f6;
          display: flex;
          align-items: center;
          justify-content: center;
          font-size: 20px;
          margin-right: 12px;
        }
        
        .helacore-provider-name {
          font-weight: 500;
          color: #1f2937;
        }
        
        .helacore-provider-check {
          margin-left: auto;
          color: #3b82f6;
          display: none;
        }
        
        .helacore-provider.selected .helacore-provider-check {
          display: block;
        }
        
        .helacore-form {
          margin-top: 20px;
        }
        
        .helacore-input-group {
          margin-bottom: 16px;
        }
        
        .helacore-label {
          display: block;
          font-size: 14px;
          font-weight: 500;
          color: #374151;
          margin-bottom: 6px;
        }
        
        .helacore-input {
          width: 100%;
          padding: 12px 16px;
          border: 2px solid #e5e7eb;
          border-radius: 8px;
          font-size: 16px;
          transition: border-color 0.15s ease;
          box-sizing: border-box;
        }
        
        .helacore-input:focus {
          outline: none;
          border-color: #3b82f6;
        }
        
        .helacore-input::placeholder {
          color: #9ca3af;
        }
        
        .helacore-btn {
          width: 100%;
          padding: 14px 24px;
          border: none;
          border-radius: 8px;
          font-size: 16px;
          font-weight: 600;
          cursor: pointer;
          transition: all 0.15s ease;
        }
        
        .helacore-btn-primary {
          background: #3b82f6;
          color: #ffffff;
        }
        
        .helacore-btn-primary:hover {
          background: #2563eb;
        }
        
        .helacore-btn-primary:disabled {
          background: #93c5fd;
          cursor: not-allowed;
        }
        
        .helacore-processing {
          text-align: center;
          padding: 40px 24px;
        }
        
        .helacore-spinner {
          width: 48px;
          height: 48px;
          border: 4px solid #e5e7eb;
          border-top-color: #3b82f6;
          border-radius: 50%;
          animation: helacore-spin 1s linear infinite;
          margin: 0 auto 20px;
        }
        
        @keyframes helacore-spin {
          to { transform: rotate(360deg); }
        }
        
        .helacore-processing-text {
          font-size: 16px;
          color: #374151;
          margin-bottom: 8px;
        }
        
        .helacore-processing-hint {
          font-size: 14px;
          color: #6b7280;
        }
        
        .helacore-result {
          text-align: center;
          padding: 40px 24px;
        }
        
        .helacore-result-icon {
          font-size: 64px;
          margin-bottom: 16px;
        }
        
        .helacore-result-title {
          font-size: 20px;
          font-weight: 600;
          color: #1f2937;
          margin-bottom: 8px;
        }
        
        .helacore-result-message {
          font-size: 14px;
          color: #6b7280;
          margin-bottom: 24px;
        }
        
        .helacore-error {
          padding: 12px 16px;
          background: #fef2f2;
          border: 1px solid #fecaca;
          border-radius: 8px;
          color: #dc2626;
          font-size: 14px;
          margin-bottom: 16px;
        }
        
        .helacore-footer {
          padding: 16px 24px;
          border-top: 1px solid #e5e7eb;
          text-align: center;
          flex-shrink: 0;
        }
        
        .helacore-secured {
          font-size: 12px;
          color: #9ca3af;
        }
        
        .helacore-secured svg {
          vertical-align: middle;
          margin-right: 4px;
        }
        
        @media (max-width: 480px) {
          .helacore-overlay {
            padding: 0;
            align-items: flex-end;
          }

          .helacore-modal {
            max-width: 100%;
            max-height: 100vh;
            max-height: 100dvh;
            min-height: 100vh;
            min-height: 100dvh;
            border-radius: 16px 16px 0 0;
          }

          .helacore-header,
          .helacore-amount,
          .helacore-content,
          .helacore-footer {
            padding-left: 18px;
            padding-right: 18px;
          }
        }
      `;
      document.head.appendChild(styles);
    }

    /**
     * Create the modal structure
     */
    createModal() {
      this.overlay = document.createElement('div');
      this.overlay.className = 'helacore-overlay';
      this.overlay.onclick = (e) => {
        if (e.target === this.overlay && !this.isProcessing) {
          this.closeModal();
        }
      };

      this.modal = document.createElement('div');
      this.modal.className = 'helacore-modal';
      
      this.overlay.appendChild(this.modal);
      document.body.appendChild(this.overlay);
    }

    /**
     * Format currency amount
     */
    formatAmount(amount, currency) {
      const formatter = new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: currency,
        minimumFractionDigits: 0,
        maximumFractionDigits: 2,
      });
      return formatter.format(amount / 100);
    }

    /**
     * Show payment method selection screen
     */
    showPaymentMethodSelection() {
      const amount = this.formatAmount(this.config.amount, this.config.currency);
      
      this.modal.innerHTML = `
        <div class="helacore-header">
          <div class="helacore-logo">HelaCore</div>
          <button class="helacore-close" aria-label="Close">&times;</button>
        </div>
        
        <div class="helacore-amount">
          <div class="helacore-amount-label">Amount to pay</div>
          <div class="helacore-amount-value">${amount}</div>
        </div>
        
        <div class="helacore-content">
          <div class="helacore-section-title">Select payment method</div>
          <div class="helacore-providers" id="helacore-options"></div>
          
          <div class="helacore-form" id="helacore-form" style="display: none;">
            <div id="helacore-fields"></div>
            
            <div id="helacore-error" class="helacore-error" style="display: none;"></div>
            
            <button class="helacore-btn helacore-btn-primary" id="helacore-pay-btn" disabled>
              Pay ${amount}
            </button>
          </div>
        </div>
        
        <div class="helacore-footer">
          <div class="helacore-secured">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <rect x="3" y="11" width="18" height="11" rx="2" ry="2"/>
              <path d="M7 11V7a5 5 0 0 1 10 0v4"/>
            </svg>
            Secured by HelaCore
          </div>
        </div>
      `;

      this.bindPaymentMethodEvents();
      this.loadCheckoutOptions();
    }

    async loadCheckoutOptions() {
      const container = document.getElementById('helacore-options');
      
      try {
        this.paymentMethods = await this.fetchPaymentMethods();
        const options = this.buildCheckoutOptions(this.paymentMethods);
        
        if (options.length === 0) {
          container.innerHTML = `
            <div class="helacore-error">
              No payment methods available for this payment intent.
            </div>
          `;
          return;
        }
        
        options.forEach(option => {
          const div = document.createElement('div');
          div.className = 'helacore-provider';
          div.dataset.option = option.id;
          div.innerHTML = `
            <div class="helacore-provider-icon">${option.icon || '💳'}</div>
            <div class="helacore-provider-name">${option.name}</div>
            <div class="helacore-provider-check">✓</div>
          `;
          div.onclick = () => this.selectCheckoutOption(option);
          container.appendChild(div);
        });
      } catch (error) {
        console.error('Failed to load payment methods:', error);
        container.innerHTML = `
          <div class="helacore-error">
            Failed to load payment methods. Please try again.
          </div>
        `;
      }
    }

    /**
     * Fetch payment methods from API
     */
    async fetchPaymentMethods() {
      const cacheKey = this.config.clientSecret;

      // Return cached if available
      if (cachedPaymentMethods[cacheKey]) {
        return cachedPaymentMethods[cacheKey];
      }

      const url = `${this.apiBaseUrl}/checkout/payment-methods?client_secret=${encodeURIComponent(this.config.clientSecret)}`;
      
      const response = await fetch(url, {
        headers: {
          'X-API-Key': this.config.key,
          'X-Environment-Mode': this.environmentMode,
        },
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error?.message || 'Failed to fetch payment methods');
      }

      cachedPaymentMethods[cacheKey] = data.data || [];

      return cachedPaymentMethods[cacheKey];
    }

    buildCheckoutOptions(paymentMethods) {
      return paymentMethods.flatMap(method => {
        const baseOption = {
          methodType: method.type,
          fields: Array.isArray(method.fields) ? method.fields : [],
        };

        if (Array.isArray(method.providers) && method.providers.length > 0) {
          return method.providers.map(provider => ({
            ...baseOption,
            id: `${method.type}:${provider.id}`,
            providerId: provider.id,
            code: provider.code,
            name: provider.name,
            icon: provider.icon || (method.type === 'mobile_money' ? '📱' : '🏦'),
          }));
        }

        return [{
          ...baseOption,
          id: method.type,
          providerId: null,
          code: method.type,
          name: method.display_name || this.titleize(method.type),
          icon: method.type === 'card' ? '💳' : '🏦',
        }];
      });
    }

    selectCheckoutOption(option) {
      this.selectedOption = option;
      
      // Update UI
      document.querySelectorAll('.helacore-provider').forEach(el => {
        el.classList.remove('selected');
        if (el.dataset.option === option.id) {
          el.classList.add('selected');
        }
      });
      
      this.renderSelectedFields();
    }

    renderSelectedFields() {
      const form = document.getElementById('helacore-form');
      const fieldsContainer = document.getElementById('helacore-fields');
      const payBtn = document.getElementById('helacore-pay-btn');

      if (!this.selectedOption || !form || !fieldsContainer || !payBtn) {
        return;
      }

      const fieldsMarkup = this.selectedOption.fields.map(field => this.renderField(field)).join('');
      fieldsContainer.innerHTML = fieldsMarkup;

      form.style.display = 'block';
      payBtn.disabled = false;

      fieldsContainer.querySelectorAll('input').forEach(input => {
        input.addEventListener('input', () => {
          const error = document.getElementById('helacore-error');
          if (error) error.style.display = 'none';
        });
      });
    }

    renderField(field) {
      const inputType = this.inputTypeForField(field.type);
      const value = field.name === 'phone_number' ? this.config.phone : '';
      const autoComplete = field.auto_complete ? `autocomplete="${field.auto_complete}"` : '';
      const inputMode = field.input_mode ? `inputmode="${field.input_mode}"` : '';

      return `
        <div class="helacore-input-group">
          <label class="helacore-label" for="helacore-field-${field.name}">${field.label}</label>
          <input
            type="${inputType}"
            id="helacore-field-${field.name}"
            class="helacore-input"
            data-field-name="${field.name}"
            placeholder="${field.placeholder || ''}"
            value="${value || ''}"
            ${autoComplete}
            ${inputMode}
          />
        </div>
      `;
    }

    inputTypeForField(fieldType) {
      switch (fieldType) {
        case 'phone':
          return 'tel';
        case 'cvc':
        case 'card_number':
        case 'expiry_month':
        case 'expiry_year':
          return 'text';
        default:
          return 'text';
      }
    }

    titleize(value) {
      return String(value || '')
        .replace(/_/g, ' ')
        .replace(/\b\w/g, char => char.toUpperCase());
    }

    /**
     * Bind payment method events
     */
    bindPaymentMethodEvents() {
      // Close button
      this.modal.querySelector('.helacore-close').onclick = () => {
        if (!this.isProcessing) {
          this.closeModal();
        }
      };

      // Pay button
      const payBtn = document.getElementById('helacore-pay-btn');
      if (payBtn) {
        payBtn.onclick = () => this.submitPayment();
      }
    }

    /**
     * Submit payment
     */
    async submitPayment() {
      if (!this.selectedOption) {
        this.showError('Please select a payment method');
        return;
      }

      const fieldValues = {};

      for (const field of this.selectedOption.fields) {
        const input = document.getElementById(`helacore-field-${field.name}`);
        const rawValue = input ? String(input.value || '').trim() : '';

        if (field.required && !rawValue) {
          this.showError(`Please enter ${field.label.toLowerCase()}`);
          return;
        }

        fieldValues[field.name] = field.name === 'number'
          ? rawValue.replace(/\s+/g, '')
          : rawValue;
      }

      this.isProcessing = true;
      this.showProcessingScreen();

      try {
        const response = await this.confirmPayment(fieldValues);
        
        if (response.status === 'succeeded') {
          this.showSuccessScreen(response);
        } else if (response.status === 'processing') {
          this.startPolling();
        } else if (response.status === 'requires_action') {
          const retryMessage =
            response.next_action?.mobile_money_prompt?.payment_failed_retry?.message ||
            response.last_payment_error?.message ||
            'Payment failed. Please try again.';
          this.showFailureScreen(retryMessage);
        } else if (response.status === 'requires_payment_method') {
          this.isProcessing = false;
          this.showPaymentMethodSelection();
          this.showError(response.last_payment_error?.message || 'Payment failed. Please try again.');
        } else if (response.status === 'cancelled' || response.status === 'canceled') {
          this.showFailureScreen('Payment was cancelled');
        } else {
          this.showFailureScreen('Payment could not be processed');
        }
      } catch (error) {
        this.isProcessing = false;
        this.showPaymentMethodSelection();
        this.showError(error.message || 'An error occurred. Please try again.');
      }
    }

    /**
     * Confirm payment via API
     */
    async confirmPayment(fieldValues) {
      const deviceFingerprintPayload = await collectDeviceFingerprintPayload();
      const methodPayload = {
        ...fieldValues,
      };

      if (this.selectedOption.providerId) {
        methodPayload.provider = this.selectedOption.providerId;
      }

      const response = await fetch(`${this.apiBaseUrl}/checkout/confirm`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key': this.config.key,
          'X-Environment-Mode': this.environmentMode,
        },
        body: JSON.stringify({
          client_secret: this.config.clientSecret,
          return_url: this.config.redirectUrl || undefined,
          ...deviceFingerprintPayload,
          payment_method: {
            type: this.selectedOption.methodType,
            [this.selectedOption.methodType]: methodPayload,
          },
        }),
      });

      const data = await response.json();
      
      if (!response.ok) {
        throw new Error(data.error?.message || 'Payment failed');
      }
      
      return data;
    }

    /**
     * Show error message
     */
    showError(message) {
      const error = document.getElementById('helacore-error');
      if (error) {
        error.textContent = message;
        error.style.display = 'block';
      }
    }

    /**
     * Show processing screen
     */
    showProcessingScreen() {
      const content = this.modal.querySelector('.helacore-content');
      const hint = this.selectedOption?.methodType === 'mobile_money'
        ? 'Check your phone for the payment prompt and enter your PIN'
        : 'Complete the payment details and wait for confirmation';
      content.innerHTML = `
        <div class="helacore-processing">
          <div class="helacore-spinner"></div>
          <div class="helacore-processing-text">Processing payment...</div>
          <div class="helacore-processing-hint">
            ${hint}
          </div>
        </div>
      `;
    }

    /**
     * Start polling for payment status
     */
    startPolling() {
      this.pollAttempts = 0;
      this.pollTimer = setInterval(() => this.pollStatus(), POLL_INTERVAL);
    }

    /**
     * Poll payment status
     */
    async pollStatus() {
      this.pollAttempts++;
      
      if (this.pollAttempts >= MAX_POLL_ATTEMPTS) {
        clearInterval(this.pollTimer);
        this.showFailureScreen('Payment timed out. Please try again.');
        return;
      }

      try {
        const response = await fetch(`${this.apiBaseUrl}/checkout/status?client_secret=${encodeURIComponent(this.config.clientSecret)}`, {
          headers: {
            'X-API-Key': this.config.key,
            'X-Environment-Mode': this.environmentMode,
          },
        });
        
        const data = await response.json();
        
        if (data.status === 'succeeded') {
          clearInterval(this.pollTimer);
          this.showSuccessScreen(data);
        } else if (data.status === 'requires_action' || data.status === 'requires_payment_method') {
          clearInterval(this.pollTimer);
          const retryMessage =
            data.next_action?.mobile_money_prompt?.payment_failed_retry?.message ||
            data.last_payment_error?.message ||
            'Payment failed. Please try again.';
          this.showFailureScreen(retryMessage);
        } else if (data.status === 'cancelled' || data.status === 'canceled') {
          clearInterval(this.pollTimer);
          this.showFailureScreen('Payment was cancelled');
        }
      } catch (error) {
        console.error('Poll error:', error);
      }
    }

    /**
     * Show success screen
     */
    showSuccessScreen(response) {
      this.isProcessing = false;
      const redirectDestination = this.resolveRedirectDestination(response);
      
      const content = this.modal.querySelector('.helacore-content');
      content.innerHTML = `
        <div class="helacore-result">
          <div class="helacore-result-icon">✅</div>
          <div class="helacore-result-title">Payment Successful!</div>
          <div class="helacore-result-message">
            Your payment of ${this.formatAmount(this.config.amount, this.config.currency)} has been received.
          </div>
          ${redirectDestination ? `
            <div class="helacore-result-message">
              You will continue to the merchant app after this step.
            </div>
          ` : ''}
          <button class="helacore-btn helacore-btn-primary" id="helacore-done-btn">
            ${redirectDestination ? 'Continue' : 'Done'}
          </button>
        </div>
      `;
      
      document.getElementById('helacore-done-btn').onclick = () => {
        this.config.onSuccess(response);
        if (redirectDestination) {
          this.closeModal();
          window.location.assign(redirectDestination);
          return;
        }
        this.closeModal();
      };
    }

    resolveRedirectDestination(response) {
      const approvedRedirectUrl = response && typeof response.redirect_url === 'string'
        ? response.redirect_url
        : '';

      if (!approvedRedirectUrl) {
        return null;
      }

      try {
        const url = new URL(approvedRedirectUrl, window.location.href);
        if (response && response.id) {
          url.searchParams.set('payment_intent', response.id);
        }
        if (response && response.status) {
          url.searchParams.set('status', response.status);
        }
        if (response && response.client_reference_id) {
          url.searchParams.set('client_reference_id', response.client_reference_id);
        }
        return url.toString();
      } catch (error) {
        return approvedRedirectUrl;
      }
    }

    /**
     * Show failure screen
     */
    showFailureScreen(message) {
      this.isProcessing = false;
      
      const content = this.modal.querySelector('.helacore-content');
      content.innerHTML = `
        <div class="helacore-result">
          <div class="helacore-result-icon">❌</div>
          <div class="helacore-result-title">Payment Failed</div>
          <div class="helacore-result-message">${message}</div>
          <button class="helacore-btn helacore-btn-primary" id="helacore-retry-btn">
            Try Again
          </button>
        </div>
      `;
      
      document.getElementById('helacore-retry-btn').onclick = () => {
        this.showPaymentMethodSelection();
      };
      
      this.config.onError({ message });
    }
  }

  /**
   * HelaCore Public API
   */
  const HelaCore = {
    version: SDK_VERSION,
    
    /**
     * Setup payment handler
     */
    setup: function(config) {
      return new HelaCoreHandler(config);
    },
  };

  // Expose to window
  window.HelaCore = HelaCore;

})(window, document);
