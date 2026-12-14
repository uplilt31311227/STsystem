/**
 * 跨平台測試目錄執行器（不依賴 shell 萬用字元）。
 *
 * 用法：node test/helpers/run-suite-dir.mjs <dir> <prefix> [--seed=N] [--runs=N]
 *   - 依檔名排序，逐支以子行程執行 <dir> 下檔名以 <prefix> 開頭的 .mjs 檔。
 *   - --seed / --runs 會轉成子行程的 FC_SEED / FC_NUM_RUNS 環境變數。
 *   - 印出各檔耗時與其最後的「N 個屬性通過／格」摘要行；任一支非 0 即整體 exit 1。
 *   - 目錄不存在或沒有符合的檔案時視為通過（印提示並 exit 0），讓骨架階段 npm script 可先建立。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const positional = args.filter(a => !a.startsWith('--'));
const flags = Object.fromEntries(args.filter(a => a.startsWith('--')).map(a => {
    const [k, v] = a.slice(2).split('=');
    return [k, v ?? 'true'];
}));

const [dir, prefix = ''] = positional;
if (!dir) {
    console.error('用法：node test/helpers/run-suite-dir.mjs <dir> <prefix> [--seed=N] [--runs=N]');
    process.exit(2);
}

const absDir = path.resolve(dir);
const files = fs.existsSync(absDir)
    ? fs.readdirSync(absDir).filter(f => f.startsWith(prefix) && f.endsWith('.mjs')).sort()
    : [];

if (files.length === 0) {
    console.log(`（${dir} 下沒有以 "${prefix}" 開頭的 .mjs 測試檔，略過）`);
    process.exit(0);
}

const env = { ...process.env };
if (flags.seed !== undefined) env.FC_SEED = String(flags.seed);
if (flags.runs !== undefined) env.FC_NUM_RUNS = String(flags.runs);

let failed = 0;
const t0 = Date.now();
for (const f of files) {
    const started = Date.now();
    const r = spawnSync(process.execPath, [path.join(absDir, f)], { env, encoding: 'utf8', maxBuffer: 1 << 28 });
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    const out = `${r.stdout || ''}${r.stderr || ''}`.trimEnd();
    const summary = out.split(/\r?\n/).reverse().find(l => /──|通過|格|UNSPECIFIED/.test(l)) || '';
    if (r.status === 0) {
        console.log(`✓ ${f}  ${secs}s ${summary.trim()}`);
    } else {
        failed++;
        console.log(`✗ ${f}  exit=${r.status} ${secs}s`);
        console.log(out);
    }
}
console.log(`── ${files.length - failed}/${files.length} 支通過，${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
process.exit(failed ? 1 : 0);
