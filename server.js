const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');
const WEBHOOK_LOG_PATH = path.join(DATA_DIR, 'webhooks.ndjson');
const DEFAULT_PORT = 4300;
const MAX_WEBHOOK_EVENTS = 50;

loadEnvFile(path.join(ROOT, '.env'));

const config = {
  port: Number(process.env.PORT || DEFAULT_PORT),
  appName: process.env.APP_NAME || 'HelaCore Example Store',
  helacoreApiBaseUrl: (process.env.HELACORE_API_BASE_URL || 'http://localhost:8000/api/v1/external').replace(/\/$/, ''),
  helacoreServerApiKey: process.env.HELACORE_SERVER_API_KEY || '',
  helacoreEnvironmentMode: (process.env.HELACORE_ENVIRONMENT_MODE || 'test').toLowerCase() === 'live' ? 'live' : 'test',
  defaultWebhookUrl: process.env.DEFAULT_WEBHOOK_URL || `http://localhost:${process.env.PORT || DEFAULT_PORT}/webhooks/helacore`,
};

function isFullAppApiKey(value) {
  return typeof value === 'string' && /^pk_(test|live)_[A-Za-z0-9]+$/.test(value.trim());
}

function assertFullAppApiKey(name, value) {
  if (!value) {
    throw httpError(500, `${name} is not configured`);
  }

  if (!isFullAppApiKey(value)) {
    throw httpError(
      500,
      `${name} must be the full pk_* app API key. Do not use key_id values like key_..., masked keys, or legacy ak_/sk_ credentials.`,
    );
  }
}

function isCheckoutKeyId(value) {
  return typeof value === 'string' && /^key_[A-Za-z0-9]+$/.test(value.trim());
}

function assertCheckoutKeyId(name, value) {
  if (!value) {
    throw httpError(500, `${name} is not available`);
  }

  if (!isCheckoutKeyId(value)) {
    throw httpError(
      500,
      `${name} must be the public key_id returned with payment intent creation, for example key_...`,
    );
  }
}

const webhookEvents = loadWebhookEvents();

const SUPPORTED_COUNTRIES = [
  { code: 'KE', label: 'Kenya' },
  { code: 'GH', label: 'Ghana' },
  { code: 'UG', label: 'Uganda' },
];

const SUPPORTED_CURRENCIES = [
  { code: 'KES', label: 'Kenyan Shilling' },
  { code: 'GHS', label: 'Ghanaian Cedi' },
  { code: 'UGX', label: 'Ugandan Shilling' },
  { code: 'USD', label: 'US Dollar' },
];

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

