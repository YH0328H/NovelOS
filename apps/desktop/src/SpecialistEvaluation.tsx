import type { SpecialistEvaluation } from '../../../packages/shared-types/desktop-workspace';
import { dimensions, evaluationFailure, judgments } from './specialist-markdown';

export function EvaluationDetails({ evaluation }: { evaluation?: SpecialistEvaluation }) {
  if (!evaluation) return null;
  return (
    <details className="story-history" open>
      <summary>
        独立复核 · {evaluation.status === 'reviewed' ? evaluation.trace.model : '未完成'}
      </summary>
      {evaluation.status === 'reviewed' ? (
        <dl>
          {evaluation.items.map((item) => (
            <div key={item.dimension}>
              <dt>
                {dimensions[item.dimension]} · {judgments[item.judgment]}
              </dt>
              <dd>
                {item.rationale}
                {item.quote && (
                  <>
                    {' '}
                    <q>{item.quote}</q>
                  </>
                )}
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <p>{evaluationFailure(evaluation)}</p>
      )}
    </details>
  );
}
