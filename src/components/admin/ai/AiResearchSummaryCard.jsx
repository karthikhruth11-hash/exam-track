import { StatusBadge } from '@/components/common/StatusBadge';

/**
 * Displays online research transparency: provider, live URLs discovered, synthesized concepts, and offline warnings.
 */
export function AiResearchSummaryCard({ job }) {
  if (!job) return null;

  const summary = job.research_summary || {};
  const sources = Array.isArray(job.discovered_sources) ? job.discovered_sources : [];
  const isLiveOnline = job.research_mode === 'live_internet_research';

  return (
    <section className="surface-card p-3 p-md-4 d-flex flex-column gap-3">
      <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 border-bottom pb-2">
        <div>
          <h3 className="h6 fw-bold mb-0">Online Research &amp; Curriculum Analysis</h3>
          <span className="small text-secondary">
            Provider: {job.research_provider || 'Pending'} &middot; Verified Sources:{' '}
            {sources.length}
          </span>
        </div>
        <StatusBadge
          label={
            isLiveOnline
              ? 'Live Internet Research Verified'
              : job.research_mode === 'uploaded_materials_only'
                ? 'Subject PDF Only'
                : 'AI & Materials Only'
          }
          variant={isLiveOnline || job.research_mode === 'uploaded_materials_only' ? 'success' : 'warning'}
          icon={isLiveOnline ? 'bi-globe2' : 'bi-file-earmark-pdf'}
        />
      </div>

      {job.research_warning ? (
        <div className="alert alert-warning py-2 small mb-0" role="alert">
          <strong>Research Limitation Notice:</strong> {job.research_warning}
        </div>
      ) : null}

      {summary.research_synthesis ? (
        <p className="small text-dark mb-0">{summary.research_synthesis}</p>
      ) : null}

      <div className="row g-3 small">
        {Array.isArray(summary.core_concepts) && summary.core_concepts.length > 0 ? (
          <div className="col-md-6">
            <div className="p-2 px-3 rounded border bg-light-subtle h-100">
              <div className="fw-bold text-secondary mb-1">Researched Concepts</div>
              <div className="d-flex flex-wrap gap-1">
                {summary.core_concepts.slice(0, 6).map((c) => (
                  <span key={c} className="badge text-bg-light border text-dark">
                    {c}
                  </span>
                ))}
              </div>
            </div>
          </div>
        ) : null}

        {Array.isArray(summary.common_question_patterns) &&
        summary.common_question_patterns.length > 0 ? (
          <div className="col-md-6">
            <div className="p-2 px-3 rounded border bg-light-subtle h-100">
              <div className="fw-bold text-secondary mb-1">Exam Question Patterns</div>
              <ul className="mb-0 ps-3">
                {summary.common_question_patterns.slice(0, 5).map((pat) => (
                  <li key={pat}>{pat}</li>
                ))}
              </ul>
            </div>
          </div>
        ) : null}
      </div>

      {sources.length > 0 ? (
        <div>
          <div className="small fw-bold text-secondary mb-2">
            Trusted Online Sources Referenced ({sources.length})
          </div>
          <div className="row g-2 small">
            {sources.slice(0, 8).map((src) => (
              <div className="col-md-6" key={src.url}>
                <div className="p-2 rounded border bg-white d-flex flex-column gap-1 h-100">
                  <div className="d-flex justify-content-between align-items-start gap-2">
                    <a
                      href={src.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="fw-semibold text-primary text-decoration-none text-truncate"
                    >
                      {src.title || src.domain}
                    </a>
                    <span className="badge text-bg-light border text-secondary flex-shrink-0">
                      {src.domain}
                    </span>
                  </div>
                  {src.snippet ? (
                    <div className="text-muted text-truncate">{src.snippet}</div>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}
