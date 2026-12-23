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

export type ToolExecutionContext = {
  signal?: AbortSignal;
  workspaceRoot?: string | null;
  conversationId?: string;
  runId?: string;
  dataDir?: string;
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
