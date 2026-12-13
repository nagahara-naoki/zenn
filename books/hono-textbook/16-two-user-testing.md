---
title: "実習　2人で使ってもメモが混ざらないか"
---

AもBも「買い物」というメモを持っています。Bの一覧に「買い物」が1件出ました。それは本当にBのメモでしょうか。

タイトルを比べるだけでは、Aのメモが表示されてもテストは成功します。そこで作成時のIDを使って、Bの一覧にあるのがBのメモだけだと確かめます。さらに、BがAのメモを書き換えたり削除したりしようとした後で、Aが元のメモを読み返せるかを調べます。

## 準備　2人で同じデータベースを使う

第12章のローカル環境を使います。

この章から始める方は、[サンプル一式](https://github.com/nagahara-naoki/zenn/tree/main/examples/hono-v5)の `examples/hono-v5` で `pnpm install --frozen-lockfile` と `pnpm types` を実行してください。

1行目は初回だけ実行します。`-n` はすでに書いた解答の上書きを防ぐための指定です。

```sh
cp -n practice/16-start.ts workers/practice.test.ts
pnpm workers workers/practice.test.ts
```

最初は2人分のメモを作るところまでテストが成功します。これから編集するのは `workers/practice.test.ts` の最後のテストです。解答は `workers/memos.test.ts` にあります。

### テストで使うアプリとデータベース

| 対象 | この実習で使うもの |
| --- | --- |
| HTTPのリクエストと応答 | Honoの `app.request()` を使ってアプリ内で完結 |
| 本人確認を済ませた後のトークン | テスト内で署名したAとBのトークン |
| トークンの検証 | アプリに登録した `jwt()` とペイロードの検査 |
| 保存と読み出し | 同じマイグレーションを適用したローカルのD1 |

AとBに別々のデータベースを用意すると、SQLに所有者の条件を書き忘れても相手の行は見えません。そこで、同じデータベースに2人のメモを保存し、リクエストごとにトークンだけを替えます。

`reset()` とマイグレーションを実行するのは各テストの開始時です。テストの途中でAからBに切り替えても、データは残ります。

### `app.request()` の第3引数

次は開始用ファイルの `request` 関数です。第9章で省略していた第3引数に `bindings` を渡しています。中身は `DB` とテスト用の `JWT_SECRET` です。

```ts
function request(jwt: string, path: string, method = 'GET', title?: string) {
  return app.request(path, {
    method,
    headers: { Authorization: 'Bearer ' + jwt, 'Content-Type': 'application/json' },
    body: title === undefined ? undefined : JSON.stringify({ title }),
  }, bindings)
}
```

`app.request()` を呼ぶたびに別の `Context` が用意されます。データを残すのはD1です。前のリクエストで `c.set()` に登録したリポジトリを次の人に渡す必要はありません。

## 1. 2つの「買い物」を見分ける

開始用ファイルの末尾を読みます。2人が同じタイトルを使っても、別々のIDが発行されることまで確認しています。

```ts
it('AとBのメモが混ざらない', async () => {
  const a = await token('A')
  const b = await token('B')
  const createdA = await request(a, '/memos', 'POST', '買い物')
  const createdB = await request(b, '/memos', 'POST', '買い物')
  expect(createdA.status).toBe(201)
  expect(createdB.status).toBe(201)
  const memoA = await createdA.json() as Memo
  const memoB = await createdB.json() as Memo
  expect(memoA.id).not.toBe(memoB.id)
```

Bの作成時に409が返る場合は、タイトルだけで重複を判定している可能性があります。テーブルの一意制約と、保存時の `owner_id` を確認しましょう。

ここまで動いたら、Aがもう一度「買い物」を作ろうとしたときだけ409になることを確かめてください。

:::details 解答

```ts
  expect((await request(a, '/memos', 'POST', '買い物')).status).toBe(409)
```

Bは自分の「買い物」を作れますが、Aは同じタイトルでもう1件作ることはできません。この両方を試すと、所有者とタイトルを組み合わせた条件が厳しすぎる場合も緩すぎる場合も分かります。

:::

## 2. 一覧と検索結果の両方を試す

Bのトークンで `/memos` と `/memos?q=買` にリクエストを送ります。どちらの `items` にもBの「買い物」が1件だけ入り、次のページはないはずです。タイトルは同じなので、作成したときに受け取ったオブジェクトを使って比較してください。

:::details 解答

```ts
  for (const path of ['/memos', '/memos?q=買']) {
    expect(await (await request(b, path)).json()).toEqual({ items: [memoB], next: null })
  }
```

Bのメモが含まれるかだけを調べると、Aのメモも一緒に返ってきたときに見逃します。`toEqual` で配列全体を比べれば、余分な1件も検出できます。続きの有無は第13章の `next` で分かります。一覧の応答に総件数は含まれません。

:::

## 3. BからAのメモを操作する

AのメモのIDからパスを1つ組み立て、Bのトークンで次の3種類のリクエストを送ります。第15章の方針では、Bに返すステータスはすべて404です。

| メソッド | 確認したいこと |
| --- | --- |
| GET | Aのメモが返らない |
| PATCH | タイトルが「変更」にならない |
| DELETE | Aのメモが消えない |

:::details 解答　Aのトークンで読み直す

```ts
  const path = '/memos/' + memoA.id
  expect((await request(b, path)).status).toBe(404)
  expect((await request(b, path, 'PATCH', '変更')).status).toBe(404)
  expect((await request(b, path, 'DELETE')).status).toBe(404)
  expect(await (await request(a, path)).json()).toEqual(memoA)
```

Bが `PATCH` と `DELETE` を送った後、最後の1行で **Aのトークンを使って同じメモを読み直します**。作成時の `memoA` と比べることで、Bには404を返しながら実際にはメモを書き換えたり削除したりする不具合も見つけられます。

:::

## 4. Aには同じ操作を許可する

全員の更新と削除を拒否する実装でも、Bには404が返ります。そこでURLは変えずにAのトークンを使い、持ち主ならメモを更新、削除できることも確かめます。

```ts
  expect((await request(a, path, 'PATCH', '牛乳')).status).toBe(200)
  const updated = await request(a, path)
  expect(updated.status).toBe(200)
  expect(await updated.json()).toEqual({ ...memoA, title: '牛乳' })
  expect((await request(a, path, 'DELETE')).status).toBe(204)
  expect((await request(a, path)).status).toBe(404)
```

第9章と同じように、200が返った後でもう一度GETします。`{ ...memoA, title: '牛乳' }` と比較するため、タイトルが変わり、元のIDと作成日時が保たれていることまで分かります。削除後には本人も読み出せません。

### トークンを入れ替えて失敗を確かめる

ここまでのテストが成功したら、`workers/practice.test.ts` の `const b = await token('B')` を一時的に `const b = await token('A')` に変えます。両方のトークンがAを表すとき、最初に失敗するのはどの行でしょうか。

:::details 最初に止まる場所

`createdB.status` を201と比較している行で止まります。Aはすでに「買い物」を作ったので、もう一度Aとして同じタイトルを作ると409が返ります。変数名を `b` にしても、リポジトリを作るときに使われるのは検証済みの `sub` です。

`token('B')` に戻したら、もう一度テストを実行します。別のテストで作った「買い物」が残って衝突しないのは、第12章の `beforeEach` で初期化しているからです。

:::

## 実習の答え合わせ

```sh
pnpm workers workers/practice.test.ts
pnpm workers workers/memos.test.ts
```

配布している `workers/memos.test.ts` には次の7件のテストがあります。第13章で練習用のテストを複製した方は、その分も実行されます。テストが失敗したら、表の右側にあるファイルや条件を確認してください。

| どの条件で失敗したか | 調べる箇所 |
| --- | --- |
| 保存した行を読み直せない | `workers/migrations` と `repository.ts` の列名 |
| 同じ時刻の3件がそろわない | `list` の比較条件と `page` の次の位置 |
| 未認証や期限切れを通してしまう | `app.ts` のミドルウェアのパスと登録順 |
| AとBのメモが混ざる | 所有者の渡し方と各SQLの `WHERE` |
| 発行元や宛先が違っても通る | `verification` とペイロードの検証 |
| 同名への変更や不完全なカーソルを通す | 一意制約とクエリのスキーマ |
| 2ページ目に進めない | `next` から組み立てたURLと `after` |

ここまでで、入力を検証し、利用者を確かめ、本人のメモを保存して読み出すAPIが動きました。本番の認証サービスや鍵の管理、デプロイは実習の範囲外です。

第17章以降は必要な話題から選べます。同じメモ作成を別の書き方で試すなら第17章、フロントエンドとつなぐなら第18・19章、ブラウザで動く画面を作るなら第22・23章へ進んでください。

[Workersのテストで使えるAPI](https://developers.cloudflare.com/workers/testing/vitest-integration/test-apis/)
