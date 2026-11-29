// Private Tauri transport. Do not expose these commands in the HTTP OpenAPI.
type ProjectScope = { projectId: string };
export type ResearchNote = { title: string; creator: string; source: string; url: string; published: string; accessed: string; excerpt: string };
export type ResearchStatus = 'Provisional' | 'Verified' | 'Contested' | 'Deprecated';
export type ResearchAssessment = { status: ResearchStatus; confidence: number | null; rationale: string };
export type ResearchRevision = ResearchNote & ResearchAssessment & {
  id: string; version: number; updatedAt: string; origins?: { id: string; version: number }[];
};
export type ResearchReviewCategory = 'provisional' | 'contested' | 'stale' | 'incomplete' | 'same_source' | 'citation_conflict' | 'deprecated' | 'revision_changed';
export type ResearchReviewQueue = {
  items: (Pick<ResearchRevision, 'id' | 'version' | 'title' | 'status' | 'source' | 'accessed'> & { pinnedVersion?: number })[];
  next: string | null; cutoff: string | null;
};
export type KnowledgeMember = Pick<ResearchRevision, 'id' | 'version' | 'title' | 'status'> & {
  currentVersion: number; currentTitle: string; currentStatus: ResearchRevision['status'];
};
export type KnowledgePackSummary = { id: string; version: number; name: string; enabled: boolean; at: string };
export type KnowledgePack = KnowledgePackSummary & { members: KnowledgeMember[] };
export type StoryKind = 'character' | 'character_relationship' | 'world_entity' | 'story_arc' | 'chapter' | 'narrative_event' | 'story_fact' | 'foreshadowing';
export type StoryConnection = { id: string; version: number; kind: StoryKind; title: string; role: string };
export type StoryConnections = { version: number; outgoing: StoryConnection[]; incoming: StoryConnection[]; next: string | null };
export type StoryDraft = { kind: StoryKind; title: string; notes: string; order: number | null; references: Record<string, string[]> };
export type StoryDraftRevision = StoryDraft & { id: string; version: number; updated_at: string };
type CoreCanonSource = { layer: 'L1'; authority: 'applied_canon'; reason: 'project_core' };
type EntityCanonSource = { layer: 'L1'; authority: 'applied_canon'; reason: 'entity_canon'; entity_id: string };
type DraftSource = { layer: 'L2' | 'L3'; authority: 'branch_draft'; reason: 'target_chapter' | 'chapter_arc' | 'arc_character' | 'viewpoint_character' | 'chapter_event' | 'chapter_fact' };
type HistoricalSource = { layer: 'L4'; chapter_version: number } & ({ authority: 'branch_draft'; reason: 'prior_manuscript' } | { authority: 'applied_canon'; reason: 'prior_canon' });
type ResearchSource = { layer: 'L4'; authority: 'verified_research'; reason: 'related_research'; pack_id?: string; pack_version?: number };
type MemorySource = { layer: 'L2'; authority: 'applied_memory'; reason: 'branch_memory' };
type StyleSource = { layer: 'L2'; authority: 'author_style'; reason: 'style_profile' };
export type StyleLayer = 'author' | 'project' | 'chapter';
export type StyleRevision = { id: string; version: number; content: string; frozen: boolean; at: string };
export type ExperiencePair = { chapterId: string; before: number; after: number };
type ExperienceMetrics = { characters: number; paragraphs: number; sentences: number };
export type ExperienceResult = {
  evidence: { chapter_id: string; before: number; after: number; title: string; previous: ExperienceMetrics; current: ExperienceMetrics }[];
  signals: { unit: 'sentences' | 'paragraphs'; direction: 'shorter' | 'longer'; supports: string[]; counters: string[]; recurring: boolean }[];
};
type SourceVersion = { source_id: string; source_version: number; updated_at: string; unknown_to_viewpoint?: true };
type BlueprintSource = { layer: 'L2'; authority: 'author_plan'; reason: 'confirmed_blueprint' };
export type ChapterSource = SourceVersion & (CoreCanonSource | EntityCanonSource | DraftSource | HistoricalSource | ResearchSource | MemorySource | StyleSource | BlueprintSource);
type ContextVersionConflict = { kind: 'version_conflict'; entity_id: string; canon_version: number; draft_version: number };
export type ChapterContext = {
  components: (SourceVersion & (((CoreCanonSource | MemorySource) & { content: { text: string } }) | (EntityCanonSource & { content: { title: string; text: string } }) | (DraftSource & { content: StoryDraft }) | (HistoricalSource & { content: { title: string; excerpt: string; truncated: boolean } }) | (ResearchSource & { content: { title: string; citation: string; excerpt: string; confidence: number | null } }) | (StyleSource & { content: { text: string; profile: StyleLayer } })))[];
  manifest: { project_id: string; branch_id: string; byte_budget: number; bytes_used: number; omitted: (ChapterSource & { omission: 'budget' })[]; conflicts?: ContextVersionConflict[]; viewpoint?: { withheld_facts: number }; knowledge_pack?: Pick<KnowledgePackSummary, 'id' | 'version' | 'name'>; version_fingerprint: string };
};
export type BlueprintStatus = 'DRAFT' | 'PROPOSED' | 'CONFIRMED' | 'SUPERSEDED' | 'ARCHIVED';
export type IntentInput = {
  content: string; classification: 'EXPLICIT' | 'INFERRED' | 'OPEN' | 'CONSTRAINT';
  source_text: string; confidence: number;
};
export type DirectionInput = {
  title: string; premise: string; potential: string; risks: string[]; questions: string[]; intent_ids: string[];
};
export type DirectionDisposition = 'AVAILABLE' | 'PARKED' | 'REJECTED';
export type BlueprintSummary = { id: string; status: BlueprintStatus; version: number; updated_at: string };
export type Blueprint = BlueprintSummary & {
  author_id: string; project_id: string; branch_id: string; source_text: string;
  created_at: string; generation: number; selected: string[];
  confirmed_text: string | null; confirmed_at: string | null;
  replacement: { id: string; version: number } | null;
  intents: { id: string; input: IntentInput; created_at: string }[];
  directions: { id: string; input: DirectionInput; generation: number; disposition: DirectionDisposition }[];
  anchors: { id: string; intent_id: string; direction_ids: string[] }[];
};
type BlueprintScope = BranchScope & { blueprintId: string };
type PreviewScope = BlueprintScope & { expected: number };
type PreviewKind = "intents" | "directions";
type PreviewTrace = { id: string; provider: string; model: string; input_tokens: number | null; output_tokens: number | null; elapsed_ms: number };
export type RuntimePerformance = { since: string; authorReview: { confirmed: number; awaiting: number }; continuityComparisons: {
  floor: WorkflowQuality; providerA: string; modelA: string; providerB: string; modelB: string;
  pairs: number; passedA: number; passedB: number; differences: number; matchingFindingsPairs: number;
  meanMsA: number; meanMsB: number; measuredPairs: number; meanTokensA: number | null; meanTokensB: number | null;
}[]; continuityRouteSuggestions: {
  floor: WorkflowQuality; pairs: number; candidateProvider: string; candidateModel: string;
  baselineProvider: string; baselineModel: string; candidateMs: number; baselineMs: number;
  candidateTokens: number; baselineTokens: number;
}[]; directCalls: {
  kind: PreviewRun['kind']; provider: string | null; model: string | null; calls: number;
  responses: number; failures: number; unsettled: number; budgetTokens: number; unmeasured: number;
  inputTokens: number | null; outputTokens: number | null; meanModelMs: number | null;
}[]; contextCache: {
  capacity: number; entries: number; hits: number; misses: number; bypasses: number;
  disabledBypasses: number; oversizeBypasses: number; evictions: number;
}; rows: {
  step: string; provider: string | null; model: string | null;
  attempts: number; succeeded: number; failed: number; interrupted: number; retried: number;
  denied: number; needsApproval: number; budgetTokens: number;
  inputTokens: number | null; outputTokens: number | null; unmeasured: number;
  pricedTokens: number; estimatedCostMicros: number | null;
  evaluated: number; passed: number | null; canonFindings: number | null; findings: number | null;
  timedCalls: number; meanModelMs: number | null;
  styleReviews: number; styleObservations: number | null;
  researchReviews: number; researchWithoutSources: number; researchIssues: number | null;
  styleGateEvaluated: number; styleGatePassed: number;
  researchGateEvaluated: number; researchGatePassed: number;
  compiledContexts: number; omittedSources: number | null;
}[] };
type WriterProvenance = { trace: PreviewTrace; manifest: ChapterContext['manifest']; sources: ChapterSource[]; suggestionSha256: string; edited: boolean; workflowId?: string; taskStyle?: string };
export type ManuscriptRevision = { revision: number; content: string; provenance?: WriterProvenance };
type ContinuityTarget = BranchScope & { id: string; version: number; revision: number };
export type ContinuityCategory = 'canon_conflict' | 'version_conflict' | 'viewpoint_knowledge' | 'unreliable_narration' | 'intentional_suspense' | 'author_decision';
export type ContinuityReview = {
  revision: number;
  manifest: ChapterContext['manifest'];
  sources: ChapterSource[];
  trace: PreviewTrace;
  findings: { detail: string; manuscript_quote: string; source_quote: string; source: ChapterSource; category?: ContinuityCategory }[];
};
type Preview = ({ kind: "intents"; items: IntentInput[] } | { kind: "directions"; items: DirectionInput[] }) & { trace: PreviewTrace };
type BranchScope = ProjectScope & { branchId: string };
type Mutation = { commandId: string };
type Versioned = Mutation & { expected: number };
type Name = { name: string };

