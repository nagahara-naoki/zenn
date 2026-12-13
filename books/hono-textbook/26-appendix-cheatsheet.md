---
title: "やりたいことから引くHonoの使い方"
---

エラーや予想外の応答が出たときは、最初の表で症状に近い行を探してください。たとえば、さっき作ったメモが見つからないときは、`Map` を作り直していないかを確認します。右端の章番号から詳しい手順をたどれます。

関数名を調べるには「目的からAPIを選ぶ」を、`import` の書き方を調べるには「パッケージと読み込み元」を使ってください。

## 症状から調べる

| 起きていること | 最初に見るところ | 関連する章 |
| --- | --- | --- |
| CLIで `ok: true` なのに404になる | `data.status` と、`routes` に出るパスとメソッド | 第1・24章 |
| `/memos/recent` がIDとして読まれる | 固定パスと `/:id` の登録順 | 第3章 |
| `?q=` が初期値に置き換わる | `q` が空文字か未指定か。既定値を設定する条件 | 第4章 |
| ログが予想と逆の順で出る | `await next()` より前と後の処理 | 第5章 |
| 正しいJSONを送ったのに400になる | `Content-Type` と `error.code` | 第6・7章 |
| 作成したはずのメモが消えた | `Map` を作り直していないか。同じアプリに送っているか | 第8・9・24章 |
| 子ルートを追加したのにRPCで見えない | `route()` の戻り値から型を取っているか | 第10・18章 |
| D1の型やテーブルが見つからない | `pnpm types` と `applyD1Migrations` の実行 | 第12章 |
| 次のページに同じメモが出る | 並び順とカーソルの比較に同じ列を使っているか | 第13章 |
| 有効なトークンでも401になる | 署名、発行元、宛先、有効期限、`sub` の形式 | 第14章 |
| 別の人のメモが一覧に出る | 一覧と検索の両方に所有者の条件があるか | 第15・16章 |
| 400の応答になったが画面がエラーを読めない | `error` 自体が文字列か、`error.code` があるか | 第17・19章 |
| JSONを読むときに型エラーが出る | 応答側はステータスの分岐、入力側は検証の有無 | 第18・25章 |
| SSEを読むテストが終わらない | サーバーは接続を閉じるか。テストは最後まで待っていないか | 第21章 |
| JSXを表示できてもボタンが動かない | ブラウザ用のコードを読み込み、`render` を呼んでいるか | 第22・23章 |

## 目的からAPIを選ぶ

### ルートを登録する

| 目的 | 書き方 | 章 |
| --- | --- | --- |
| メモを1件取得する | `app.get('/memos/:id', handler)` | 第3章 |
| 複数のメソッドを同じ関数で扱う | `app.on(['GET', 'POST'], '/memos', handler)` | 第3章 |
| 共通処理を挟む | `app.use('/memos/*', middleware)` | 第5章 |
| ルートがないときの応答を決める | `app.notFound(handler)` | 第7章 |
| 例外から応答を作る | `app.onError(handler)` | 第7章 |
| ルートの先頭に `/api` を付ける | `new Hono().basePath('/api')` | 第10章 |
| 子アプリを取り込む | `app.route('/memos', memos)` | 第10章 |
| 検証と処理を配列で渡す | `factory.createHandlers(validator, handler)` の結果を `...` で展開 | 第10章 |
| 入力と出力を検証する | `defineHandler({ json, response })(handler)` | 第17章 |

子アプリのルートをすべて登録してから、親で `app.route()` を呼びます。第10章では親の `basePath` も加わるので、一覧のパスは `/api/memos` です。

### リクエストから値を読む

| 取り出す値 | 書き方 | 例・注意点 |
| --- | --- | --- |
| パスのID | `c.req.param('id')` | `/memos/42` の `'42'` は文字列 |
| 検索語 | `c.req.query('q')` | 未指定なら `undefined` |
| 複数のタグ | `c.req.queries('tag')` | `?tag=a&tag=b` なら `['a', 'b']` |
| ヘッダー | `c.req.header('Content-Type')` | 送られない場合もある |
| JSON | `await c.req.json()` | v5では既定の型が `unknown` |
| テキスト | `await c.req.text()` | 解析する前の文字列を読む |
| フォーム | `await c.req.parseBody()` | ファイルも届く場合は値の型を確認する |
| 検証済みのJSON | `c.req.valid('json')` | 先に対応するバリデーターを登録する |
| 検証済みのクエリ | `c.req.valid('query')` | 第13章では `limit` を数値に変換する |
| リクエスト内の共有値 | `c.set('repo', repo)`、`c.var.repo` | ミドルウェアから後の処理へ渡す |
| WorkersのD1 | `c.env.DB` | `wrangler.jsonc` で宣言したバインディング |

### 応答を作る

