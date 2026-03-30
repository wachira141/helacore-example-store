const state = {
  config: null,
  marketMethods: [],
  sdkIntent: null,
  customIntent: null,
  customMethods: [],
  customMethodType: null,
  customStatusPoller: null,
  latestCharge: null,
  logs: [],
};

const elements = {
  countrySelect: document.getElementById('countrySelect'),
  currencySelect: document.getElementById('currencySelect'),
  amountInput: document.getElementById('amountInput'),
  emailInput: document.getElementById('emailInput'),
  orderReferenceInput: document.getElementById('orderReferenceInput'),
  descriptionInput: document.getElementById('descriptionInput'),
  redirectNotice: document.getElementById('redirectNotice'),
  marketSummary: document.getElementById('marketSummary'),
  configStatus: document.getElementById('configStatus'),
  environmentMeta: document.getElementById('environmentMeta'),
  methodPreferences: document.getElementById('methodPreferences'),
  sdkButton: document.getElementById('sdkButton'),
  sdkResult: document.getElementById('sdkResult'),
  customCreateButton: document.getElementById('customCreateButton'),
  customIntentResult: document.getElementById('customIntentResult'),
  customMethodsContainer: document.getElementById('customMethodsContainer'),
  methodOptions: document.getElementById('methodOptions'),
  dynamicFields: document.getElementById('dynamicFields'),
  customConfirmButton: document.getElementById('customConfirmButton'),
  customConfirmResult: document.getElementById('customConfirmResult'),
  captureMethodSelect: document.getElementById('captureMethodSelect'),
  captureAuthorizedButton: document.getElementById('captureAuthorizedButton'),
  chargeResult: document.getElementById('chargeResult'),
  refreshMethodsButton: document.getElementById('refreshMethodsButton'),
  activityLog: document.getElementById('activityLog'),
  clearLogButton: document.getElementById('clearLogButton'),
  refreshWebhookButton: document.getElementById('refreshWebhookButton'),
  webhookFeed: document.getElementById('webhookFeed'),
};

boot();

async function boot() {
  wireEvents();
  renderRedirectNotice();
  await loadConfig();
  await refreshMarketMethods();
  await refreshWebhooks();
}

function wireEvents() {
  const handleMarketChange = async () => {
    renderMarketSummary();
    await refreshMarketMethods();
  };

  elements.countrySelect.addEventListener('change', handleMarketChange);
  elements.currencySelect.addEventListener('change', handleMarketChange);
  elements.amountInput.addEventListener('input', renderMarketSummary);
  elements.sdkButton.addEventListener('click', handleSdkFlow);
  elements.customCreateButton.addEventListener('click', handleCustomIntentCreate);
  elements.customConfirmButton.addEventListener('click', handleCustomConfirm);
  elements.captureAuthorizedButton.addEventListener('click', handleAuthorizedCapture);
  elements.refreshMethodsButton.addEventListener('click', refreshCustomMethods);
  elements.clearLogButton.addEventListener('click', () => {
    state.logs = [];
    renderLogs();
  });
  elements.refreshWebhookButton.addEventListener('click', refreshWebhooks);
}

async function loadConfig() {
  const config = await api('/api/config');
  state.config = config;

  elements.countrySelect.innerHTML = config.countries
    .map((country) => `<option value="${country.code}" ${country.code === config.defaultCountry ? 'selected' : ''}>${country.label} (${country.code})</option>`)
    .join('');

  elements.currencySelect.innerHTML = config.currencies
    .map((currency) => `<option value="${currency.code}" ${currency.code === config.defaultCurrency ? 'selected' : ''}>${currency.code} - ${currency.label}</option>`)
    .join('');

  elements.configStatus.textContent = config.serverKeyConfigured
    ? 'Server API key detected'
    : 'Server API key missing';

  elements.environmentMeta.innerHTML = [
    metaPill(`Environment: ${config.environmentMode}`),
    metaPill(`Webhook: ${config.defaultWebhookUrl}`),
    metaPill(config.serverKeyConfigured ? 'Server API key configured' : 'Server API key missing'),
  ].join('');

  renderMarketSummary();
  log('info', 'Configuration loaded', config);
}

