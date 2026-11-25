import { useState } from 'react';
import type {
  DesktopOperations,
  SpecialistCitation,
  SpecialistResearchSource,
  SpecialistResult,
} from '../../../packages/shared-types/desktop-workspace';
import { explain, workspace } from './workspace-api';

type Scope = Pick<DesktopOperations['research.read'][0], 'projectId' | 'branchId'>;

function Citation({ scope, citation }: { scope: Scope; citation: SpecialistCitation }) {
  const [source, setSource] = useState<DesktopOperations['research.read'][1]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <li>
      <p>
        {citation.title} · {citation.source} · 资料版本 {citation.version}
        {citation.pack_version !== null && ` · 知识包版本 ${citation.pack_version}`}：
        <q>{citation.quote}</q>
      </p>
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          if (source) {
            setSource(undefined);
            return;
          }
          setBusy(true);
          setError('');
          try {
            setSource(
              await workspace('research.read', {
                ...scope,
                id: citation.id,
                version: citation.version,
              }),
            );
          } catch (cause) {
            setError(explain(cause));
          } finally {
            setBusy(false);
          }
        }}
      >
        {source ? '收起资料原文' : '查看引用版本'}
      </button>
      {error && <p role="alert">{error}</p>}
      {source && (
        <label>
          资料原文
          <textarea readOnly rows={5} value={source.excerpt} />
        </label>
      )}
    </li>
  );
}

export function SpecialistCitations({
  scope,
  citations,
  sources,
  pack,
}: {
  scope: Scope;
  citations?: SpecialistCitation[];
  sources?: SpecialistResearchSource[];
  pack?: SpecialistResult['knowledgePack'];
}) {
  return (
    <>
      {pack && (
        <p title={pack.id}>
          限定知识包：{pack.name} · 版本 {pack.version}
        </p>
      )}
      {!!citations?.length && (
        <section aria-label="外部研究引文">
          <h4>外部研究引文</h4>
          <ul>
            {citations.map((citation) => (
              <Citation
                key={`${scope.projectId}:${scope.branchId}:${citation.id}:${citation.version}`}
                scope={scope}
                citation={citation}
              />
            ))}
          </ul>
        </section>
      )}
      {!!sources?.length && (
        <details>
          <summary>本次任务读取的资料</summary>
          <ul>
            {sources.map((source) => (
              <li key={source.id}>
                {source.title} · {source.source} · 资料版本 {source.version}
                {source.pack_version !== null && ` · 知识包版本 ${source.pack_version}`}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
