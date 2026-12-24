import Router from '@koa/router';
import { HealthController } from '../controllers/health/index.js';
import { ModelController } from '../controllers/models/index.js';
import { AgentController } from '../controllers/agents/index.js';
import { ConversationController } from '../controllers/conversations/index.js';
import { MessageController } from '../controllers/messages/index.js';
import { RunController } from '../controllers/runs/index.js';
import { MemoryController } from '../controllers/memory/index.js';
import { KnowledgeController } from '../controllers/knowledge/index.js';
import { ToolController } from '../controllers/tools/index.js';
import { ComputerController } from '../controllers/computer/index.js';
import { SystemController } from '../controllers/system/index.js';
import { WorkspaceController } from '../controllers/workspaces/index.js';
import { ApprovalController } from '../controllers/approvals/index.js';
import { McpController } from '../controllers/mcp/index.js';
import { CommandController, RuleController, SkillController } from '../controllers/extensions/index.js';
import { AutomationController } from '../controllers/automations/index.js';
import { EvalController } from '../controllers/evals/index.js';
import { PluginController } from '../controllers/plugins/index.js';
import { DiagnosticsController } from '../controllers/diagnostics/index.js';
import { AttachmentController } from '../controllers/attachments/index.js';

export function createRouter() {
  const router = new Router({ prefix: '/api' });
  const health = new HealthController();
  const models = new ModelController();
  const agents = new AgentController();
  const conversations = new ConversationController();
  const messages = new MessageController();
  const runs = new RunController();
  const memory = new MemoryController();
  const knowledge = new KnowledgeController();
  const tools = new ToolController();
  const computer = new ComputerController();
  const system = new SystemController();
  const workspaces = new WorkspaceController();
  const approvals = new ApprovalController();
  const mcp = new McpController();
  const skills = new SkillController();
  const commands = new CommandController();
  const rules = new RuleController();
  const automations = new AutomationController();
  const evals = new EvalController();
  const plugins = new PluginController();
  const diagnostics = new DiagnosticsController();
  const attachments = new AttachmentController();

  router.get('/health', (ctx) => health.get(ctx));
  router.get('/diagnostics/overview', (ctx) => diagnostics.overview(ctx));

  router.get('/models', (ctx) => models.list(ctx));
  router.get('/models/discover', (ctx) => models.discover(ctx));
  router.post('/models/discover-remote', (ctx) => models.discoverRemote(ctx));
  router.post('/models/test', (ctx) => models.test(ctx));
  router.get('/models/secrets', (ctx) => models.secretIds(ctx));
  router.put('/models/:id/secret', (ctx) => models.setSecret(ctx));
  router.delete('/models/:id/secret', (ctx) => models.deleteSecret(ctx));
  router.post('/models', (ctx) => models.create(ctx));
  router.patch('/models/:id', (ctx) => models.update(ctx));
  router.delete('/models/:id', (ctx) => models.remove(ctx));

  router.get('/agents', (ctx) => agents.list(ctx));
  router.get('/agents/:id', (ctx) => agents.get(ctx));
  router.post('/agents', (ctx) => agents.create(ctx));
  router.patch('/agents/:id', (ctx) => agents.update(ctx));
  router.delete('/agents/:id', (ctx) => agents.remove(ctx));

  router.get('/conversations', (ctx) => conversations.list(ctx));
  router.post('/conversations', (ctx) => conversations.create(ctx));
  router.get('/conversations/:id', (ctx) => conversations.get(ctx));
  router.get('/conversations/:id/export', (ctx) => conversations.export(ctx));
  router.post('/conversations/:id/compact', (ctx) => conversations.compact(ctx));
  router.patch('/conversations/:id', (ctx) => conversations.update(ctx));
  router.delete('/conversations/:id', (ctx) => conversations.remove(ctx));
  router.post('/conversations/:id/clear', (ctx) => conversations.clear(ctx));
  router.post('/conversations/:id/messages', (ctx) => messages.send(ctx));
  router.post('/conversations/:id/messages/:messageId/rerun', (ctx) => messages.rerun(ctx));

  router.get('/runs', (ctx) => runs.list(ctx));
  router.get('/runs/:id', (ctx) => runs.get(ctx));
  router.post('/runs/:id/cancel', (ctx) => runs.cancel(ctx));
  router.get('/runs/:id/export', (ctx) => runs.exportTrace(ctx));
  router.post('/runs/:id/accept', (ctx) => runs.accept(ctx));
  router.post('/runs/:id/rollback', (ctx) => runs.rollback(ctx));
  router.post('/runs/:id/replay', (ctx) => runs.replay(ctx));
  router.post('/runs/:id/approvals/:approvalId', (ctx) => approvals.decide(ctx));
  router.post('/runs/:id/questions/:questionId', (ctx) => approvals.answer(ctx));

  router.get('/memory', (ctx) => memory.list(ctx));
  router.get('/memory/export', (ctx) => memory.exportAll(ctx));
  router.post('/memory/import', (ctx) => memory.importMany(ctx));
  router.get('/memory/duplicates', (ctx) => memory.duplicates(ctx));
  router.post('/memory/cleanup-duplicates', (ctx) => memory.cleanupDuplicates(ctx));
  router.post('/memory', (ctx) => memory.create(ctx));
  router.patch('/memory/:id', (ctx) => memory.update(ctx));
  router.delete('/memory/:id', (ctx) => memory.remove(ctx));

  router.get('/knowledge-bases', (ctx) => knowledge.listBases(ctx));
  router.post('/knowledge-bases', (ctx) => knowledge.createBase(ctx));
  router.delete('/knowledge-bases/:id', (ctx) => knowledge.removeBase(ctx));
  router.get('/knowledge-bases/:id/documents', (ctx) => knowledge.listDocuments(ctx));
  router.post('/knowledge-bases/:id/documents', (ctx) => knowledge.createDocument(ctx));
  router.patch('/knowledge-documents/:id', (ctx) => knowledge.updateDocument(ctx));
  router.post('/knowledge-documents/:id/reindex', (ctx) => knowledge.reindexDocument(ctx));
  router.delete('/knowledge-documents/:id', (ctx) => knowledge.removeDocument(ctx));
  router.post('/knowledge-bases/:id/documents/from-url', (ctx) => knowledge.createFromUrl(ctx));
  router.post('/knowledge-bases/:id/documents/upload', (ctx) => knowledge.uploadDocument(ctx));
  router.get('/knowledge/settings', (ctx) => knowledge.getEmbeddingSettings(ctx));
  router.put('/knowledge/settings', (ctx) => knowledge.setEmbeddingSettings(ctx));
  router.get('/knowledge/search', (ctx) => knowledge.search(ctx));

  router.get('/tools', (ctx) => tools.list(ctx));
  router.get('/computer/status', (ctx) => computer.status(ctx));
  router.get('/computer/screenshots/:file', (ctx) => computer.screenshot(ctx));
  router.post('/attachments', (ctx) => attachments.upload(ctx));
  router.get('/attachments/:file', (ctx) => attachments.get(ctx));
  router.delete('/attachments/:file', (ctx) => attachments.remove(ctx));

  // 四期：MCP 客户端
  router.get('/mcp-servers', (ctx) => mcp.list(ctx));
  router.post('/mcp-servers/test', (ctx) => mcp.test(ctx));
  router.post('/mcp-servers', (ctx) => mcp.create(ctx));
  router.get('/mcp-servers/:id', (ctx) => mcp.get(ctx));
  router.patch('/mcp-servers/:id', (ctx) => mcp.update(ctx));
  router.delete('/mcp-servers/:id', (ctx) => mcp.remove(ctx));
  router.post('/mcp-servers/:id/refresh', (ctx) => mcp.refresh(ctx));
  router.get('/mcp-servers/:id/resources', (ctx) => mcp.resources(ctx));
  router.post('/mcp-servers/:id/resources/read', (ctx) => mcp.readResource(ctx));

  // 四期：技能 / 自定义命令 / 规则
  router.get('/skills', (ctx) => skills.list(ctx));
  router.post('/skills', (ctx) => skills.create(ctx));
  router.post('/skills/:id/toggle', (ctx) => skills.toggle(ctx));
  router.delete('/skills/:id', (ctx) => skills.remove(ctx));
  router.get('/commands', (ctx) => commands.list(ctx));
  router.post('/commands', (ctx) => commands.save(ctx));
  router.delete('/commands/:name', (ctx) => commands.remove(ctx));
  router.get('/plugins', (ctx) => plugins.list(ctx));
  router.post('/plugins/catalog/:id/install', (ctx) => plugins.install(ctx));
  router.get('/plugins/export', (ctx) => plugins.exportBundle(ctx));
  router.post('/plugins/import', (ctx) => plugins.importBundle(ctx));
  router.get('/rules', (ctx) => rules.list(ctx));
  router.put('/rules/user', (ctx) => rules.saveUser(ctx));
  router.put('/rules/settings', (ctx) => rules.setSettings(ctx));

  // 四期：自动化
  router.get('/automations', (ctx) => automations.list(ctx));
  router.post('/automations', (ctx) => automations.create(ctx));
  router.patch('/automations/:id', (ctx) => automations.update(ctx));
  router.delete('/automations/:id', (ctx) => automations.remove(ctx));
  router.post('/automations/:id/run', (ctx) => automations.run(ctx));
  router.get('/automations/:id/runs', (ctx) => automations.runs(ctx));

  // 四期：评测
  router.get('/eval-suites', (ctx) => evals.listSuites(ctx));
  router.post('/eval-suites', (ctx) => evals.createSuite(ctx));
  router.patch('/eval-suites/:id', (ctx) => evals.updateSuite(ctx));
  router.delete('/eval-suites/:id', (ctx) => evals.removeSuite(ctx));
  router.get('/eval-suites/:id/cases', (ctx) => evals.listCases(ctx));
  router.post('/eval-suites/:id/cases', (ctx) => evals.createCase(ctx));
  router.post('/eval-suites/:id/run', (ctx) => evals.runSuite(ctx));
  router.patch('/eval-cases/:id', (ctx) => evals.updateCase(ctx));
  router.delete('/eval-cases/:id', (ctx) => evals.removeCase(ctx));
  router.get('/eval-runs', (ctx) => evals.listRuns(ctx));
  router.get('/eval-runs/:id', (ctx) => evals.getRun(ctx));
  router.get('/eval-runs/:id/report', (ctx) => evals.report(ctx));

  router.get('/workspaces', (ctx) => workspaces.list(ctx));
  router.post('/workspaces', (ctx) => workspaces.create(ctx));
  router.delete('/workspaces/:id', (ctx) => workspaces.remove(ctx));
  router.post('/workspaces/:id/worktree', (ctx) => workspaces.worktree(ctx));
  router.get('/workspaces/:id/tree', (ctx) => workspaces.tree(ctx));
  router.get('/workspaces/:id/file', (ctx) => workspaces.file(ctx));
  router.get('/workspaces/:id/git', (ctx) => workspaces.git(ctx));
  router.get('/fs/list', (ctx) => workspaces.fsList(ctx));

  router.post('/backup', (ctx) => system.backup(ctx));
  router.get('/backups', (ctx) => system.backups(ctx));
  router.post('/reset', (ctx) => system.reset(ctx));
  router.get('/settings/data-dir', (ctx) => system.getDataDir(ctx));
  router.put('/settings/data-dir', (ctx) => system.setDataDir(ctx));

  return router;
}