async function refreshMarketMethods() {
  const market = getSelectedMarket();

  try {
    const response = await api(
      `/api/market-payment-methods?country=${encodeURIComponent(market.country)}&currency=${encodeURIComponent(market.currency)}`
    );

    state.marketMethods = response.data || [];
    renderMethodPreferences();

    if (state.customIntent) {
      state.customIntent = null;
      state.customMethods = [];
      state.customMethodType = null;
      state.latestCharge = null;
      elements.customMethodsContainer.classList.add('hidden');
      updateCaptureButton();
      renderChargeSummary();
      setResult(
        elements.customIntentResult,
        'warn',
        'Market changed. Create a new payment intent for the updated country/currency pair.',
      );
    }

    log('info', 'Market payment methods loaded', response);
  } catch (error) {
    state.marketMethods = [];
    renderMethodPreferences();
    log('error', 'Failed to load market payment methods', error?.details || error);
  }
}

function renderMarketSummary() {
  const market = getSelectedMarket();
  const amount = Number(elements.amountInput.value || 0);
  const minorAmount = toMinorUnits(amount, market.currency);
  const supportedMethods = state.marketMethods.map((method) => labelForMethod(method.type)).join(', ') || 'Loading...';

  elements.marketSummary.innerHTML = `
    <strong>${market.countryLabel} / ${market.currencyLabel} checkout</strong>
    <div class="feed-meta">Country: <code>${market.country}</code> · Currency: <code>${market.currency}</code></div>
    <div>Customer-facing amount: <code>${formatDisplayAmount(amount, market.currency)}</code></div>
    <div>Sent to HelaCore as minor units: <code>${minorAmount}</code></div>
    <div>Market-supported methods: <code>${escapeHtml(supportedMethods)}</code></div>
  `;
}

async function handleSdkFlow() {
  if (!window.HelaCore) {
    setResult(elements.sdkResult, 'error', 'Local helacore.js did not load.');
    return;
  }

  if (state.marketMethods.length === 0) {
    setResult(elements.sdkResult, 'error', 'No payment methods are available for the selected market.');
    return;
  }

  setBusy(elements.sdkButton, true, 'Creating SDK intent…');
  try {
    const payload = buildBasePayload();
    payload.paymentMethodTypes = selectedMethodTypes();
    const response = await api('/api/payments/sdk/intents', {
      method: 'POST',
      body: payload,
    });

    state.sdkIntent = {
      ...response.payment_intent,
      checkout_key: response.checkout_key,
    };
    setResult(
      elements.sdkResult,
      'success',
      `Intent ${response.payment_intent.id} created for ${response.market.country}/${response.market.currency}. Opening SDK modal…`,
      response,
    );
    log('success', 'SDK payment intent created', response);

    if (!response.checkout_key) {
      throw new Error('The payment intent response did not include checkout_key.');
    }

    const handler = window.HelaCore.setup({
      key: response.checkout_key,
      clientSecret: response.payment_intent.client_secret,
      apiBaseUrl: state.config.helacoreApiBaseUrl,
      environmentMode: state.config.environmentMode,
      amount: response.payment_intent.amount,
      currency: response.payment_intent.currency.toUpperCase(),
      country: response.payment_intent.country,
      email: elements.emailInput.value.trim(),
      onSuccess(responsePayload) {
        setResult(elements.sdkResult, 'success', 'SDK flow completed successfully.', responsePayload);
        log('success', 'SDK payment succeeded', responsePayload);
      },
      onError(error) {
        setResult(elements.sdkResult, 'error', error?.message || 'SDK payment failed.', error);
        log('error', 'SDK payment error', error);
      },
      onClose() {
        log('info', 'SDK modal closed');
      },
    });

    handler.openModal();
  } catch (error) {
    const message = error?.details?.error?.message || error?.message || 'SDK flow failed';
    setResult(elements.sdkResult, 'error', message, error?.details || error);
    log('error', 'SDK flow failed', error?.details || error);
  } finally {
    setBusy(elements.sdkButton, false, 'Create Intent and Open SDK');
  }
}

