/**
 * Live Multi-Source Internet Research Engine.
 * Performs real web searches across:
 * 1. Gemini Google Search Grounding (if GEMINI_API_KEY is configured)
 * 2. Tavily / Serper Search APIs (if TAVILY_API_KEY or SERPER_API_KEY configured)
 * 3. Free public educational APIs (Wikipedia OpenSearch, DuckDuckGo Instant Answer, StackExchange)
 *
 * Strictly forbids fabricating URLs or claiming online research when network access fails.
 */
import { runGeminiGroundedSearch } from './aiProviderClient.mjs';

const UNRELIABLE_HOSTS = ['pinterest.', 'tiktok.', 'instagram.', 'facebook.', 'quora.'];
const TRUSTED_EDUCATIONAL_HOSTS = [
  'docs.python.org',
  'developer.mozilla.org',
  'postgresql.org',
  'docs.oracle.com',
  'en.cppreference.com',
  'geeksforgeeks.org',
  'hackerrank.com',
  'leetcode.com',
  'en.wikipedia.org',
  'w3schools.com',
  'tutorialspoint.com',
  'javatpoint.com',
  'interviewbit.com',
  'indiabix.com',
  'stackoverflow.com',
  'learn.microsoft.com',
  'react.dev',
];

function normalizeUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function classifyHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  if (UNRELIABLE_HOSTS.some((bad) => host.includes(bad))) {
    return { allowed: false, reliability: 'low' };
  }
  if (TRUSTED_EDUCATIONAL_HOSTS.some((good) => host === good || host.endsWith(`.${good}`))) {
    return { allowed: true, reliability: 'high' };
  }
  return { allowed: true, reliability: 'standard' };
}

async function resolveRedirectUrl(urlString) {
  const parsed = normalizeUrl(urlString);
  if (!parsed) return null;
  // Resolve Google grounding redirect URLs safely if possible so users see canonical domain links
  if (parsed.hostname.includes('vertexaisearch.cloud.google.com')) {
    try {
      const res = await fetch(urlString, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(4000),
      });
      const loc = res.headers.get('location');
      if (loc && normalizeUrl(loc)) {
        return loc;
      }
    } catch {
      return urlString;
    }
  }
  return parsed.toString();
}

async function searchTavily({ apiKey, query }) {
  const res = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: apiKey,
      query,
      search_depth: 'basic',
      max_results: 6,
      include_answer: true,
    }),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    throw new Error(`Tavily search HTTP ${res.status}`);
  }
  const data = await res.json();
  return (data.results || []).map((item) => ({
    title: String(item.title || item.url).trim(),
    url: String(item.url || '').trim(),
    snippet: String(item.content || '').slice(0, 400).trim(),
    provider: 'tavily_web_search',
  }));
}

async function searchSerper({ apiKey, query }) {
  const res = await fetch('https://google.serper.dev/search', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-KEY': apiKey,
    },
    body: JSON.stringify({ q: query, num: 6 }),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    throw new Error(`Serper search HTTP ${res.status}`);
  }
  const data = await res.json();
  return (data.organic || []).map((item) => ({
    title: String(item.title || item.link).trim(),
    url: String(item.link || '').trim(),
    snippet: String(item.snippet || '').slice(0, 400).trim(),
    provider: 'serper_google_search',
  }));
}

async function searchWikipedia(query) {
  const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
    query,
  )}&srlimit=4&format=json&origin=*`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'ExamTrackResearchBot/1.0' },
    signal: AbortSignal.timeout(9000),
  });
  if (!res.ok) {
    throw new Error(`Wikipedia HTTP ${res.status}`);
  }
  const data = await res.json();
  const rows = data?.query?.search || [];
  return rows.map((row) => ({
    title: `${row.title} — Wikipedia`,
    url: `https://en.wikipedia.org/wiki/${encodeURIComponent(String(row.title).replace(/\s+/g, '_'))}`,
    snippet: String(row.snippet || '').replace(/<[^>]+>/g, '').trim(),
    provider: 'wikipedia_opensearch',
  }));
}

