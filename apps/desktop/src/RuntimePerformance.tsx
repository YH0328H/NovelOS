import { useEffect, useState } from 'react';
import type {
  DesktopOperations,
  RuntimePerformance,
} from '../../../packages/shared-types/desktop-workspace';
import { explain, workspace } from './workspace-api';

type Query = DesktopOperations['runtime.performance'][0];
const stepLabels: Record<string, string> = {
  context: '上下文编译',
  write: '正文生成',
  continuity: '连贯性检查',
  style: '风格评审',
  research: '研究证据复核',
  review: '作者确认',
};
const directLabels: Record<RuntimePerformance['directCalls'][number]['kind'], string> = {
  writer: '正文建议',
  continuity: '连贯性检查',
  intents: '意图分析',
  directions: '创作方向',
  'agent:world': '世界架构',
  'agent:character': '人物',
  'agent:story': '剧情',
  'agent:impact': '影响分析',
  'agent:memory': '记忆建议',
};
const number = new Intl.NumberFormat('zh-CN');
const usd = new Intl.NumberFormat('zh-CN', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 6,
});
const count = (value: number | null) => (value === null ? '未报告' : number.format(value));
const cost = (value: number | null) =>
  value === null
    ? '未估算'
    : value > 0 && value < 1
      ? '< US$0.000001'
      : usd.format(value / 1_000_000);
const qualityLabels = {
  review_all: '全部交作者审阅',
  no_canon_conflicts: '无疑似正史冲突',
  no_findings: '无连贯性发现',
};

