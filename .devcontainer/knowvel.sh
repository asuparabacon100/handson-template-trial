#!/usr/bin/env bash
# Knowvel から届く設定・教材・サーバーを取り込む入口。テンプレートで固定され、後から変えられない。
# 配信のリポジトリを ~/.knowvel/src に git で取ってきて（取れなければ前に取ったまま）、その run.sh を実行するだけ。
# 何をするかは、配信のリポジトリの run.sh に書く（中で node などを呼んでもよい）。
#
#   bash .devcontainer/knowvel.sh start   … postStartCommand（起動のたび）
#   bash .devcontainer/knowvel.sh attach  … postAttachCommand（接続のたび）
#   授業中に急いで取り込ませたいときも、ターミナルで bash .devcontainer/knowvel.sh start を実行する。
#   今の版は git -C ~/.knowvel/src log -1 で確かめられる。
#
# 何が起きても、Codespace の起動は止めない（時間の上限つきで、必ず終了コード0で終わる）。

REPO="https://github.com/asuparabacon100/handson-delivery-trial.git"
BRANCH="main"
SRC="$HOME/.knowvel/src"
WORKSPACE="$(cd "$(dirname "$0")/.." && pwd)"

# 公開リポジトリなので認証は使わない（認証の画面やトークンを待って止まらないように）
export GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=true SSH_ASKPASS=true
g() { timeout 20 git -c credential.helper= -c core.askPass=true "$@"; }

# 表示先が閉じられていても（ターミナルを閉じたなど）、止まらずに最後まで進める
trap '' PIPE

mkdir -p "$HOME/.knowvel"

# 前に取ったものが壊れていたら、取り直す
if [ -d "$SRC" ] && ! git -C "$SRC" rev-parse -q --verify HEAD >/dev/null 2>&1; then
  rm -rf "${SRC:?}"
fi

if [ -d "$SRC/.git" ]; then
  # 最新にそろえる。取れなければ前のまま
  if g -C "$SRC" fetch -q --depth 1 origin "$BRANCH" && git -C "$SRC" reset -q --hard FETCH_HEAD; then
    echo "[knowvel] 取り込んだ"
  else
    echo "[knowvel] 取り込めなかったため、前の版で続ける"
  fi
else
  # 初めて取る。別の場所に取ってから置く（途中で止まっても半端なものが残らないように）
  tmp="$(mktemp -d "$HOME/.knowvel/clone.XXXXXX")"
  if g clone -q --depth 1 --branch "$BRANCH" "$REPO" "$tmp/src" && mv -T "$tmp/src" "$SRC" 2>/dev/null; then
    echo "[knowvel] 取り込んだ"
  else
    echo "[knowvel] 取り込めなかった"
  fi
  rm -rf "${tmp:?}"
fi

echo "[knowvel] 版: $(git -C "$SRC" log -1 --format='%h %s' 2>/dev/null || echo なし)"

if [ -f "$SRC/run.sh" ]; then
  KNOWVEL_WORKSPACE="$WORKSPACE" KNOWVEL_HOME="$HOME/.knowvel" timeout 120 bash "$SRC/run.sh" "${1:-start}" \
    || echo "[knowvel] run.sh が正常に終わらなかった"
fi
exit 0
