/**
 * Self-contained frontend database & RPC client communicating directly with the
 * Node.js SQLite backend (`/api/rpc/:fnName` and `/api/query`).
 */
import { getManualSessionToken } from '@/lib/manualSessionStorage';

function getApiUrl(pathname) {
  const cleanBase = String(import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/$/, '');
  return `${cleanBase}${pathname}`;
}

function buildHeaders() {
  const headers = {
    'Content-Type': 'application/json',
  };
  const token = getManualSessionToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
    headers['x-client-info'] = `examtrack-web/2.0;session=${token}`;
  } else {
    headers['x-client-info'] = 'examtrack-web/2.0';
  }
  return headers;
}

async function postJson(pathname, body) {
  let response;
  try {
    response = await fetch(getApiUrl(pathname), {
      method: 'POST',
      headers: buildHeaders(),
      body: JSON.stringify(body ?? {}),
    });
  } catch (networkErr) {
    return {
      data: null,
      error: {
        message:
          'Unable to connect to the local ExamTrack backend server. Please run "npm run dev" so the API server on port 8787 is active.',
        status: 0,
        cause: networkErr,
      },
    };
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok || payload?.error) {
    const errObj =
      payload?.error && typeof payload.error === 'object'
        ? payload.error
        : {
            message:
              (typeof payload?.error === 'string' && payload.error) ||
              `Backend request failed (${response.status})`,
            status: response.status,
          };
    return { data: null, error: errObj };
  }

  return { data: payload?.data ?? null, error: null };
}

class LocalQueryBuilder {
  constructor(table) {
    this.request = {
      table,
      columns: '*',
      filters: [],
      or: '',
      orders: [],
      limit: null,
      maybeSingle: false,
      single: false,
    };
  }

  select(columns = '*') {
    this.request.columns = columns;
    return this;
  }

  eq(column, value) {
    this.request.filters.push({ column, op: 'eq', value });
    return this;
  }

  neq(column, value) {
    this.request.filters.push({ column, op: 'neq', value });
    return this;
  }

  is(column, value) {
    this.request.filters.push({ column, op: 'is', value });
    return this;
  }

  in(column, values) {
    this.request.filters.push({ column, op: 'in', value: Array.isArray(values) ? values : [] });
    return this;
  }

  ilike(column, value) {
    this.request.filters.push({ column, op: 'ilike', value });
    return this;
  }

  or(expr) {
    this.request.or = String(expr || '');
    return this;
  }

  order(column, options = {}) {
    this.request.orders.push({
      column,
      ascending: options.ascending !== false,
      nullsFirst: options.nullsFirst,
    });
    return this;
  }

  limit(count) {
    this.request.limit = Number(count);
    return this;
  }

  maybeSingle() {
    this.request.maybeSingle = true;
    return this;
  }

  single() {
    this.request.single = true;
    return this;
  }

  then(onFulfilled, onRejected) {
    return postJson('/api/query', this.request).then(onFulfilled, onRejected);
  }
}

export async function rpc(fnName, params = {}) {
  return postJson(`/api/rpc/${encodeURIComponent(fnName)}`, params || {});
}

export function from(table) {
  return new LocalQueryBuilder(table);
}

export async function checkLocalBackendHealth() {
  try {
    const response = await fetch(getApiUrl('/api/health'), {
      method: 'GET',
      headers: buildHeaders(),
    });
    const payload = await response.json().catch(() => null);
    return Boolean(response.ok && payload?.ok);
  } catch {
    return false;
  }
}

export const localDbClient = {
  rpc,
  from,
};