| 返したいもの | 書き方 | 確認する値 |
| --- | --- | --- |
| 作成したメモ | `return c.json(memo, 201)` | ステータスと `id` |
| 文字列 | `return c.text('ok')` | `text/plain` |
| HTML | `return c.html(<Page />)` | `text/html` |
| 共通レイアウト付きの画面 | `return c.render(<MemoList items={items} />)` | `jsxRenderer()` を先に登録 |
| 別のURLへの転送 | `return c.redirect('/memos', 303)` | `Location` ヘッダー |
| 本文なし | `return c.body(null, 204)` | `await response.text()` が空文字 |
| イベント | `return streamSSE(c, callback)` | `text/event-stream` |

`c.header('Cache-Control', 'no-store')` でヘッダーを設定した後は、ハンドラーから応答を返します。`c.status(201)` だけを呼んでも本文は作られません。

## パッケージと読み込み元

アプリを作る `Hono` クラスは `import { Hono } from 'hono'` で読み込みます。次の表の `InferRequestType` や `JwtVariables` など、型として使うものは `import type` で読み込めます。

### Hono本体のミドルウェアとヘルパー

`hono/` から始まるものはHono本体の一部です。表には本編と同じ場面で使える関連機能も含めています。

| 機能 | 読み込み元 | 主なエクスポート | 関連する章 |
|---|---|---|---|
| リクエストログ | `hono/logger` | `logger` | 第5章 |
| リクエストID | `hono/request-id` | `requestId`, `RequestIdVariables` | 第5章 |
| 処理時間計測 | `hono/timing` | `timing`, `startTime`, `endTime` | 第5章 |
| ETag / タイムアウト | `hono/etag` / `hono/timeout` | `etag` / `timeout` | 第5章 |
| CORS | `hono/cors` | `cors` | 第15章 |
| セキュリティヘッダー | `hono/secure-headers` | `secureHeaders` | 第15章 |
| ボディサイズ制限 | `hono/body-limit` | `bodyLimit` | 第15章 |
| CSRF 保護（Cookie 認証時） | `hono/csrf` | `csrf` | 第15章 |
| Cookie 操作 | `hono/cookie` | `getCookie`、`setCookie`、`getSignedCookie`、`setSignedCookie` | 第25章 |
| 低レベルバリデーション | `hono/validator` | `validator` | 第6章 |
| HTTP 例外 | `hono/http-exception` | `HTTPException` | 第7章 |
| ミドルウェアとルートの分割 | `hono/factory` | `createFactory`, `createMiddleware` | 第5・10章 |
| ハンドラー（実験的） | `hono/handler` | `defineHandler`, `defineMiddleware`, `composeHandlers` | 第17章 |
| JWTの操作 | `hono/jwt` | `sign`, `verify`, `decode`, `jwt`, `JwtVariables` | 第14章 |
| RPC クライアント | `hono/client` | `hc`, `InferRequestType`, `InferResponseType` | 第18章 |
| テストクライアント | `hono/testing` | `testClient` | 第9章 |
| 環境変数・ランタイム判定 | `hono/adapter` | `env`, `getRuntimeKey` | 第20章 |
| ストリーミング | `hono/streaming` | `stream`、`streamText`、`streamSSE` | 第21章 |
| 共通レイアウト | `hono/jsx-renderer` | `jsxRenderer` | 第22章 |
| HTMLを順に返す | `hono/jsx/streaming` | `Suspense`、`renderToReadableStream` | 第22章 |
| ブラウザへの描画 | `hono/jsx/dom` | `render` | 第23章 |
| Signals（実験的） | `hono/jsx/signal` | `signal`、`computed`、`effect`、`batch`、`untracked` | 第23章 |
| ルート情報 | `hono/route` | `routePath`、`matchedRoutes` | 第25章 |
| 別の処理を組み込む | `hono/mount` | `mount` | 第25章 |

`decode()` でトークンの中身を読めても、署名や有効期限が正しいかどうかは分かりません。第14章では `jwt()` で検証してから `sub` を確認します。ルートの外で検証するには `verify()` も使えます。

### 個別にインストールするパッケージ

| パッケージ | 本書での用途 | 章 |
| --- | --- | --- |
| `@hono/cli` | ルートの表示、リクエストの実行、応答の比較 | 第1・24章 |
| `zod`、`@hono/zod-validator` | 入力規則の定義、Honoへの登録 | 第6章 |
| `vitest` | 通常のテストと実習の実行 | 第9章 |
| `wrangler` | Workersの設定から型を生成する | 第12章 |
| `@cloudflare/vitest-plugin` | Workersのテスト環境とD1マイグレーションの準備 | 第12・16章 |
| `@hono/zod-openapi` | ルートの定義とOpenAPI文書の生成 | 第19章 |
| `@hono/node-server` | Node.jsでHTTP接続を受け付ける | 第20章 |
| `tsx` | JSXを含むサーバー側のコードを動かす | 第21・22章 |
| `vite` | ブラウザ用のサンプルを起動、ビルドする | 第23章 |

`cloudflare:workers` と `cloudflare:test` はWorkersのテスト環境で使います。対象のテストは `pnpm workers` で実行できます。v5でHono本体から分かれた実行環境別パッケージの対応表は第25章にあります。

