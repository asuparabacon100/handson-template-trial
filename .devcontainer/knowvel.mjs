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
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const OWNER_REPO = 'asuparabacon100/handson-delivery-trial';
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
    // 最新のコミットを git で確かめる（ブランチ名の tar.gz は、push の直後に古いものが返ることがあるため）
    const ls = spawnSync('git', ['ls-remote', `https://github.com/${OWNER_REPO}`, 'refs/heads/main'], {
      encoding: 'utf8',
      timeout: TIMEOUT_MS,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    const sha = (ls.stdout ?? '').split(/\s/)[0];
    if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('最新の版を確かめられない');
    const shaFile = join(current, '.knowvel-sha');
    if (existsSync(shaFile) && readFileSync(shaFile, 'utf8') === sha) {
      log(`最新の版のまま（${sha.slice(0, 7)}）`);
      return;
    }
    const res = await fetch(`https://codeload.github.com/${OWNER_REPO}/tar.gz/${sha}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const archive = join(tmp, 'src.tar.gz');
    writeFileSync(archive, Buffer.from(await res.arrayBuffer()));
    const dir = join(tmp, 'src');
    mkdirSync(dir);
    const tar = spawnSync('tar', ['-xzf', archive, '-C', dir, '--strip-components=1']);
    if (tar.status !== 0 || !existsSync(join(dir, 'run.mjs'))) throw new Error('展開できない');
    // 書き間違いのある版は使わない（前の版のまま動かす）
    const check = spawnSync(process.execPath, ['--check', join(dir, 'run.mjs')]);
    if (check.status !== 0) throw new Error(`新しい版（${sha.slice(0, 7)}）の run.mjs に書き間違いがある`);
    writeFileSync(join(dir, '.knowvel-sha'), sha);
    const old = join(base, `old-${Date.now()}`);
    if (existsSync(current)) renameSync(current, old);
    renameSync(dir, current);
    rmSync(old, { recursive: true, force: true });
    log(`取り込んだ（${sha.slice(0, 7)}）`);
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
    // 接続のたびに呼ばれる。前の接続で起動したサーバーが残っていれば止めてから起動する（ポート3000の取り合いを防ぐ）。
    const pidFile = join(base, 'serve.pid');
    mkdirSync(base, { recursive: true });
    try {
      const old = Number(readFileSync(pidFile, 'utf8'));
      if (old) process.kill(-old, 'SIGTERM'); // 前のサーバー（--watch と、その子）をまとめて止める
    } catch {}
    for (let i = 0; i < 50; i++) {
      // ポートが空くのを待つ（最大5秒）
      const free = await fetch('http://127.0.0.1:3000/', { signal: AbortSignal.timeout(300) }).then(() => false, () => true);
      if (free) break;
      await sleep(100);
    }
    // 起動時の取り込み（start）が済むのを少し待つ。Knowvel のサーバーが無ければ、テンプレートのサーバーで動かす。
    const server = join(base, 'bin', 'server.mjs');
    for (let i = 0; i < 30 && !existsSync(server); i++) await sleep(1000);
    const target = existsSync(server) ? server : join(workspace, '.devcontainer', 'server.mjs');
    log(`プレビューのサーバー: ${target}`);
    // --watch：サーバーのファイルが差し替えられたら、自動で起動し直す。detached：まとめて止められるよう、別のグループにする
    const child = spawn(process.execPath, ['--watch', target], {
      stdio: 'inherit',
      detached: true,
      env: { ...process.env, KNOWVEL_WORKSPACE: workspace },
    });
    writeFileSync(pidFile, String(child.pid));
    child.on('exit', (code) => process.exit(code ?? 0));
    const stop = () => {
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {}
      process.exit(0);
    };
    process.on('SIGTERM', stop);
    process.on('SIGHUP', stop);
  } else {
    await update();
    const entry = join(current, 'run.mjs');
    if (existsSync(entry)) run([entry, phase], { timeout: 300_000 });
  }
} catch (error) {
  log(`エラー（起動は続ける）: ${error.message}`);
}
