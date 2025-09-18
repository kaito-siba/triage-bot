# Slack Triage Bot（Slack + GitHub + gpt-5-nano + MCP）仕様書

## 目的

Slackで受領した「調査依頼・雑タスク」を材料に、指定リポジトリを参照しつつ以下の**一次見立て**を自動生成する。

* 要約
* 対応方針
* 追加で必要な情報
* 注意点
* 予想所要時間（分）
* 予想優先度（P0/P1/P2/P3）
* 参照したリポジトリ内ファイルと理由

## スコープ

* 入力元: Slack（スラッシュコマンド／メッセージショートカット／メンション）
* 参照先: GitHub（MCP経由、読み取り）
* LLM: `gpt-5-nano`（OpenAI Responses API）
* ツール接続: **MCP Remote Server**（Slack MCP / GitHub MCP）
* 既定検索チャンネル: **「Botが呼ばれたチャンネル」**。オプションで追加チャンネル指定可
* 出力: SlackスレッドにBlock Kit、TickTick（任意）へタスク化

非スコープ

* 破壊的操作（GitHubへの書き込み、チャンネル設定変更等）
* 長時間ジョブ／バッチ（夜間バッチ等は将来拡張）

---

## 全体アーキテクチャ

```
[Slack] --(Slash/Shortcut/Mention)--> [HTTP Entrypoint]
   |                                     |
   | response_url(遅延返信)               | Responses.create(model=gpt-5-nano,
   v                                     |   tools=[MCP:Slack, MCP:GitHub],
[User] <------------------------------ [LLM Orchestrator]
                                         |        |        \
                                         |        |         \ (MCP tool calls)
                                         |   [Slack MCP]   [GitHub MCP]
                                         |        |             |
                                         v        v             v
                                   Slack検索   Slack履歴     GH参照
```

* Slackの**3秒ACK**後、`response_url`で後送する設計（最大5回、30分有効）。([Slack Developer Docs][1])
* Slack MCPは**HTTPトランスポート** `/mcp` を公開、`slack_search_messages` 等のツールを提供。([GitHub][2])
* GitHub MCPは**公式サーバ**（Remote も Local も可）。**read-only**や**toolsets**で機能を制御。([GitHub][3])
* OpenAI **Responses API**で**MCPツール**をそのまま添付可能。**Structured Outputs**でJSONスキーマ準拠の出力を強制。([OpenAI Cookbook][4])

---

## ユースケース

1. メッセージショートカット
   ユーザーが任意メッセージを右クリック→「Triage」。元メッセージ文脈を保持して処理。([Slack Developer Docs][5])

2. スラッシュコマンド
   `/triage repo=owner/name ref=main [任意: extra_channels=C123,C456] [依頼文...]`
   3秒ACK後、Slack MCPとGitHub MCPを叩いて一次見立てを返却。([Slack Developer Docs][1])

3. メンション
   `@triage` で起動。直近スレッドの内容と呼び出し元チャンネルを既定に検索。

---

## 要求仕様

### 入力

* **Slackイベント**: slash command、message shortcut、app\_mention
* **パラメータ**

  * `repo`（必須）: `owner/name`
  * `ref`（任意）: 省略時はデフォルトブランチ
  * `extra_channels`（任意）: 追加で検索するチャンネルID配列（例: `C0123,C0456`）
  * `task_text`（任意）: 依頼文。ショートカット時は元メッセージを優先

### 参照

* **Slack MCP**（Ubie製）

  * ツール例: `slack_search_messages`, `slack_get_channel_history`, `slack_get_thread_replies` ほか
  * **環境変数**: `SLACK_BOT_TOKEN`, `SLACK_USER_TOKEN`, `SLACK_SAFE_SEARCH`
  * **HTTPトランスポート**: `-port 3000` で `/mcp` エンドポイントを提供。([GitHub][2])
