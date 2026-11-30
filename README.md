# 配信の試験（テンプレート）

<!-- codespaces-button:start -->
> [!IMPORTANT]
> **準備中です。** リポジトリを作成してから1分ほどたったら、このページを再読み込みしてください。ここに「Open in GitHub Codespaces」ボタンが表示されます。
<!-- codespaces-button:end -->

授業で使う開発環境（GitHub Codespaces）です。はじめ方は、配布された手順書を見てください。

## ファイル

| ファイル | 内容 |
| --- | --- |
| `index.html` | プレビューに表示されるページ。授業では、Claude Codeに指示してこのページを作り変えていきます |
| `START.md` | Codespaceを開いたときに表示される案内とキーの確認結果。Codespaceを開くたびに自動で作り直されます |

## 試験の内容

Knowvel から設定・教材・サーバーを後から届ける仕組みの試験です。`.devcontainer/knowvel.sh` が、起動・接続のたびに `asuparabacon100/handson-delivery-trial` を git で取ってきて、その `run.sh` を実行します。
