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
import { SystemController } from '../controllers/system/index.js';
import { WorkspaceController } from '../controllers/workspaces/index.js';
import { ApprovalController } from '../controllers/approvals/index.js';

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
  const system = new SystemController();
  const workspaces = new WorkspaceController();
  const approvals = new ApprovalController();

  router.get('/health', (ctx) => health.get(ctx));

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
  router.post('/conversations/:id/messages', (ctx) => messages.send(ctx));
  router.post('/conversations/:id/messages/:messageId/rerun', (ctx) => messages.rerun(ctx));

  router.get('/runs', (ctx) => runs.list(ctx));
  router.get('/runs/:id', (ctx) => runs.get(ctx));
  router.post('/runs/:id/cancel', (ctx) => runs.cancel(ctx));
  router.get('/runs/:id/export', (ctx) => runs.exportTrace(ctx));
  router.post('/runs/:id/rollback', (ctx) => runs.rollback(ctx));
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
