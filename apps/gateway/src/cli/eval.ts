/**
 * 评测 CLI：在终端里重复执行一个评测套件。
 *
 *   node dist/cli/eval.js --list
 *   node dist/cli/eval.js --suite <套件 id 或名称> [--format markdown|json] [--out report.md]
 *
 * 退出码：0 = 全部通过；1 = 有未通过用例；2 = 参数 / 运行错误。
 */
import { writeFileSync } from 'node:fs';
import { openDatabase } from '@agent-harness/db';
import { config } from '../config/index.js';
import { initSecrets } from '../runtime/secrets/index.js';
import { EvalRepository } from '../repositories/evals.js';
import { buildEvalReportMarkdown, runEvalSuite } from '../services/evals/service.js';

function argValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index === -1) return undefined;
  const next = process.argv[index + 1];
  return next && !next.startsWith('--') ? next : '';
}

async function main(): Promise<void> {
  initSecrets();
  const db = openDatabase(config.databaseFile);
  const repo = new EvalRepository(db);
  try {
    if (process.argv.includes('--list')) {
      const suites = repo.listSuites();
      if (suites.length === 0) {
        console.log('还没有评测套件。可以先在 App 的「评测」页创建，或调用 POST /api/eval-suites。');
        return;
      }
      for (const suite of suites) console.log(`${suite.id}\t${suite.name}\t${suite.caseCount} 个用例`);
      return;
    }
    const target = argValue('--suite');
    if (!target) {
      console.error('用法：eval --suite <套件 id 或名称> [--format markdown|json] [--out <文件>] | --list');
      process.exitCode = 2;
      return;
    }
    const suite = repo.listSuites().find((item) => item.id === target || item.name === target);
    if (!suite) {
      console.error(`找不到评测套件：${target}`);
      process.exitCode = 2;
      return;
    }
    const format = (argValue('--format') ?? 'markdown').toLowerCase();
    const run = await runEvalSuite(db, suite.id, {});
    const output =
      format === 'json'
        ? JSON.stringify({ suite, run }, null, 2)
        : buildEvalReportMarkdown(suite, run);
    const outFile = argValue('--out');
    if (outFile) {
      writeFileSync(outFile, output, 'utf8');
      console.log(`报告已写入 ${outFile}`);
      console.log(`结果：${run.passed}/${run.total} 通过（run ${run.id}）`);
    } else {
      console.log(output);
    }
    process.exitCode = run.total > 0 && run.passed === run.total ? 0 : 1;
  } finally {
    db.close();
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
});