async function searchDuckDuckGo(query) {
  const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(
    query,
  )}&format=json&no_redirect=1&no_html=1`;
  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) {
    throw new Error(`DuckDuckGo HTTP ${res.status}`);
  }
  const data = await res.json();
  const results = [];
  if (data.AbstractURL && data.AbstractText) {
    results.push({
      title: String(data.Heading || data.AbstractSource || data.AbstractURL).trim(),
      url: String(data.AbstractURL).trim(),
      snippet: String(data.AbstractText).slice(0, 400).trim(),
      provider: 'duckduckgo_instant_answer',
    });
  }
  for (const rel of data.RelatedTopics || []) {
    if (rel?.FirstURL && rel?.Text && results.length < 4) {
      results.push({
        title: String(rel.Text).split(' - ')[0].slice(0, 110).trim(),
        url: String(rel.FirstURL).trim(),
        snippet: String(rel.Text).slice(0, 300).trim(),
        provider: 'duckduckgo_related',
      });
    }
  }
  return results;
}

async function searchStackExchange(query) {
  const url = `https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=votes&q=${encodeURIComponent(
    query,
  )}&site=stackoverflow&pagesize=3`;
  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) {
    throw new Error(`StackExchange HTTP ${res.status}`);
  }
  const data = await res.json();
  return (data.items || [])
    .filter((item) => item.link && item.title)
    .map((item) => ({
      title: String(item.title).trim(),
      url: String(item.link).trim(),
      snippet: `Tags: ${(item.tags || []).join(', ')} (Score ${item.score ?? 0})`,
      provider: 'stackexchange_public_api',
    }));
}

async function searchMdnDocs(query) {
  const url = `https://developer.mozilla.org/api/v1/search?q=${encodeURIComponent(query)}&size=4`;
  const res = await fetch(url, { signal: AbortSignal.timeout(7000) });
  if (!res.ok) throw new Error(`MDN HTTP ${res.status}`);
  const data = await res.json();
  return (data.documents || []).map((doc) => ({
    title: `${doc.title} — MDN Web Docs`,
    url: `https://developer.mozilla.org${doc.mdn_url}`,
    snippet: String(doc.summary || '').slice(0, 350).trim(),
    provider: 'mdn_web_docs',
  }));
}

async function searchDevToArticles(query) {
  const slug = String(query || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 24);
  if (!slug) return [];
  const url = `https://dev.to/api/articles?tag=${encodeURIComponent(slug)}&per_page=4&top=30`;
  const res = await fetch(url, { signal: AbortSignal.timeout(7000) });
  if (!res.ok) throw new Error(`DEV.to HTTP ${res.status}`);
  const rows = await res.json();
  return (Array.isArray(rows) ? rows : [])
    .filter((item) => item.url && item.title)
    .map((item) => ({
      title: `${item.title} — DEV Community`,
      url: String(item.url).trim(),
      snippet: String(item.description || '').slice(0, 350).trim(),
      provider: 'devto_tutorials',
    }));
}

async function searchHackerNews(query) {
  const url = `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(
    query,
  )}&tags=story&hitsPerPage=4`;
  const res = await fetch(url, { signal: AbortSignal.timeout(7000) });
  if (!res.ok) throw new Error(`HN Algolia HTTP ${res.status}`);
  const data = await res.json();
  return (data.hits || [])
    .filter((hit) => hit.url && hit.title)
    .map((hit) => ({
      title: String(hit.title).trim(),
      url: String(hit.url).trim(),
      snippet: `Community discussion (points: ${hit.points ?? 0})`,
      provider: 'hn_algolia_tech',
    }));
}

async function fetchPageSnippetIfEmpty(source) {
  if (source.snippet && source.snippet.length >= 80) {
    return source;
  }
  try {
    const res = await fetch(source.url, {
      headers: { 'User-Agent': 'ExamTrackResearchBot/1.0' },
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return source;
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('text/html') && !contentType.includes('text/plain')) {
      return source;
    }
    const html = await res.text();
    const cleaned = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 380);
    return cleaned.length > 40 ? { ...source, snippet: cleaned } : source;
  } catch {
    return source;
  }
}

/**
 * Conducts real multi-source online research for an examination topic & optional company/subjects.
 */
