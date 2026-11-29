const { collectKeys } = require('./aiRouter');

const VOYAGE_ENDPOINT = 'https://api.voyageai.com/v1/embeddings';
const CHUNK_SIZE = 1500;
const CHUNK_OVERLAP = 180;
const MAX_CHUNKS = 40;
const MAX_VOYAGE_CANDIDATES = 8; // Keeps single request well under 10K TPM on free tier
const VOYAGE_TIMEOUT_MS = 6000;

let voyageCursor = 0;

function getVoyageKeys() {
  return collectKeys({
    singleNames: ['VOYAGE_API_KEY'],
    csvNames: ['VOYAGE_API_KEYS'],
    indexedPrefix: 'VOYAGE_API_KEY',
  });
}

/**
 * Split long document text into overlapping chunks capped at MAX_CHUNKS.
 */
function chunkDocumentText(fullText) {
  const cleaned = String(fullText || '').trim();
  if (!cleaned) return [];

  const chunks = [];
  let start = 0;
  while (start < cleaned.length && chunks.length < MAX_CHUNKS) {
    const end = Math.min(cleaned.length, start + CHUNK_SIZE);
    chunks.push(cleaned.slice(start, end).trim());
    if (end >= cleaned.length) break;
    start = end - CHUNK_OVERLAP;
  }
  return chunks.filter(Boolean);
}

/**
 * Normalize Vietnamese/English text into lowercase searchable tokens for fast lexical scoring.
 */
function tokenizeForMatch(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .split(/[^a-z0-9]+/)
    .filter((tok) => tok.length >= 2);
}

/**
 * Compute lightweight BM25-inspired lexical overlap score between query tokens and chunk text.
 */
function scoreChunkLexical(queryTokens, chunkText) {
  if (queryTokens.length === 0) return 0;
  const chunkTokens = tokenizeForMatch(chunkText);
  if (chunkTokens.length === 0) return 0;

  const freq = new Map();
  for (const tok of chunkTokens) {
    freq.set(tok, (freq.get(tok) || 0) + 1);
  }

  let score = 0;
  for (const qTok of queryTokens) {
    const tf = freq.get(qTok) || 0;
    if (tf > 0) {
      score += 1 + Math.log1p(tf);
    }
  }
  return score / Math.sqrt(chunkTokens.length + 10);
}

function cosineSimilarity(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

/**
 * Embed query + candidate chunks in ONE single API call to minimize RPM & stay inside 10K TPM free limits.
 */
async function fetchVoyageBatch(texts) {
  const keys = getVoyageKeys();
  if (keys.length === 0) return null;

  const model = (process.env.VOYAGE_MODEL || 'voyage-3-large').trim();
  const startIdx = voyageCursor;
  voyageCursor = (voyageCursor + 1) % keys.length;

  for (let offset = 0; offset < keys.length; offset += 1) {
    const key = keys[(startIdx + offset) % keys.length];
    try {
      const res = await fetch(VOYAGE_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({ model, input: texts }),
        signal: AbortSignal.timeout(VOYAGE_TIMEOUT_MS),
      });
      if (!res.ok) continue;
      const json = await res.json();
      const vectors = (json?.data || []).map((item) => item.embedding);
      if (vectors.length === texts.length) return vectors;
    } catch (_) {
      // Try next Voyage key cleanly
    }
  }
  return null;
}

/**
 * Hybrid RAG selector: uses fast lexical pre-filtering + single-shot Voyage semantic reranking
 * (with automatic lexical fallback if Voyage rate-limits) so oversized docs keep exact relevant sections.
 */
async function selectRelevantDocumentExcerpt(parsedDoc, userQuery, budgetChars = 21000) {
  if (!parsedDoc || !parsedDoc.fullText || parsedDoc.fullText.length <= budgetChars) {
    return parsedDoc?.extractedText || '';
  }

  const chunks = chunkDocumentText(parsedDoc.fullText);
  if (chunks.length <= 3) {
    return parsedDoc.extractedText;
  }

  const queryStr = String(userQuery || '').slice(0, 1000);
  const queryTokens = Array.from(new Set(tokenizeForMatch(queryStr)));

  // Step 1: Lexical pre-ranking across all chunks (0ms, 0 API tokens)
  const lexicalRanked = chunks
    .map((text, idx) => ({
      idx,
      text,
      lexicalScore: scoreChunkLexical(queryTokens, text),
      semanticScore: 0,
    }))
    .sort((a, b) => {
      if (a.idx === 0) return -1;
      if (b.idx === 0) return 1;
      return b.lexicalScore - a.lexicalScore;
    });

  // Step 2: Single-request Voyage AI semantic reranking on top candidates (fits 10K TPM free tier)
  const keys = getVoyageKeys();
  if (keys.length > 0 && queryStr.trim()) {
    const candidates = lexicalRanked.slice(0, MAX_VOYAGE_CANDIDATES);
    const batchInputs = [queryStr, ...candidates.map((c) => c.text)];
    const vectors = await fetchVoyageBatch(batchInputs);

    if (vectors && vectors.length === batchInputs.length) {
      const queryVec = vectors[0];
      candidates.forEach((item, i) => {
        item.semanticScore = cosineSimilarity(vectors[i + 1], queryVec);
      });
      candidates.sort((a, b) => {
        if (a.idx === 0) return -1;
        if (b.idx === 0) return 1;
        return b.semanticScore + b.lexicalScore * 0.25 - (a.semanticScore + a.lexicalScore * 0.25);
      });
    }
  }

  // Pack selected chunks cleanly within character budget and restore chronological order
  const chosen = [];
  let usedChars = 0;
  for (const item of lexicalRanked) {
    if (usedChars + item.text.length + 60 > budgetChars) continue;
    chosen.push(item);
    usedChars += item.text.length + 60;
  }

  chosen.sort((a, b) => a.idx - b.idx);

  return chosen
    .map((item) => `[Đoạn #${item.idx + 1}/${chunks.length}]\n${item.text}`)
    .join('\n\n---\n\n');
}

module.exports = {
  selectRelevantDocumentExcerpt,
  getVoyageKeys,
};