## HTTPステータスから処理をたどる

| ステータス | メモAPIでの意味 | 次に見るところ |
| --- | --- | --- |
| 200 OK | 一覧、詳細、更新に成功 | 空の一覧も200。`items` の配列を確認 |
| 201 Created | メモの作成に成功 | 本文の `id` を次のリクエストへ |
| 204 No Content | 削除に成功 | 本文をJSONとして解析しない |
| 400 Bad Request | 送った内容に問題がある | `BAD_REQUEST` と `INVALID_TITLE` の違いを調べる |
| 401 Unauthorized | 本人を確認できない | 認証ヘッダー、期限、検証条件 |
| 403 Forbidden | 操作を許可しない | 対象が存在することを知らせてもよい場合の選択肢 |
| 404 Not Found | ルートまたはメモが見つからない | 第15章では他人のメモも同じ404 |
| 409 Conflict | 同じ利用者が同名のメモを持っている | 作成と改名の両方で重複を調べる |
| 413 Content Too Large | 設定した本文サイズの上限を超えた | タイトルの長さと本文全体のバイト数を区別する |
| 500 Internal Server Error | 予期しない障害や出力の検証失敗 | サーバー側の記録とテストで原因を探す |

## サンプルを動かすコマンド

[サンプル一式](https://github.com/nagahara-naoki/zenn/tree/main/examples/hono-v5)の `examples/hono-v5` で実行します。第1章の環境で最初に `pnpm install --frozen-lockfile` を済ませます。

| やりたいこと | コマンド |
| --- | --- |
| 最初のJSONを見る | `pnpm exec hono request /health` |
| 分割したルートを見る | `pnpm exec hono routes src/routes.ts` |
| CRUDをまとめて試す | `pnpm exec hono batch flow.jsonl src/crud.ts` |
| 通常のテストを実行する | `pnpm test` |
| Workersの型を生成して型検査する | `pnpm types` の後に `pnpm check` |
| ローカルのWorkersでテストする | `pnpm workers` |
| 2人のメモを使うテストに絞る | `pnpm workers -t 'AとBのメモ'` |
| OpenAPI文書を見る | `pnpm exec hono request /openapi.json src/openapi.ts` |
| HTTPサーバーを起動する | `node src/node.ts`。ポート3000の `/health` |
| 通知とHTMLの例を開く | `pnpm exec tsx src/browser.ts`。ポート3001の `/watch` と `/memos` |
| 入力欄とプレビューを開く | `pnpm ui`。ターミナルに表示されたURL |
| v5の移行例を確かめる | `pnpm exec vitest run test/migration.test.ts` |

サーバーを起動するコマンドは、確認が済んだらCtrl+Cで終了します。変更前後を比べる `snapshot`、`batch`、`diff` の使い分けは第24章にまとめました。

## 混同しやすい用語

| 用語 | メモAPIでの違い |
| --- | --- |
| ルートとハンドラー | `GET /memos` と処理の対応がルート。実際に一覧を返す関数がハンドラー |
| Contextとミドルウェア | `Context` は1回のリクエストで使う情報と操作をまとめたもの。ミドルウェアは後続の処理を呼ぶ前後に共通処理を行う |
| BindingsとVariables | `c.env` は実行環境から受け取る値。`c.var` はリクエストの処理中にアプリが設定した値 |
| サービスとリポジトリ | サービスは何件取得して次ページを判断するかを決める。リポジトリはその件数をどう読み出すかを受け持つ |
| マイグレーションとプリペアドステートメント | 前者はテーブル定義などの変更。後者はSQLの構造を先に準備し、検索語などの値を後から渡す仕組み |
| オフセットとカーソル | 先頭から何件飛ばすかを指定するのがオフセット。どのメモの続きかを指定するのがカーソル |
| 認証と認可 | 認証で利用者を確かめ、認可でその利用者が対象のメモを操作してよいかを判断する |
| RPCとOpenAPI | 本書のRPCはクライアントとTypeScriptの型を共有する。OpenAPIは別の言語からも読める文書でHTTPの仕様を渡す |
| SSRとブラウザでの描画 | SSRではサーバーでHTMLを作る。入力に合わせて表示を変える処理はブラウザで動かす |
| Signalと計算結果 | `signal()` には入力中の値を持たせる。`computed()` はその値から残り文字数などを求める |

作ったAPIの動作を確かめるには、第9章の「削除したメモはもう読めないか」と第16章の「2人で使ってもメモが混ざらないか」が使えます。どちらもリクエストの後でメモを読み直し、保存した内容を調べる実習です。

手元の結果と本文が異なるときは、[サンプルのREADME](https://github.com/nagahara-naoki/zenn/tree/main/examples/hono-v5#readme)でファイルとバージョンを確認してください。

質問するときは、章番号、使ったファイル、実行したコマンドに加えて、予想した結果と実際の結果を書き添えると、どこで違いが出たかを伝えやすくなります。トークンや秘密鍵は載せないでください。
