import { useState } from 'react';
import { QUESTIONS_CSV_TEMPLATE, parseQuestionsCsv } from '@/utils/csvQuestionParser';

/**
 * Modal dialog allowing CSV upload, preview/validation, template download, and bulk import.
 */
export function CsvImportModal({ quizSet, onClose, onImport }) {
  const [fileName, setFileName] = useState('');
  const [parsed, setParsed] = useState({ validRows: [], errors: [] });
  const [replaceExisting, setReplaceExisting] = useState(false);
  const [serverError, setServerError] = useState('');
  const [importing, setImporting] = useState(false);

  function handleDownloadTemplate() {
    const blob = new Blob([QUESTIONS_CSV_TEMPLATE], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${quizSet.code.toLowerCase()}_template.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function handleFileChange(event) {
    const file = event.target.files?.[0];
    setServerError('');

    if (!file) {
      setFileName('');
      setParsed({ validRows: [], errors: [] });
      return;
    }

    setFileName(file.name);
    try {
      const content = await file.text();
      const result = parseQuestionsCsv(content);
      setParsed(result);
    } catch (err) {
      setParsed({ validRows: [], errors: [err.message || 'Unable to read CSV file.'] });
    }
  }

  async function handleImportSubmit(event) {
    event.preventDefault();
    setServerError('');

    if (parsed.validRows.length === 0) {
      setServerError('Please select a valid CSV file with at least one valid question row.');
      return;
    }

    setImporting(true);
    try {
      await onImport({
        quizSetId: quizSet.id,
        questions: parsed.validRows,
        replaceExisting,
      });
    } catch (err) {
      setServerError(err.message || 'CSV import failed.');
      setImporting(false);
    }
  }

  return (
    <div
      className="modal d-block bg-dark bg-opacity-50"
      tabIndex="-1"
      role="dialog"
      aria-modal="true"
      aria-labelledby="csvImportModalTitle"
    >
      <div className="modal-dialog modal-xl modal-dialog-centered modal-dialog-scrollable">
        <div className="modal-content">
          <form onSubmit={handleImportSubmit}>
            <div className="modal-header">
              <h2 className="modal-title h5 fw-bold" id="csvImportModalTitle">
                Import Questions via CSV — {quizSet.title}
              </h2>
              <button
                type="button"
                className="btn-close"
                aria-label="Close"
                onClick={onClose}
                disabled={importing}
              />
            </div>

            <div className="modal-body d-flex flex-column gap-3">
              <div className="d-flex flex-column flex-sm-row align-items-sm-center justify-content-between gap-2 p-3 rounded-3 bg-light-subtle border">
                <div className="small text-secondary">
                  Required CSV columns:{' '}
                  <code>question_text, option_a, option_b, option_c, option_d, correct_option</code>{' '}
                  (optional: <code>question_number, explanation</code>). Limit for {quizSet.title}:{' '}
                  <strong>{quizSet.total_questions}</strong> questions.
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-outline-primary fw-semibold flex-shrink-0"
                  onClick={handleDownloadTemplate}
                >
                  <i className="bi bi-download me-1" aria-hidden="true" />
                  Download CSV Template
                </button>
              </div>

              {serverError ? (
                <div className="alert alert-danger py-2 small mb-0" role="alert">
                  {serverError}
                </div>
              ) : null}

              <div className="row g-3 align-items-center">
                <div className="col-md-7">
                  <label htmlFor="csvFileInput" className="form-label small fw-semibold">
                    Select CSV File (.csv)
                  </label>
                  <input
                    id="csvFileInput"
                    type="file"
                    accept=".csv,text/csv"
                    className="form-control"
                    onChange={handleFileChange}
                    disabled={importing}
                  />
                </div>
                <div className="col-md-5 d-flex align-items-end">
                  <div className="form-check mt-3">
                    <input
                      id="replaceExistingCheck"
                      type="checkbox"
                      className="form-check-input"
                      checked={replaceExisting}
                      onChange={(e) => setReplaceExisting(e.target.checked)}
                      disabled={importing}
                    />
                    <label htmlFor="replaceExistingCheck" className="form-check-label small fw-semibold">
                      Replace existing questions in {quizSet.title}
                    </label>
                  </div>
                </div>
              </div>

              {parsed.errors.length > 0 ? (
                <div className="alert alert-warning small mb-0" role="alert">
                  <strong>CSV Validation Warnings ({parsed.errors.length}):</strong>
                  <ul className="mb-0 mt-1">
                    {parsed.errors.slice(0, 8).map((msg, idx) => (
                      <li key={idx}>{msg}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {parsed.validRows.length > 0 ? (
                <div>
                  <div className="small fw-semibold text-success mb-2">
                    Parsed {parsed.validRows.length} valid question(s) from {fileName}:
                  </div>
                  <div className="table-responsive border rounded" style={{ maxHeight: '280px' }}>
                    <table className="table table-sm table-clean mb-0 small">
                      <thead>
                        <tr>
                          <th>#</th>
                          <th>Question Text</th>
                          <th>Options A–D</th>
                          <th>Answer</th>
                        </tr>
                      </thead>
                      <tbody>
                        {parsed.validRows.map((row, idx) => (
                          <tr key={idx}>
                            <td>{row.question_number ?? idx + 1}</td>
                            <td>{row.question_text}</td>
                            <td className="text-secondary">
                              A: {row.option_a} | B: {row.option_b} | C: {row.option_c} | D:{' '}
                              {row.option_d}
                            </td>
                            <td className="fw-bold text-primary">{row.correct_option}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : null}
            </div>

            <div className="modal-footer">
              <button
                type="button"
                className="btn btn-outline-secondary"
                onClick={onClose}
                disabled={importing}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-primary fw-semibold"
                disabled={importing || parsed.validRows.length === 0}
              >
                {importing
                  ? 'Importing...'
                  : `Import ${parsed.validRows.length} Question${parsed.validRows.length === 1 ? '' : 's'}`}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