export type Project = { id: string; name: string; version: number; archived: boolean };
export type Branch = Project & { project_id: string };
export type Draft = { version: number; content: string };
export type Revision = { version: number; sha256: string; created_at: string };
export type Asset = { id: string; revision: Revision; name?: string | null };
export type Receipt = {
  project_id: string;
  branch_id: string | null;
  version: number;
};

export type ProtectedTarget = "canon" | "memory";
export type ProposalAction =
  "submit" | "review" | "approve" | "reject" | "defer" | "cancel";
export type ProposalDecision = {
  sequence: number;
  author_id: string;
  action: string;
  state: string;
  note: string;
  at: string;
};
type ProposalKey = { proposalId: string };
export type EntitySubject = { id: string; kind: StoryKind; title: string; draft_version: number; manuscript_revision: number | null; restore_version: number | null };
export type CanonRevision = { version: number; at: string; proposalId: string; subject: EntitySubject };
type EntityScope = BranchScope & { id: string };
export type ProtectedChange = {
  id: string;
  target: ProtectedTarget;
  base: number;
  before_text: string;
  after_text: string;
  digest: string;
  author_id: string;
  project_id: string;
  branch_id: string;
  subject: EntitySubject | null;
};
export type ProtectedProposalDetail = {
  proposal: Pick<ProtectedChange, 'id' | 'digest'>;
  decisions: ProposalDecision[];
  changes: ProtectedChange[];
  digest: string;
};

export type PreviewRun = {
  reviewMetrics?: Omit<PreviewTrace, 'id'>;
  definition?: string;
  id: string;
  targetId: string;
  targetVersion: number;
  kind: 'writer' | 'intents' | 'directions' | 'continuity' | `agent:${SpecialistRole}`;
  status: 'running' | 'failed' | 'succeeded' | 'cancelling' | 'cancelled';
  startedAt: string;
  metrics: {
    provider: string;
    model: string;
    input_tokens: number | null;
    output_tokens: number | null;
    elapsed_ms: number;
  } | null;
};

export type RestrictionLevel = 'author' | 'project' | 'branch';
export type ScopedRestrictionLevel = 'workflow' | 'task';
export type WorkflowRestrictions = Record<RestrictionLevel, { version: number; denied: string[] }>;

export type SpecialistRole = 'world' | 'character' | 'story' | 'impact' | 'memory';
type AgentReference = { id: string; version: number };
type SpecialistTarget = BranchScope & { id: string; version: number; role: SpecialistRole; agent?: AgentReference };
type SpecialistWorkflowInput = { role: SpecialistRole; agent?: AgentReference; localStoryContext?: boolean };
export type SpecialistResearchSource = AgentReference & { title: string; source: string;
  confidence: number | null; pack_id: string | null; pack_version: number | null };
export type SpecialistCitation = SpecialistResearchSource & { quote: string };
export type SpecialistEvaluation =
  | { status: 'reviewed'; trace: PreviewTrace; items: {
    dimension: string; judgment: 'supported' | 'concern' | 'insufficient'; rationale: string; quote: string;
  }[] }
  | { status: 'invalid'; trace: PreviewTrace }
  | { status: 'unavailable'; reason: string };