* **GitHub MCP（公式）**

  * Remote: `https://api.githubcopilot.com/mcp/`（PAT または OAuth）
  * Local: `ghcr.io/github/github-mcp-server`（Docker）
  * **read-only** / **toolsets** / **dynamic-toolsets** を環境変数で調整可能。([GitHub][3])

### 処理

* **Slackデフォルト検索対象**: 呼び出し元チャンネル（IDはSlackイベントから取得）。
* **追加チャンネル**: `extra_channels`で追加入力がある場合に検索対象へ含める（順番は既定→追加）。
* **GitHub参照**: 当該 `repo@ref` のファイルをMCP経由で取得。
* **LLM**: `gpt-5-nano`（Responses API）＋**MCPツール**。

  * MCPツールの**allowed\_tools**を指定して選択肢を絞り、トークンと時間を削減。([OpenAI Cookbook][4])
  * **Structured Outputs**でJSONを厳格化。([OpenAI][6])

### 出力（固定スキーマ）

```json
{
  "summary": "string",
  "approach": "string",
  "missing": ["string"],
  "cautions": ["string"],
  "estimateMinutes": 15,
  "priority": "P0|P1|P2|P3",
  "rationale": "string",
  "repoRefs": [{"path":"string","reason":"string"}]
}
```

### レスポンス（Slack）

* スレッドへBlock Kitで整形して投稿
* アクションボタン「TickTickへ送る」（任意）。タスク作成APIは別途トークン設定（参考: TickTick Open API）。([GitHub Docs][7])

---

## APIコントラクト（LLM呼び出し）

### Responses API リクエスト例（TypeScript）

```ts
import OpenAI from "openai";
const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY! });

const schema = {/* 上記JSONスキーマ */};

const res = await client.responses.create({
  model: "gpt-5-nano",
  tools: [
    // Slack MCP（HTTP）
    {
      type: "mcp",
      server_label: "slack",
      server_url: process.env.SLACK_MCP_URL!, // 例: https://slack-mcp.example.com/mcp
      require_approval: "never",
      headers: { Authorization: `Bearer ${process.env.SLACK_MCP_AUTH!}` } // 必要なら
    },
    // GitHub MCP（Remote または Local）
    {
      type: "mcp",
      server_label: "github",
      server_url: process.env.GITHUB_MCP_URL!, // 例: https://api.githubcopilot.com/mcp/
      require_approval: "always",
      headers: { Authorization: `Bearer ${process.env.GITHUB_MCP_PAT!}` }
    }
  ],
  // パフォーマンス最適化: 許可するツールを限定
  allowed_tools: [
    "slack_search_messages",
    "slack_get_channel_history",
    "slack_get_thread_replies",
    "repos_read_file", "repos_list_files", "pull_requests_get", "issues_get"
  ],
  input: [
    {
      role: "system",
      content: [
        "あなたはトリアージBot。出力は指定JSONのみ。",
        "Slack検索は既定で in_channel=<DEFAULT_CHANNEL> を優先。必要なら extra_channels も巡回。",
        "GitHubは repo=<OWNER/NAME> ref=<REF> を参照。"
      ].join("\n")
    },
    {
      role: "user",
      content: JSON.stringify({
        default_channel: DEFAULT_CHANNEL,
        extra_channels: EXTRA_CHANNELS, // ["C0123","C0456"] など
        repo: "owner/name",
        ref: "main",
        task_text: TASK_TEXT
      })
    }
  ],
  text: { format: { type: "json_schema", schema, strict: true } } // 構造化出力
});
```

* **MCPツール**はResponses APIでネイティブに利用可能（server\_url/headers/allowed\_tools 等）。([OpenAI Cookbook][4])
* **Structured Outputs**でスキーマ準拠を強制。([OpenAI][6])

---

## Slackインターフェース仕様

### スラッシュコマンド

* コマンド: `/triage`
* 引数: `repo=owner/name ref=branch extra_channels=C123,C456 text=...`
* 応答: 3秒以内にACK。詳細は`response_url`で後送（最大5回、30分有効）。([Slack Developer Docs][1])

### メッセージショートカット

