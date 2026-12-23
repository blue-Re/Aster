export type JsonSchema = {
  type?: string;
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
  [key: string]: unknown;
};

export type ToolKind = 'read' | 'write' | 'execute' | 'interactive' | 'state';

export type FileChange = {
  /** 相对工作区的路径（展示用） */
  path: string;
  /** 绝对路径（回滚用） */
  absPath: string;
  changeType: 'create' | 'modify' | 'delete';
  before: string | null;
  after: string | null;
  diff: string;
  added: number;
  removed: number;
};

export type ToolOutputChunk = { stream: 'stdout' | 'stderr'; text: string };

/** 运行时注入的已启用技能（load_skill 工具使用；不直接读盘） */
export type SkillContext = {
  id: string;
  name: string;
  description: string;
  body: string;
  dir: string;
};

export type ToolExecutionContext = {
  signal?: AbortSignal;
  workspaceRoot?: string | null;
  conversationId?: string;
  runId?: string;
  dataDir?: string;
  skills?: SkillContext[];
  onOutput?: (chunk: ToolOutputChunk) => void;
  maxOutputChars?: number;
};

export type BuiltinTool = {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  timeoutMs: number;
  kind: ToolKind;
  /** 需要先选择工作区才能执行 */
  requiresWorkspace?: boolean;
  execute(args: Record<string, unknown>, context: ToolExecutionContext): Promise<unknown> | unknown;
};

export type ToolOutcome = {
  ok: boolean;
  result?: unknown;
  error?: string;
  fileChanges?: FileChange[];
};