async function handleCustomIntentCreate() {
  if (state.marketMethods.length === 0) {
    setResult(elements.customIntentResult, 'error', 'No payment methods are available for the selected market.');
    return;
  }

  setBusy(elements.customCreateButton, true, 'Creating custom intent…');
  try {
    const payload = buildBasePayload({ includeCaptureMethod: true });
    payload.paymentMethodTypes = selectedMethodTypes();

    const response = await api('/api/payments/custom/intents', {
      method: 'POST',
      body: payload,
    });

    state.customIntent = {
      ...response.payment_intent,
      checkout_key: response.checkout_key,
    };
    state.customMethods = response.payment_methods || [];
    state.customMethodType = firstSupportedMethodType(state.customMethods);
    state.latestCharge = null;

    setResult(
      elements.customIntentResult,
      'success',
      `Intent ${response.payment_intent.id} created with ${humanizeCaptureMethod(response.payment_intent.capture_method)}. Select a returned method and confirm manually.`,
      response,
    );
    log('success', 'Custom payment intent created', response);

    elements.customMethodsContainer.classList.remove('hidden');
    renderMethodOptions();
    renderDynamicFields();
    updateCaptureButton();
    renderChargeSummary();
    await refreshWebhooks();
  } catch (error) {
    const message = error?.details?.error?.message || error?.message || 'Custom intent creation failed';
    setResult(elements.customIntentResult, 'error', message, error?.details || error);
    log('error', 'Custom intent creation failed', error?.details || error);
  } finally {
    setBusy(elements.customCreateButton, false, 'Create Custom Intent');
  }
}

async function refreshCustomMethods() {
  if (!state.customIntent) {
    return;
  }

  try {
    const response = await api(
      `/api/payments/methods?client_secret=${encodeURIComponent(state.customIntent.client_secret)}&checkout_key=${encodeURIComponent(state.customIntent.checkout_key)}`
    );
    state.customMethods = response.data || [];
    state.customMethodType = firstSupportedMethodType(state.customMethods);
    renderMethodOptions();
    renderDynamicFields();
    log('info', 'Payment methods refreshed', response);
  } catch (error) {
    log('error', 'Failed to refresh payment methods', error?.details || error);
  }
}

async function handleCustomConfirm() {
  if (!state.customIntent) {
    return;
  }

  const selectedMethod = state.customMethods.find((method) => method.type === state.customMethodType);

  if (!selectedMethod) {
    setResult(elements.customConfirmResult, 'error', 'Select a payment method first.');
    return;
  }

  setBusy(elements.customConfirmButton, true, 'Confirming payment…');
  try {
    const paymentMethod = buildPaymentMethodPayload(selectedMethod);
    const deviceFingerprintPayload = await collectDeviceFingerprintPayload();
    const payload = {
      intentId: state.customIntent.id,
      clientSecret: state.customIntent.client_secret,
      paymentMethod,
      ...deviceFingerprintPayload,
    };

    const response = await api('/api/payments/custom/confirm', {
      method: 'POST',
      body: payload,
    });

    syncCustomIntent(response);
    setResult(
      elements.customConfirmResult,
      toneForIntentStatus(response.status),
      `${humanizeIntentStatus(response.status)}: ${describeIntentStatus(response.status)}`,
      response,
    );
    log('success', 'Custom confirm response received', response);
    await refreshChargeSummary(response.id);

    if (shouldPollIntentStatus(response.status)) {
      startStatusPolling(state.customIntent.client_secret, state.customIntent.checkout_key);
    } else {
      stopStatusPolling();
    }
  } catch (error) {
    const message = error?.details?.error?.message || error?.message || 'Custom confirmation failed';
    setResult(elements.customConfirmResult, 'error', message, error?.details || error);
    log('error', 'Custom confirmation failed', error?.details || error);
  } finally {
    setBusy(elements.customConfirmButton, false, 'Confirm Custom Payment');
  }
}

