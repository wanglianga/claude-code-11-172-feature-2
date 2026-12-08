// 构建：把 public/src 下的核心模块打包压缩为单个 public/app.min.js。
// 高级引擎 /src/exporter.mjs 标记为 external，运行时仍由动态 import() 懒加载，不进核心包。
// 构建结束断言冷开核心脚本 ≤ 12KiB（题面硬指标），超预算直接失败。
import { build } from 'esbuild';
import { statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const OUT = join(ROOT, 'public', 'app.min.js');
const BUDGET = 12 * 1024; // 12 KiB

await build({
  entryPoints: [join(ROOT, 'public', 'src', 'app.js')],
  bundle: true,
  format: 'esm',
  charset: 'utf8',
  minify: true,
  external: ['/src/exporter.mjs'],
  outfile: OUT,
  logLevel: 'info',
});

const bytes = statSync(OUT).size;
const kib = (bytes / 1024).toFixed(2);
console.log(`核心脚本 ${OUT} = ${bytes}B（${kib} KiB），预算 ${BUDGET}B（12 KiB）`);
if (bytes > BUDGET) {
  console.error('❌ 超出冷开脚本传输预算');
  process.exit(1);
}
console.log('✅ 满足 ≤12KiB 冷开脚本传输预算（高级 exporter.mjs 懒加载，不计入）');
