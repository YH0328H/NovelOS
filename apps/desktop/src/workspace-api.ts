import type { DesktopOperations } from '../../../packages/shared-types/desktop-workspace';
import { useEffect, useRef, useState } from 'react';

type SessionAction = 'begin' | 'status' | 'renew' | 'logout';
type Session = { active: boolean; expiresIn: number };
type Invoke = <T>(command: string, args: Record<string, unknown>) => Promise<T>;
type StreamOperation = 'chat.send' | 'director.dispatch';
type StreamFields = { stream: true; op: StreamOperation; threadId?: string };
type ExpertProgress = {
  event: 'agent_progress';
  agentRole: 'world' | 'character' | 'plot' | 'memory' | 'writer';
  agentName?: string;
  step: number;
  total: number;
};
export type StreamFrame = StreamFields &
  ({ event: 'delta' | 'thinking'; text: string } | ExpertProgress | { event: 'done' });

type StreamChannel = { onmessage: (frame: StreamFrame) => void; toJSON: () => string };
type TauriHost = Window & {
  __TAURI__?: { core?: { invoke?: Invoke; Channel?: new () => StreamChannel } };
};
const streamEvent = 'novelos://stream';
const streamEvents = new EventTarget();

function desktopCore() {
  return typeof window === 'undefined' ? undefined : (window as TauriHost).__TAURI__?.core;
}

export function subscribeStream(handler: (frame: StreamFrame) => void, source = streamEvents) {
  if (!desktopCore()?.Channel) return () => {};
  const listener = (event: Event) => handler((event as CustomEvent<StreamFrame>).detail);
  source.addEventListener(streamEvent, listener);
  return () => source.removeEventListener(streamEvent, listener);
}

function call<T>(args: Record<string, unknown>) {
  const invoke = desktopCore()?.invoke;
  if (!invoke) return Promise.reject('DESKTOP_REQUIRED');
  return invoke<T>('desktop_identity', args);
}

export function session(action: SessionAction) {
  return call<Session>({ action });
}

export function workspace<K extends keyof DesktopOperations>(op: K, args: DesktopOperations[K][0]) {
  return call<DesktopOperations[K][1]>({ action: 'workspace', request: { ...args, op } });
}

export type StreamPreview = {
  scopeKey: string;
  threadId?: string;
  text: string;
  thinking: string;
  experts: ExpertProgress[];
};

export function useWorkspaceStream() {
  const [preview, setPreview] = useState<StreamPreview | null>(null);
  const stopRef = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      stopRef.current?.();
      stopRef.current = null;
    },
    [],
  );

  async function run<K extends StreamOperation>(op: K, args: DesktopOperations[K][0]) {
    stopRef.current?.();
    const source = new EventTarget();
    const characters: string[] = [];
    let shown = 0;
    let animation = 0;
    let previewState: StreamPreview = {
      scopeKey: `${args.projectId}/${args.branchId}`,
      threadId: args.threadId,
      text: '',
      thinking: '',
      experts: [],
    };
    const publish = () => setPreview(previewState);
    function reveal() {
      animation = 0;
      const backlog = characters.length - shown;
      const batch = window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? backlog
        : Math.max(1, Math.ceil(backlog / 12));
      previewState = {
        ...previewState,
        text: previewState.text + characters.slice(shown, shown + batch).join(''),
      };
      shown += batch;
      publish();
      if (shown < characters.length) animation = requestAnimationFrame(reveal);
    }
    const unsubscribe = subscribeStream((frame) => {
      if (frame.op !== op || frame.threadId !== args.threadId) return;
      switch (frame.event) {
        case 'delta':
          for (const character of frame.text) characters.push(character);
          if (!animation) reveal();
          break;
        case 'thinking':
          previewState = { ...previewState, thinking: previewState.thinking + frame.text };
          publish();
          break;
        case 'agent_progress':
          previewState = { ...previewState, experts: [...previewState.experts, frame] };
          publish();
          break;
      }
    }, source);
    const Channel = desktopCore()?.Channel;
    const channel = Channel ? new Channel() : undefined;
    if (channel) {
      channel.onmessage = (frame) => {
        source.dispatchEvent(new CustomEvent(streamEvent, { detail: frame }));
        streamEvents.dispatchEvent(new CustomEvent(streamEvent, { detail: frame }));
      };
    }
    const stop = () => {
      unsubscribe();
      if (channel) channel.onmessage = () => {};
      if (animation) cancelAnimationFrame(animation);
    };
    stopRef.current = stop;
    setPreview(null);
    try {
      return await call<DesktopOperations[K][1]>({
        action: 'workspace',
        request: { ...args, op },
        stream: channel?.toJSON(),
      });
    } finally {
      stop();
      if (stopRef.current === stop) {
        stopRef.current = null;
        setPreview(null);
      }
    }
  }

  return { preview, run };
}