async function handleAuthorizedCapture() {
  if (!state.customIntent) {
    return;
  }

  setBusy(elements.captureAuthorizedButton, true, 'Capturing authorized payment…');
  try {
    const response = await api('/api/payments/custom/capture', {
      method: 'POST',
      body: {
        intentId: state.customIntent.id,
      },
    });

    syncCustomIntent(response);
    setResult(
      elements.customConfirmResult,
      toneForIntentStatus(response.status),
      `${humanizeIntentStatus(response.status)}: ${describeIntentStatus(response.status)}`,
      response,
    );
    log('success', 'Authorized payment captured', response);
    await refreshChargeSummary(response.id);
    await refreshWebhooks();
  } catch (error) {
    const message = error?.details?.error?.message || error?.message || 'Manual capture failed';
    setResult(elements.customConfirmResult, 'error', message, error?.details || error);
    log('error', 'Authorized payment capture failed', error?.details || error);
  } finally {
    setBusy(elements.captureAuthorizedButton, false, 'Capture Authorized Payment');
    updateCaptureButton();
  }
}

function startStatusPolling(clientSecret, checkoutKey) {
  stopStatusPolling();

  state.customStatusPoller = window.setInterval(async () => {
    try {
      const response = await api(
        `/api/payments/status?client_secret=${encodeURIComponent(clientSecret)}&checkout_key=${encodeURIComponent(checkoutKey)}`
      );
      syncCustomIntent(response);
      setResult(
        elements.customConfirmResult,
        toneForIntentStatus(response.status),
        `${humanizeIntentStatus(response.status)}: ${describeIntentStatus(response.status)}`,
        response,
      );
      await refreshChargeSummary(response.id);

      if (!shouldPollIntentStatus(response.status)) {
        stopStatusPolling();
      }
    } catch (error) {
      log('error', 'Status polling failed', error?.details || error);
      stopStatusPolling();
    }
  }, 4000);
}

function stopStatusPolling() {
  if (state.customStatusPoller) {
    window.clearInterval(state.customStatusPoller);
    state.customStatusPoller = null;
  }
}

