const pdfParse = require('pdf-parse');
const mammoth = require('mammoth');
const xlsx = require('xlsx');
const { createUserContent, createPartFromBase64 } = require('@google/genai');

const MAX_EXTRACTED_CHARS = 22000;
const MAX_RAG_SOURCE_CHARS = 60000;

const IMAGE_MIME_BY_EXT = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

class DocumentValidationError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = 'DocumentValidationError';
    this.statusCode = statusCode;
  }
}

/**
 * Fix latin1-decoded UTF-8 filenames produced by some multipart parsers.
 */
function normalizeFileName(rawName = 'document') {
  const base = String(rawName || 'document').trim();
  try {
    if (/Ã|Â|Ä|Æ|á»|áº/.test(base)) {
      const converted = Buffer.from(base, 'latin1').toString('utf8');
      if (converted && !converted.includes('\uFFFD')) return converted;
    }
  } catch (_) {}
  return base;
}

/**
 * Keep beginning, structural milestones, and ending of large documents
 * instead of blindly cutting at a fixed prefix.
 */
function smartTrimDocumentText(rawText, maxChars = MAX_EXTRACTED_CHARS) {
  const cleaned = String(rawText || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (cleaned.length <= maxChars) return cleaned;

  const headLen = Math.floor(maxChars * 0.58);
  const tailLen = Math.floor(maxChars * 0.36);
  const omittedCount = cleaned.length - headLen - tailLen;

  return `${cleaned.slice(0, headLen).trim()}\n\n... [Đã lược bớt ${omittedCount.toLocaleString('en-US')} ký tự ở giữa để tối ưu tốc độ & token] ...\n\n${cleaned.slice(-tailLen).trim()}`;
}

/**
 * Extract compact table text across ALL sheets in an Excel/CSV workbook.
 */
function parseSpreadsheetBuffer(buffer, maxChars = MAX_RAG_SOURCE_CHARS) {
  const workbook = xlsx.read(buffer, { type: 'buffer' });
  const sheetBlocks = [];
  let remainingBudget = maxChars;

  for (const sheetName of workbook.SheetNames || []) {
    if (remainingBudget <= 200) break;
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;

    const rows = xlsx.utils.sheet_to_json(sheet, { header: 1, defval: '' });
    const nonEmptyRows = [];

    for (const row of rows) {
      const trimmedCells = row.map((cell) => String(cell ?? '').trim());
      while (trimmedCells.length > 0 && trimmedCells[trimmedCells.length - 1] === '') {
        trimmedCells.pop();
      }
      if (trimmedCells.some(Boolean)) {
        nonEmptyRows.push(trimmedCells.join(' | '));
      }
      if (nonEmptyRows.length >= 250) {
        nonEmptyRows.push('... (còn thêm dòng dữ liệu phía dưới)');
        break;
      }
    }

    if (nonEmptyRows.length === 0) continue;

    const header = `[Sheet: ${sheetName}] (${nonEmptyRows.length} dòng)\n`;
    const body = nonEmptyRows.join('\n');
    const block = `${header}${body}`;
    if (block.length > remainingBudget) {
      sheetBlocks.push(block.slice(0, remainingBudget) + '\n... (cắt bớt theo ngân sách token)');
      remainingBudget = 0;
    } else {
      sheetBlocks.push(block);
      remainingBudget -= block.length + 2;
    }
  }

  return sheetBlocks.join('\n\n');
}

/**
 * Parse an uploaded file (Image, PDF/PDF Scan, Word .docx, Excel, CSV, Text)
 * into clean text and/or a Gemini Multimodal Part.
 */
async function parseUploadedDocument(file) {
  if (!file || !file.buffer) {
    throw new DocumentValidationError('Không tìm thấy tệp tải lên.', 400);
  }

  const fileName = normalizeFileName(file.originalname);
  const ext = fileName.includes('.') ? fileName.split('.').pop().toLowerCase() : '';
  const mimeType = String(file.mimetype || '').toLowerCase();
  const fileSize = file.size || file.buffer.length || 0;

  // 1. Images (PNG, JPG, WEBP, GIF)
  if (mimeType.startsWith('image/') || IMAGE_MIME_BY_EXT[ext]) {
    const resolvedMime =
      mimeType.startsWith('image/') ? mimeType : IMAGE_MIME_BY_EXT[ext] || 'image/jpeg';
    const inlinePart = createPartFromBase64(file.buffer.toString('base64'), resolvedMime);
    return {
      kind: 'image',
      fileName,
      mimeType: resolvedMime,
      fileSize,
      extractedText: '',
      inlinePart,
    };
  }

  // 2. PDF (text extraction first, automatic PDF scan multimodal fallback)
  if (mimeType === 'application/pdf' || ext === 'pdf') {
    let pdfText = '';
    try {
      const parsed = await pdfParse(file.buffer);
      pdfText = parsed?.text || '';
    } catch (_) {
      pdfText = '';
    }

    const meaningfulChars = pdfText.replace(/\s+/g, '').length;
    if (meaningfulChars >= 80) {
      const normalizedFull = smartTrimDocumentText(pdfText, MAX_RAG_SOURCE_CHARS);
      return {
        kind: 'pdf_text',
        fileName,
        mimeType: 'application/pdf',
        fileSize,
        extractedText: smartTrimDocumentText(pdfText),
        fullText: normalizedFull.length > MAX_EXTRACTED_CHARS ? normalizedFull : null,
        inlinePart: null,
      };
    }

    // Scanned or image-heavy PDF -> send directly as Gemini multimodal PDF
    const inlinePart = createPartFromBase64(file.buffer.toString('base64'), 'application/pdf');
    return {
      kind: 'pdf_scan',
      fileName,
      mimeType: 'application/pdf',
      fileSize,
      extractedText: pdfText.trim() ? smartTrimDocumentText(pdfText) : '',
      inlinePart,
    };
  }

  // 3. Word (.docx; reject legacy binary .doc clearly)
  if (ext === 'doc' || mimeType === 'application/msword') {
    throw new DocumentValidationError(
      'Định dạng .doc cũ chưa được hỗ trợ trực tiếp. Bạn vui lòng lưu tệp sang .docx hoặc .pdf rồi tải lên lại nhé.',
      400,
    );
  }

  if (
    mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    ext === 'docx'
  ) {
    const result = await mammoth.extractRawText({ buffer: file.buffer });
    const rawWord = String(result?.value || '');
    const extracted = smartTrimDocumentText(rawWord);
    if (!extracted) {
      throw new DocumentValidationError('Không đọc được nội dung chữ trong tệp Word này (tệp có thể rỗng hoặc chỉ chứa ảnh).', 400);
    }
    const normalizedFull = smartTrimDocumentText(rawWord, MAX_RAG_SOURCE_CHARS);
    return {
      kind: 'word',
      fileName,
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      fileSize,
      extractedText: extracted,
      fullText: normalizedFull.length > MAX_EXTRACTED_CHARS ? normalizedFull : null,
      inlinePart: null,
    };
  }

  // 4. Excel / CSV (.xlsx, .xls, .csv) across ALL sheets
  if (
    mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    mimeType === 'application/vnd.ms-excel' ||
    mimeType === 'text/csv' ||
    ['xlsx', 'xls', 'csv'].includes(ext)
  ) {
    const sheetText = parseSpreadsheetBuffer(file.buffer);
    if (!sheetText.trim()) {
      throw new DocumentValidationError('Bảng tính Excel/CSV không có dữ liệu hợp lệ để phân tích.', 400);
    }
    return {
      kind: 'excel',
      fileName,
      mimeType: mimeType || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      fileSize,
      extractedText: smartTrimDocumentText(sheetText),
      fullText: sheetText.length > MAX_EXTRACTED_CHARS ? sheetText : null,
      inlinePart: null,
    };
  }

  // 5. Plain Text / Markdown (.txt, .md)
  if (mimeType.startsWith('text/') || ['txt', 'md'].includes(ext)) {
    const rawPlain = file.buffer.toString('utf8');
    const plain = smartTrimDocumentText(rawPlain);
    if (!plain) {
      throw new DocumentValidationError('Tệp văn bản đang trống.', 400);
    }
    const normalizedFull = smartTrimDocumentText(rawPlain, MAX_RAG_SOURCE_CHARS);
    return {
      kind: 'text',
      fileName,
      mimeType: mimeType || 'text/plain',
      fileSize,
      extractedText: plain,
      fullText: normalizedFull.length > MAX_EXTRACTED_CHARS ? normalizedFull : null,
      inlinePart: null,
    };
  }

  throw new DocumentValidationError(
    'Định dạng tệp chưa được hỗ trợ. Vui lòng chọn Hình ảnh (PNG/JPG/WEBP), PDF, Word (.docx), Excel (.xlsx/.xls/.csv) hoặc TXT.',
    400,
  );
}

/**
 * Build Gemini `contents` payload supporting both text-only and multimodal parts.
 */
function buildGeminiContents(promptText, parsedDoc = null) {
  if (parsedDoc?.inlinePart) {
    return createUserContent([promptText, parsedDoc.inlinePart]);
  }
  return promptText;
}

/**
 * Create a compact session brief from extracted text or AI summary to minimize repeat tokens.
 */
function buildCompactBrief(text, maxLen = 2400) {
  const cleaned = String(text || '').replace(/\s+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!cleaned) return '';
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen).trim()}...`;
}

module.exports = {
  DocumentValidationError,
  normalizeFileName,
  smartTrimDocumentText,
  parseUploadedDocument,
  buildGeminiContents,
  buildCompactBrief,
};
