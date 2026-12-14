/**
 * 屬性測試共用封裝（fast-check）。
 *
 * - 種子：環境變數 FC_SEED，預設 20261209（固定種子，讓失敗可重現）。
 * - 執行次數：環境變數 FC_NUM_RUNS，預設 200；重型屬性傳 { heavy: true } 則預設 100。
 * - 失敗時一定印出 { seed, path, counterexample }，可用同一組 seed 與 path 重跑。
 * - 誠實分級：fast-check 通過只代表「已測試未見失敗案例」，不代表「已證明」。
 *
 * 用法：
 *   import fc from 'fast-check';
 *   import { runProp, finish } from '../helpers/prop-harness.mjs';
 *   runProp('名稱', fc.property(fc.integer(), (n) => n === n));
 *   finish();
 */
import fc from 'fast-check';

export { fc };

export const DEFAULT_SEED = 20261209;

function envInt(name, fallback) {
    const raw = process.env[name];
    if (raw === undefined || raw === '') return fallback;
    const n = Number(raw);
    return Number.isInteger(n) && n > 0 ? n : fallback;
}

export function getSeed() {
    const raw = process.env.FC_SEED;
    if (raw === undefined || raw === '') return DEFAULT_SEED;
    const n = Number(raw);
    return Number.isInteger(n) ? n : DEFAULT_SEED;
}

export function getNumRuns({ heavy = false } = {}) {
    return envInt('FC_NUM_RUNS', heavy ? 100 : 200);
}

const stats = { props: 0, runs: 0, failed: 0, startedAt: Date.now() };

/** 執行一個屬性；失敗時印出 seed/path/counterexample 並記錄失敗（不拋出，由 finish() 決定 exit code）。 */
export function runProp(name, property, { heavy = false, numRuns, seed, params = {} } = {}) {
    const usedSeed = seed ?? getSeed();
    const usedRuns = numRuns ?? getNumRuns({ heavy });
    stats.props++;
    const details = fc.check(property, { seed: usedSeed, numRuns: usedRuns, ...params });
    stats.runs += details.numRuns;
    if (details.failed) {
        stats.failed++;
        console.error(`  ✗ ${name}`);
        console.error('    ' + JSON.stringify({
            seed: details.seed,
            path: details.counterexamplePath,
            counterexample: details.counterexample,
        }, (_k, v) => (typeof v === 'bigint' ? `${v}n` : v)));
        if (details.error) console.error('    error: ' + (details.error.message || details.error));
        return false;
    }
    console.log(`  ✓ ${name}（${details.numRuns} 次，seed=${usedSeed}）`);
    return true;
}

/** 非同步版（fc.asyncProperty / fc.scheduler）：行為與 runProp 相同，回傳 Promise<boolean>。 */
export async function runPropAsync(name, property, { heavy = false, numRuns, seed, params = {} } = {}) {
    const usedSeed = seed ?? getSeed();
    const usedRuns = numRuns ?? getNumRuns({ heavy });
    stats.props++;
    const details = await fc.check(property, { seed: usedSeed, numRuns: usedRuns, ...params });
    stats.runs += details.numRuns;
    if (details.failed) {
        stats.failed++;
        console.error(`  ✗ ${name}`);
        console.error('    ' + JSON.stringify({
            seed: details.seed,
            path: details.counterexamplePath,
            counterexample: details.counterexample,
        }, (_k, v) => (typeof v === 'bigint' ? `${v}n` : v)));
        if (details.error) console.error('    error: ' + (details.error.message || details.error));
        return false;
    }
    console.log(`  ✓ ${name}（${details.numRuns} 次，seed=${usedSeed}）`);
    return true;
}

/** 與 fc.assert 等價的包裝：失敗時拋出，但訊息必含 seed/path/counterexample。 */
export function assertProp(name, property, opts = {}) {
    if (!runProp(name, property, opts)) throw new Error(`屬性不成立：${name}`);
}

/** 檔案結尾呼叫：印總結並以 exit code 回報（有任一屬性失敗即 1）。 */
export function finish() {
    const secs = ((Date.now() - stats.startedAt) / 1000).toFixed(1);
    console.log(`  ── ${stats.props - stats.failed}/${stats.props} 個屬性通過，共 ${stats.runs} 次執行，${secs} 秒`);
    process.exit(stats.failed ? 1 : 0);
}