export type SpecialistResult = { targetId: string; targetVersion: number; summary: string;
  source_quote: string; researchSources?: SpecialistResearchSource[]; researchCitations?: SpecialistCitation[];
  storySources?: (StoryConnection & { direction: 'incoming' | 'outgoing' })[];
  knowledgePack?: Pick<KnowledgePackSummary, 'id' | 'version' | 'name'>;
  caveats: string[]; evaluation?: SpecialistEvaluation;
  trace: PreviewTrace; definition?: AgentReference & { name: string }; skill?: SkillReference & { name: string } } & (
    { role: 'impact'; analysis: string } | { role: Exclude<SpecialistRole, 'impact'>; proposal: string }
  );

export type AnalysisSummary = Pick<SpecialistResult, 'targetId' | 'targetVersion' | 'summary'> & {
  id: string; savedAt: string;
};
export type SavedAnalysis = { id: string; savedAt: string; report: Extract<SpecialistResult, { role: 'impact' }> };

export type RemoteModelSettings = { baseUrl: string; model: string; allowWork: boolean;
  tokenLimitField?: 'max_completion_tokens' | 'max_tokens'; jsonMode?: boolean; reviewModel?: string };
export type LocalModelSettings = { version: number; model: string | null; reviewModel: string | null; startupModel: string | null };
export type WorkflowState = 'Queued' | 'Running' | 'Paused' | 'Interrupted' | 'Cancelled' | 'Failed' | 'Reviewing' | 'Completed';
export type WorkflowAction = 'pause' | 'resume' | 'retry' | 'cancel' | 'accept';
export type WorkflowQuality = 'review_all' | 'no_canon_conflicts' | 'no_findings';
export type WritingSkill = { id: string; version: number; name: string; instruction: string; enabled: boolean; at: string };
export type CustomAgent = WritingSkill & { role: SpecialistRole };
export type AgentPolicy = { version: number; blockGeneration: boolean; blockReview: boolean; inherited: RestrictionLevel[] };
type SkillReference = Pick<WritingSkill, 'id' | 'version'>;
export type WorkflowPriority = 'low' | 'normal' | 'high';
export type ChapterWorkflowAutonomy = 'L1' | 'L2' | 'L3' | 'L4';
type WorkflowConstraints = { tokens: number; seconds: number; contextBytes?: number; costCapMicros?: number; rateMicros?: number; quality?: WorkflowQuality; skill?: SkillReference; styleSkill?: SkillReference | null; taskStyle?: string; priority?: WorkflowPriority; retryRateLimit?: boolean; requireVerifiedEvidence?: boolean; requireNoStyleFindings?: boolean; knowledgePack?: AgentReference; blueprint?: AgentReference; autoPlan?: boolean; autonomy?: ChapterWorkflowAutonomy; manuscriptRevision?: number };
export type WorkflowSummary = { id: string; chapterId: string; chapterVersion: number; definition: string; definitionName?: string; specialistRole?: SpecialistRole; updatedAt: string; state: WorkflowState; dispatch?: 'Scheduled' | 'NeedsResume' };
export type ChapterAnalysisSummary = WorkflowSummary & { chapterTitle: string | null; manuscriptRevision: number };
type WorkflowStep = { id: string; agent: string; capability: string; dependencies: string[]; tools?: string[] };
export type WorkflowDefinition = { id: string; plan: WorkflowStep[]; packId?: string; name?: string; version?: number;
  restrictedCapabilities: Partial<Record<string, (RestrictionLevel | 'workflow')[]>> };
export type WorkflowPack = { id: string; version: number; name: string; enabled: boolean; at: string; graph: Record<string, string[]> };
export type WorkflowBudget = { version: number; dailyTokens: number | null; usedToday: number; dayUtc: string };
export type WorkflowDetail = WorkflowSummary & {
  request: { brief: string; specialist?: SpecialistWorkflowInput } & WorkflowConstraints;
  budgetTokensUsed: number;
  qualityGates: { continuity: boolean | null; style?: boolean | null; research?: boolean | null };
  plan: WorkflowStep[];
  attempts: {
    node_id: string; attempt: number; state: string; error: string | null;
    policy: { decision: string; reason: string; capabilityVersion?: number; restrictedCapability?: string; restrictedBy?: (RestrictionLevel | ScopedRestrictionLevel | 'agent')[] }; started_at: string; finished_at: string | null;
    output: { text?: string; revision?: number; trace?: PreviewTrace; observations?: { quote: string; detail: string }[]; findings?: ContinuityReview['findings']; manifest?: ChapterContext['manifest']; sources?: ChapterSource[]; quality?: { floor: WorkflowQuality; passed: boolean; canonFindings: number; findings: number };
      specialist?: SpecialistResult;
      specialistContext?: { kind: 'specialist'; targetId: string; targetVersion: number; targetTitle: string; checksum: string };
      specialistSources?: { source_id: string; source_version: number; title: string }[];
      evidenceStatus?: 'no_sources' | 'reviewed';
      toolCalls?: { tool: string; version: number; sourceCount: number; checkedClaims: number; matchedClaims: number; manuscriptSha256: string; policy?: { decision: string; reason: string; source: string } }[];
      evidenceIssues?: { draft_quote: string; evidence_quote: string; detail: string; source: ChapterSource;
        locations?: Record<'draft' | 'evidence', { start: number; end: number; occurrences: number }>; }[] } | null;
  }[];
};
type WorkflowReceipt = { id: string; state: WorkflowState; waitReason?: string };
export type CommandBranchOverview = BranchScope & {
  projectName: string; branchName: string; archived: boolean;
  running: number; queued: number; reviewing: number; attention: number; approvals: number;
};

export type TaskContract = {
  goal: string;
  scope: string[];
  constraints: string[];
  successCriteria: string[];
};

export type DeliveryGate = {
  status: 'GREEN' | 'YELLOW' | 'RED';
  checks: {
    id: string;
    label: string;
    passed: boolean;
    severity: 'info' | 'warn' | 'error';
    detail: string;
  }[];
};