const errors: Record<string, string> = {
  CONFLICT: '数据已在其他窗口修改。当前编辑未丢失；请核对最新版本后再保存。',
  NOT_FOUND: '该记录不存在，或不属于当前作品与分支。',
  FORBIDDEN: '当前会话没有该操作的权限。',
  INVALID_REQUEST: '请求不符合限制。作品与分支名称最多 120 字，草稿最多 256 KiB。',
  STORAGE_UNAVAILABLE: '本地存储不可用。请检查磁盘空间与数据目录权限后重试。',
  CONNECTOR_UNAVAILABLE:
    '未能读取工具目录。请确认本机 MCP 服务已启动，且支持无需凭据的 Streamable HTTP 连接。',
  CONNECTOR_TOOL_CHANGED: '工具声明已变更、移除或不再声明只读。请重新读取目录。',
  CONNECTOR_ALREADY_SUBMITTED: '此调用已提交，未重复执行。请在指挥中心查看本机工具调用记录。',
  MODEL_BUSY: '本机模型正在生成，请稍后重试。',
  MODEL_PREVIEW_CANCELLED: '已取消预览，本次结果不会交付。',
  MODEL_SHARED_BUDGET: '当前作品或全部作品的每日 Token 额度不足。',
  WORKFLOW_CAPABILITY_RESTRICTED: '当前权限设置已禁用此模型能力。',
  AGENT_DEFINITION_CHANGED: '自定义 Agent 已停用或更新，请重新选择版本。',
  MODEL_AUTHORIZATION_CHANGED: '模型连接或会话授权已变更，请确认模型设置后重新运行。',
  MODEL_UNAVAILABLE: '所选模型不可用，或未返回有效结果。请检查模型设置；你仍可继续手动编辑。',
  MODEL_AUTH: '模型服务拒绝了凭据。请检查 API Key 和模型权限。',
  MODEL_RATE_LIMIT: '模型服务限制了请求。请检查额度或稍后重试。',
  MODEL_OUTPUT_TRUNCATED:
    '模型输出达到长度上限被截断（若使用推理模型，思考过程可能占满输出额度）。',
  MODEL_INVALID_RESPONSE:
    '模型未返回符合约定结构的有效 JSON 结果。若使用兼容中转服务，可在「模型设置 → 兼容设置」中切换输出上限字段或关闭 JSON 模式后重试。',
  MODEL_EVIDENCE_MISMATCH:
    '模型引用的原文片段或资料编号与当前章节快照不匹配，已拒绝采纳该结果。请重试或换用遵循指令更稳定的模型。',
  MODEL_REMOTE_DISABLED: '当前远程连接只允许测试。请在模型设置中授权远程处理作品内容。',
  MODEL_LOCAL_UNREACHABLE: '无法连接本机 Ollama。',
  MODEL_LOCAL_NOT_INSTALLED: '所选模型不在 Ollama 的本地已安装列表中。',
  MODEL_LOCAL_CONTEXT_REQUIRED: '关联档案仅供本机 Ollama 使用，请切换到本地模型连接。',
  CONTINUITY_INPUT_LIMIT: '完整正文与参考资料超出本次检查的输入上限，未截断或发送正文。',
  WORKFLOW_QUALITY: '模型检查结果未达到此任务设定的最低质量要求。',
  WORKFLOW_SOURCE_CHANGED: '写作或评审所用的资料已变更，请打开章节重新运行工作流。',
  WORKFLOW_CONTEXT_LIMIT: '必需的章节资料或正史超出上下文上限。请提高额度后重新运行。',
  KNOWLEDGE_PACK_NO_VERIFIED_SOURCES: '所选知识包没有仍为当前版本的已查证资料。',
  WORKFLOW_KNOWLEDGE_PACK_EMPTY:
    '所选知识包没有可纳入上下文的已查证资料。请检查包内版本和上下文额度。',
  IDENTITY_UNAVAILABLE: '本地服务不可用。请重新连接；未保存的编辑会保留在当前页面。',
  SESSION_REQUIRED: '请先建立作者会话。',
  SESSION_REJECTED: '作者会话已失效，请重新连接。',
  DESKTOP_REQUIRED: '请在 NovelOS 桌面应用中打开作品工作区。',
};

export function explain(error: unknown) {
  return typeof error === 'string' && Object.hasOwn(errors, error)
    ? errors[error]
    : '操作未完成，请重试。';
}