* 名称: 「Triage」
* 仕様: **元メッセージの文脈を保持**して起動。([Slack Developer Docs][5])
* 入力モーダル: `repo` / `ref` / `extra_channels`（任意）

---

## セキュリティ・権限

### Slack MCP（Ubie）

* 環境変数:

  * `SLACK_BOT_TOKEN`（投稿等）
  * `SLACK_USER_TOKEN`（検索等で必要）
  * `SLACK_SAFE_SEARCH=true` で DM/私有を検索対象から除外。([GitHub][2])
* 運用:

  * 「検索はUserトークン」「投稿はBotトークン」で分離
  * HTTP公開時は**TLS必須**（後述のリバースプロキシで対応）

### GitHub MCP（公式）

* 認証: PAT（最小権限推奨）
* モード: `--read-only` を基本、必要時のみ `toolsets` で機能を限定/開放。([GitHub][3])
* 例: `GITHUB_TOOLSETS="repos,issues,pull_requests,context"` を環境変数で設定。([GitHub][3])

---

## プロンプト設計（要点）

* System側に**検索既定チャンネル**と**追加チャンネル**の扱いを明示
* 参照結果は**repoRefs**に「path と理由」を書かせる
* 迷ったときは\*\*質問（missing）\*\*に具体的な取得項目（例: 再現手順、期待値、ログ範囲）を列挙

---

## エラーハンドリング

* **MCP接続失敗**: Slackへ「手動確認にフォールバック」を即時返信。ログにMCPサーバURLとHTTPコードのみ（本文は落とす）
* **構造化出力失敗**: 同一スレッドで1回だけ再試行（`strict: true`維持）
* **権限不足**: Slackにチェックリスト（必要Token/Scope）を掲示
* **時間超過**: 解析が長引く場合は`response_url`で途中経過（要約＋想定完了時刻）を投下

---

## デプロイ

### 構成

* **Entrypoint**: 任意のHTTP（例: Cloudflare Workers, Fly.io, Render）。Slackイベント受け口。
* **Slack MCP**: Node製サーバを**Docker**で常駐。HTTP `/mcp` をTLSで公開。([GitHub][2])
* **GitHub MCP**: 公式サーバ（Remote推奨／Local Dockerでも可）。([GitHub][3])
* **Reverse Proxy**: Caddy/NginxでTLS終端

### Docker Compose 例（最小）

```yaml
version: "3.9"
services:
  slack-mcp:
    image: ghcr.io/ubie-oss/slack-mcp-server:latest
    environment:
      SLACK_BOT_TOKEN: ${SLACK_BOT_TOKEN}
      SLACK_USER_TOKEN: ${SLACK_USER_TOKEN}
      SLACK_SAFE_SEARCH: "true"
      NPM_CONFIG_//npm.pkg.github.com/:_authToken: ${GITHUB_PACKAGES_PAT}
    command: ["-port", "3000"]
    ports: ["3000:3000"]

  github-mcp:
    image: ghcr.io/github/github-mcp-server:latest
    environment:
      GITHUB_PERSONAL_ACCESS_TOKEN: ${GITHUB_MCP_PAT}
      GITHUB_READ_ONLY: "1"
      GITHUB_TOOLSETS: "repos,issues,pull_requests,context"
    # Remote(GitHubホスト)を使うならこのコンテナは不要

  proxy:
    image: caddy:latest
    ports: ["80:80","443:443"]
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
    depends_on: [slack-mcp]
```

`Caddyfile` 例

```
slack-mcp.example.com {
  reverse_proxy slack-mcp:3000
}
```

### 環境変数（例）

```
OPENAI_API_KEY=...
SLACK_SIGNING_SECRET=...
SLACK_BOT_TOKEN=xoxb-...
SLACK_USER_TOKEN=xoxp-...
SLACK_MCP_URL=https://slack-mcp.example.com/mcp
GITHUB_MCP_URL=https://api.githubcopilot.com/mcp/
GITHUB_MCP_PAT=ghp_...
```

### Slackアプリ設定