export interface DesktopOperations {
  'research.reviewQueue': [BranchScope & { category: ResearchReviewCategory; after: string | null; knowledgePack?: AgentReference }, ResearchReviewQueue];
  'research.split': [BranchScope & Versioned & { id: string; boundary: number; titles: [string, string] },
    { original: ResearchRevision; parts: ResearchRevision[] }];
  'research.merge': [BranchScope & Versioned & { id: string; otherId: string; otherVersion: number },
    { original: ResearchRevision; merged: ResearchRevision }];
  'research.review': [BranchScope & { id: string; version: number }, {
    missing: ('creator' | 'url' | 'published' | 'accessed')[]; status: ResearchStatus; hasMore: boolean;
    matches: { id: string; version: number; title: string; excerpt: string; status: ResearchStatus;
      duplicate: boolean; canRetire: boolean; canMerge: boolean;
      citationDifferences: Partial<Record<'creator' | 'published', { selected: string; candidate: string }>> }[];
  }];
  'research.retireDuplicate': [BranchScope & Versioned & { id: string; retainId: string; retainVersion: number }, ResearchRevision];
  'experience.compare': [BranchScope & { pairs: ExperiencePair[] }, ExperienceResult];
  'skill.list': [BranchScope & { after: string | null }, WritingSkill[]];
  'knowledge.list': [BranchScope & { after: string | null }, KnowledgePackSummary[]];
  'knowledge.read': [BranchScope & { id: string; version: number }, KnowledgePack];
  'knowledge.save': [BranchScope & { id: string | null; expected: number; commandId: string; name: string; enabled: boolean; members: Pick<KnowledgeMember, 'id' | 'version'>[] }, KnowledgePack];
  'skill.read': [BranchScope & SkillReference, WritingSkill];
  'skill.save': [BranchScope & Versioned & { id: string | null } & Pick<WritingSkill, 'name' | 'instruction' | 'enabled'>, WritingSkill];
  'runtime.overview': [Record<string, never>, CommandBranchOverview[]];
  'runtime.performance': [BranchScope & { days: 7 | 30 | 90 }, RuntimePerformance];
  'runtime.previewHistory': [BranchScope & { before: string | null }, {
    items: (Pick<PreviewRun, 'id' | 'targetId' | 'targetVersion' | 'kind' | 'startedAt'> & {
      status: PreviewRun['status'] | 'interrupted'; finishedAt: string | null;
    })[]; next: string | null;
  }];
  'runtime.modelCalls': [BranchScope & { before: string | null; previewId?: string }, {
    items: { id: string; kind: PreviewRun['kind']; startedAt: string;
      status: 'Succeeded' | 'Failed' | 'Unconfirmed'; provider: string | null; model: string | null;
      inputTokens: number | null; outputTokens: number | null; elapsedMs: number | null }[];
    next: string | null;
  }];
  'connector.discover': [BranchScope & { endpoint: string }, {
    server: string; version: string; protocol: string; truncated: boolean;
    tools: { name: string; description: string; declaredReadOnly: boolean; revision: string; schema: string }[];
  }];
  'connector.call': [BranchScope & Mutation & { endpoint: string; name: string; revision: string;
    arguments: Record<string, unknown>; confirmed: true }, { isError: boolean; text: string[]; structuredContent: unknown }];
  'connector.history': [BranchScope, { id: string; name: string; revision: string; started_at: string;
    finished_at: string | null; state: 'Uncertain' | 'Completed' | 'ToolError' | 'Changed' }[]];
  'runtime.capabilities': [BranchScope, {
    step: string; id: string; agent: string; version: number; usesModel: boolean; requiresAuthor: boolean; restrictable?: boolean;
    permission: 'analysis' | 'draft_generation' | 'author_confirmation';
  }[]];
  'workflow.restrictionsRead': [BranchScope, WorkflowRestrictions];
  'workflow.definitionRestrictionsRead': [BranchScope & { definition: string }, Record<RestrictionLevel | 'workflow', { version: number; denied: string[] }>];
  'workflow.definitionRestrictionsSave': [BranchScope & { definition: string; expected: number; denied: string[] }, DesktopOperations['workflow.definitionRestrictionsRead'][1]];
  'workflow.scopedRestrictionsRead': [BranchScope & { runId: string }, Record<RestrictionLevel | ScopedRestrictionLevel, { version: number; denied: string[] }>];
  'workflow.scopedRestrictionsSave': [BranchScope & { runId: string; level: ScopedRestrictionLevel; expected: number; denied: string[] }, DesktopOperations['workflow.scopedRestrictionsRead'][1]];
  'workflow.restrictionsSave': [BranchScope & { level: RestrictionLevel; expected: number; denied: string[] }, WorkflowRestrictions];
  'runtime.contexts': [BranchScope & { before: string | null }, {
    items: { runId: string; chapterId: string; chapterVersion: number; compiledAt: string; chapterTitle: string | null;
      byteBudget: number; bytesUsed: number; included: number; omitted: number;
      conflicts: number; withheldFacts: number | null }[];
    next: string | null; cache: RuntimePerformance['contextCache'];
  }];
  'runtime.cacheRead': [Record<string, never>, { version: number; capacity: number }];
  'runtime.cacheSave': [{ expected: number; capacity: number }, { version: number; capacity: number }];
  'agent.previewStart': [SpecialistTarget & { brief: string; skill?: SkillReference; evaluate?: boolean; knowledgePack?: AgentReference; localStoryContext?: boolean }, { jobId: string }];
  'agent.definitionList': [BranchScope & { after: string | null }, CustomAgent[]];
  'agent.definitionRead': [BranchScope & AgentReference, CustomAgent];
  'agent.definitionSave': [BranchScope & Versioned & { id: string | null } & Pick<CustomAgent, 'name' | 'instruction' | 'enabled' | 'role'>, CustomAgent];
  'agent.policyRead': [BranchScope & { id: string }, AgentPolicy];
  'agent.policySave': [BranchScope & { id: string; expected: number } & Pick<AgentPolicy, 'blockGeneration' | 'blockReview'>, AgentPolicy];
  'agent.previewPoll': [SpecialistTarget & { jobId: string }, { status: 'running' } | { status: 'ready'; preview: SpecialistResult }];
  'analysis.list': [BranchScope & { after: string | null }, AnalysisSummary[]];
  'analysis.read': [BranchScope & { id: string }, SavedAnalysis];
  'analysis.save': [BranchScope & { id: string; version: number; jobId: string; agent?: AgentReference }, SavedAnalysis];
  'analysis.saveWorkflow': [BranchScope & { runId: string }, SavedAnalysis];
  'style.read': [BranchScope & { layer: StyleLayer; chapterId: string | null; version: number | null }, StyleRevision | null];
  'style.sourceRead': [BranchScope & { chapterId: string; id: string; version: number }, StyleRevision & { layer: StyleLayer }];
  'style.save': [BranchScope & Versioned & { layer: StyleLayer; chapterId: string | null; content: string; frozen: boolean }, StyleRevision];
  'advisor.start': [BranchScope & { question: string }, { jobId: string }];
  'advisor.poll': [BranchScope & { jobId: string }, { status: 'running' } | { status: 'ready'; preview: { perspective: string; alternatives: string[]; questions: string[]; trace: PreviewTrace } }];
  'memory.read': [BranchScope & { version: number | null }, { version: number; at: string; content: string; proposalId: string } | null];
  'canon.coreRead': DesktopOperations['memory.read'];
  'model.get': [Record<string, never>, RemoteModelSettings | null];
  'model.localGet': [Record<string, never>, LocalModelSettings];
  'model.localDiscover': [Record<string, never>, { models: string[] }];
  'model.localSave': [{ expected: number; model: string | null; reviewModel?: string | null }, LocalModelSettings];
  'model.saved': [Record<string, never>, RemoteModelSettings | null];
  'model.activate': [{ allowWork: boolean }, RemoteModelSettings];
  'model.forget': [Record<string, never>, null];
  'model.set': [RemoteModelSettings & { key: string; remember?: boolean }, null];
  'model.clear': [Record<string, never>, null];
  'model.test': [{ confirmed: true; review?: boolean }, { model: string }];
  'model.presets': [
    Record<string, never>,
    {
      presets: {
        id: string;
        name: string;
        providerType: 'openai_compatible' | 'anthropic' | 'gemini' | 'ollama';
        baseUrl: string;
        cacheTemplate: string;
        defaultModels: string[];
      }[];
      cacheTemplates: { id: string; label: string; desc: string }[];
    },
  ];
  'model.channelList': [
    Record<string, never>,
    {
      channels: {
        id: string;
        name: string;
        providerType: 'openai_compatible' | 'anthropic' | 'gemini' | 'ollama';
        baseUrl: string;
        enabled: boolean;
        allowWork: boolean;
        allowLanHttp: boolean;
        cacheTemplate: string;
        tokenLimitField: 'max_completion_tokens' | 'max_tokens';
        jsonMode: boolean;
        models: string[];
        defaultModel: string;
        hasKey: boolean;
        updatedAt: string;
      }[];
      routing: Record<string, { channelId: string; model: string }>;
    },
  ];
  'model.channelSave': [
    {
      id?: string;
      name: string;
      providerType: 'openai_compatible' | 'anthropic' | 'gemini' | 'ollama';
      baseUrl: string;
      key?: string;
      enabled: boolean;
      allowWork: boolean;
      allowLanHttp?: boolean;
      cacheTemplate: string;
      tokenLimitField?: 'max_completion_tokens' | 'max_tokens';
      jsonMode?: boolean;
      models: string[];
      defaultModel?: string;
    },
    {
      id: string;
      name: string;
      providerType: 'openai_compatible' | 'anthropic' | 'gemini' | 'ollama';
      baseUrl: string;
      enabled: boolean;
      allowWork: boolean;
      allowLanHttp: boolean;
      cacheTemplate: string;
      tokenLimitField: 'max_completion_tokens' | 'max_tokens';
      jsonMode: boolean;
      models: string[];
      defaultModel: string;
      hasKey: boolean;
      updatedAt: string;
    },
  ];
  'model.channelDelete': [{ id: string }, null];
  'model.fetchModels': [
    {
      channelId?: string;
      providerType: 'openai_compatible' | 'anthropic' | 'gemini' | 'ollama';
      baseUrl: string;
      key?: string;
      allowLanHttp?: boolean;
    },
    { models: string[] },
  ];
  'model.channelTest': [
    {
      channelId?: string;
      providerType: 'openai_compatible' | 'anthropic' | 'gemini' | 'ollama';
      baseUrl: string;
      key?: string;
      model: string;
      allowLanHttp?: boolean;
      cacheTemplate?: string;
      tokenLimitField?: 'max_completion_tokens' | 'max_tokens';
      jsonMode?: boolean;
    },
    {
      model: string;
      latencyMs: number;
      cacheTemplate: string;
      cacheReadTokens: number | null;
      cacheWriteTokens: number | null;
    },
  ];
  'model.routingSave': [
    { role: 'writer' | 'reviewer' | 'chat' | 'advisor' | 'summarizer' | 'embedding'; channelId?: string | null; model?: string | null },
    Record<string, { channelId: string; model: string }>,
  ];
  'chat.agents': [
    Record<string, never>,
    {
      id: string;
      name: string;
      tagline: string;
      role: string;
      systemPrompt: string;
      defaultPermissions: Record<string, boolean>;
    }[],
  ];
  'chat.threadList': [
    BranchScope,
    {
      id: string;
      title: string;
      agentRole: string;
      permissions: Record<string, boolean>;
      contextLimit: number;
      lastTokens: number;
      cacheReadTokens: number;
      cacheWriteTokens: number;
      createdAt: string;
      updatedAt: string;
    }[],
  ];
  'chat.threadCreate': [
    BranchScope & {
      title: string;
      agentRole: string;
      permissions?: Record<string, boolean>;
      contextLimit?: number;
    },
    DesktopOperations['chat.threadList'][1][number],
  ];
  'chat.threadFork': [
    BranchScope & { threadId: string; upToSeq: number; title?: string },
    DesktopOperations['chat.threadList'][1][number],
  ];
  'chat.threadRead': [
    BranchScope & { threadId: string },
    {
      thread: DesktopOperations['chat.threadList'][1][number];
      turns: {
        id: string;
        seq: number;
        role: 'user' | 'assistant' | 'tool' | 'system_checkpoint';
        content: string;
        thinking: string;
        steps: { title: string; status: string }[];
        artifacts: { id: string; title: string; kind: string; content: string }[];
        citations: string[];
        approval: {
          id: string;
          status: 'pending' | 'approve' | 'edit' | 'reject' | 'respond';
          title: string;
          summary: string;
          proposedText: string;
          decision: string | null;
          note: string;
        } | null;
        tokenCount: number;
        compactedIntoId: string | null;
        createdAt: string;
      }[];
      checkpoints: {
        id: string;
        tier: string;
        summary: string;
        coveredTurnCount: number;
        savedTokens: number;
        createdAt: string;
        updatedAt: string;
      }[];
    },
  ];
  'chat.threadDelete': [BranchScope & { threadId: string }, null];
  'writer.ghostComplete': [
    BranchScope & { beforeCursor: string; afterCursor?: string; chapterTitle?: string },
    { suggestion: string; provider: string; model: string },
  ];
  'chat.send': [
    BranchScope & { threadId: string; content: string; citations?: string[] },
    DesktopOperations['chat.threadRead'][1],
  ];
  'chat.compact': [
    BranchScope & { threadId: string; keepRecent?: number },
    DesktopOperations['chat.threadRead'][1],
  ];
  'chat.checkpointEdit': [
    BranchScope & { threadId: string; checkpointId: string; summary: string },
    DesktopOperations['chat.threadRead'][1],
  ];
  'chat.approveAction': [
    BranchScope & {
      threadId: string;
      turnId: string;
      decision: 'approve' | 'edit' | 'reject' | 'respond';
      note?: string;
      editedText?: string;
    },
    DesktopOperations['chat.threadRead'][1],
  ];
  'lorebook.list': [
    BranchScope,
    {
      id: string;
      title: string;
      keys: string[];
      secondaryKeys: string[];
      logic: 'OR' | 'AND' | 'REGEX';
      scanDepth: number;
      recursiveEnabled: boolean;
      priority: number;
      tokenBudget: number;
      content: string;
      enabled: boolean;
      updatedAt: string;
    }[],
  ];
  'lorebook.save': [
    BranchScope & {
      id?: string;
      title: string;
      keys: string[];
      secondaryKeys?: string[];
      logic?: 'OR' | 'AND' | 'REGEX';
      scanDepth?: number;
      recursiveEnabled?: boolean;
      priority?: number;
      tokenBudget?: number;
      content: string;
      enabled?: boolean;
    },
    DesktopOperations['lorebook.list'][1][number],
  ];
  'lorebook.delete': [BranchScope & { id: string }, null];
  'lorebook.progressions': [
    BranchScope & { id: string },
    Pick<DesktopOperations['memgraph.edgesList'][1][number], 'id' | 'sourceEntity' | 'relation' | 'targetEntity' | 'validFromChapter' | 'validToChapter'>[],
  ];
  'lorebook.activate': [
    BranchScope & { sampleText: string; totalBudget?: number },
    {
      activated: {
        id: string;
        title: string;
        depth: number;
        matchedKeys: string[];
        tokens: number;
        content: string;
      }[];
      totalTokens: number;
      budget: number;
    },
  ];
  'memgraph.atomsList': [
    BranchScope & { tier?: 'core' | 'recall' | 'archival' },
    {
      id: string;
      tier: 'core' | 'recall' | 'archival';
      title: string;
      content: string;
      tags: string[];
      linkedIds: string[];
      chapterNum: number;
      status: 'provisional' | 'protected';
      updatedAt: string;
    }[],
  ];
  'memgraph.foreshadowingBoard': [BranchScope, { latestChapter: number; items: { id: string; title: string; content: string; chapterNum: number }[] }];
  'memgraph.digestChapter': [BranchScope & { chapterNum: number; chapterTitle: string; content: string }, { provider: string; model: string; createdEdges: number; invalidatedEdges: number; newForeshadowingCount: number; resolvedForeshadowingCount: number; summary: string }];
  'memgraph.atomSave': [
    BranchScope & {
      id?: string;
      tier?: 'core' | 'recall' | 'archival';
      title: string;
      content: string;
      tags?: string[];
      linkedIds?: string[];
      chapterNum?: number;
      status?: 'provisional' | 'protected';
    },
    DesktopOperations['memgraph.atomsList'][1][number],
  ];
  'memgraph.edgesList': [
    BranchScope & { chapterNum?: number },
    {
      id: string;
      sourceEntity: string;
      relation: string;
      targetEntity: string;
      validFromChapter: number;
      validToChapter: number | null;
      evidence: string;
      status: 'provisional' | 'protected';
      updatedAt: string;
    }[],
  ];
  'memgraph.edgeSave': [
    BranchScope & {
      id?: string;
      sourceEntity: string;
      relation: string;
      targetEntity: string;
      validFromChapter?: number;
      validToChapter?: number | null;
      evidence?: string;
      status?: 'provisional' | 'protected';
    },
    DesktopOperations['memgraph.edgesList'][1][number],
  ];
  'memgraph.edgeInvalidate': [
    BranchScope & { id: string; validToChapter: number },
    DesktopOperations['memgraph.edgesList'][1][number],
  ];
  'memgraph.recall': [
    BranchScope & { seedEntities: string[]; chapterNum: number; maxHops?: number },
    {
      chapterNum: number;
      seedEntities: string[];
      edges: (DesktopOperations['memgraph.edgesList'][1][number] & { hop: number })[];
    },
  ];
  'rag.docList': [
    BranchScope,
    {
      id: string;
      filename: string;
      format: string;
      charCount: number;
      chunkCount: number;
      createdAt: string;
    }[],
  ];
  'rag.docImport': [
    BranchScope & { filename: string; contentBase64: string },
    DesktopOperations['rag.docList'][1][number],
  ];
  'rag.docDelete': [BranchScope & { id: string }, null];
  'rag.search': [
    BranchScope & { query: string; topK?: number },
    {
      chunkId: string;
      documentId: string;
      filename: string;
      seq: number;
      score: number;
      content: string;
      charStart: number;
      charEnd: number;
    }[],
  ];
  'mcp.serverList': [
    BranchScope,
    {
      id: string;
      name: string;
      transport: 'stdio' | 'streamable_http' | 'sse';
      command: string;
      args: string[];
      envKeys: string[];
      endpoint: string;
      headerKeys: string[];
      readOnlyOnly: boolean;
      enabled: boolean;
      updatedAt: string;
    }[],
  ];
  'mcp.serverSave': [
    BranchScope & {
      id?: string;
      name: string;
      transport: 'stdio' | 'streamable_http' | 'sse';
      command?: string;
      args?: string[];
      env?: Record<string, string>;
      endpoint?: string;
      headers?: Record<string, string>;
      readOnlyOnly?: boolean;
      enabled?: boolean;
    },
    DesktopOperations['mcp.serverList'][1][number],
  ];
  'mcp.serverDelete': [BranchScope & { id: string }, null];
  'mcp.serverInspect': [
    BranchScope & { id: string },
    { name: string; description: string; readOnly: boolean }[],
  ];
  'braindump.generate': [
    BranchScope & { rawIdea: string; targets?: string[]; modelRole?: string },
    {
      provider: string;
      model: string;
      items: {
        id: string;
        kind: 'outline' | 'character' | 'world' | 'plotline';
        title: string;
        summary: string;
        trackName: string;
        chapterIndex: number;
        keys: string[];
      }[];
    },
  ];
  'braindump.adopt': [
    BranchScope & {
      items: {
        kind: string;
        title: string;
        summary: string;
        trackName?: string;
        chapterIndex?: number;
        keys?: string[];
      }[];
    },
    { adoptedCount: number; createdBeats: number; createdLoreEntries: number },
  ];
  'timeline.swimlane': [
    BranchScope,
    {
      tracks: { id: string; name: string; color: string }[];
      chapters: number[];
      beats: {
        id: string;
        trackId: string;
        trackName: string;
        trackColor: string;
        chapterIndex: number;
        actLabel: string;
        title: string;
        summary: string;
        tension: number;
        status: 'planned' | 'drafted' | 'revised';
        links: string[];
        updatedAt: string;
      }[];
      backlinks: Record<
        string,
        { sourceType: 'beat' | 'lorebook'; sourceId: string; sourceTitle: string; snippet: string }[]
      >;
    },
  ];
  'timeline.saveBeat': [
    BranchScope & {
      id?: string;
      trackId?: string;
      trackName?: string;
      trackColor?: string;
      chapterIndex?: number;
      actLabel?: string;
      title: string;
      summary?: string;
      tension?: number;
      status?: 'planned' | 'drafted' | 'revised';
    },
    DesktopOperations['timeline.swimlane'][1]['beats'][number],
  ];
  'timeline.deleteBeat': [BranchScope & { id: string }, null];
  'cowork.listMounts': [
    BranchScope,
    {
      id: string;
      label: string;
      directoryPath: string;
      lastSyncAt: string | null;
      lastSummary: string;
      createdAt: string;
    }[],
  ];
  'cowork.mount': [
    BranchScope & { label?: string; directoryPath: string },
    DesktopOperations['cowork.listMounts'][1][number],
  ];
  'cowork.unmount': [BranchScope & { id: string }, null];
  'cowork.scan': [
    BranchScope & { id: string },
    {
      mountId: string;
      directoryPath: string;
      files: {
        filename: string;
        status: 'synced' | 'modified' | 'local_only' | 'workspace_only';
        localChars: number;
        localHash: string;
        draftId: string | null;
        draftTitle: string;
      }[];
    },
  ];
  'cowork.export': [
    BranchScope & { id: string },
    { exportedCount: number; files: string[]; syncedAt: string },
  ];
  'cowork.import': [
    BranchScope & { id: string; filenames: string[] },
    {
      importedCount: number;
      imported: { filename: string; draftId: string; title: string }[];
      syncedAt: string;
    },
  ];
  'skills.list': [
    BranchScope,
    {
      custom: {
        id: string;
        slug: string;
        name: string;
        description: string;
        agentRole: string;
        triggers: string[];
        markdownBody: string;
        enabled: boolean;
        updatedAt?: string;
        builtin: boolean;
      }[];
      templates: {
        id: string;
        slug: string;
        name: string;
        description: string;
        agentRole: string;
        triggers: string[];
        markdownBody: string;
        enabled: boolean;
        builtin: boolean;
      }[];
    },
  ];
  'skills.importMarkdown': [
    BranchScope & { markdown: string; id?: string },
    {
      id: string;
      slug: string;
      name: string;
      description: string;
      agentRole: string;
      triggers: string[];
      markdownBody: string;
      enabled: boolean;
      updatedAt: string;
      markdown: string;
    },
  ];
  'skills.exportMarkdown': [
    BranchScope & { id: string },
    { filename: string; markdown: string },
  ];
  'skills.delete': [BranchScope & { id: string }, null];
  'director.dispatch': [
    BranchScope & { brief?: string; threadId?: string },
    {
      directorNote: string;
      provider: string;
      model: string;
      contract: TaskContract;
      deliveryGate: DeliveryGate;
      tasks: {
        id: string;
        agentRole: 'world' | 'character' | 'plot' | 'memory' | 'writer';
        agentName: string;
        targetModule: 'lorebook' | 'swimlane' | 'memgraph_atom' | 'memgraph_edge' | 'draft';
        moduleLabel: string;
        title: string;
        summary: string;
        payload: Record<string, unknown>;
        writeFields: Record<string, unknown>;
      }[];
    },
  ];
  'director.apply': [
    BranchScope & {
      tasks: {
        targetModule: string;
        title: string;
        payload: Record<string, unknown>;
      }[];
    },
    {
      totalApplied: number;
      counts: Record<string, number>;
      appliedItems: { module: string; title: string }[];
    },
  ];
  'story.head': [BranchScope & { id: string }, StoryDraftRevision];
  'backup.list': [Record<string, never>, { id: string; createdAt: string }[]];
  'backup.create': [Record<string, never>, { id: string }];
  'backup.restore': [{ id: string; confirmed: true }, { id: string; safetyBackupId: string }];
  'runtime.previewRuns': [BranchScope, PreviewRun[]];
  'runtime.cancelPreview': [BranchScope & { jobId: string }, { status: PreviewRun['status'] }];
  'workflow.list': [BranchScope, WorkflowSummary[]];
  'workflow.analysisList': [BranchScope & { after: string | null }, ChapterAnalysisSummary[]];
  'workflow.catalog': [BranchScope & { after?: string }, WorkflowDefinition[]];
  'workflowPack.list': [BranchScope & { after: string | null }, WorkflowPack[]];
  'workflowPack.read': [BranchScope & { id: string; version: number }, WorkflowPack];
  'workflowPack.save': [BranchScope & Pick<WorkflowPack, 'name' | 'enabled' | 'graph'> & { id: string | null; expected: number; commandId: string }, WorkflowPack];
  'budget.global.read': [Record<string, never>, WorkflowBudget];
  'budget.global.save': [{ expected: number; dailyTokens: number | null }, WorkflowBudget];
  'budget.project.read': [ProjectScope, WorkflowBudget];
  'budget.project.save': [ProjectScope & { expected: number; dailyTokens: number | null }, WorkflowBudget];
  'workflow.read': [BranchScope & { runId: string }, WorkflowDetail];
  'workflow.start': [BranchScope & Mutation & { id: string; version: number; brief: string; definition?: string; initialDeniedCapabilities?: string[]; specialist?: SpecialistWorkflowInput } & WorkflowConstraints, WorkflowReceipt];
  'workflow.control': [BranchScope & Mutation & { runId: string; action: WorkflowAction;
    budget?: { tokens: number; seconds: number } }, WorkflowReceipt];
  "proposal.createBatch": [
    BranchScope & Mutation & { canon: string; memory: string },
    string,
  ];
  "proposal.list": [BranchScope, string[]];
  'proposal.queue': [BranchScope & { queue: 'pending' | 'all'; before: string | null }, {
    items: { id: string; target: ProtectedTarget | 'batch'; title: string | null; state: string; updatedAt: string }[];
    next: string | null;
  }];
  "proposal.read": [BranchScope & ProposalKey, ProtectedProposalDetail];
  'canon.entityHistory': [EntityScope & { before: number | null }, CanonRevision[]];
  'canon.entityRead': [EntityScope & { version: number }, string];
  'proposal.createEntity': [EntityScope & Mutation & { base: number; version: number; revision: number | null }, string];
  'proposal.restoreEntity': [EntityScope & Mutation & { base: number; source: number }, string];
  "proposal.create": [
    BranchScope & Mutation & { target: ProtectedTarget; content: string; expected?: number },
    string,
  ];
  "proposal.decide": [
    BranchScope &
      Mutation &
      ProposalKey & { action: ProposalAction; digest: string; note: string },
    ProposalDecision,
  ];
  "proposal.apply": [
    BranchScope & Mutation & ProposalKey & { digest: string },
    ProposalDecision,
  ];
  "project.list": [Record<never, never>, Project[]];
  "blueprint.list": [BranchScope, BlueprintSummary[]];
  "story.list": [BranchScope & { after: string | null }, StoryDraftRevision[]];
  "story.search": [BranchScope & { query: string; after: string | null; kind: StoryKind | null },
    { items: Pick<StoryDraftRevision, 'id' | 'version' | 'title' | 'kind'>[]; next: string | null }];
  "story.listKind": [BranchScope & { kind: StoryKind; after: string | null }, { items: StoryDraftRevision[]; next: string | null }];
  "story.connections": [BranchScope & { id: string; after: string | null }, StoryConnections];
  "research.search": [BranchScope & { query: string; after: string | null }, ResearchRevision[]];
  'research.topicSearch': [BranchScope & { query: string; after: string | null; knowledgePack?: AgentReference; verifiedOnly?: boolean }, {
    items: ResearchRevision[]; coverage: { matches: number; verified: number } | null;
  }];
  'research.assess': [BranchScope & Versioned & { id: string; assessment: ResearchAssessment }, ResearchRevision];
  'research.refreshAccess': [BranchScope & Versioned & { id: string; accessed: string }, ResearchRevision];
  "research.read": [BranchScope & { id: string; version: number }, ResearchRevision];
  "research.head": [BranchScope & { id: string }, ResearchRevision];
  'research.derivatives': [BranchScope & { id: string; version: number; after: string | null; currentCandidates?: boolean },
    { items: Pick<ResearchRevision, 'id' | 'version' | 'title' | 'status'>[]; next: string | null }];
  "research.save": [BranchScope & Versioned & { id: string | null; note: ResearchNote }, ResearchRevision];
  'research.importText': [BranchScope & Mutation & { title: string; source: string; content: string }, string[]];
  "story.read": [BranchScope & { id: string; version: number }, StoryDraftRevision];
  "story.chapterContext": [BranchScope & { id: string; version: number; byteBudget: number }, ChapterContext];
  "story.writerStart": [BranchScope & { id: string; version: number; brief: string; taskStyle?: string; blueprint?: AgentReference }, { jobId: string }];
  "story.manuscriptRead": [BranchScope & { id: string; version: number; revision: number | null }, ManuscriptRevision];
  'story.manuscriptHistory': [BranchScope & { id: string; version: number; before: number | null },
    { items: { revision: number; at: string }[]; next: number | null }];
  "story.manuscriptSave": [BranchScope & { id: string; version: number; expected: number; content: string; writerJobId?: string; workflowId?: string; blueprint?: AgentReference }, ManuscriptRevision];
  "story.writerPoll": [BranchScope & { id: string; version: number; jobId: string; blueprint?: AgentReference }, { status: "running" } | { status: "ready"; preview: { text: string; context: ChapterContext; trace: PreviewTrace } }];
  "story.continuityStart": [ContinuityTarget, { jobId: string }];
  "story.continuityPoll": [ContinuityTarget & { jobId: string }, { status: 'running' } | { status: 'ready'; preview: ContinuityReview }];
  "story.save": [BranchScope & Versioned & { id: string | null; draft: StoryDraft }, StoryDraftRevision];
  "blueprint.read": [BlueprintScope, Blueprint];
  "blueprint.readRevision": [BlueprintScope & { version: number }, Blueprint];
  "blueprint.create": [BranchScope & Mutation & { sourceText: string }, Blueprint];
  "blueprint.analyze": [BlueprintScope & Versioned & { intents: IntentInput[] }, Blueprint];
  "blueprint.propose": [BlueprintScope & Versioned & { directions: DirectionInput[] }, Blueprint];
  "blueprint.disposition": [BlueprintScope & Versioned & { directionId: string; disposition: DirectionDisposition }, Blueprint];
  "blueprint.confirm": [BlueprintScope & Versioned & { selected: string[]; text: string; confirmed: true }, Blueprint];
  "blueprint.archive": [BlueprintScope & Versioned & { confirmed: true }, Blueprint];
  "blueprint.supersede": [BlueprintScope & Versioned & { replacementId: string; replacementVersion: number; confirmed: true }, Blueprint];
  "blueprint.previewStart": [PreviewScope & { kind: PreviewKind }, { jobId: string }];
  "blueprint.previewPoll": [PreviewScope & { jobId: string }, { status: "running" } | { status: "ready"; preview: Preview }];
  "project.create": [Mutation & Name, Receipt];
  "project.rename": [ProjectScope & Versioned & Name, Receipt];
  "project.archive": [ProjectScope & Versioned & { confirmed: true }, Receipt];
  "project.unarchive": [ProjectScope & Versioned & { confirmed: true }, Receipt];
  "branch.list": [ProjectScope, Branch[]];
  "branch.create": [ProjectScope & Versioned & Name, Receipt];
  "branch.rename": [BranchScope & Versioned & Name, Receipt];
  "draft.current": [BranchScope, Draft];
  "draft.read": [BranchScope & { source: number }, Draft];
  "draft.history": [BranchScope & { before: number }, Revision[]];
  "draft.save": [BranchScope & Versioned & { content: string }, Receipt];
  "draft.snapshot": [BranchScope & Versioned, Receipt];
  "draft.restore": [BranchScope & Versioned & { source: number }, Receipt];
  "asset.list": [BranchScope, Asset[]];
  "asset.read": [
    BranchScope & { assetId: string; version: number },
    { mime: string; base64: string },
  ];
  "asset.import": [
    BranchScope & Mutation & { base64: string; name?: string },
    { id: string; version: number; mime: string },
  ];
}
