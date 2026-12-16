/**
 * Multi-provider LLM wrapper supporting:
 * 1. Google Gemini API (GEMINI_API_KEY) — also supports live Google Search grounding & multimodal PDF/OCR
 * 2. Groq API (GROQ_API_KEY) — fast OpenAI-compatible inference (e.g. llama-3.3-70b-versatile)
 * 3. OpenAI API (OPENAI_API_KEY) — supports structured JSON + vision OCR
 * 4. Ollama (OLLAMA_BASE_URL for local Ollama and/or OLLAMA_API_KEY for Ollama Cloud)
 *
 * Strictly executes on the backend; throws explicit configuration error if no AI provider is configured.
 */

export class AiConfigurationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AiConfigurationError';
    this.statusCode = 503;
  }
}

const DEFAULT_PROVIDER_ORDER = ['gemini', 'groq', 'openai', 'ollama'];

function normalizeOllamaBaseUrl(rawUrl, hasApiKey) {
  const cleaned = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!cleaned) {
    return hasApiKey ? 'https://ollama.com' : 'http://127.0.0.1:11434';
  }
  return cleaned.replace(/\/(api|v1)$/i, '');
}

function isLocalhostUrl(urlStr) {
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(String(urlStr || '').trim());
}

function buildOllamaTargets(env) {
  const ollamaApiKey = String(env.OLLAMA_API_KEY || '').trim();
  const rawBaseUrl = String(env.OLLAMA_BASE_URL || '').trim();
  const explicitModel = String(env.OLLAMA_MODEL || '').trim();
  const explicitCloudModel = String(env.OLLAMA_CLOUD_MODEL || '').trim();
  const targets = [];

  // When a local Ollama URL is explicitly configured, prioritize Local Ollama first
  if (rawBaseUrl && isLocalhostUrl(rawBaseUrl)) {
    targets.push({
      mode: 'local',
      baseUrl: normalizeOllamaBaseUrl(rawBaseUrl, false),
      apiKey: '',
      model: explicitModel || 'qwen2.5:3b',
    });
  }

  if (ollamaApiKey) {
    const cloudOrCustomBase =
      rawBaseUrl && !isLocalhostUrl(rawBaseUrl)
        ? normalizeOllamaBaseUrl(rawBaseUrl, true)
        : 'https://ollama.com';
    if (!targets.some((t) => t.baseUrl === cloudOrCustomBase)) {
      targets.push({
        mode: 'cloud',
        baseUrl: cloudOrCustomBase,
        apiKey: ollamaApiKey,
        model: explicitCloudModel || 'gpt-oss:120b',
      });
    }
  }

  if (rawBaseUrl && !isLocalhostUrl(rawBaseUrl) && !ollamaApiKey) {
    const customBase = normalizeOllamaBaseUrl(rawBaseUrl, false);
    if (!targets.some((t) => t.baseUrl === customBase)) {
      targets.push({
        mode: 'custom',
        baseUrl: customBase,
        apiKey: '',
        model: explicitModel || 'qwen2.5:3b',
      });
    }
  } else if (!ollamaApiKey && !rawBaseUrl && explicitModel) {
    targets.push({
      mode: 'local',
      baseUrl: 'http://localhost:11434',
      apiKey: '',
      model: explicitModel,
    });
  }

  return targets;
}

