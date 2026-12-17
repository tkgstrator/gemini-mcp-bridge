<p align="center"><img src="page/icon.png" width="80" alt="Gemini MCP Bridge"></p>

# Gemini MCP Bridge · Twinport

[English](README.md) · **日本語** · [上流版の説明（简体中文）](README.zh-CN.md)

[![CI](https://github.com/tkgstrator/gemini-mcp-bridge/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/tkgstrator/gemini-mcp-bridge/actions/workflows/ci.yml)

Mac上のMCPクライアントやOpenAI互換クライアントからGemini Webを使えます。[DaBinBinah氏のGemini MCP Bridge](https://github.com/DaBinBinah/gemini-mcp-bridge)に、DockerゲートウェイとBunワーカーを追加したフォークです。ワーカーが専用プロファイルでChromeを起動するので、普段使うブラウザは閉じておけます。

このページではTwinportと組み合わせる手順を説明します。[従来のMagpieプラグイン](README.zh-CN.md)も初期設定でポート14328を使うため、同じポートでの同時起動は避けてください。

## Dockerでの配布

配布対象は `linux/amd64` と `linux/arm64` 向けのゲートウェイイメージです。現在のCIでは両方のビルドと起動を確認します。レジストリへの公開やmacOS用バイナリの配布は行いません。手元でイメージをビルドする場合は、リポジトリのルートで次のコマンドを実行します。

```sh
docker compose -f deploy/compose.yaml build bridge
```

イメージにはBunゲートウェイが入ります。Chromeとブラウザ操作用ワーカーはMac上で別途動作します。両方の接続方法は下の初回セットアップを参照してください。

## 動作の仕組み

| 構成要素 | 実行場所 | 役割 |
| --- | --- | --- |
| ゲートウェイ | Mac上のDocker | クライアント認証、リクエストの変換、ジョブ管理 |
| ワーカー | macOSのLaunchAgent | 依頼ごとにGemini Webの新規チャットを開き、完了後に作業用タブを閉じる |
| Twinport | 既存のDockerネットワーク | MCPの初期化とツール一覧の取得、従来のTaskの継続 |

利用中はMacにログインした状態でスリープを避けてください。ChromeはMac側で動作し、起動時にウィンドウが表示されることがあります。作業用タブを閉じた後もGeminiの会話履歴は残ります。

## macOSでの初回セットアップ

Docker Compose、Bun 1.4.5、Google Chrome、Python 3を準備します。既存のTwinportゲートウェイにDockerネットワーク `twinport_tunnel` から `mcp-gateway:8768` で接続できることが前提です。認証鍵の保存先が[compose.yaml](deploy/compose.yaml)の既定値と異なる場合は、環境変数 `TWINPORT_MCP_KEY_FILE` に鍵ファイルの絶対パスを設定してください。

リポジトリのルートで、**初回だけ**2つの鍵を作成します。更新時は既存の鍵を引き継ぎます。

```sh
umask 077
mkdir "$HOME/.config/twinport-bun" && (
  cd "$HOME/.config/twinport-bun" || exit
  openssl rand -hex 32 >api
  openssl rand -hex 32 >worker
)
```

```sh
docker compose -f deploy/compose.yaml up -d --build
python3 deploy/install-worker.py
```

起動した専用ChromeでGeminiにログインします。初回の確認が終わるまでタブを開いたままにしてください。

```sh
python3 deploy/check.py
```

`connected` と `signedIn` が両方とも `True` なら準備完了です。この確認では稼働状況、モデル名、MCPのツール一覧を取得します。Geminiへのメッセージ送信は行いません。更新、外部からの接続、切り戻しは[運用ガイド](deploy/README.md)を参照してください。

## クライアントから接続する

**OpenCode・T3 Code** を使う場合は、[opencode.example.json](deploy/opencode.example.json)の `gemini-bridge` をOpenCode 2の既存のプロバイダー設定に追加します。`{file:~/.config/twinport-bun/api}` で実行時に鍵を読み込みます。`opencode models --standalone` でモデルIDを確認できます。T3 Codeでは同じMac上のOpenCodeのプロバイダーを更新し、**OpenCode → Gemini Web Auto** を選択します。

**MCP（Gemini Bridge）** の接続先は `http://127.0.0.1:14328/mcp` です。既存のTwinportのBearer認証を使います。リバースプロキシを使う場合は `/agy` をこの接続先に転送し、他の経路は非公開にしてください。

| ツール | 使い方 |
| --- | --- |
| `gemini_web_status` | ワーカーとの接続、入力欄の準備状態、処理中かどうかを確認 |
| `gemini_web_start` | `prompt` と新しいUUIDの `requestId` を送信。必要に応じて `model` も指定 |
| `gemini_web_get` | 同じ `requestId` で進行状況と結果を取得 |
| `twinport_*` | 従来のChrome拡張を使って既存のTaskを継続 |

**ローカルAPI** は `http://127.0.0.1:14328/v1` に専用のAPIキーで接続します。`/v1/models`、`/v1/chat/completions`、`/v1/responses`、`/v1/messages` に対応しています。モデルIDは `gemini-web-auto`、`gemini-4-hydrogen`、`gemini-4-neon`、`gemini-4-carbon` の4種類です。使えるモデルはGoogleアカウントによって異なります。

モデル指定時は選択を確認してから送信します。確認できなければストリーミング開始前に HTTP 400 と `model_unavailable` を返します。別モデルへの自動切り替えは行いません。

## 制限とトラブルシューティング

- 1件ずつ処理し、APIのリクエストは最大8件まで順番に待機します。切断時には待機中の依頼を取り消します。送信済みの依頼は取り消せません。テキストのみ対応し、システム指示・ツール定義・履歴を含む変換後の上限は128,000 UTF-16コード単位です。超過時は切り捨てず、HTTP 413を返します（リクエスト本体は最大1 MiB）。ストリーミング接続でも回答本文は生成完了後に届きます。
- ジョブの保持期間はメモリ上で30分です。再起動すると消えます。切断時は再送の前に同じIDで状態を確認し、Geminiの履歴も確認してください。
- `connected` が偽の場合はDockerとmacOSのログイン状態を確認します。`signedIn` が偽の場合は、専用プロファイルでGeminiの入力欄が表示されているか確認してください。この値は画面から判定しています。
- 非公式のブラウザ自動操作を利用します。プロンプトと含まれるコードはGoogleに送られます。利用条件やデータの取り扱いを確認し、認証情報を入力文に含めないでください。ブラウザのデバッグ用ポートは非公開にします。

## 開発とテスト

```sh
npm test
bun test deploy/service.test.mjs
python3 .github/check_docs.py
python3 .github/check_container.py
```

[CI](.github/workflows/ci.yml)では、Nodeのテスト、LinuxでのBunの検証、日英のドキュメントの整合性チェック、x86-64とARM64でのDockerイメージの動作確認を行います。テスト用の応答と一時的な鍵を使い、Googleアカウントでの動作確認は実機で別途行います。

[MITライセンス](LICENSE)
