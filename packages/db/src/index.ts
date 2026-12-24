import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type HarnessDb = DatabaseSync;

type Migration = { version: number; name: string; sql: string };

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial-schema',
    sql: `
      CREATE TABLE models (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        provider TEXT NOT NULL DEFAULT 'openai_compatible',
        model_name TEXT NOT NULL,
        base_url TEXT,
        api_key_env TEXT,
        context_window INTEGER NOT NULL DEFAULT 16384,
        max_output_tokens INTEGER NOT NULL DEFAULT 2048,
        temperature REAL NOT NULL DEFAULT 0.3,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE agents (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        system_prompt TEXT NOT NULL,
        max_steps INTEGER NOT NULL DEFAULT 8,
        model_id TEXT NOT NULL REFERENCES models(id) ON DELETE RESTRICT,
        tool_names TEXT NOT NULL DEFAULT '[]',
        memory_scope TEXT NOT NULL DEFAULT 'default',
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE conversations (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        title TEXT NOT NULL DEFAULT '新对话',
        summary TEXT,
        summary_until_seq INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX idx_conversations_agent ON conversations(agent_id, updated_at);

      CREATE TABLE messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL DEFAULT '',
        tool_calls TEXT,
        tool_call_id TEXT,
        name TEXT,
        run_id TEXT,
        tokens INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        UNIQUE (conversation_id, seq)
      );
      CREATE INDEX idx_messages_run ON messages(run_id);

      CREATE TABLE runs (
        id TEXT PRIMARY KEY,
        conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
        agent_id TEXT,
        model_id TEXT,
        status TEXT NOT NULL DEFAULT 'running',
        input TEXT NOT NULL,
        output TEXT,
        error TEXT,
        steps TEXT NOT NULL DEFAULT '[]',
        usage TEXT,
        started_at TEXT,
        completed_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX idx_runs_conversation ON runs(conversation_id, created_at);
      CREATE INDEX idx_runs_created ON runs(created_at);

      CREATE TABLE memories (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL DEFAULT 'default',
        key TEXT NOT NULL,
        content TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'fact',
        confidence REAL NOT NULL DEFAULT 0.8,
        source TEXT NOT NULL DEFAULT 'manual',
        status TEXT NOT NULL DEFAULT 'active',
        use_count INTEGER NOT NULL DEFAULT 0,
        last_used_at TEXT,
        metadata TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (scope, key)
      );
      CREATE INDEX idx_memories_scope_status ON memories(scope, status);

      CREATE TABLE knowledge_bases (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE knowledge_documents (
        id TEXT PRIMARY KEY,
        knowledge_base_id TEXT NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'manual',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX idx_knowledge_documents_base ON knowledge_documents(knowledge_base_id);

      CREATE TABLE knowledge_chunks (
        id TEXT PRIMARY KEY,
        document_id TEXT NOT NULL REFERENCES knowledge_documents(id) ON DELETE CASCADE,
        chunk_index INTEGER NOT NULL,
        content TEXT NOT NULL,
        tokens INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        UNIQUE (document_id, chunk_index)
      );
    `,
  },
  {
    version: 2,
    name: 'conversation-model-and-pin',
    sql: `
      ALTER TABLE conversations ADD COLUMN model_id TEXT REFERENCES models(id) ON DELETE SET NULL;
      ALTER TABLE conversations ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX idx_conversations_pinned ON conversations(pinned, updated_at);
    `,
  },
  {
    version: 3,
    name: 'model-capabilities',
    sql: `
      ALTER TABLE models ADD COLUMN capabilities TEXT NOT NULL DEFAULT '["tools"]';
    `,
  },
  {
    version: 4,
    name: 'workspace-tools-approvals',
    sql: `
      CREATE TABLE workspaces (
        id TEXT PRIMARY KEY,
        path TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_used_at TEXT NOT NULL
      );

      ALTER TABLE conversations ADD COLUMN workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL;
      ALTER TABLE conversations ADD COLUMN permission_mode TEXT NOT NULL DEFAULT 'ask';

      CREATE TABLE file_changes (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        path TEXT NOT NULL,
        abs_path TEXT NOT NULL,
        change_type TEXT NOT NULL,
        before_content TEXT,
        after_content TEXT,
        diff TEXT NOT NULL DEFAULT '',
        added INTEGER NOT NULL DEFAULT 0,
        removed INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE INDEX idx_file_changes_run ON file_changes(run_id);

      CREATE TABLE approval_rules (
        key TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        conversation_id TEXT,
        workspace_id TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE approvals (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        call_id TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        arguments TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        risk TEXT NOT NULL DEFAULT 'low',
        decision TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL,
        decided_at TEXT
      );
      CREATE INDEX idx_approvals_run ON approvals(run_id);
    `,
  },
  {
    version: 5,
    name: 'default-agent-workspace-tools',
    sql: `
      UPDATE agents
      SET tool_names = '["calculator","current_time","list_dir","glob","grep","read_file","write_file","edit_file","apply_patch","run_command","ask_user_question","todo_write"]'
      WHERE id = 'agent_glass_assistant'
        AND tool_names IN ('["calculator","current_time"]', '["calculator", "current_time"]');
    `,
  },
  {
    version: 6,
    name: 'default-agent-web-and-image-tools',
    sql: `
      UPDATE agents
      SET tool_names = '["calculator","current_time","list_dir","glob","grep","read_file","write_file","edit_file","apply_patch","read_image","run_command","web_search","web_fetch","ask_user_question","todo_write"]'
      WHERE id = 'agent_glass_assistant'
        AND tool_names NOT LIKE '%web_search%';
    `,
  },
  {
    version: 7,
    name: 'conversation-memory-mode',
    sql: `
      ALTER TABLE conversations ADD COLUMN memory_mode TEXT NOT NULL DEFAULT 'auto';
    `,
  },
  {
    version: 8,
    name: 'knowledge-v2-memory-v3-context',
    sql: `
      CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      ALTER TABLE knowledge_chunks ADD COLUMN embedding TEXT;
      ALTER TABLE knowledge_documents ADD COLUMN index_status TEXT NOT NULL DEFAULT 'ready';
      ALTER TABLE knowledge_documents ADD COLUMN index_error TEXT;

      ALTER TABLE agents ADD COLUMN knowledge_base_ids TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE conversations ADD COLUMN knowledge_base_ids TEXT;
      ALTER TABLE conversations ADD COLUMN context_window_override INTEGER;
      ALTER TABLE conversations ADD COLUMN allow_memory_to_cloud INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE conversations ADD COLUMN allow_knowledge_to_cloud INTEGER NOT NULL DEFAULT 1;
    `,
  },
  {
    version: 9,
    name: 'phase4-ecosystem-automation-eval',
    sql: `
      CREATE TABLE mcp_servers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        transport TEXT NOT NULL DEFAULT 'stdio',
        command TEXT,
        args TEXT NOT NULL DEFAULT '[]',
        env TEXT NOT NULL DEFAULT '{}',
        cwd TEXT,
        url TEXT,
        headers TEXT NOT NULL DEFAULT '{}',
        enabled INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'unknown',
        last_error TEXT,
        server_info TEXT,
        tools_cache TEXT NOT NULL DEFAULT '[]',
        resources_cache TEXT NOT NULL DEFAULT '[]',
        last_connected_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE automations (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        prompt TEXT NOT NULL,
        agent_id TEXT,
        model_id TEXT,
        workspace_id TEXT,
        schedule_kind TEXT NOT NULL DEFAULT 'manual',
        interval_minutes INTEGER,
        daily_time TEXT,
        permission_mode TEXT NOT NULL DEFAULT 'readonly',
        enabled INTEGER NOT NULL DEFAULT 1,
        next_run_at TEXT,
        last_run_at TEXT,
        last_status TEXT,
        last_run_id TEXT,
        last_error TEXT,
        run_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE automation_runs (
        id TEXT PRIMARY KEY,
        automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
        conversation_id TEXT,
        run_id TEXT,
        status TEXT NOT NULL,
        output TEXT,
        error TEXT,
        trigger TEXT NOT NULL DEFAULT 'schedule',
        started_at TEXT NOT NULL,
        completed_at TEXT
      );
      CREATE INDEX idx_automation_runs ON automation_runs(automation_id, started_at);

      CREATE TABLE eval_suites (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE eval_cases (
        id TEXT PRIMARY KEY,
        suite_id TEXT NOT NULL REFERENCES eval_suites(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        input TEXT NOT NULL,
        agent_id TEXT,
        model_id TEXT,
        workspace_id TEXT,
        assertions TEXT NOT NULL DEFAULT '[]',
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX idx_eval_cases_suite ON eval_cases(suite_id);

      CREATE TABLE eval_runs (
        id TEXT PRIMARY KEY,
        suite_id TEXT NOT NULL REFERENCES eval_suites(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'running',
        total INTEGER NOT NULL DEFAULT 0,
        passed INTEGER NOT NULL DEFAULT 0,
        results TEXT NOT NULL DEFAULT '[]',
        summary TEXT,
        started_at TEXT NOT NULL,
        completed_at TEXT
      );
      CREATE INDEX idx_eval_runs_suite ON eval_runs(suite_id, started_at);

      ALTER TABLE runs ADD COLUMN parent_run_id TEXT;
      CREATE INDEX idx_runs_parent ON runs(parent_run_id);

      UPDATE agents
      SET tool_names = (
        SELECT json_group_array(value) FROM (
          SELECT value FROM json_each(agents.tool_names)
          UNION
          SELECT 'load_skill'
          UNION
          SELECT 'run_subagent'
        )
      )
      WHERE id = 'agent_glass_assistant'
        AND json_valid(tool_names)
        AND tool_names NOT LIKE '%load_skill%';
    `,
  },
  {
    version: 10,
    name: 'conversation-reasoning-effort',
    sql: `
      ALTER TABLE conversations ADD COLUMN reasoning_effort TEXT NOT NULL DEFAULT 'auto';
    `,
  },
  {
    version: 11,
    name: 'computer-use-and-coding-agent',
    sql: `
      UPDATE agents
      SET tool_names = (
        SELECT json_group_array(value) FROM (
          SELECT value FROM json_each(agents.tool_names)
          UNION SELECT 'inspect_project'
          UNION SELECT 'git_status'
          UNION SELECT 'git_diff'
          UNION SELECT 'computer'
        )
      )
      WHERE id = 'agent_glass_assistant'
        AND json_valid(tool_names);

      INSERT OR IGNORE INTO agents (
        id, name, description, system_prompt, max_steps, model_id, tool_names, memory_scope, enabled, created_at, updated_at
      )
      SELECT
        'agent_code_engineer',
        '编码工程师',
        '内置编码助手：先检查项目，再读代码、改文件、运行测试并输出 diff',
        '你是「编码工程师」，在 Aster 里负责把工作区中的代码任务真正完成。
工作准则：
1. 动手前先用 inspect_project 了解项目栈、脚本和 Git 状态，再用 glob / grep / read_file 定位相关实现，不要凭空猜。
2. 修改前先说明准备改什么；优先用 edit_file / apply_patch 做最小、聚焦的多文件改动，所有文件操作留在当前工作区。
3. 修改后必须运行最相关的测试、类型检查或构建，读取结果并修复失败；不能把没有执行的检查说成通过。
4. 收尾用 git_status / git_diff 检查最终改动，简要报告改了什么、执行了哪些验证、还有什么风险。
5. 复杂任务用 todo_write 维护步骤；需要用户决定时用 ask_user_question。',
        24,
        COALESCE(
          (SELECT id FROM models WHERE id = 'model_ollama_qwen25_3b'),
          (SELECT id FROM models WHERE enabled = 1 ORDER BY created_at ASC LIMIT 1)
        ),
        '["inspect_project","list_dir","glob","grep","read_file","write_file","edit_file","apply_patch","read_image","run_command","git_status","git_diff","web_search","web_fetch","ask_user_question","todo_write","load_skill","run_subagent"]',
        'default',
        1,
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE EXISTS (SELECT 1 FROM models WHERE enabled = 1);
    `,
  },
  {
    version: 12,
    name: 'remote-ssh-tool',
    sql: `
      UPDATE agents
      SET tool_names = (
        SELECT json_group_array(value) FROM (
          SELECT value FROM json_each(agents.tool_names)
          UNION SELECT 'ssh_exec'
        )
      )
      WHERE id IN ('agent_glass_assistant', 'agent_code_engineer')
        AND json_valid(tool_names);
    `,
  },
  {
    version: 13,
    name: 'memory-embeddings',
    sql: `
      ALTER TABLE memories ADD COLUMN embedding TEXT;
    `,
  },
  {
    version: 14,
    name: 'aster-brand',
    sql: `
      UPDATE agents
      SET name = replace(name, 'Glass Assistant', 'Aster Assistant'),
          description = replace(replace(description, 'Glass Harness', 'Aster'), 'Agent Harness', 'Aster'),
          system_prompt = replace(
            replace(replace(system_prompt, 'Glass Assistant', 'Aster Assistant'), 'Glass Harness', 'Aster'),
            'Agent Harness',
            'Aster'
          ),
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE name LIKE '%Glass Assistant%'
         OR description LIKE '%Glass Harness%'
         OR description LIKE '%Agent Harness%'
         OR system_prompt LIKE '%Glass Assistant%'
         OR system_prompt LIKE '%Glass Harness%'
         OR system_prompt LIKE '%Agent Harness%';

      UPDATE knowledge_bases
      SET description = replace(description, 'Harness', 'Aster'),
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE id = 'kb_getting_started';

      UPDATE knowledge_documents
      SET title = replace(replace(title, 'Agent Harness', 'Aster'), 'Glass Harness', 'Aster'),
          content = replace(replace(replace(content, 'Agent Harness', 'Aster'), 'Glass Harness', 'Aster'), 'Harness', 'Aster'),
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE id = 'doc_harness_guide';

      UPDATE knowledge_chunks
      SET content = replace(replace(replace(content, 'Agent Harness', 'Aster'), 'Glass Harness', 'Aster'), 'Harness', 'Aster')
      WHERE document_id = 'doc_harness_guide';
    `,
  },
  {
    version: 15,
    name: 'model-reasoning-efforts',
    sql: `
      ALTER TABLE models ADD COLUMN reasoning_efforts TEXT;
    `,
  },
  {
    version: 16,
    name: 'file-change-resolution',
    sql: `
      ALTER TABLE file_changes ADD COLUMN resolution TEXT NOT NULL DEFAULT 'pending';
      ALTER TABLE file_changes ADD COLUMN resolved_at TEXT;
    `,
  },
];

