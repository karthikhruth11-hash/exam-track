/**
 * RFC-4180 compliant CSV parser for importing MCQ question papers.
 * Supports quoted values, embedded commas, escaped quotes (""), and UTF-8 BOM.
 */

export const QUESTIONS_CSV_TEMPLATE = [
  'question_number,question_text,option_a,option_b,option_c,option_d,correct_option,explanation',
  '1,"Which SQL clause is used to filter rows returned by a SELECT query?",ORDER BY,WHERE,GROUP BY,HAVING,B,"WHERE filters individual rows before grouping."',
  '2,"What does HTTP status code 200 represent?",Not Found,Unauthorized,OK,Server Error,C,"200 OK indicates the request succeeded."',
].join('\n');

const HEADER_ALIASES = {
  question_number: 'question_number',
  q_no: 'question_number',
  no: 'question_number',
  number: 'question_number',
  question_text: 'question_text',
  question: 'question_text',
  option_a: 'option_a',
  a: 'option_a',
  option_b: 'option_b',
  b: 'option_b',
  option_c: 'option_c',
  c: 'option_c',
  option_d: 'option_d',
  d: 'option_d',
  correct_option: 'correct_option',
  correct_answer: 'correct_option',
  correct: 'correct_option',
  answer: 'correct_option',
  explanation: 'explanation',
};

function parseCsvMatrix(rawText) {
  const text = String(rawText || '').replace(/^\uFEFF/, '');
  const rows = [];
  let currentRow = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentField += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      currentRow.push(currentField);
      currentField = '';
    } else if (ch === '\r' && next === '\n') {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else {
      currentField += ch;
    }
  }

  if (inQuotes) {
    throw new Error('CSV syntax error: unclosed quotation mark detected.');
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }

  return rows.filter((row) => row.some((cell) => String(cell).trim() !== ''));
}

function normalizeHeaderKey(header) {
  const normalized = String(header || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  return HEADER_ALIASES[normalized] || normalized;
}

/**
 * Parses CSV text into validated question objects ready for PostgreSQL bulk import.
 */
export function parseQuestionsCsv(csvText) {
  const matrix = parseCsvMatrix(csvText);
  if (matrix.length < 2) {
    return {
      validRows: [],
      errors: ['CSV must include a header row and at least one question row.'],
    };
  }

  const headers = matrix[0].map(normalizeHeaderKey);
  const requiredFields = [
    'question_text',
    'option_a',
    'option_b',
    'option_c',
    'option_d',
    'correct_option',
  ];

  const missingHeaders = requiredFields.filter((field) => !headers.includes(field));
  if (missingHeaders.length > 0) {
    return {
      validRows: [],
      errors: [`Missing required CSV columns: ${missingHeaders.join(', ')}`],
    };
  }

  const validRows = [];
  const errors = [];

  for (let r = 1; r < matrix.length; r += 1) {
    const rawRow = matrix[r];
    const lineNum = r + 1;
    const record = {};

    headers.forEach((key, idx) => {
      record[key] = String(rawRow[idx] ?? '').trim();
    });

    const missingValues = requiredFields.filter((field) => !record[field]);
    if (missingValues.length > 0) {
      errors.push(`Row ${lineNum}: missing values for ${missingValues.join(', ')}.`);
      continue;
    }

    const correct = record.correct_option.toUpperCase();
    if (!['A', 'B', 'C', 'D'].includes(correct)) {
      errors.push(`Row ${lineNum}: correct_option must be A, B, C, or D (found "${record.correct_option}").`);
      continue;
    }

    let questionNumber = null;
    if (record.question_number) {
      const parsedNum = Number.parseInt(record.question_number, 10);
      if (!Number.isInteger(parsedNum) || parsedNum <= 0) {
        errors.push(`Row ${lineNum}: question_number must be a positive integer.`);
        continue;
      }
      questionNumber = parsedNum;
    }

    validRows.push({
      question_number: questionNumber,
      question_text: record.question_text,
      option_a: record.option_a,
      option_b: record.option_b,
      option_c: record.option_c,
      option_d: record.option_d,
      correct_option: correct,
      explanation: record.explanation || '',
    });
  }

  return { validRows, errors };
}
