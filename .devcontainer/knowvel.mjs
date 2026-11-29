// Knowvel から届く設定・教材・サーバーを取り込む入口。この入口だけはテンプレートで固定され、後から変えられない。
// 中身（何をするか）は、配布元のリポジトリに置く。ここは「取ってきて、実行する」だけ。
//
//   node .devcontainer/knowvel.mjs start   … postStartCommand（起動のたび）：取り込んで、run.mjs start を実行
//   node .devcontainer/knowvel.mjs attach  … postAttachCommand（接続のたび）：取り込んで、run.mjs attach を実行
//   node .devcontainer/knowvel.mjs serve   … postAttachCommand：プレビューのサーバーを起動（ポート3000）
//   それ以外の引数は、そのまま run.mjs に渡す（後から新しい使い方を足せるように）。
//
// 授業中に急いで取り込ませたいときは、ターミナルで node .devcontainer/knowvel.mjs start を実行する。
// 取れないとき（通信の失敗・時間切れ・壊れた版）は、前に取り込んだものをそのまま使う。何も無ければ何もしない。
// 何が起きても、Codespace の起動は止めない（必ず終了コード0で、時間の上限つきで終わる）。
// 記録は ~/.knowvel/knowvel.log、プレビューのサーバーの出力は ~/.knowvel/server.log に残す。
// プレビューのサーバーは、作る場所の .knowvel/server.mjs を起動する（最初の版はテンプレートに入れ、配信で上書きする）。
//
// 配布元のリポジトリとの約束（後から変えられないので、ここに書いておく）：
//   run.mjs           必須。node run.mjs <引数...> で実行する。node run.mjs selftest は、問題がなければ終了コード0で
//                     すぐに終わること（新しい版を使ってよいかの確認に使う。ここで失敗した版は使わない）。
//   serve.mjs         任意。あれば、プレビューのサーバーの起動はこちらに任せる（import して default の関数を呼ぶ）。
//   knowvel.json      任意。{ "repo": "持ち主/名前", "branch": "ブランチ" } で、次回からの取り込み先を変えられる。
//   環境変数          KNOWVEL_WORKSPACE（作る場所）・KNOWVEL_HOME（~/.knowvel）・KNOWVEL_BOOTSTRAP（この入口の版）を渡す。
import { spawn, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const BOOTSTRAP_VERSION = '2';
const DEFAULT_REPO = 'asuparabacon100/handson-delivery-trial';
const DEFAULT_BRANCH = 'main';
const TIMEOUT_MS = 20_000; // 確かめる・取ってくる・確認する、それぞれの上限
const RUN_TIMEOUT_MS = 120_000; // run.mjs の上限（起動を長く止めないため）
const LOCK_WAIT_MS = 100_000; // ほかで取り込み・実行中のときに待つ上限
const LOCK_STALE_MS = 5 * 60_000; // これより古い鍵は、途中で止まったものの残りとみなす（取り込み＋実行の上限より長く）

const base = join(homedir(), '.knowvel');
const current = join(base, 'current');
const lock = join(base, 'lock');
const serveLock = join(base, 'serve.lock');
const pidFile = join(base, 'serve.pid');
const logFile = join(base, 'knowvel.log');
// 作る場所は、このファイルの場所から決める（ターミナルでどこから実行しても同じになるように）
const workspace = dirname(dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const phase = args[0] ?? 'start';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isName = (s) => typeof s === 'string' && /^[A-Za-z0-9._/-]+$/.test(s) && !s.includes('..');
const childEnv = () => ({
  ...process.env,
  KNOWVEL_WORKSPACE: workspace,
  KNOWVEL_HOME: base,
  KNOWVEL_BOOTSTRAP: BOOTSTRAP_VERSION,
});

function log(msg) {
  console.log(`[knowvel] ${msg}`);
  try {
    appendFileSync(logFile, `${new Date().toISOString()} ${phase} ${msg}\n`);
  } catch {}
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// 取り込み先。前に取り込んだ版の knowvel.json で変えられる。スタッフが試すときは、
// Codespaces のシークレット KNOWVEL_BRANCH で別のブランチに切り替えられる（同じリポジトリの中だけなので、学生が変えても害はない）。
function source() {
  const conf = readJson(join(current, 'knowvel.json')) ?? {};
  const repo = isName(conf.repo) && conf.repo.split('/').length === 2 ? conf.repo : DEFAULT_REPO;
  const branch = isName(process.env.KNOWVEL_BRANCH) ? process.env.KNOWVEL_BRANCH : isName(conf.branch) ? conf.branch : DEFAULT_BRANCH;
  return { repo, branch };
}

// 鍵（同時に2つ動かさない）。古すぎる鍵は、途中で止まったものの残りとして外す。
async function acquire(dir, waitMs) {
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      mkdirSync(dir);
      return true;
    } catch {}
    try {
      if (Date.now() - statSync(dir).mtimeMs > LOCK_STALE_MS) {
        rmSync(dir, { recursive: true, force: true });
        log(`古い鍵を外した（${dir}）`);
        continue;
      }
    } catch {
      continue; // ちょうど外れた
    }
    if (Date.now() > until) return false;
    await sleep(500);
  }
}
const release = (dir) => rmSync(dir, { recursive: true, force: true });

// 途中で止まった取り込みの残りを片付ける。入れ替えの途中で止まり current が無いときは、前の版を戻す。
function tidy() {
  const leftovers = readdirSync(base).filter((name) => /^(new|old)-/.test(name));
  if (!existsSync(current)) {
    const latestOld = leftovers.filter((n) => n.startsWith('old-') && existsSync(join(base, n, 'run.mjs'))).sort().pop();
    if (latestOld) {
      renameSync(join(base, latestOld), current);
      log(`前の版を戻した（${latestOld}）`);
    }
  }
  for (const name of leftovers) {
    const path = join(base, name);
    if (!existsSync(path)) continue;
    try {
      if (Date.now() - statSync(path).mtimeMs > LOCK_STALE_MS || name.startsWith('old-')) rmSync(path, { recursive: true, force: true });
    } catch {}
  }
}

// 鍵を持っている間に呼ぶ
async function update() {
  let tmp;
  let old;
  try {
    tidy();
    const { repo, branch } = source();
    tmp = mkdtempSync(join(base, 'new-'));
    // 最新のコミットを git で確かめる（ブランチ名の tar.gz は、push の直後に古いものが返ることがあるため）。
    // 公開リポジトリなので認証は使わない（認証の画面やトークンを待って止まらないように）。
    const ls = spawnSync(
      'git',
      ['-c', 'credential.helper=', '-c', 'core.askPass=/bin/false', '-c', 'http.lowSpeedLimit=1000', '-c', 'http.lowSpeedTime=10',
        'ls-remote', `https://github.com/${repo}`, `refs/heads/${branch}`],
      { encoding: 'utf8', timeout: TIMEOUT_MS, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '/bin/false', SSH_ASKPASS: '/bin/false' } },
    );
    const sha = (ls.stdout ?? '').split(/\s/)[0];
    if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`最新の版を確かめられない（${repo} ${branch}）`);
    const shaFile = join(current, '.knowvel-sha');
    if (existsSync(join(current, 'run.mjs')) && existsSync(shaFile) && readFileSync(shaFile, 'utf8') === sha) {
      log(`最新の版のまま（${branch} ${sha.slice(0, 7)}）`);
      return;
    }
    const res = await fetch(`https://codeload.github.com/${repo}/tar.gz/${sha}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const archive = join(tmp, 'src.tar.gz');
    writeFileSync(archive, Buffer.from(await res.arrayBuffer()));
    const dir = join(tmp, 'src');
    mkdirSync(dir);
    const tar = spawnSync('tar', ['-xzf', archive, '-C', dir, '--strip-components=1'], { timeout: TIMEOUT_MS });
    if (tar.status !== 0 || !existsSync(join(dir, 'run.mjs'))) throw new Error('展開できない');
    // 壊れた版は使わない（前の版のまま動かす）：書き間違いと、selftest で確かめる
    const check = spawnSync(process.execPath, ['--check', join(dir, 'run.mjs')], { timeout: TIMEOUT_MS });
    if (check.status !== 0) throw new Error(`新しい版（${sha.slice(0, 7)}）の run.mjs に書き間違いがある`);
    const selftest = spawnSync(process.execPath, [join(dir, 'run.mjs'), 'selftest'], { timeout: TIMEOUT_MS, env: childEnv(), stdio: 'ignore' });
    if (selftest.status !== 0) throw new Error(`新しい版（${sha.slice(0, 7)}）の selftest が通らない`);
    writeFileSync(join(dir, '.knowvel-sha'), sha);
    if (existsSync(current)) {
      old = join(base, `old-${Date.now()}`);
      renameSync(current, old);
    }
    renameSync(dir, current);
    if (old) rmSync(old, { recursive: true, force: true });
    old = undefined;
    log(`取り込んだ（${branch} ${sha.slice(0, 7)}）`);
  } catch (error) {
    if (old && !existsSync(current)) {
      try {
        renameSync(old, current); // 入れ替えに失敗したら、前の版を戻す
      } catch {}
    }
    log(`取り込めなかったため、${existsSync(join(current, 'run.mjs')) ? '前の版' : '何もしない形'}で続ける（${error.message}）`);
  } finally {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  }
}

async function startAndRun() {
  if (!(await acquire(lock, LOCK_WAIT_MS))) {
    log('ほかで取り込み・実行中のまま時間が過ぎたため、今回は何もしない');
    return;
  }
  try {
    await update();
    const entry = join(current, 'run.mjs');
    if (!existsSync(entry)) return;
    const result = spawnSync(process.execPath, [entry, ...(args.length ? args : ['start'])], {
      stdio: 'inherit',
      timeout: RUN_TIMEOUT_MS,
      env: childEnv(),
    });
    if (result.status !== 0) log(`run.mjs が正常に終わらなかった（${result.error?.message ?? `終了コード ${result.status ?? result.signal}`}）`);
  } finally {
    release(lock);
  }
}

// pid の番号は、Codespace を止めて起動し直すと別のプロセスに使い回される。
// 止める前に、本当に自分が起動したプレビューのサーバーかを確かめる（ほかのプロセスを止めないため）。
function isOurServer(pid) {
  try {
    const cmdline = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
    return cmdline.includes('--watch') && cmdline.some((arg) => arg.endsWith('server.mjs'));
  } catch {
    return false;
  }
}

// プレビューのサーバーを起動する（配布元に serve.mjs が無いとき、または失敗したときに使う）。
// 前の接続で起動したサーバーが残っていれば止めてから起動する（ポート3000の取り合いを防ぐ）。
// サーバーは接続から切り離して動かす（接続が切れても止まらない。出力は ~/.knowvel/server.log）。
async function builtinServe() {
  if (!(await acquire(serveLock, 15_000))) {
    log('ほかでプレビューのサーバーを起動中のため、何もしない');
    return;
  }
  try {
    try {
      const old = Number(readFileSync(pidFile, 'utf8'));
      if (old && isOurServer(old)) process.kill(-old, 'SIGTERM'); // --watch と、その子をまとめて止める
    } catch {}
    for (let i = 0; i < 50; i++) {
      // ポートが空くのを待つ（最大5秒）
      const free = await fetch('http://127.0.0.1:3000/', { signal: AbortSignal.timeout(300) }).then(() => false, () => true);
      if (free) break;
      await sleep(100);
    }
    // サーバーは作る場所の .knowvel/server.mjs の1つだけ。テンプレートに最初の版が入っていて、配信で上書きされる
    // （作る場所にあるので、リビルドしても最後に届いた版が残る）。
    const target = join(workspace, '.knowvel', 'server.mjs');
    if (!existsSync(target)) {
      log(`プレビューのサーバーが見つからない（${target}）`);
      return;
    }
    const out = openSync(join(base, 'server.log'), 'a');
    // --watch：サーバーのファイルが差し替えられたら、自動で起動し直す。detached：まとめて止められるよう、別のグループにする
    const child = spawn(process.execPath, ['--watch', target], {
      stdio: ['ignore', out, out],
      detached: true,
      env: childEnv(),
    });
    child.on('error', (error) => log(`プレビューのサーバーを起動できない（${error.message}）`));
    if (child.pid) {
      writeFileSync(pidFile, String(child.pid));
      child.unref();
      log(`プレビューのサーバーを起動した: ${target}（出力は ~/.knowvel/server.log）`);
    }
  } finally {
    release(serveLock);
  }
}

async function serve() {
  const delegate = join(current, 'serve.mjs');
  if (existsSync(delegate)) {
    try {
      const mod = await import(pathToFileURL(delegate).href);
      await mod.default({ workspace, base, log, isOurServer, acquire, release });
      return;
    } catch (error) {
      log(`serve.mjs が失敗したため、組み込みの起動を使う（${error.message}）`);
    }
  }
  await builtinServe();
}

try {
  mkdirSync(base, { recursive: true });
  if (phase === 'serve') await serve();
  else await startAndRun();
} catch (error) {
  log(`エラー（起動は続ける）: ${error.message}`);
}
process.exitCode = 0;