const server = http.createServer(async (req, res) => {
  try {
    const requestUrl = new URL(req.url, `http://${req.headers.host}`);

    if (req.method === 'GET' && requestUrl.pathname === '/api/config') {
      return json(res, 200, {
        appName: config.appName,
        helacoreApiBaseUrl: config.helacoreApiBaseUrl,
        environmentMode: config.helacoreEnvironmentMode,
        serverKeyConfigured: Boolean(config.helacoreServerApiKey),
        defaultWebhookUrl: config.defaultWebhookUrl,
        defaultCountry: 'KE',
        defaultCurrency: 'KES',
        countries: SUPPORTED_COUNTRIES,
        currencies: SUPPORTED_CURRENCIES,
      });
    }

    if (req.method === 'GET' && requestUrl.pathname === '/api/webhooks') {
      return json(res, 200, { data: webhookEvents.slice(0, 25) });
    }

    if (req.method === 'GET' && requestUrl.pathname === '/api/market-payment-methods') {
      const country = String(requestUrl.searchParams.get('country') || '').trim().toUpperCase();
      const currency = String(requestUrl.searchParams.get('currency') || '').trim().toUpperCase();

      if (!country || !currency) {
        return json(res, 400, { error: 'country and currency are required' });
      }

      const response = await helacoreRequest(
        `/payment-methods?country=${encodeURIComponent(country)}&currency=${encodeURIComponent(currency)}`,
        {
          method: 'GET',
          useApiKey: true,
        }
      );

      return json(res, 200, response);
    }

    if (req.method === 'POST' && requestUrl.pathname === '/api/payments/sdk/intents') {
      const body = await readJsonBody(req);
      const market = normalizeMarket(body);
      const orderReference = body.orderReference || `SDK-${Date.now()}`;
      const amountMinor = toMinorUnits(body.amount, market.currency);
      const selectedTypes = normalizePaymentMethodTypes(body.paymentMethodTypes);

      const paymentIntent = await helacoreRequest('/payment-intents', {
        method: 'POST',
        useApiKey: true,
        body: {
          amount: amountMinor,
          currency: market.currency,
          country: market.country,
          payment_method_types: selectedTypes.length > 0 ? selectedTypes : undefined,
          client_reference_id: orderReference,
          description: body.description || `SDK checkout for ${orderReference}`,
          receipt_email: body.email || undefined,
          metadata: {
            flow: 'sdk',
            order_reference: orderReference,
            market: market.country,
          },
        },
      });

      assertCheckoutKeyId('payment_intent.checkout_key', paymentIntent.checkout_key);

      return json(res, 200, {
        payment_intent: paymentIntent,
        checkout_key: paymentIntent.checkout_key,
        market,
        amount_display: Number(body.amount),
      });
    }

    if (req.method === 'POST' && requestUrl.pathname === '/api/payments/custom/intents') {
      const body = await readJsonBody(req);
      const market = normalizeMarket(body);
      const orderReference = body.orderReference || `CUSTOM-${Date.now()}`;
      const amountMinor = toMinorUnits(body.amount, market.currency);
      const selectedTypes = normalizePaymentMethodTypes(body.paymentMethodTypes);

      const paymentIntent = await helacoreRequest('/payment-intents', {
        method: 'POST',
        useApiKey: true,
        body: {
          amount: amountMinor,
          currency: market.currency,
          country: market.country,
          capture_method: body.captureMethod === 'manual' ? 'manual' : 'automatic',
          payment_method_types: selectedTypes.length > 0 ? selectedTypes : undefined,
          client_reference_id: orderReference,
          description: body.description || `Custom checkout for ${orderReference}`,
          receipt_email: body.email || undefined,
          metadata: {
            flow: 'custom',
            order_reference: orderReference,
            market: market.country,
          },
        },
      });

      const paymentMethods = await helacoreRequest(
        `/checkout/payment-methods?client_secret=${encodeURIComponent(paymentIntent.client_secret)}`,
        {
          method: 'GET',
          checkoutKey: paymentIntent.checkout_key,
        }
      );

      return json(res, 200, {
        payment_intent: paymentIntent,
        checkout_key: paymentIntent.checkout_key,
        payment_methods: Array.isArray(paymentMethods?.data) ? paymentMethods.data : [],
        market,
        amount_display: Number(body.amount),
      });
    }

    if (req.method === 'GET' && requestUrl.pathname === '/api/payments/methods') {
      const clientSecret = String(requestUrl.searchParams.get('client_secret') || '').trim();
      const checkoutKey = String(requestUrl.searchParams.get('checkout_key') || '').trim();

      if (!clientSecret) {
        return json(res, 400, { error: 'client_secret is required' });
      }

      if (!checkoutKey) {
        return json(res, 400, { error: 'checkout_key is required' });
      }

      const response = await helacoreRequest(
        `/checkout/payment-methods?client_secret=${encodeURIComponent(clientSecret)}`,
        {
          method: 'GET',
          checkoutKey,
        }
      );

      return json(res, 200, response);
    }

    if (req.method === 'POST' && requestUrl.pathname === '/api/payments/custom/confirm') {
      const body = await readJsonBody(req);
      const intentId = String(body.intentId || '').trim();

      if (!intentId) {
        return json(res, 400, { error: 'intentId is required' });
      }

      if (!body.paymentMethod || typeof body.paymentMethod !== 'object') {
        return json(res, 400, { error: 'paymentMethod is required' });
      }

      const response = await helacoreRequest(`/payment-intents/${encodeURIComponent(intentId)}/confirm`, {
        method: 'POST',
        useApiKey: true,
        body: {
          payment_method: body.paymentMethod,
          return_url: body.returnUrl || undefined,
          device_fingerprint: body.device_fingerprint || undefined,
          ip_address: getClientIp(req),
          user_agent: body.user_agent || undefined,
          device_data: body.device_data || undefined,
        },
      });

      return json(res, 200, response);
    }

    if (req.method === 'POST' && requestUrl.pathname === '/api/payments/custom/capture') {
      const body = await readJsonBody(req);
      const intentId = String(body.intentId || '').trim();

      if (!intentId) {
        return json(res, 400, { error: 'intentId is required' });
      }

      const response = await helacoreRequest(`/payment-intents/${encodeURIComponent(intentId)}/capture`, {
        method: 'POST',
        useApiKey: true,
      });

      return json(res, 200, response);
    }

    if (req.method === 'GET' && requestUrl.pathname === '/api/payments/charges') {
      const paymentIntentId = String(requestUrl.searchParams.get('payment_intent_id') || '').trim();

      if (!paymentIntentId) {
        return json(res, 400, { error: 'payment_intent_id is required' });
      }

      const response = await helacoreRequest(
        `/charges?payment_intent_id=${encodeURIComponent(paymentIntentId)}&limit=1`,
        {
          method: 'GET',
          useApiKey: true,
        }
      );

      return json(res, 200, {
        data: Array.isArray(response?.data) ? response.data : [],
        charge: Array.isArray(response?.data) ? response.data[0] || null : null,
      });
    }

    if (req.method === 'GET' && requestUrl.pathname === '/api/payments/status') {
      const clientSecret = String(requestUrl.searchParams.get('client_secret') || '').trim();
      const checkoutKey = String(requestUrl.searchParams.get('checkout_key') || '').trim();

      if (!clientSecret) {
        return json(res, 400, { error: 'client_secret is required' });
      }

      if (!checkoutKey) {
        return json(res, 400, { error: 'checkout_key is required' });
      }

      const response = await helacoreRequest(
        `/checkout/status?client_secret=${encodeURIComponent(clientSecret)}`,
        {
          method: 'GET',
          checkoutKey,
        }
      );

      return json(res, 200, response);
    }

    if (req.method === 'POST' && requestUrl.pathname === '/webhooks/helacore') {
      const body = await readJsonBody(req, { allowEmpty: true });
      const event = {
        received_at: new Date().toISOString(),
        signature: req.headers['x-webhook-signature'] || null,
        event_type: body?.type || body?.event || 'unknown',
        payload: body,
      };

      webhookEvents.unshift(event);
      webhookEvents.splice(MAX_WEBHOOK_EVENTS);
      fs.appendFileSync(WEBHOOK_LOG_PATH, JSON.stringify(event) + '\n', 'utf8');

      return json(res, 200, { received: true });
    }

    if (req.method === 'GET') {
      return serveStaticFile(requestUrl.pathname, res);
    }

    return json(res, 404, { error: 'Not found' });
  } catch (error) {
    const status = error.statusCode || 500;
    return json(res, status, {
      error: error.message || 'Unexpected error',
      details: error.payload || null,
    });
  }
});

