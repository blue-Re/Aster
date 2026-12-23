import type { Context } from 'koa';
import { config } from '../../config/index.js';
import { errorMessage } from '../../runtime/errors.js';
import {
  exportUserBundle,
  importPluginBundle,
  installCatalogPlugin,
  listCatalog,
  summarizeInstalled,
} from '../../services/plugins/service.js';

export class PluginController {
  /** GET /api/plugins —— 内置精选目录 + 已安装的用户级技能 / 命令数量 */
  async list(ctx: Context) {
    ctx.body = {
      catalog: listCatalog(),
      installed: summarizeInstalled(config.dataDir),
    };
  }

  /** POST /api/plugins/catalog/:id/install —— 安装内置插件（写入用户级技能与命令） */
  async install(ctx: Context) {
    try {
      const result = installCatalogPlugin(config.dataDir, ctx.params.id);
      ctx.body = { ok: true, ...result };
    } catch (error) {
      ctx.throw(400, errorMessage(error));
    }
  }

  /** GET /api/plugins/export —— 导出当前用户级技能与命令为插件包 JSON */
  async exportBundle(ctx: Context) {
    const bundle = exportUserBundle(config.dataDir);
    ctx.set('Content-Type', 'application/json; charset=utf-8');
    ctx.set('Content-Disposition', 'attachment; filename="glass-harness-plugin.json"');
    ctx.body = JSON.stringify(bundle, null, 2);
  }

  /** POST /api/plugins/import —— 导入插件包 { bundle } 或直接传插件包对象 */
  async importBundle(ctx: Context) {
    const body = (ctx.request.body ?? {}) as Record<string, unknown>;
    const raw = body.bundle !== undefined ? body.bundle : body;
    try {
      const result = importPluginBundle(config.dataDir, raw);
      ctx.body = { ok: true, ...result };
    } catch (error) {
      ctx.throw(400, errorMessage(error));
    }
  }
}