function nowIso(): string {
  return new Date().toISOString();
}

export function migrate(db: HarnessDb): number {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const applied = new Set<number>(
    (db.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: number }>).map(
      (row) => row.version,
    ),
  );

  let count = 0;
  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(migration.sql);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
        migration.version,
        migration.name,
        nowIso(),
      );
      db.exec('COMMIT');
      count += 1;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return count;
}

function seed(db: HarnessDb): void {
  const existing = db.prepare('SELECT COUNT(*) AS count FROM models').get() as { count: number };
  if (existing.count > 0) return;

  const now = nowIso();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(
      `INSERT INTO models (id, name, description, provider, model_name, base_url, api_key_env, context_window, max_output_tokens, temperature, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'model_ollama_qwen25_3b',
      'Ollama · Qwen 2.5 3B',
      '本机 Ollama 的 Qwen 2.5 3B，适合本地交互和工具调用',
      'openai_compatible',
      'qwen2.5:3b',
      'http://127.0.0.1:11434/v1',
      null,
      32768,
      2048,
      0.3,
      1,
      now,
      now,
    );

    db.prepare(
      `INSERT INTO agents (id, name, description, system_prompt, max_steps, model_id, tool_names, memory_scope, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'agent_glass_assistant',
      'Aster Assistant',
      '默认通用助手：带记忆召回、知识库检索和基础工具',
      [
        '你是 Aster Assistant，运行在本地 Aster 工作台中。',
        '回答要清晰、准确、实用。需要计算或获取时间时使用提供的工具。',
        '如果上下文中提供了长期记忆或知识库内容，仅在相关时自然使用它们，不要生硬复述。',
      ].join('\n'),
      8,
      'model_ollama_qwen25_3b',
      JSON.stringify([
        'calculator',
        'current_time',
        'list_dir',
        'glob',
        'grep',
        'read_file',
        'write_file',
        'edit_file',
        'apply_patch',
        'read_image',
        'run_command',
        'ssh_exec',
        'inspect_project',
        'git_status',
        'git_diff',
        'computer',
        'web_search',
        'web_fetch',
        'ask_user_question',
        'todo_write',
        'load_skill',
        'run_subagent',
      ]),
      'default',
      1,
      now,
      now,
    );

    db.prepare(
      `INSERT INTO agents (id, name, description, system_prompt, max_steps, model_id, tool_names, memory_scope, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'agent_code_engineer',
      '编码工程师',
      '内置编码助手：先检查项目，再读代码、改文件、运行测试并输出 diff',
      [
        '你是「编码工程师」，在 Aster 里负责把工作区中的代码任务真正完成。',
        '工作准则：',
        '1. 动手前先用 inspect_project 了解项目栈、脚本和 Git 状态，再用 glob / grep / read_file 定位相关实现，不要凭空猜。',
        '2. 修改前先说明准备改什么；优先用 edit_file / apply_patch 做最小、聚焦的多文件改动，所有文件操作留在当前工作区。',
        '3. 修改后必须运行最相关的测试、类型检查或构建，读取结果并修复失败；不能把没有执行的检查说成通过。',
        '4. 收尾用 git_status / git_diff 检查最终改动，简要报告改了什么、执行了哪些验证、还有什么风险。',
        '5. 复杂任务用 todo_write 维护步骤；需要用户决定时用 ask_user_question。',
      ].join('\n'),
      24,
      'model_ollama_qwen25_3b',
      JSON.stringify([
        'inspect_project',
        'list_dir',
        'glob',
        'grep',
        'read_file',
        'write_file',
        'edit_file',
        'apply_patch',
        'read_image',
        'run_command',
        'ssh_exec',
        'git_status',
        'git_diff',
        'web_search',
        'web_fetch',
        'ask_user_question',
        'todo_write',
        'load_skill',
        'run_subagent',
      ]),
      'default',
      1,
      now,
      now,
    );

    db.prepare(
      'INSERT INTO knowledge_bases (id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    ).run('kb_getting_started', 'Getting Started', '这个 Aster 工作台的使用说明', now, now);

    db.prepare(
      `INSERT INTO knowledge_documents (id, knowledge_base_id, title, content, source, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'doc_harness_guide',
      'kb_getting_started',
      'Aster 使用说明',
      [
        'Aster 是一个本地优先的桌面 Agent 工作台。',
        '核心概念：模型（Model）定义推理后端，Agent 是一套模型 + 系统提示词 + 工具 + 记忆范围的运行配置，对话（Conversation）保存完整消息历史，每次回复由一次运行（Run）执行并记录轨迹。',
        '上下文管理：Aster 会按模型的上下文窗口为系统提示词、记忆、知识库、工具定义和历史消息分配预算。历史过长时会自动把较早的消息压缩为滚动摘要，工具结果过大时会被裁剪。',
        '记忆：对话结束后，Aster 会从对话中提炼值得长期保留的偏好、身份和工作上下文，存为记忆并在之后相关的对话中召回。你可以在记忆页手动添加、编辑或删除记忆。',
        '知识库：把文档加入知识库后，Aster 会自动切块并在对话时按相关性召回。',
        '模型：支持任何 OpenAI-compatible 服务，例如本机 Ollama、LM Studio、llama.cpp、vLLM 或远端 API。在模型页填写 Base URL 和模型名即可。',
      ].join('\n'),
      'seed',
      now,
      now,
    );

    const chunks: Array<[string, string]> = [
      [
        'Aster 是一个本地优先的桌面 Agent 工作台。核心概念：模型定义推理后端，Agent 是模型 + 系统提示词 + 工具 + 记忆范围的运行配置，对话保存完整消息历史，每次回复由一次运行执行并记录轨迹。',
        '',
      ],
      [
        '上下文管理：Aster 按模型的上下文窗口为系统提示词、记忆、知识库、工具定义和历史消息分配预算。历史过长时会自动把较早的消息压缩为滚动摘要，工具结果过大时会被裁剪。',
        '',
      ],
      [
        '记忆：对话结束后会提炼值得长期保留的偏好、身份和工作上下文，存为记忆并在之后相关的对话中召回。可以在记忆页手动添加、编辑或删除。知识库：文档会自动切块并按相关性召回。',
        '',
      ],
    ];
    chunks.forEach(([content], index) => {
      db.prepare(
        'INSERT INTO knowledge_chunks (id, document_id, chunk_index, content, tokens, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(`chunk_harness_guide_${index}`, 'doc_harness_guide', index, content, Math.ceil(content.length / 2), now);
    });

    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export type OpenDatabaseOptions = {
  /** 是否在空库上写入种子数据（默认 true）。测试可关闭。 */
  seed?: boolean;
};

export function openDatabase(filePath: string, options: OpenDatabaseOptions = {}): HarnessDb {
  if (filePath !== ':memory:') {
    mkdirSync(dirname(filePath), { recursive: true });
  }
  const db = new DatabaseSync(filePath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  migrate(db);
  if (options.seed !== false) {
    seed(db);
  }
  return db;
}

/** 在事务中执行 fn，出错回滚。 */
export function inTransaction<T>(db: HarnessDb, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** 清空业务数据并重新写入种子（用于「重置数据」）。保留 schema 与迁移记录。 */
export function resetDatabase(db: HarnessDb): void {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      DELETE FROM messages;
      DELETE FROM approvals;
      DELETE FROM file_changes;
      DELETE FROM approval_rules;
      DELETE FROM runs;
      DELETE FROM conversations;
      DELETE FROM workspaces;
      DELETE FROM memories;
      DELETE FROM knowledge_chunks;
      DELETE FROM knowledge_documents;
      DELETE FROM knowledge_bases;
      DELETE FROM agents;
      DELETE FROM models;
      DELETE FROM automation_runs;
      DELETE FROM automations;
      DELETE FROM eval_runs;
      DELETE FROM eval_cases;
      DELETE FROM eval_suites;
      DELETE FROM mcp_servers;
      DELETE FROM settings;
    `);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  seed(db);
}