function syncCustomIntent(intent) {
  if (!intent) {
    return;
  }

  state.customIntent = {
    ...(state.customIntent || {}),
    ...intent,
    checkout_key: state.customIntent?.checkout_key,
    client_secret: state.customIntent?.client_secret || intent.client_secret,
  };

  updateCaptureButton();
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

function renderMethodPreferences() {
  if (state.marketMethods.length === 0) {
    elements.methodPreferences.innerHTML = `
      <legend>Allowed payment methods</legend>
      <div class="feed-meta">No payment methods are available for this market yet.</div>
    `;
    renderMarketSummary();
    return;
  }

  elements.methodPreferences.innerHTML = `
    <legend>Allowed payment methods</legend>
    ${state.marketMethods.map((method) => `
      <label>
        <input type="checkbox" value="${method.type}" checked />
        ${escapeHtml(method.display_name || labelForMethod(method.type))}
      </label>
    `).join('')}
  `;

  renderMarketSummary();
}

function renderMethodOptions() {
  const supportedMethods = state.customMethods;

  if (supportedMethods.length === 0) {
    elements.methodOptions.innerHTML = '<div class="method-card">No demo-ready methods returned for this market.</div>';
    elements.dynamicFields.classList.add('hidden');
    elements.dynamicFields.innerHTML = '';
    return;
  }

  elements.methodOptions.innerHTML = supportedMethods
    .map((method) => {
      const checked = state.customMethodType === method.type ? 'checked' : '';
      const detail = method.providers?.length
        ? `${method.providers.length} provider(s) returned`
        : method.brands?.length
          ? `${method.brands.join(', ')}`
          : `${(method.fields || []).length} field(s) required`;

      return `
        <div class="method-card">
          <label>
            <input type="radio" name="customMethodType" value="${method.type}" ${checked} />
            <span>${labelForMethod(method.type)}</span>
          </label>
          <p class="method-subcopy">${detail}</p>
        </div>
      `;
    })
    .join('');

  document.querySelectorAll('input[name="customMethodType"]').forEach((radio) => {
    radio.addEventListener('change', (event) => {
      state.customMethodType = event.target.value;
      renderDynamicFields();
    });
  });
}

function renderDynamicFields() {
  const selectedMethod = state.customMethods.find((method) => method.type === state.customMethodType);
  if (!selectedMethod) {
    elements.dynamicFields.classList.add('hidden');
    elements.dynamicFields.innerHTML = '';
    return;
  }

  const providers = selectedMethod.providers || [];
  const fields = selectedMethod.fields || [];

  const providersMarkup = providers.length > 0
    ? `
      <label>
        <span>Provider</span>
        <select id="dynamicProviderSelect">
          ${providers.map((provider) => `<option value="${provider.id}">${escapeHtml(provider.name)}</option>`).join('')}
        </select>
      </label>
    `
    : '';

  const fieldsMarkup = fields.map((field) => renderDynamicField(field)).join('');

  elements.dynamicFields.innerHTML = `${providersMarkup}${fieldsMarkup}`;
  elements.dynamicFields.classList.remove('hidden');
}

async function refreshWebhooks() {
  try {
    const response = await api('/api/webhooks');
    const items = response.data || [];
    if (items.length === 0) {
      elements.webhookFeed.innerHTML = '<div class="feed-item">No webhook events received yet.</div>';
      return;
    }

    elements.webhookFeed.innerHTML = items
      .map((item) => `
        <div class="feed-item">
          <strong>${escapeHtml(item.event_type || 'unknown')}</strong>
          <div class="feed-meta">${escapeHtml(item.received_at || '')}</div>
          <pre class="feed-code">${escapeHtml(JSON.stringify(item.payload, null, 2))}</pre>
        </div>
      `)
      .join('');
  } catch (error) {
    elements.webhookFeed.innerHTML = `<div class="feed-item message-error">${escapeHtml(error.message || 'Failed to load webhooks')}</div>`;
  }
}

function buildBasePayload(options = {}) {
  const market = getSelectedMarket();
  const payload = {
    country: market.country,
    currency: market.currency,
    amount: Number(elements.amountInput.value || 0),
    email: elements.emailInput.value.trim(),
    orderReference: elements.orderReferenceInput.value.trim(),
    description: elements.descriptionInput.value.trim(),
  };

  if (options.includeCaptureMethod) {
    payload.captureMethod = elements.captureMethodSelect.value || 'automatic';
  }

  return payload;
}

function selectedMethodTypes() {
  const checkboxes = Array.from(elements.methodPreferences.querySelectorAll('input[type="checkbox"]'));
  const selected = checkboxes
    .filter((checkbox) => checkbox.checked)
    .map((checkbox) => checkbox.value);

  return selected.length > 0
    ? selected
    : state.marketMethods.map((method) => method.type);
}

function getSelectedMarket() {
  const country = elements.countrySelect.value || state.config?.defaultCountry || 'KE';
  const currency = elements.currencySelect.value || state.config?.defaultCurrency || 'KES';
  const countryDefinition = state.config?.countries?.find((item) => item.code === country);
  const currencyDefinition = state.config?.currencies?.find((item) => item.code === currency);

  return {
    country,
    currency,
    label: `${country} / ${currency}`,
    countryLabel: countryDefinition?.label || country,
    currencyLabel: currencyDefinition?.label || currency,
  };
}

function firstSupportedMethodType(methods) {
  return methods[0]?.type || null;
}

function renderDynamicField(field) {
  const type = field.type || 'text';
  const placeholder = field.placeholder || '';
  const required = field.required ? 'required' : '';
  const inputId = `dynamic-field-${field.name}`;
  const autoComplete = field.auto_complete ? `autocomplete="${field.auto_complete}"` : '';
  const inputMode = field.input_mode ? `inputmode="${field.input_mode}"` : '';
  const defaultValue = field.name === 'phone_number' ? marketPhonePlaceholder(getSelectedMarket().country) : '';

  if (type === 'expiry_month' || type === 'expiry_year' || type === 'cvc' || type === 'card_number' || type === 'phone') {
    return `
      <label>
        <span>${escapeHtml(field.label)}</span>
        <input
          id="${inputId}"
          data-field-name="${field.name}"
          data-field-type="${type}"
          type="text"
          placeholder="${escapeHtml(placeholder)}"
          value="${escapeHtml(defaultValue)}"
          ${required}
          ${autoComplete}
          ${inputMode}
        />
      </label>
    `;
  }

  return `
    <label>
      <span>${escapeHtml(field.label)}</span>
      <input
        id="${inputId}"
        data-field-name="${field.name}"
        data-field-type="${type}"
        type="text"
        placeholder="${escapeHtml(placeholder)}"
        value="${escapeHtml(defaultValue)}"
        ${required}
        ${autoComplete}
        ${inputMode}
      />
    </label>
  `;
}

function buildPaymentMethodPayload(selectedMethod) {
  const paymentMethod = {
    type: selectedMethod.type,
    [selectedMethod.type]: {},
  };

  if ((selectedMethod.providers || []).length > 0) {
    const providerSelect = document.getElementById('dynamicProviderSelect');
    if (providerSelect?.value) {
      paymentMethod[selectedMethod.type].provider = providerSelect.value;
    }
  }

  (selectedMethod.fields || []).forEach((field) => {
    const input = document.getElementById(`dynamic-field-${field.name}`);
    const value = input?.value?.trim?.() ?? '';

    if (field.required && !value) {
      throw new Error(`${field.label} is required`);
    }

    paymentMethod[selectedMethod.type][field.name] = value;
  });

  return paymentMethod;
}

function toMinorUnits(amount, currency) {
  const zeroDecimalCurrencies = new Set(['UGX']);
  const decimals = zeroDecimalCurrencies.has(currency) ? 0 : 2;
  return Math.round(Number(amount || 0) * Math.pow(10, decimals));
}

function formatDisplayAmount(amount, currency) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: currency === 'UGX' ? 0 : 2,
  }).format(Number(amount || 0));
}