export function getAvailableAiProviders(env) {
  const geminiKey = String(env.GEMINI_API_KEY || '').trim();
  const groqKey = String(env.GROQ_API_KEY || '').trim();
  const openaiKey = String(env.OPENAI_API_KEY || '').trim();
  const ollamaApiKey = String(env.OLLAMA_API_KEY || '').trim();
  const ollamaBaseUrl = String(env.OLLAMA_BASE_URL || '').trim();
  const ollamaModel = String(env.OLLAMA_MODEL || '').trim();
  const ollamaTargets = buildOllamaTargets(env);

  const hasGemini = Boolean(geminiKey);
  const hasGroq = Boolean(groqKey);
  const hasOpenAi = Boolean(openaiKey);
  const hasOllama = ollamaTargets.length > 0 || Boolean(ollamaApiKey || ollamaBaseUrl || ollamaModel);

  const rawPref = String(env.AI_PROVIDER_PREFERENCE || 'gemini')
    .split(',')
    .map((p) => p.trim().toLowerCase())
    .filter((p) => DEFAULT_PROVIDER_ORDER.includes(p));

  const orderedTypes = [...new Set([...rawPref, ...DEFAULT_PROVIDER_ORDER])];

  const providers = [];
  for (const type of orderedTypes) {
    if (type === 'gemini' && hasGemini) {
      providers.push({ type: 'gemini', key: geminiKey });
    } else if (type === 'groq' && hasGroq) {
      providers.push({ type: 'groq', key: groqKey });
    } else if (type === 'openai' && hasOpenAi) {
      providers.push({ type: 'openai', key: openaiKey });
    } else if (type === 'ollama' && hasOllama) {
      providers.push({ type: 'ollama', key: ollamaApiKey, targets: ollamaTargets });
    }
  }

  return {
    providers,
    hasGemini,
    hasGroq,
    hasOpenAi,
    hasOllama,
    hasTavily: Boolean(String(env.TAVILY_API_KEY || '').trim()),
    hasSerper: Boolean(String(env.SERPER_API_KEY || '').trim()),
  };
}

export function buildProviderHealthSummary(env) {
  const status = getAvailableAiProviders(env);
  return {
    hasGemini: status.hasGemini,
    hasGroq: status.hasGroq,
    hasOpenAi: status.hasOpenAi,
    hasOllama: status.hasOllama,
    hasTavily: status.hasTavily,
    hasSerper: status.hasSerper,
    ready: status.providers.length > 0,
  };
}

export function stripJsonFences(text) {
  const raw = String(text || '').trim();
  if (!raw) return raw;

  // Return untouched when already valid JSON so inner markdown code blocks (e.g. ```python ... ```)
  // inside question_text or explanation strings are never mistaken for outer fences.
  if (raw.startsWith('{') || raw.startsWith('[')) {
    try {
      JSON.parse(raw);
      return raw;
    } catch {
      // Proceed to outer fence / JSON boundary extraction
    }
  }

  let candidate = raw;
  if (candidate.startsWith('```')) {
    candidate = candidate.replace(/^```[a-zA-Z0-9_-]*\s*\r?\n?/, '');
    if (candidate.trimEnd().endsWith('```')) {
      const lastFence = candidate.lastIndexOf('```');
      candidate = candidate.slice(0, lastFence).trim();
    }
  }

  const firstBrace = candidate.indexOf('{');
  const firstBracket = candidate.indexOf('[');
  let startIdx = -1;
  if (firstBrace !== -1 && firstBracket !== -1) {
    startIdx = Math.min(firstBrace, firstBracket);
  } else {
    startIdx = Math.max(firstBrace, firstBracket);
  }
  if (startIdx === -1) {
    return candidate;
  }
  const lastBrace = candidate.lastIndexOf('}');
  const lastBracket = candidate.lastIndexOf(']');
  const endIdx = Math.max(lastBrace, lastBracket);
  return endIdx > startIdx ? candidate.slice(startIdx, endIdx + 1) : candidate;
}

export function parseStructuredJsonText(text) {
  const cleaned = stripJsonFences(text);
  try {
    return JSON.parse(cleaned);
  } catch (err) {
    // Recover from trailing commas outside quotes if the model emitted them
    const repaired = cleaned.replace(/,\s*([}\]])/g, '$1');
    if (repaired !== cleaned) {
      return JSON.parse(repaired);
    }
    throw err;
  }
}

