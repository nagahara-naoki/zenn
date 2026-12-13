---
title: "Hono CLIで変更前後の応答を比べる"
---

メモの削除処理を直した後、一覧を取得して200が返っても、削除したメモをまだ読めるかもしれません。削除後に同じIDを指定して、404が返るところまで確かめましょう。

そこで、第9章でテストした一連の操作をHono CLIから実行します。後半では第1章の `'ok'` を `'ready'` に書き換え、ステータスが変わらなくても本文の違いを検出できるか確かめます。

## アプリとルートの確認

第1章の[サンプル](https://github.com/nagahara-naoki/zenn/tree/main/examples/hono-v5#readme)には複数のアプリがあります。ここでは `@hono/cli` 1.0.0に、調べたいファイルを明示します。

```sh
pnpm exec hono routes src/crud.ts
pnpm exec hono request /memos src/crud.ts
```

`routes` では `/memos` にGETとPOST、`/memos/:id` にGET、PATCH、DELETEが登録されていることを確認できます。`request` で最初の一覧を見ると `items` は空です。

続いて、`POST` でメモを作り、表示されたIDを別の `request` コマンドで指定しても、作ったメモは見つかりません。`src/crud.ts` はアプリを作るたびに新しい `Map` を用意するので、コマンドを起動し直すと保存先が空になるからです。

## `batch` で同じメモを作成から削除まで追う

```sh
pnpm exec hono batch flow.jsonl src/crud.ts
```

`flow.jsonl` には1行に1個ずつJSONを書きます。ファイル全体を角括弧で囲む必要はありません。

```text:flow.jsonl
{"method":"POST","path":"/memos","body":{"title":"  "},"expect":{"status":400}}
{"method":"POST","path":"/memos","body":{"title":"買い物"},"save":{"id":".id"},"expect":{"status":201}}
{"path":"/memos/{{id}}","expect":{"status":200}}
{"method":"DELETE","path":"/memos/{{id}}","expect":{"status":204}}
{"path":"/memos/{{id}}","expect":{"status":404}}
```

`batch` は同じアプリに対してこれらのリクエストを順に実行します。出力が長いので、最初は末尾の `data.summary` を探します。

```json
{ "total": 5, "passed": 5, "failed": 0 }
```

最初のリクエストには400、最後には404が返ります。それでも5件すべてが成功するのは、`expect` で指定したステータスと実際の応答が一致するからです。

| 行 | 送るもの | 期待する結果 | 次に使う情報 |
| --- | --- | --- | --- |
| 1 | 空白だけのタイトル | 400 | 不正な入力が拒否された |
| 2 | 「買い物」 | 201 | 本文の `id` を保存 |
| 3 | 保存したIDでGET | 200 | 削除前には読めた |
| 4 | 同じIDでDELETE | 204 | 本文を返さずに削除した |
| 5 | 同じIDで再度GET | 404 | 削除後には読めない |

2行目の `save` は応答のJSONから値を取り出します。`"id":".id"` の左側が後で使う名前、右側が応答の中の位置です。次の行から `{{id}}` と書けば、毎回変わるUUIDをファイルに書き込まずに同じメモを指定できます。

`expect` を省略すると通常は2xxと3xxが成功になるので、400や404を期待する行にはステータスを明記してください。

### 404の理由を `expect.body` で確かめる

試しに5行目のパスを `/memo/{{id}}` に変えます。`memos` の末尾の `s` が抜けていても、404が返るので検査は成功してしまいます。

第7章では、ルートがない場合と、メモがない場合のエラーコードを分けました。そこで5行目を次の1行に変更します。

```text
{"path":"/memos/{{id}}","expect":{"status":404,"body":{"error":{"code":"MEMO_NOT_FOUND"}}}}
```

この指定なら、メモが見つからない場合とルートがない場合を区別できます。`expect.body` が比べるのは指定した項目だけです。想定外の項目が増えたことも検出したいときは、第16章のようにテストでオブジェクト全体を比較します。

## `snapshot` で変更前の応答を保存する

ここからは `src/index.ts` を使います。`status: 'ok'` になっているか確認してください。`before.jsonl` というファイルがすでにある場合は、上書きを防ぐため、以下のコマンドでは別の未使用の名前を指定します。

```sh
pnpm exec hono snapshot src/index.ts > before.jsonl
pnpm exec hono batch before.jsonl src/index.ts
```

`snapshot` は現在の応答を、`batch` で読める形式で標準出力へ書き出します。ファイルに保存しているのはシェルの `>` です。`before.jsonl` を開くと、次の2行があります。

```text
{"path":"/health","expect":{"status":200,"body":{"status":"ok"}}}
{"path":"/__no_such_path__","expect":{"status":404,"body":"404 Not Found"}}
```

2行目ではどのルートにも一致しないときの応答を調べます。変更前なら2件とも成功します。

### 本文だけを変更して比較する

`src/index.ts` の `'ok'` を `'ready'` に変更します。今度は `snapshot` を取り直さず、2行目のコマンドだけを実行します。

```sh
pnpm exec hono batch before.jsonl src/index.ts
```

`data.steps` の最初の結果を確認します。

```text
body.status: expected "ok", got "ready"
```

HTTPのステータスは200ですが、`data.summary.failed` は1です。CLIの出力で外側の `ok` が `true` でも、個々のリクエストが期待どおりだったとは限りません。どのリクエストで何が違ったかは `pass` と `diff` で確認できます。

`'ok'` に戻し、同じ `batch` で2件が成功すれば練習は完了です。変更すること自体が目的なら、利用者への影響を確認してから期待値を更新します。

## `diff` でGitの変更前後を比べる

Gitで管理されているアプリなら、作業中の状態と既定の `HEAD` を比べる方法もあります。先ほどの `before.jsonl` は使いません。サンプルをZIPで入手した場合は、ここまでの `snapshot` と `batch` で同じ変更を調べられます。

```sh
pnpm exec hono diff
pnpm exec hono diff --base main
```

`diff` は一時的な作業ツリーで両方のアプリを動かします。`changed` は応答が変わったルート、`added` と `removed` は追加、削除されたルートです。

`request` のようにコマンドの末尾でファイルを指定することはできません。本書のように複数のアプリがある場合は、`batch` を使うと調べたいファイルを指定できます。

`snapshot` と `diff` が調べるのは、具体的なURLを組み立てられるGETと未登録のパスの応答です。リンクやJSONからパラメーターの値を取得できないGETや、POSTからDELETEまでの一連の操作は自動では確認できません。`snapshot src/crud.ts` の出力に `expect` のない行が並ぶのはこのためです。

また、`diff` は変更前後で `node_modules` を共有します。第25章のように依存パッケージを更新する場合は、更新する前にその環境でテスト結果を保存し、更新後にも同じ手順を実行します。

## レビューを頼むときの手順

レビューを頼む相手やコーディングエージェントに伝えるなら、作業する場所、動かすファイル、何を期待するかをそろえます。たとえば、プロジェクトの `AGENTS.md` に次のように書けます。

```md
メモAPIのサンプルは examples/hono-v5 で実行する。
src/crud.ts を変更したら次の2つを確認する。

- pnpm exec hono batch flow.jsonl src/crud.ts の failed が0件になる。
- pnpm test で、削除後に同じIDを読むと MEMO_NOT_FOUND が返る。

認証や保存先を変更したら pnpm types と pnpm workers も実行する。
```

[Honoの公式スキル](https://github.com/honojs/skills)にはAPIを調べたりCLIで動作を確認したりする手順があります。実行するファイルや削除後に期待する応答はアプリごとに異なるので、上の例のように書いておくと、人もエージェントも同じ手順で確認できます。

クリック後の変化はHTTPの応答だけでは確かめられません。CLIには `happy-dom` を別途使う `browse` もあります。本書のサンプルには含めていないので、第23章の入力とプレビューはブラウザで確認してください。

### 練習　更新した内容も確認する

`flow.jsonl` の3行目と4行目の間に、タイトルを「牛乳」に変えてから読み直す2行を追加してみましょう。

:::details 解答

```text
{"method":"PATCH","path":"/memos/{{id}}","body":{"title":"牛乳"},"expect":{"status":200}}
{"path":"/memos/{{id}}","expect":{"status":200,"body":{"title":"牛乳"}}}
```

再実行して `passed` が7になることを確認します。元の5件を使うときは追加した2行を外します。更新の応答が正しくても、保存に反映されていなければ次のGETで失敗します。

:::

[Hono CLIのコマンドと出力形式](https://hono.dev/docs/agents/cli)
