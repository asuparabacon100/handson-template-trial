// Knowvel から届く設定・教材・サーバーを取り込む入口。この入口だけはテンプレートで固定され、後から変えられない。
// 中身（何をするか）は、配布元のリポジトリの run.mjs に書く。ここは「取ってきて、実行する」だけ。
//
//   node .devcontainer/knowvel.mjs start   … postStartCommand（起動のたび）：取り込んで、run.mjs start を実行
//   node .devcontainer/knowvel.mjs attach  … postAttachCommand（接続のたび）：取り込んで、run.mjs attach を実行
//   node .devcontainer/knowvel.mjs serve   … postAttachCommand：プレビューのサーバーを起動（ポート3000）
//
// 取れないとき（通信の失敗・時間切れ）は、前に取り込んだものをそのまま使う。何も無ければ何もしない。
// 何が起きても、Codespace の起動は止めない（必ず終了コード0で終わる）。
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const SOURCE = 'https://codeload.github.com/asuparabacon100/handson-delivery-trial/tar.gz/refs/heads/main';
const TIMEOUT_MS = 20_000;

const base = join(homedir(), '.knowvel');
const current = join(base, 'current');
const lock = join(base, 'lock');
const workspace = process.cwd();
const phase = process.argv[2] ?? 'start';
const log = (msg) => console.log(`[knowvel] ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function update() {
  mkdirSync(base, { recursive: true });
  try {
    mkdirSync(lock); // 同時に2つ取り込まない（タブを2つ開いたときなど）
  } catch {
    log('ほかで取り込み中のため、今の版を使う');
    return;
  }
  const tmp = mkdtempSync(join(base, 'new-'));
  try {
    const res = await fetch(SOURCE, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const archive = join(tmp, 'src.tar.gz');
    writeFileSync(archive, Buffer.from(await res.arrayBuffer()));
    const dir = join(tmp, 'src');
    mkdirSync(dir);
    const tar = spawnSync('tar', ['-xzf', archive, '-C', dir, '--strip-components=1']);
    if (tar.status !== 0 || !existsSync(join(dir, 'run.mjs'))) throw new Error('展開できない');
    const old = join(base, `old-${Date.now()}`);
    if (existsSync(current)) renameSync(current, old);
    renameSync(dir, current);
    rmSync(old, { recursive: true, force: true });
    log('取り込んだ');
  } catch (error) {
    log(`取り込めなかったため、${existsSync(current) ? '前の版' : '何もしない形'}で続ける（${error.message}）`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    rmSync(lock, { recursive: true, force: true });
  }
}

function run(args, options = {}) {
  return spawnSync(process.execPath, args, {
    stdio: 'inherit',
    env: { ...process.env, KNOWVEL_WORKSPACE: workspace, KNOWVEL_HOME: base },
    ...options,
  });
}

try {
  if (phase === 'serve') {
    // 起動時の取り込み（start）が済むのを少し待つ。Knowvel のサーバーが無ければ、テンプレートのサーバーで動かす。
    const server = join(base, 'bin', 'server.mjs');
    for (let i = 0; i < 30 && !existsSync(server); i++) await sleep(1000);
    const target = existsSync(server) ? server : join(workspace, '.devcontainer', 'server.mjs');
    log(`プレビューのサーバー: ${target}`);
    // --watch：サーバーのファイルが差し替えられたら、自動で起動し直す
    spawn(process.execPath, ['--watch', target], {
      stdio: 'inherit',
      env: { ...process.env, KNOWVEL_WORKSPACE: workspace },
    }).on('exit', (code) => process.exit(code ?? 0));
  } else {
    await update();
    const entry = join(current, 'run.mjs');
    if (existsSync(entry)) run([entry, phase], { timeout: 300_000 });
  }
} catch (error) {
  log(`エラー（起動は続ける）: ${error.message}`);
}