function marketPhonePlaceholder(country) {
  const placeholders = {
    KE: '+254712345678',
    GH: '+233201234567',
    UG: '+256701234567',
  };
  return placeholders[country] || '+254712345678';
}

function labelForMethod(type) {
  return type === 'mobile_money' ? 'Mobile money' : type === 'card' ? 'Card' : type;
}

function metaPill(text) {
  return `<div class="meta-pill">${escapeHtml(text)}</div>`;
}

function shouldPollIntentStatus(status) {
  return status === 'processing';
}

function humanizeIntentStatus(status) {
  const labels = {
    requires_payment_method: 'Payment method required',
    requires_action: 'Action required',
    processing: 'Payment processing',
    requires_capture: 'Authorization complete',
    succeeded: 'Payment captured',
    cancelled: 'Payment cancelled',
    canceled: 'Payment cancelled',
  };

  return labels[status] || `Status: ${status}`;
}

function describeIntentStatus(status) {
  const descriptions = {
    requires_payment_method: 'The payment method was not accepted. Choose a method and try again.',
    requires_action: 'The customer or merchant needs to complete another step before the payment can continue.',
    processing: 'HelaCore is waiting for asynchronous provider confirmation.',
    requires_capture: 'The payment is authorized. The related charge should now be authorized and ready for manual capture.',
    succeeded: 'Funds are captured and the charge should now be marked as succeeded.',
    cancelled: 'The payment was cancelled before capture.',
    canceled: 'The payment was cancelled before capture.',
  };

  return descriptions[status] || 'Status updated.';
}

function toneForIntentStatus(status) {
  if (status === 'succeeded') {
    return 'success';
  }

  if (status === 'requires_capture' || status === 'processing') {
    return 'warn';
  }

  return ['cancelled', 'canceled', 'requires_payment_method', 'requires_action'].includes(status) ? 'error' : 'success';
}

function humanizeCaptureMethod(captureMethod) {
  return captureMethod === 'manual' ? 'manual capture' : 'automatic capture';
}

function updateCaptureButton() {
  const shouldShow = state.customIntent?.status === 'requires_capture';
  elements.captureAuthorizedButton.classList.toggle('hidden', !shouldShow);
}

async function refreshChargeSummary(intentId = state.customIntent?.id) {
  if (!intentId) {
    state.latestCharge = null;
    renderChargeSummary();
    return;
  }

  try {
    const response = await api(
      `/api/payments/charges?payment_intent_id=${encodeURIComponent(intentId)}`
    );
    state.latestCharge = response.charge || response.data?.[0] || null;
    renderChargeSummary();
  } catch (error) {
    state.latestCharge = null;
    renderChargeSummary(error);
    log('warn', 'Charge summary unavailable', error?.details || error);
  }
}