* スラッシュコマンド `/triage` をHTTPエンドポイントに向ける
* **3秒ACK**運用、`response_url` 後送を実装（最大5回/30分）。([Slack Developer Docs][1])
* メッセージショートカットを追加（元メッセージ文脈保持）。([Slack Developer Docs][5])

---

## テスト計画

### 単体

* Slack MCP: `slack_search_messages` フィルタ（`in_channel`, `after`, `from_user`）が期待通りにヒットするか。([GitHub][2])
* GitHub MCP: `repos_read_file` 等、read-onlyで書き込み系が露出しないこと。`toolsets` で機能限定。([GitHub][3])
* LLM出力: Structured Outputsの**必須キー**欠落時に再試行するか。([OpenAI][6])

### 結合

* 既定チャンネルのみでヒットした文章を要約し、`repoRefs` が空でも正常返却
* `extra_channels` 追加でヒットするパターン
* Private/DMが `SLACK_SAFE_SEARCH=true` で除外されること。([GitHub][2])

### 負荷

* 1日50件×30秒以内に一次見立て返却（MCP待ち＋LLM推論合計）
* Slackの`response_url`を**複数回**使った断続投稿（進捗→確定）の検証。([Slack Developer Docs][1])

---

## 運用・監視

* ログ: MCP呼び出し先URL・HTTPコード・ツール名・所要時間。**本文はPII対策として落とす**
* メトリクス: 1) 推論時間、2) MCP呼び出し回数、3) Structured Outputsエラー率、4) Slackエラー率
* アラート: MCP 5xx連続、推論>20s、Slack 429/5xx多発

---

## 将来拡張

* GitHub MCPの**dynamic-toolsets**で必要工具だけ動的に開放。([GitHub][3])
* バッチ向け: 夜間の「未回答依頼まとめ」生成（Responses Batchがある場合は移行）
* 追加MCP（社内Wiki、PagerDuty等）を**allowed\_tools**で段階導入

---

## 参考

* **Slack MCP Server（Ubie）**: ツール一覧、HTTP `/mcp`、`SLACK_SAFE_SEARCH` など。([GitHub][2])
* **GitHub MCP Server（公式）**: Remote/Local、`--read-only`、`GITHUB_TOOLSETS`。([GitHub][3])
* **Responses API × MCPツール**（OpenAI Cookbook/Agents SDK）: `allowed_tools`、ホステッドMCPツール。([OpenAI Cookbook][4])
* **Structured Outputs**（JSONスキーマ厳格化）。([OpenAI][6])
* **Slack**: スラッシュコマンド（3秒ACK、`response_url`遅延返信）、メッセージショートカット。([Slack Developer Docs][1])

---

これで「呼ばれたチャンネルを既定に検索」「チャンネル追加」「GitHub参照」「gpt-5-nanoで安く速い一次見立て」が揃った。
さあ配線しろ。配線は裏切らない。

[1]: https://docs.slack.dev/tools/java-slack-sdk/ja-jp/guides/slash-commands/?utm_source=chatgpt.com "スラッシュコマンド | Slack Developer Docs"
[2]: https://github.com/ubie-oss/slack-mcp-server "GitHub - ubie-oss/slack-mcp-server: A Slack MCP server"
[3]: https://github.com/github/github-mcp-server "GitHub - github/github-mcp-server: GitHub's official MCP Server"
[4]: https://cookbook.openai.com/examples/mcp/mcp_tool_guide?utm_source=chatgpt.com "Guide to Using the Responses API's MCP Tool"
[5]: https://docs.slack.dev/interactivity/implementing-shortcuts/?utm_source=chatgpt.com "Implementing shortcuts | Slack Developer Docs"
[6]: https://openai.com/ja-JP/index/introducing-structured-outputs-in-the-api/?utm_source=chatgpt.com "API に Structured Outputs を導入 - OpenAI"
[7]: https://docs.github.com/en/rest?utm_source=chatgpt.com "GitHub REST API documentation - GitHub Docs"