export async function performOnlineTopicResearch({
  env,
  examTopic,
  subjects = [],
  chaptersSubtopics = '',
  companyCategory = '',
}) {
  const subjectText = Array.isArray(subjects) && subjects.length > 0 ? subjects.join(', ') : '';
  const baseQuery = [examTopic, subjectText, chaptersSubtopics]
    .filter(Boolean)
    .join(' ')
    .slice(0, 180)
    .trim();

  const searchQueries = [baseQuery];
  if (companyCategory) {
    searchQueries.push(
      `${companyCategory} ${examTopic} placement pattern practice concepts GeeksforGeeks`,
    );
  } else if (subjects.length > 1) {
    searchQueries.push(`${subjects[0]} ${subjects[1]} interview MCQ concepts tutorial`);
  }

  const rawCollected = [];
  const activeProviders = [];
  const searchErrors = [];
  let groundedBrief = '';

  const tavilyKey = String(env.TAVILY_API_KEY || '').trim();
  const serperKey = String(env.SERPER_API_KEY || '').trim();

  // 1. Gemini Native Google Search Grounding (if GEMINI_API_KEY present)
  const geminiSearch = await runGeminiGroundedSearch({
    env,
    prompt: `Research publicly accessible authoritative educational websites, official documentation, GeeksforGeeks, HackerRank, LeetCode educational pages, technical tutorials, and public placement preparation resources for:
Exam Topic: ${examTopic}
Subjects: ${subjectText || 'General'}
Subtopics/Chapters: ${chaptersSubtopics || 'Standard syllabus'}
${companyCategory ? `Target Placement Category: ${companyCategory} (focus strictly on publicly available exam syllabus/patterns and concepts; do not claim confidential questions)` : ''}

Summarize:
1) Core concepts and subtopics covered
2) Commonly tested problem types & tricky edge cases
3) Publicly documented exam question patterns & difficulty traits`,
  }).catch((err) => {
    searchErrors.push(`gemini_search: ${err.message}`);
    return null;
  });

  if (geminiSearch) {
    groundedBrief = geminiSearch.text || '';
    if (geminiSearch.sources.length > 0) {
      activeProviders.push(geminiSearch.provider);
      rawCollected.push(...geminiSearch.sources);
    }
  }

  // 2. Tavily / Serper if configured
  if (tavilyKey) {
    for (const q of searchQueries) {
      try {
        const rows = await searchTavily({ apiKey: tavilyKey, query: q });
        if (rows.length > 0) {
          activeProviders.push('tavily');
          rawCollected.push(...rows);
        }
      } catch (err) {
        searchErrors.push(`tavily: ${err.message}`);
      }
    }
  }

  if (serperKey) {
    for (const q of searchQueries) {
      try {
        const rows = await searchSerper({ apiKey: serperKey, query: q });
        if (rows.length > 0) {
          activeProviders.push('serper');
          rawCollected.push(...rows);
        }
      } catch (err) {
        searchErrors.push(`serper: ${err.message}`);
      }
    }
  }

  // 3. Free public knowledge web searches (Wikipedia, DuckDuckGo, StackExchange, MDN, DEV.to, HN)
  const publicTerms = Array.isArray(subjects) && subjects.length > 0 ? subjects.slice(0, 2) : [examTopic];
  const primaryTerm = publicTerms[0] || examTopic;
  await Promise.allSettled([
    ...publicTerms.map((term) =>
      searchWikipedia(term).then((rows) => {
        if (rows.length > 0) activeProviders.push('wikipedia');
        rawCollected.push(...rows);
      }),
    ),
    searchDuckDuckGo(examTopic).then((rows) => {
      if (rows.length > 0) activeProviders.push('duckduckgo');
      rawCollected.push(...rows);
    }),
    searchStackExchange(baseQuery).then((rows) => {
      if (rows.length > 0) activeProviders.push('stackoverflow');
      rawCollected.push(...rows);
    }),
    searchMdnDocs(primaryTerm).then((rows) => {
      if (rows.length > 0) activeProviders.push('mdn_docs');
      rawCollected.push(...rows);
    }),
    searchDevToArticles(primaryTerm.split(' ')[0]).then((rows) => {
      if (rows.length > 0) activeProviders.push('devto');
      rawCollected.push(...rows);
    }),
    searchHackerNews(examTopic).then((rows) => {
      if (rows.length > 0) activeProviders.push('hackernews');
      rawCollected.push(...rows);
    }),
  ]);

  // Deduplicate, resolve redirect URLs, verify trust rating, and preserve only authentic URLs
  const seenUrls = new Set();
  const discoveredSources = [];
  for (const item of rawCollected) {
    const resolved = await resolveRedirectUrl(item.url);
    const parsed = normalizeUrl(resolved);
    if (!parsed) continue;
    const cleanUrl = parsed.toString();
    if (seenUrls.has(cleanUrl)) continue;

    const { allowed, reliability } = classifyHost(parsed.hostname);
    if (!allowed) continue;

    seenUrls.add(cleanUrl);
    discoveredSources.push({
      title: String(item.title || parsed.hostname).slice(0, 160),
      url: cleanUrl,
      domain: parsed.hostname.replace(/^www\./, ''),
      snippet: String(item.snippet || '').slice(0, 380),
      provider: item.provider,
      reliability,
      source_type: 'online_research',
    });
  }

  // Prioritize trusted educational & official domains first
  discoveredSources.sort((a, b) => {
    if (a.reliability === b.reliability) return 0;
    return a.reliability === 'high' ? -1 : 1;
  });

  // Enrich top 4 sources with fetched live page snippets when snippet is brief
  const topEnriched = await Promise.all(
    discoveredSources.slice(0, 4).map((s) => fetchPageSnippetIfEmpty(s)),
  );
  const finalSources = [...topEnriched, ...discoveredSources.slice(4, 20)];

  const uniqueProviders = [...new Set(activeProviders)];
  const researchMode =
    finalSources.length > 0
      ? 'live_internet_research'
      : 'ai_knowledge_and_materials_only';

  const researchWarning =
    finalSources.length === 0
      ? `Live external web search returned no accessible references (${
          searchErrors[0] || 'network or search provider unavailable'
        }). Questions were prepared using AI conceptual knowledge and any uploaded study materials without fabricated external URLs.`
      : null;

  return {
    researchMode,
    researchProvider: uniqueProviders.length > 0 ? uniqueProviders.join(', ') : 'none',
    researchWarning,
    groundedBrief,
    discoveredSources: finalSources,
    queriesExecuted: searchQueries,
  };
}