async function callGeminiRequest({ apiKey, model, body, timeoutMs = 65000 }) {
  const cleanKey = String(apiKey || '').trim();
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model,
  )}:generateContent`;

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': cleanKey,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = payload?.error?.message || `Gemini API HTTP ${res.status}`;
    const err = new Error(msg);
    err.statusCode = res.status;
    throw err;
  }

  const candidate = payload?.candidates?.[0];
  const parts = candidate?.content?.parts || [];
  const text = parts
    .map((p) => p?.text || '')
    .join('\n')
    .trim();

  return {
    text,
    groundingMetadata: candidate?.groundingMetadata || null,
    modelUsed: model,
    provider: 'gemini',
  };
}

async function discoverGroqChatModel(apiKey, currentModel) {
  try {
    const res = await fetch('https://api.groq.com/openai/v1/models', {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const json = await res.json().catch(() => ({}));
    const ids = (json?.data || [])
      .map((m) => String(m?.id || '').trim())
      .filter((id) => id && id !== currentModel && !/(whisper|guard|orpheus|safeguard|tts)/i.test(id));
    if (ids.length === 0) return null;
    const preferredOrder = [
      'openai/gpt-oss-120b',
      'llama-3.3-70b-versatile',
      'qwen/qwen3.8-27b',
      'openai/gpt-oss-20b',
    ];
    for (const candidate of preferredOrder) {
      if (ids.includes(candidate)) return candidate;
    }
    return ids[0];
  } catch {
    return null;
  }
}

async function callOpenAiCompatibleRequest({
  endpointUrl,
  providerName,
  apiKey,
  model,
  messages,
  jsonMode = false,
  temperature = 0.35,
  timeoutMs = 60000,
}) {
  const safeMessages =
    jsonMode && !messages.some((m) => /json/i.test(String(m?.content || '')))
      ? [
          ...messages.slice(0, -1),
          {
            ...messages[messages.length - 1],
            content: `${messages[messages.length - 1]?.content || ''}\nRespond strictly with valid JSON.`,
          },
        ]
      : messages;

  const sendRequest = async (targetModel) => {
    const body = {
      model: targetModel,
      messages: safeMessages,
      temperature,
      max_tokens: 8192,
    };
    if (jsonMode) {
      body.response_format = { type: 'json_object' };
    }

    const res = await fetch(endpointUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });

    const payload = await res.json().catch(() => ({}));
    return { res, payload, targetModel };
  };

  let attempt = await sendRequest(model);
  if (
    !attempt.res.ok &&
    providerName === 'groq' &&
    (attempt.res.status === 404 ||
      /does not exist|not have access/i.test(String(attempt.payload?.error?.message || '')))
  ) {
    const discovered = await discoverGroqChatModel(apiKey, model);
    if (discovered) {
      attempt = await sendRequest(discovered);
    }
  }

  if (!attempt.res.ok) {
    const msg = attempt.payload?.error?.message || `${providerName} API HTTP ${attempt.res.status}`;
    const err = new Error(msg);
    err.statusCode = attempt.res.status;
    throw err;
  }

  const text = String(attempt.payload?.choices?.[0]?.message?.content || '').trim();
  return {
    text,
    groundingMetadata: null,
    modelUsed: attempt.targetModel,
    provider: providerName,
  };
}

async function discoverLocalOllamaModel(baseUrl, apiKey) {
  try {
    const headers = {};
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const res = await fetch(`${baseUrl}/api/tags`, {
      headers,
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    const json = await res.json().catch(() => ({}));
    return json?.models?.[0]?.name || json?.models?.[0]?.model || null;
  } catch {
    return null;
  }
}

async function callOllamaRequest({
  baseUrl,
  apiKey,
  model,
  messages,
  jsonMode = false,
  temperature = 0.35,
  timeoutMs = 150000,
}) {
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const runChat = async (targetModel) => {
    const res = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: targetModel,
        messages,
        stream: false,
        ...(jsonMode ? { format: 'json' } : {}),
        options: { temperature },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const payload = await res.json().catch(() => ({}));
    return { res, payload, targetModel };
  };

  let attempt = await runChat(model);
  if (!attempt.res.ok && attempt.res.status === 404) {
    const discovered = await discoverLocalOllamaModel(baseUrl, apiKey);
    if (discovered && discovered !== model) {
      attempt = await runChat(discovered);
    }
  }

  if (!attempt.res.ok) {
    const msg = attempt.payload?.error || `Ollama API HTTP ${attempt.res.status} (${baseUrl})`;
    const err = new Error(msg);
    err.statusCode = attempt.res.status;
    throw err;
  }

  const text = String(attempt.payload?.message?.content || attempt.payload?.response || '').trim();
  return {
    text,
    groundingMetadata: null,
    modelUsed: attempt.targetModel,
    provider: 'ollama',
  };
}

/**
 * Runs a structured JSON generation prompt with automatic retry and provider fallback.
 */
export async function generateStructuredJson({ env, systemPrompt, userPrompt, temperature = 0.35 }) {
  const { providers } = getAvailableAiProviders(env);
  if (providers.length === 0) {
    throw new AiConfigurationError(
      'No server-side AI provider configured. Add GEMINI_API_KEY, GROQ_API_KEY, OPENAI_API_KEY, or OLLAMA_BASE_URL / OLLAMA_API_KEY to .env.server (never use VITE_ frontend keys).',
    );
  }

  const errors = [];
  const geminiModel = String(env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();
  const groqModel = String(env.GROQ_MODEL || 'openai/gpt-oss-120b').trim();
  const openaiModel = String(env.OPENAI_MODEL || 'gpt-4o-mini').trim();

  for (const prov of providers) {
    const maxAttempts = prov.type === 'ollama' ? Math.max(1, prov.targets?.length || 1) : 2;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        let result;
        if (prov.type === 'gemini') {
          const modelToUse = attempt === 1 ? geminiModel : 'gemini-flash-lite-latest';
          result = await callGeminiRequest({
            apiKey: prov.key,
            model: modelToUse,
            body: {
              systemInstruction: { parts: [{ text: systemPrompt }] },
              contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
              generationConfig: {
                temperature,
                maxOutputTokens: 16384,
                responseMimeType: 'application/json',
              },
            },
          });
        } else if (prov.type === 'groq') {
          const modelToUse = attempt === 1 ? groqModel : 'openai/gpt-oss-20b';
          result = await callOpenAiCompatibleRequest({
            endpointUrl: 'https://api.groq.com/openai/v1/chat/completions',
            providerName: 'groq',
            apiKey: prov.key,
            model: modelToUse,
            jsonMode: true,
            temperature,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt },
            ],
          });
        } else if (prov.type === 'ollama') {
          const target = prov.targets[attempt - 1] || prov.targets[0];
          result = await callOllamaRequest({
            baseUrl: target.baseUrl,
            apiKey: target.apiKey,
            model: target.model,
            jsonMode: true,
            temperature,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt },
            ],
          });
        } else {
          result = await callOpenAiCompatibleRequest({
            endpointUrl: 'https://api.openai.com/v1/chat/completions',
            providerName: 'openai',
            apiKey: prov.key,
            model: openaiModel,
            jsonMode: true,
            temperature,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt },
            ],
          });
        }

        const parsed = parseStructuredJsonText(result.text);
        return {
          data: parsed,
          provider: `${result.provider}:${result.modelUsed}`,
        };
      } catch (err) {
        errors.push(`${prov.type}#${attempt}: ${err.message}`);
      }
    }
  }

  throw new Error(`AI generation failed across configured providers (${errors.join(' | ')}).`);
}