function renderChargeSummary(error = null) {
  if (error) {
    elements.chargeResult.classList.remove('hidden');
    elements.chargeResult.innerHTML = `
      <div class="message-warn"><strong>Charge summary unavailable</strong></div>
      <div class="feed-meta">${escapeHtml(error.message || 'Unable to fetch the latest charge state.')}</div>
    `;
    return;
  }

  const charge = state.latestCharge;
  if (!charge) {
    elements.chargeResult.classList.add('hidden');
    elements.chargeResult.innerHTML = '';
    return;
  }

  const tone = charge.status === 'succeeded'
    ? 'message-success'
    : charge.status === 'authorized' || charge.status === 'processing'
      ? 'message-warn'
      : 'message-error';
  const details = [
    `Charge: ${charge.id}`,
    `Status: ${charge.status}`,
    `Captured: ${charge.captured ? 'yes' : 'no'}`,
    charge.receipt_number ? `Receipt: ${charge.receipt_number}` : null,
    charge.payment_method_type ? `Method: ${charge.payment_method_type}` : null,
    charge.connector_name ? `Connector: ${charge.connector_name}` : null,
  ].filter(Boolean).join(' · ');

  elements.chargeResult.classList.remove('hidden');
  elements.chargeResult.innerHTML = `
    <div class="${tone}"><strong>Latest charge lifecycle snapshot</strong></div>
    <div class="feed-meta">${escapeHtml(details)}</div>
    <pre class="feed-code">${escapeHtml(JSON.stringify(charge, null, 2))}</pre>
  `;
}

function renderRedirectNotice() {
  const status = new URLSearchParams(window.location.search).get('status');
  const paymentIntent = new URLSearchParams(window.location.search).get('payment_intent');

  if (!status || !paymentIntent) {
    elements.redirectNotice.classList.add('hidden');
    elements.redirectNotice.innerHTML = '';
    return;
  }

  const clientReferenceId = new URLSearchParams(window.location.search).get('client_reference_id');
  const tone = status === 'succeeded' ? 'message-success' : 'message-warn';
  const details = [
    `Status: ${status}`,
    `Payment intent: ${paymentIntent}`,
    clientReferenceId ? `Client reference: ${clientReferenceId}` : null,
  ].filter(Boolean).join(' · ');

  elements.redirectNotice.classList.remove('hidden');
  elements.redirectNotice.innerHTML = `
    <div class="${tone}"><strong>Returned from HelaCore checkout</strong></div>
    <div class="feed-meta">${escapeHtml(details)}</div>
  `;
}

function setBusy(button, isBusy, label) {
  button.disabled = isBusy;
  button.textContent = label;
}

function setResult(element, tone, message, payload) {
  const toneClass = tone === 'error' ? 'message-error' : tone === 'warn' ? 'message-warn' : 'message-success';
  element.innerHTML = `
    <div class="${toneClass}"><strong>${escapeHtml(message)}</strong></div>
    ${payload ? `<pre class="feed-code">${escapeHtml(JSON.stringify(payload, null, 2))}</pre>` : ''}
  `;
}

function log(level, title, payload) {
  state.logs.unshift({
    timestamp: new Date().toISOString(),
    level,
    title,
    payload,
  });
  state.logs = state.logs.slice(0, 40);
  renderLogs();
}

function renderLogs() {
  if (state.logs.length === 0) {
    elements.activityLog.innerHTML = '<div class="feed-item">No activity yet.</div>';
    return;
  }

  elements.activityLog.innerHTML = state.logs
    .map((entry) => `
      <div class="feed-item">
        <strong>${escapeHtml(entry.title)}</strong>
        <div class="feed-meta">${escapeHtml(entry.timestamp)} · ${escapeHtml(entry.level)}</div>
        ${entry.payload ? `<pre class="feed-code">${escapeHtml(JSON.stringify(entry.payload, null, 2))}</pre>` : ''}
      </div>
    `)
    .join('');
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    method: options.method || 'GET',
    headers: {
      'Content-Type': 'application/json',
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(payload.error || payload.details?.error?.message || 'Request failed');
    error.details = payload.details || payload;
    throw error;
  }

  return payload;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