server.listen(config.port, () => {
  console.log(`\n${config.appName} running on http://localhost:${config.port}`);
  console.log(`HelaCore base URL: ${config.helacoreApiBaseUrl}`);
  console.log(`Environment mode: ${config.helacoreEnvironmentMode}`);
  console.log(`Webhook receiver: ${config.defaultWebhookUrl}\n`);
});

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return;
  }

  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const separatorIndex = line.indexOf('=');
    if (separatorIndex === -1) continue;
    const key = line.slice(0, separatorIndex).trim();
    const value = line.slice(separatorIndex + 1).trim();
    if (!process.env[key]) {
      process.env[key] = value;
    }
  }
}

function loadWebhookEvents() {
  if (!fs.existsSync(WEBHOOK_LOG_PATH)) {
    return [];
  }

  return fs.readFileSync(WEBHOOK_LOG_PATH, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .slice(-MAX_WEBHOOK_EVENTS)
    .reverse();
}

function normalizeMarket(body) {
  const country = String(body.country || body.market || '').toUpperCase();
  const currency = String(body.currency || '').toUpperCase();

  if (country && currency) {
    return { country, currency, label: `${country} / ${currency}` };
  }

  throw httpError(400, 'country and currency are required');
}

function normalizePaymentMethodTypes(types) {
  const allowed = ['mobile_money', 'card', 'bank_transfer', 'ussd'];
  const selected = Array.isArray(types) ? types.filter((type) => allowed.includes(type)) : [];
  return selected;
}

function toMinorUnits(amountInput, currency) {
  const amount = Number(amountInput);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw httpError(400, 'Amount must be greater than 0');
  }

  const zeroDecimalCurrencies = new Set(['UGX']);
  const decimals = zeroDecimalCurrencies.has(String(currency).toUpperCase()) ? 0 : 2;
  return Math.round(amount * Math.pow(10, decimals));
}

async function helacoreRequest(endpoint, options = {}) {
  const url = `${config.helacoreApiBaseUrl}${endpoint}`;
  const headers = {
    'Content-Type': 'application/json',
    'X-Environment-Mode': config.helacoreEnvironmentMode,
  };

  if (options.useApiKey) {
    assertFullAppApiKey('HELACORE_SERVER_API_KEY', config.helacoreServerApiKey);
    headers['X-API-Key'] = config.helacoreServerApiKey;
  }

  if (options.checkoutKey) {
    assertCheckoutKeyId('checkout_key', options.checkoutKey);
    headers['X-API-Key'] = options.checkoutKey;
  }

  const response = await fetch(url, {
    method: options.method || 'GET',
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  const text = await response.text();
  const payload = safeJsonParse(text);

  if (!response.ok) {
    throw httpError(
      response.status,
      payload?.error?.message || payload?.message || `HelaCore request failed with ${response.status}`,
      payload,
    );
  }

  return payload;
}

async function readJsonBody(req, options = {}) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) {
    if (options.allowEmpty) return {};
    throw httpError(400, 'Request body is required');
  }

  try {
    return JSON.parse(raw);
  } catch {
    throw httpError(400, 'Request body must be valid JSON');
  }
}

function getClientIp(req) {
  const forwardedFor = req.headers['x-forwarded-for'];

  if (typeof forwardedFor === 'string' && forwardedFor.trim() !== '') {
    return forwardedFor.split(',')[0].trim();
  }

  if (Array.isArray(forwardedFor) && forwardedFor.length > 0) {
    return String(forwardedFor[0]).trim();
  }

  return req.socket.remoteAddress || undefined;
}

function serveStaticFile(requestPath, res) {
  const safePath = requestPath === '/' ? '/index.html' : requestPath;
  const filePath = path.normalize(path.join(PUBLIC_DIR, safePath));

  if (!filePath.startsWith(PUBLIC_DIR)) {
    return json(res, 403, { error: 'Forbidden' });
  }

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    return json(res, 404, { error: 'Not found' });
  }

  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': CONTENT_TYPES[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
}

function safeJsonParse(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function json(res, statusCode, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function httpError(statusCode, message, payload = null) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.payload = payload;
  return error;
}