/**
 * Runs Gemini live Google Search Grounding (if GEMINI_API_KEY is available).
 * Returns synthesized findings + real verified web URLs from Google Search chunks.
 */
export async function runGeminiGroundedSearch({ env, prompt }) {
  const geminiKey = String(env.GEMINI_API_KEY || '').trim();
  if (!geminiKey) {
    return null;
  }

  const models = [
    String(env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim(),
    'gemini-flash-lite-latest',
  ];
  for (const model of models) {
    try {
      const result = await callGeminiRequest({
        apiKey: geminiKey,
        model,
        timeoutMs: 35000,
        body: {
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          tools: [{ google_search: {} }],
          generationConfig: {
            temperature: 0.2,
          },
        },
      });

      const chunks = result.groundingMetadata?.groundingChunks || [];
      const webQueries = result.groundingMetadata?.webSearchQueries || [];
      const rawSources = chunks
        .map((c) => c?.web)
        .filter((w) => w && w.uri)
        .map((w) => ({
          title: String(w.title || w.uri).trim(),
          url: String(w.uri).trim(),
          snippet: '',
          provider: `gemini_google_search (${model})`,
        }));

      return {
        text: result.text,
        sources: rawSources,
        queries: webQueries,
        provider: `gemini:${model}`,
      };
    } catch {
      // Fall through cleanly to next model or public search fallback
    }
  }

  return null;
}

/**
 * Runs multimodal OCR / PDF text & content extraction using Gemini or OpenAI Vision.
 */
export async function extractDocumentViaAiVision({ env, fileName, mimeType, base64Data }) {
  const geminiKey = String(env.GEMINI_API_KEY || '').trim();
  const groqKey = String(env.GROQ_API_KEY || '').trim();
  const openaiKey = String(env.OPENAI_API_KEY || '').trim();
  const ollamaTargets = buildOllamaTargets(env);

  const promptText = `Extract all readable examination text, technical concepts, questions, formulas, and topics from this uploaded document (${fileName}). Preserve headings cleanly as plain text. Do not invent content that is not visible in the document.`;

  if (geminiKey) {
    const model = String(env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();
    const res = await callGeminiRequest({
      apiKey: geminiKey,
      model,
      timeoutMs: 65000,
      body: {
        contents: [
          {
            role: 'user',
            parts: [
              { text: promptText },
              {
                inlineData: {
                  mimeType,
                  data: base64Data,
                },
              },
            ],
          },
        ],
        generationConfig: { temperature: 0.1 },
      },
    });
    return {
      text: res.text,
      method: `gemini_ocr_vision:${model}`,
    };
  }

  if (mimeType.startsWith('image/')) {
    if (groqKey) {
      const groqVisionModel = String(env.GROQ_VISION_MODEL || 'qwen/qwen3.8-27b').trim();
      const res = await callOpenAiCompatibleRequest({
        endpointUrl: 'https://api.groq.com/openai/v1/chat/completions',
        providerName: 'groq',
        apiKey: groqKey,
        model: groqVisionModel,
        temperature: 0.1,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: promptText },
              {
                type: 'image_url',
                image_url: { url: `data:${mimeType};base64,${base64Data}` },
              },
            ],
          },
        ],
      });
      return {
        text: res.text,
        method: `groq_vision_ocr:${groqVisionModel}`,
      };
    }

    if (openaiKey) {
      const openaiModel = String(env.OPENAI_MODEL || 'gpt-4o-mini').trim();
      const res = await callOpenAiCompatibleRequest({
        endpointUrl: 'https://api.openai.com/v1/chat/completions',
        providerName: 'openai',
        apiKey: openaiKey,
        model: openaiModel,
        temperature: 0.1,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: promptText },
              {
                type: 'image_url',
                image_url: { url: `data:${mimeType};base64,${base64Data}` },
              },
            ],
          },
        ],
      });
      return {
        text: res.text,
        method: `openai_vision_ocr:${openaiModel}`,
      };
    }

    if (ollamaTargets.length > 0 && String(env.OLLAMA_VISION_MODEL || '').trim()) {
      const target = ollamaTargets[0];
      const visionModel = String(env.OLLAMA_VISION_MODEL).trim();
      const res = await callOllamaRequest({
        baseUrl: target.baseUrl,
        apiKey: target.apiKey,
        model: visionModel,
        temperature: 0.1,
        messages: [
          {
            role: 'user',
            content: promptText,
            images: [base64Data],
          },
        ],
      });
      return {
        text: res.text,
        method: `ollama_vision_ocr:${visionModel}`,
      };
    }
  }

  return null;
}
