# Honoの教科書　サンプル

Node.js 24.22.3 と pnpm 11.15.1 を使い、このディレクトリで実行します。Hono は 5.0.1 です。親の Zenn CLI とは別に依存関係を管理します。

```sh
pnpm install --frozen-lockfile
pnpm exec hono request /health
pnpm test
```

最初の応答は 200 で、本文は `{"status":"ok"}` です。次の表から任意の章を試せます。各リクエストのファイル指定はこのディレクトリからの相対パスです。

| 章 | 開くファイル | 確認方法 |
| --- | --- | --- |
| 1〜5 | src/index.ts、src/requests.ts | `pnpm exec hono request /trace src/requests.ts` |
| 6〜8 | src/validation.ts、src/errors.ts、src/crud.ts | `pnpm exec hono batch flow.jsonl src/crud.ts` |
| 9 | practice/09-start.ts → test/practice.test.ts | `pnpm exec vitest run test/practice.test.ts`。完成版は test/crud.test.ts |
| 10 | src/routes.ts、src/memos.ts | `pnpm exec hono routes src/routes.ts` |
| 11 | src/service.ts | `pnpm exec vitest run test/service.test.ts` |
| 12〜15 | workers/migrations、workers/repository.ts、workers/app.ts | 下記のローカルテスト |
| 16 | practice/16-start.ts → workers/practice.test.ts | `pnpm workers`。完成版は workers/memos.test.ts |
| 17〜19 | src/handler.ts、src/rpc.ts、src/openapi.ts | `pnpm exec vitest run test/examples.test.ts test/contract.test.ts` |
| 20 | src/node.ts | `node src/node.ts` で起動。別の端末で `curl -i http://127.0.0.1:3000/health`。終了は Ctrl+C |
| 21〜22 | src/page.tsx、src/list.tsx、src/watch.html | `pnpm exec tsx src/browser.ts` で起動。`http://127.0.0.1:3001/watch` と `/memos` を開く。終了は Ctrl+C |
| 23 | ui/main.tsx | `pnpm ui` で画面を開く。終了は Ctrl+C。ビルドは `pnpm build` |
| 24 | flow.jsonl | `pnpm exec hono batch flow.jsonl src/crud.ts` |
| 25・26 | test/migration.test.ts | `pnpm exec vitest run test/migration.test.ts` |

## 実習の始め方

次のコピーは初回だけ行います。すでに解答を書いている場合は別名で保存してください。

```sh
cp -n practice/09-start.ts test/practice.test.ts
pnpm exec vitest run test/practice.test.ts
cp -n practice/16-start.ts workers/practice.test.ts
pnpm types
pnpm workers workers/practice.test.ts
```

いずれも最初は準備部分のテストだけが通ります。書き足すのはコピー先です。第9章は変更と削除後の読み直し、第16章は所有者の異なる操作を確かめます。

## WorkersとD1のテスト

```sh
pnpm types
pnpm check
pnpm workers
```

最初に Wrangler で型を生成します。`pnpm check` はこのサンプルの型チェックです。テストはローカルの Workers 上でマイグレーションを適用し、テスト用の鍵とトークンを作ります。Cloudflare へのログインやデプロイは不要です。設定の `local-only` はローカル専用です。認証サービスや本番環境の構築は含みません。

Vitest は `test/*.test.ts` と `workers/*.test.ts` を別々に実行します。
