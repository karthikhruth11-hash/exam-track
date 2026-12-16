/**
 * Server-side document text extractor + OCR router for PDFs, notes, and scanned images.
 * Uses Web-standard DecompressionStream('deflate') cleanly across Node 24, Vercel, and Deno.
 */
import { extractDocumentViaAiVision } from './aiProviderClient.mjs';

const MAX_BYTES = 15 * 1024 * 1024; // 15 MB per subject PDF / material

function decodeBase64ToUint8Array(base64) {
  const clean = String(base64 || '').replace(/^data:[^;]+;base64,/, '').trim();
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function unescapePdfLiteral(raw) {
  return raw
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\');
}

function extractTextOperatorsFromStream(decoded) {
  const chunks = [];
  // Match BT ... ET text blocks and extract parenthesized strings (...)Tj or [...]TJ
  const parenRegex = /\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*(?:Tj|'|")/g;
  let m;
  while ((m = parenRegex.exec(decoded)) !== null) {
    const clean = unescapePdfLiteral(m[1]).trim();
    if (clean) {
      chunks.push(clean);
    }
  }

  const tjArrayRegex = /\[([^\]]+)\]\s*TJ/g;
  while ((m = tjArrayRegex.exec(decoded)) !== null) {
    const inner = m[1];
    const parts = [];
    const innerParen = /\(([^()\\]*(?:\\.[^()\\]*)*)\)/g;
    let im;
    while ((im = innerParen.exec(inner)) !== null) {
      parts.push(unescapePdfLiteral(im[1]));
    }
    const joined = parts.join('').trim();
    if (joined) {
      chunks.push(joined);
    }
  }

  return chunks.join(' ');
}

async function inflateZlibStream(uint8) {
  if (typeof DecompressionStream === 'undefined' || typeof Blob === 'undefined') {
    return null;
  }
  for (const format of ['deflate', 'deflate-raw']) {
    try {
      const stream = new Blob([uint8]).stream().pipeThrough(new DecompressionStream(format));
      const buf = await new Response(stream).arrayBuffer();
      return new TextDecoder('latin1').decode(buf);
    } catch {
      // Try next format cleanly
    }
  }
  return null;
}

/**
 * Pure Web-standard PDF text extractor handling both plain and FlateDecode PDF streams.
 */
async function extractDigitalPdfText(bytes) {
  const raw = new TextDecoder('latin1').decode(bytes);
  const collected = [];

  const direct = extractTextOperatorsFromStream(raw);
  if (direct.length >= 20) {
    collected.push(direct);
  }

  // Find compressed FlateDecode streams across full multi-page Subject PDFs
  let pos = 0;
  let streamsScanned = 0;
  while (pos < raw.length && streamsScanned < 2000) {
    const streamIdx = raw.indexOf('stream', pos);
    if (streamIdx === -1) break;
    const endIdx = raw.indexOf('endstream', streamIdx + 6);
    if (endIdx === -1) break;
    streamsScanned += 1;

    let startOffset = streamIdx + 6;
    if (raw[startOffset] === '\r' && raw[startOffset + 1] === '\n') startOffset += 2;
    else if (raw[startOffset] === '\n' || raw[startOffset] === '\r') startOffset += 1;

    let endOffset = endIdx;
    if (raw[endOffset - 1] === '\n') endOffset -= 1;
    if (raw[endOffset - 1] === '\r') endOffset -= 1;

    if (endOffset > startOffset && endOffset - startOffset < 512000) {
      const slice = bytes.slice(startOffset, endOffset);
      const inflated = await inflateZlibStream(slice);
      if (inflated) {
        const extracted = extractTextOperatorsFromStream(inflated);
        if (extracted) {
          collected.push(extracted);
        }
      }
    }
    pos = endIdx + 9;
  }

  return collected
    .join('\n')
    .replace(/[^\x20-\x7E\n\r\t]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Splits extracted PDF/document text into overlapping chunks for full-syllabus retrieval.
 */
export function buildDocumentChunks(fullText, chunkSize = 1800, overlap = 180) {
  const clean = String(fullText || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];

  const chunks = [];
  let start = 0;
  let idx = 0;
  const maxChunks = 150;

  while (start < clean.length && idx < maxChunks) {
    const slice = clean.slice(start, start + chunkSize).trim();
    if (slice) {
      chunks.push({ index: idx, text: slice });
      idx += 1;
    }
    if (start + chunkSize >= clean.length) break;
    start += chunkSize - overlap;
  }

  return chunks;
}

/**
 * Selects the highest-relevance chunks across saved Subject PDFs for a requested topic/concept.
 */
export function selectRelevantMaterialContext(materials, { subjectLabel = '', examTopic = '', chaptersSubtopics = '', maxChars = 26000 } = {}) {
  if (!Array.isArray(materials) || materials.length === 0) return '';

  const queryTerms = `${subjectLabel} ${examTopic} ${chaptersSubtopics}`
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1);
  const topicLower = String(examTopic || '').toLowerCase().trim();
  const subjLower = String(subjectLabel || '').toLowerCase().trim();

  const scoredChunks = [];
  const headerSummaries = [];

  for (const mat of materials) {
    const label = String(mat.subject_label || 'General');
    const isSubjectMatch = subjLower && label.toLowerCase() === subjLower;
    if (mat.concept_summary) {
      headerSummaries.push(
        `[Subject PDF: ${mat.file_name} (Subject: ${label})] Key Concepts: ${mat.concept_summary}`,
      );
    }

    const chunks = Array.isArray(mat.material_chunks) ? mat.material_chunks : [];
    for (const ch of chunks) {
      const txt = String(ch?.text || '');
      const lower = txt.toLowerCase();
      let score = isSubjectMatch ? 5 : 0;
      if (topicLower && lower.includes(topicLower)) score += 12;
      for (const term of queryTerms) {
        if (lower.includes(term)) score += 2;
      }
      scoredChunks.push({
        fileName: mat.file_name,
        subjectLabel: label,
        index: ch.index ?? 0,
        score,
        text: txt,
      });
    }
  }

  // Sort by relevance score descending, then keep original document order for top slices
  scoredChunks.sort((a, b) => b.score - a.score || a.index - b.index);

  const outputParts = [];
  let usedChars = 0;

  if (headerSummaries.length > 0) {
    const summaryBlock = headerSummaries.join('\n');
    outputParts.push(summaryBlock);
    usedChars += summaryBlock.length;
  }

  const chosen = [];
  for (const item of scoredChunks) {
    const block = `[From ${item.fileName} · Subject: ${item.subjectLabel} · Section #${item.index + 1}]\n${item.text}`;
    if (usedChars + block.length > maxChars) {
      if (chosen.length === 0) {
        chosen.push({ ...item, block: block.slice(0, maxChars - usedChars) });
      }
      break;
    }
    chosen.push({ ...item, block });
    usedChars += block.length + 2;
  }

  chosen.sort((a, b) => a.index - b.index);
  for (const c of chosen) {
    outputParts.push(c.block);
  }

  return outputParts.join('\n\n').trim();
}

/**
 * Extracts text from uploaded text files, digital PDFs, or scanned PDFs/images (OCR fallback).
 */
export async function extractUploadedDocument({ env, fileName, mimeType, base64Data, plainText = '' }) {
  const safeName = String(fileName || 'uploaded_material').trim();
  const safeMime = String(mimeType || 'application/octet-stream').toLowerCase().trim();

  function buildResult(fullRawText, method) {
    const fullText = String(fullRawText || '').trim().slice(0, 260000);
    const chunks = buildDocumentChunks(fullText);
    return {
      fileName: safeName,
      mimeType: safeMime,
      method,
      extractedText: fullText.slice(0, 18000),
      fullText,
      chunks,
      chunkCount: chunks.length,
      charCount: fullText.length,
    };
  }

  if (plainText && String(plainText).trim().length > 0) {
    return buildResult(plainText, 'plain_text');
  }

  if (!base64Data) {
    throw new Error(`No content supplied for "${safeName}".`);
  }

  const cleanB64 = String(base64Data).replace(/^data:[^;]+;base64,/, '').trim();
  const bytes = decodeBase64ToUint8Array(cleanB64);
  if (bytes.byteLength > MAX_BYTES) {
    throw new Error(`File "${safeName}" exceeds the 15 MB processing limit per material.`);
  }

  // 1. Plain-text formats
  if (
    safeMime.startsWith('text/') ||
    /\.(txt|md|csv|json|py|java|js|sql|c|cpp)$/i.test(safeName)
  ) {
    const decoded = new TextDecoder('utf-8', { fatal: false }).decode(bytes).trim();
    return buildResult(decoded, 'text_decode');
  }

  // 2. Digital PDF stream extraction first, then AI Vision OCR fallback for scanned PDFs
  if (safeMime === 'application/pdf' || /\.pdf$/i.test(safeName)) {
    const digitalText = await extractDigitalPdfText(bytes);
    if (digitalText.length >= 25) {
      return buildResult(digitalText, 'pdf_stream_parser');
    }

    // Scanned or image-based PDF -> attempt multimodal AI OCR
    const ocrResult = await extractDocumentViaAiVision({
      env,
      fileName: safeName,
      mimeType: 'application/pdf',
      base64Data: cleanB64,
    });

    if (ocrResult?.text) {
      return buildResult(ocrResult.text, ocrResult.method);
    }

    throw new Error(
      `PDF "${safeName}" appears to be scanned or image-based, and server OCR requires GEMINI_API_KEY configured.`,
    );
  }

  // 3. Images -> OCR Vision
  if (safeMime.startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(safeName)) {
    const imgMime = safeMime.startsWith('image/') ? safeMime : 'image/png';
    const ocrResult = await extractDocumentViaAiVision({
      env,
      fileName: safeName,
      mimeType: imgMime,
      base64Data: cleanB64,
    });

    if (ocrResult?.text) {
      return buildResult(ocrResult.text, ocrResult.method);
    }

    throw new Error(
      `OCR for image "${safeName}" requires GEMINI_API_KEY, GROQ_API_KEY, OPENAI_API_KEY, or OLLAMA_VISION_MODEL on the server.`,
    );
  }

  throw new Error(
    `Unsupported file format for "${safeName}". Supported: PDF, TXT, MD, CSV, PNG, JPG, WEBP.`,
  );
}