function ContinuityComparisons({ rows }: { rows: RuntimePerformance['continuityComparisons'] }) {
  return (
    <section aria-labelledby="continuity-comparison-title">
      <h3 id="continuity-comparison-title">连贯性复核 · 同输入模型对照</h3>
      {!rows.length ? (
        <p>所选时段暂无可配对的复核记录。</p>
      ) : (
        <div
          className="runtime-table"
          role="region"
          tabIndex={0}
          aria-labelledby="continuity-comparison-title"
        >
          <table>
            <thead>
              <tr>
                <th scope="col">质量门槛</th>
                <th scope="col">模型 A</th>
                <th scope="col">模型 B</th>
                <th scope="col">配对结果</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr
                  key={JSON.stringify([
                    row.floor,
                    row.providerA,
                    row.modelA,
                    row.providerB,
                    row.modelB,
                  ])}
                >
                  <th scope="row">{qualityLabels[row.floor]}</th>
                  <td>
                    {row.providerA} / {row.modelA}
                    <small>
                      通过 {count(row.passedA)} · 平均 {count(row.meanMsA)} 毫秒
                    </small>
                    <small>平均 Token：{count(row.meanTokensA)}</small>
                  </td>
                  <td>
                    {row.providerB} / {row.modelB}
                    <small>
                      通过 {count(row.passedB)} · 平均 {count(row.meanMsB)} 毫秒
                    </small>
                    <small>平均 Token：{count(row.meanTokensB)}</small>
                  </td>
                  <td>
                    {count(row.pairs)} 组 · 门槛或发现数量不同 {count(row.differences)} 组
                    <small>发现内容完全一致：{count(row.matchingFindingsPairs)} 组</small>
                    <small>双方完整报告 Token：{count(row.measuredPairs)} 组</small>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function ResourceSuggestions({
  data,
  onContexts,
}: {
  data: RuntimePerformance;
  onContexts: () => void;
}) {
  const cache = data.contextCache;
  const omitted = data.rows.reduce((sum, row) => sum + (row.omittedSources ?? 0), 0);
  const withoutEvidence = data.rows.reduce((sum, row) => sum + row.researchWithoutSources, 0);
  const incompleteUsage = [...data.rows, ...data.directCalls].reduce(
    (sum, row) => sum + row.unmeasured,
    0,
  );
  const retrying = data.rows
    .filter((row) => row.model && row.retried > 0)
    .sort((a, b) => b.retried - a.retried)[0];

  const enableCache = cache.capacity === 0 && cache.disabledBypasses > 0;
  const resizeCache = cache.capacity > 0 && cache.capacity < 128 && cache.evictions > 0;
  const hasSuggestions = Boolean(
    omitted ||
    withoutEvidence ||
    incompleteUsage ||
    retrying ||
    enableCache ||
    resizeCache ||
    cache.oversizeBypasses ||
    data.continuityRouteSuggestions.length,
  );
  return (
    <section aria-labelledby="resource-suggestions-title">
      <h3 id="resource-suggestions-title">资源优化建议</h3>
      {!hasSuggestions ? (
        <p>
          {data.rows.length || data.directCalls.length || cache.hits || cache.misses
            ? '当前记录未触发调整建议。'
            : '暂无可用于分析的运行记录。'}
        </p>
      ) : (
        <ul>
          {data.continuityRouteSuggestions.map((row) => (
            <li
              key={JSON.stringify([
                row.floor,
                row.candidateProvider,
                row.candidateModel,
                row.baselineProvider,
                row.baselineModel,
              ])}
            >
              可试用复核模型{' '}
              <strong>
                {row.candidateProvider} / {row.candidateModel}
              </strong>
              。 与 {row.baselineProvider} / {row.baselineModel} 对照：{count(row.pairs)}{' '}
              组相同输入均通过「{qualityLabels[row.floor]}」，发现内容一致。 平均耗时{' '}
              {count(row.candidateMs)} 对 {count(row.baselineMs)} 毫秒，平均 Token{' '}
              {count(row.candidateTokens)} 对 {count(row.baselineTokens)}。{' '}
              <a href="#/settings">模型设置</a>
            </li>
          ))}
          {omitted > 0 && (
            <li>
              章节上下文有 {count(omitted)}{' '}
              项因预算未纳入。先核对被排除的来源，优先保留本章证据和已应用正史，再决定是否调整上下文预算。{' '}
              <button type="button" onClick={onContexts}>
                查看上下文记录
              </button>
            </li>
          )}
          {withoutEvidence > 0 && (
            <li>
              {count(withoutEvidence)}{' '}
              次证据复核没有可用资料。优先复用本分支已经查证的条目及知识包版本，再检索缺失来源。{' '}
              <a href="#/research">打开研究中心</a>
            </li>
          )}
          {enableCache && (
            <li>
              此分支有 {count(cache.disabledBypasses)} 次请求在缓存关闭时编译。{' '}
              <a href="#/settings">打开设置</a>
            </li>
          )}
          {resizeCache && (
            <li>
              此分支有 {count(cache.evictions)}{' '}
              条缓存因容量限制被淘汰。频繁重用这些章节时可提高缓存条数。{' '}
              <a href="#/settings">调整缓存条数</a>
            </li>
          )}
          {cache.oversizeBypasses > 0 && (
            <li>
              有 {count(cache.oversizeBypasses)} 次请求的来源集合超出单条缓存限制。{' '}
              <button type="button" onClick={onContexts}>
                查看上下文记录
              </button>
            </li>
          )}
          {retrying && (
            <li>
              {stepLabels[retrying.step] ?? retrying.step}使用 {retrying.provider} /{' '}
              {retrying.model} 时记录到 {count(retrying.retried)} 次重试。
              先核对失败原因；如要试用备选模型，用同一输入和质量门槛对比，不按速度或费用单独切换。
            </li>
          )}
          {incompleteUsage > 0 && (
            <li>
              {count(incompleteUsage)} 次调用未完整报告
              Token。费用比较应只使用计量完整且费率可核对的记录。
            </li>
          )}
        </ul>
      )}
    </section>
  );
}

export function RuntimePerformancePanel({
  scope,
  onContexts,
}: {
  scope: Omit<Query, 'days'>;
  onContexts: () => void;
}) {
  const { projectId, branchId } = scope;
  const [days, setDays] = useState<Query['days']>(7);
  const [data, setData] = useState<RuntimePerformance>();
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    workspace('runtime.performance', { projectId, branchId, days })
      .then((result) => {
        if (active) setData(result);
      })
      .catch((cause: unknown) => {
        if (active) setError(explain(cause));
      });
    return () => {
      active = false;
    };
  }, [projectId, branchId, days, refresh]);

  const totals = data?.rows.reduce(
    (sum, row) => ({
      evaluated: sum.evaluated + row.evaluated,
      passed: sum.passed + (row.passed ?? 0),
      unmeasured: sum.unmeasured + row.unmeasured,
      priced: sum.priced + row.pricedTokens,
      budget: sum.budget + row.budgetTokens,
      canon: sum.canon + (row.canonFindings ?? 0),
      findings: sum.findings + (row.findings ?? 0),
      style: sum.style + row.styleReviews,
      observations: sum.observations + (row.styleObservations ?? 0),
      compiled: sum.compiled + row.compiledContexts,
      omitted: sum.omitted + (row.omittedSources ?? 0),
    }),
    {
      evaluated: 0,
      passed: 0,
      unmeasured: 0,
      priced: 0,
      budget: 0,
      canon: 0,
      findings: 0,
      style: 0,
      observations: 0,
      compiled: 0,
      omitted: 0,
    },
  );

  return (
    <section aria-labelledby="runtime-performance-title" aria-busy={!data && !error}>
      <div className="work-row">
        <h2 id="runtime-performance-title">成本与质量</h2>
        <label>
          时间范围{' '}
          <select
            value={days}
            onChange={(event) => {
              setData(undefined);
              setError('');
              setDays(Number(event.currentTarget.value) as Query['days']);
            }}
          >
            <option value="7">最近 7 天</option>
            <option value="30">最近 30 天</option>
            <option value="90">最近 90 天</option>
          </select>
        </label>
        <button
          type="button"
          disabled={!data && !error}
          onClick={() => {
            setData(undefined);
            setError('');
            setRefresh((value) => value + 1);
          }}
        >
          刷新
        </button>
      </div>
      {error ? <p role="alert">{error}</p> : !data && <p role="status">正在读取运行记录…</p>}
      {data && (
        <p>
          {data.contextCache.capacity === 0
            ? '章节上下文缓存已关闭'
            : `章节上下文缓存（本次运行）：命中 ${count(data.contextCache.hits)} · 未命中 ${count(data.contextCache.misses)} · 跳过 ${count(data.contextCache.bypasses)} · 当前分支缓存 ${count(data.contextCache.entries)} 条`}
        </p>
      )}
      {data && <ResourceSuggestions data={data} onContexts={onContexts} />}
      {data && <ContinuityComparisons rows={data.continuityComparisons} />}
      {data && (
        <p>
          作者确认：所选时段已确认 {count(data.authorReview.confirmed)} 项 · 当前待确认{' '}
          {count(data.authorReview.awaiting)} 项（不计为正文采用）
        </p>
      )}
      {data?.rows.length === 0 && <p>这段时间内没有工作流记录。</p>}
      {data && totals && data.rows.length > 0 && (
        <>
          <div className="runtime-metrics">
            <p>
              连贯性门槛：
              {totals.evaluated
                ? `通过 ${count(totals.passed)} / ${count(totals.evaluated)}`
                : '未评估'}
            </p>
            <p>
              连贯性发现：{count(totals.findings)} · 涉及正史 {count(totals.canon)}
            </p>
            <p>
              风格评审：
              {totals.style
                ? `${count(totals.style)} 次 · 观察 ${count(totals.observations)} 项`
                : '未评审'}
            </p>
            <p>
              上下文编译：
              {totals.compiled
                ? `${count(totals.compiled)} 次 · 因预算排除 ${count(totals.omitted)} 项`
                : '未编译'}
            </p>
            <p>未完整报告 Token 的尝试：{count(totals.unmeasured)}</p>
            <p>
              费率覆盖：{count(totals.priced)} / {count(totals.budget)} 预算 Token
            </p>
          </div>
          <div className="runtime-table" role="region" tabIndex={0} aria-label="工作流步骤明细">
            <table>
              <caption>已保存的工作流步骤</caption>
              <thead>
                <tr>
                  <th scope="col">步骤 / 模型</th>
                  <th scope="col">运行</th>
                  <th scope="col">模型报告 Token</th>
                  <th scope="col">平均模型耗时</th>
                  <th scope="col">预算记账 Token</th>
                  <th scope="col">费用估算</th>
                  <th scope="col">质量记录</th>
                  <th scope="col">授权</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((row) => (
                  <tr key={JSON.stringify([row.step, row.provider, row.model])}>
                    <th scope="row">
                      {stepLabels[row.step] ?? row.step}
                      {row.model && (
                        <small>
                          {row.provider} / {row.model}
                        </small>
                      )}
                    </th>
                    <td>
                      {count(row.attempts)} 次 · 成功 {count(row.succeeded)}
                      <small>
                        失败 {count(row.failed)} · 中断 {count(row.interrupted)} · 重试{' '}
                        {count(row.retried)}
                      </small>
                    </td>
                    <td>
                      输入 {count(row.inputTokens)}
                      <small>输出 {count(row.outputTokens)}</small>
                    </td>
                    <td>
                      {row.meanModelMs === null ? (
                        '未记录'
                      ) : (
                        <>
                          {count(row.meanModelMs)} 毫秒<small>{count(row.timedCalls)} 次调用</small>
                        </>
                      )}
                    </td>
                    <td>{count(row.budgetTokens)}</td>
                    <td>{cost(row.estimatedCostMicros)}</td>
                    <td>
                      {row.evaluated > 0 ? (
                        <>
                          通过 {count(row.passed ?? 0)} / {count(row.evaluated)}
                          <small>
                            发现 {count(row.findings)} · 涉及正史 {count(row.canonFindings)}
                          </small>
                        </>
                      ) : row.styleReviews > 0 ? (
                        <>
                          风格评审 {count(row.styleReviews)} 次
                          <small>观察 {count(row.styleObservations)} 项</small>
                          {row.styleGateEvaluated > 0 && (
                            <small>
                              风格门槛通过 {count(row.styleGatePassed)} /{' '}
                              {count(row.styleGateEvaluated)}
                            </small>
                          )}
                        </>
                      ) : row.researchReviews > 0 || row.researchWithoutSources > 0 ? (
                        <>
                          证据复核 {count(row.researchReviews)} 次
                          <small>
                            差异 {count(row.researchIssues)} 项 · 无资料{' '}
                            {count(row.researchWithoutSources)} 次
                          </small>
                          {row.researchGateEvaluated > 0 && (
                            <small>
                              证据门槛通过 {count(row.researchGatePassed)} /{' '}
                              {count(row.researchGateEvaluated)}
                            </small>
                          )}
                        </>
                      ) : (
                        '无评审记录'
                      )}
                    </td>
                    <td>
                      拒绝 {count(row.denied)}
                      <small>需作者确认 {count(row.needsApproval)}</small>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {data && (
        <section aria-labelledby="direct-model-usage-title">
          <h3 id="direct-model-usage-title">单次任务模型调用</h3>
          {!data.directCalls.length ? (
            <p>这段时间内没有已记录的单次任务调用。</p>
          ) : (
            <div
              className="runtime-table"
              role="region"
              tabIndex={0}
              aria-labelledby="direct-model-usage-title"
            >
              <table>
                <thead>
                  <tr>
                    <th scope="col">任务 / 模型</th>
                    <th scope="col">调用</th>
                    <th scope="col">模型报告 Token</th>
                    <th scope="col">预算记账 Token</th>
                    <th scope="col">平均耗时</th>
                  </tr>
                </thead>
                <tbody>
                  {data.directCalls.map((row) => (
                    <tr key={JSON.stringify([row.kind, row.provider, row.model])}>
                      <th scope="row">
                        {directLabels[row.kind]}
                        {row.model && (
                          <small>
                            {row.provider} / {row.model}
                          </small>
                        )}
                      </th>
                      <td>
                        {count(row.calls)} 次
                        <small>
                          已响应 {count(row.responses)} · 失败 {count(row.failures)} · 未结算{' '}
                          {count(row.unsettled)}
                        </small>
                      </td>
                      <td>
                        输入 {count(row.inputTokens)} · 输出 {count(row.outputTokens)}
                        <small>未完整报告 {count(row.unmeasured)} 次</small>
                      </td>
                      <td>{count(row.budgetTokens)}</td>
                      <td>
                        {row.meanModelMs === null ? '未记录' : `${count(row.meanModelMs)} 毫秒`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </section>
  );
}
