---
title: 'Zod の契約で BE と UI のずれをテストし、振る舞いまで守る Schema-Driven UI'
emoji: '📜'
type: 'tech' # tech: 技術記事 / idea: アイデア
topics: ['zod', 'typescript', 'frontend', 'designsystem', 'test']
published: true
publication_name: 'dress_code'
---

![Schema-Driven UI と Zod の契約、テストで契約のずれを検知する流れをまとめたグラフィックレコーディング](/images/fe01d8baae2aa8/eyecatch.jpg)

## はじめに

こんにちは。ぷーじ（[@yug1224](https://x.com/yug1224)）です。

2026 年 10 月 24 日の Vue Fes Japan 2026 で、「契約で守るコンパウンドプロダクトのデザインシステム」というタイトルで登壇しました。この記事はその発表の内容がもとになっています。

https://vuefes.jp/2026/speaker/yug1224

@[speakerdeck](9de83bc11e6c4f948216301186bd6e97)

当日のブースや登壇の様子は Dress Code の note にまとまっているので、あわせてご覧ください。

https://note.com/dresscode/n/n3ac7b5bb4ab0

Dress Code ではデザインシステムの dresscode-ui を Schema-Driven UI（SDUI）として作っています。画面の仕様は TypeScript のスキーマ検証ライブラリである Zod の契約で決め、バックエンド（dresscode-backend）の API も Zod の契約で定義しています。

フロントエンド（dresscode-frontend）はこの 2 つの契約を受け取って画面を作ります。たとえば AI チャットの画面では dresscode-backend から受け取った会話を dresscode-ui の契約に合う形へ写して描画しています。

以降は dresscode-backend を BE、dresscode-frontend を FE、dresscode-ui を ui と略します。

ただ、型チェックだけでは契約のずれを防ぎきれません。FE の変換関数は BE 契約から直接推論した型ではなく、契約外の項目も含む FE 独自の型を扱います。そのため手書きのテスト入力に型を付けただけでは、BE の Zod 制約（enum の値や省略可否）や境界値（空配列など）が契約どおりか検証できませんでした。

この記事は TypeScript と Zod（Zod 4 前提）でフロントエンドやデザインシステムを扱う開発者向けです。ui と BE が Zod で契約をどう書いているかと、2 つの契約のずれをテストで検知する方法を紹介します。

## Schema-Driven UI とは

SDUI は、一般には Server-Driven UI の略として使われることが多い言葉です。サーバーが画面の定義を JSON で返し、クライアントがそれを描画する方式を指します。

私たちのチームでは SDUI を Schema-Driven UI と読んでいます。画面の定義がどこから届くかを並べると、サーバーは出どころの 1 つにすぎないからです。

```mermaid
flowchart TB
  A["FE の静的コード"] --> C["Zod の契約"]
  B["BE の設定"] --> C
  D["AI の生成"] --> C
  E["外部 API"] --> C
  C -->|"適合したものだけ"| F["同じ品質の画面"]
```

どこから届いた画面の定義でも、同じ契約に適合していれば同じ品質の画面が出ます。私たちはこの性質を **author-agnostic（作者に依存しない）** と呼んでいます。

Server-Driven は配信経路の名前で、Schema-Driven は契約の名前です。React のコンポーネントは契約を描画する手段の 1 つであり、私たちがバージョンを管理してテストする本体は契約のほうです。

## dresscode-ui を誰がどう作っているか

dresscode-ui には専任のデザインシステムチームがいません。プロダクト開発の中で、PdM と PdE（プロダクトエンジニア）が開発から運用・保守までを受け持っています。

dresscode-ui では使えるものをあえて制限しています。AI が作っても人が作っても、画面を増やしていくと見た目や振る舞いは少しずつずれていきます。制限をかけるのは、このずれを抑えて誰が作っても同じ UI を保つためです。

この考え方は AI にデザインを任せるときの品質の守り方として広まっている「デザインハーネス」や「Agentic Design System」と重なります。

デザインハーネスは制約・コンテキスト・検証・フィードバックの 4 層で AI の生成を導く仕組みです。デザインシステム単体ではなく、設計知識や検証、開発のワークフロー全体を対象にしており、デザインシステムはその中核に位置づけられます。

https://note.com/kgsi/n/n707d989e1a44

https://zenn.dev/suwash/articles/design-harness_20260805

https://www.ds-pedia.com/2026/06/29/design-harness/

一方の Agentic Design System は、AI エージェントがドキュメントを読むだけでなく、必要な情報を問い合わせて使えるように設計したデザインシステムを指します。

https://www.supernova.io/blog/what-is-an-agentic-design-system

https://www.intodesignsystems.com/agentic-design-systems

https://designproject.io/blog/agentic-design-system/

2 つの違いはスコープにあります。Agentic Design System はデザインシステムそのものを、デザインハーネスはデザインシステムを含めた開発の流れ全体を扱います。

dresscode-ui では制限を 2 つの層でかけています。

| 層       | 制限するもの                             | 確かめる手段       |
| -------- | ---------------------------------------- | ------------------ |
| 見た目   | トークン、コンポーネント、依存の向き     | 構造テスト、VRT    |
| 振る舞い | 操作の結果、失敗の種類、未知の画面の扱い | Zod の契約のテスト |

VRT はビジュアルリグレッションテスト（画面のスクリーンショットの差分を見るテスト）です。

見た目の層は、デザインハーネスの検証で例に挙がっているトークン準拠やアクセシビリティのチェックと近い内容です。dresscode-ui ではそこに振る舞いの層を加えて契約で決め、テストで確かめています。デザインハーネスの 4 層でいえば検証の層を振る舞いにも向けたもので、この記事で扱う Zod の契約はこちらの層の話です。

## dresscode-ui の契約で制限していること

### 操作の結果を決まった値で表す

たとえば AI チャットでは、利用者の操作をアプリ側が受け付けたかどうかを契約で決めています。次のコードは Zod の `z.discriminatedUnion`（`status` の値で型を判別できる判別共用体）を使って、受付と拒否の形を定義したものです。

```ts
export const actionResult = z.discriminatedUnion('status', [
  z.object({ status: z.literal('accepted') }),
  z.object({
    status: z.literal('rejected'),
    rejection: z.object({
      kind: z.union([z.enum(['busy', 'conflict', 'invalid', 'unavailable']), z.string()]),
      message: z.union([z.string(), z.null()]),
    }),
  }),
]);
```

`kind` は決まった値の一覧に加えて、未知の文字列も受け付ける形です。BE 側で値が増えても parse は落ちず、UI は未知の値を決まった種類として扱えます。UI が `message` の文字列で分岐しないことも決まりです。

失敗（`{ kind, retryable, message }`）や、問いへの答え（`accept` / `decline` / `cancel` の 3 つ）も同じ考え方で契約にしています。会話の中に知らない種類の画面が届いたときも、会話全体の parse は落とさず、代わりの表示で描く決まりです。

### JSON Schema に変換できる形だけで書く

BE や AI は契約を JSON Schema として読みます。そのため契約の中では JSON Schema に変換できない `z.date()` や `.transform()` を使いません。また、変換自体はできても「値がない状態」の解釈が BE・AI 間でぶれないよう、`.optional()` で省略せず `z.union([x, z.null()])` で明示的に null を表す決まりにしています。

次のテストは、Zod 4 の [`z.toJSONSchema()`](https://zod.dev/json-schema) にすべての契約を入力・出力の両方で通し、変換できない書き方が紛れ込んでいないかを確かめています。

```ts
it('すべての契約を JSON Schema に変換できる', () => {
  const failures = [];
  for (const [name, schema] of schemas) {
    for (const io of ['input', 'output'] as const) {
      try {
        z.toJSONSchema(schema, { io });
      } catch (error) {
        failures.push({ export: name, io, reason: String(error) });
      }
    }
  }
  expect(failures).toEqual([]);
});
```

### 受け取った定義は必ず検証する

画面の定義は `protocolVersion` と出自（human / server / ai）を付けた共通の形式で受け渡します。dresscode-ui の部品が自分で定義を取得するときは、この形式ごと `safeParse`（例外を投げずに成否とエラー内容を返す Zod の検証メソッド）に通してから描画します。

取得に失敗したのか契約に合わなかったのかを区別して返し、形の崩れた定義を空の画面として表示することはしません。出自は記録するだけで、出自によって描画や検証の処理を変えないこともテストで機械的に検査しています。

## 3 つのリポジトリで Zod の役割はどう違うか

ここまでは ui 側の契約を見てきましたが、Zod を使っているのは ui だけではありません。3 つのリポジトリとも Zod 4 で書いており、それぞれ役割が違います。BE で使っている [oRPC](https://orpc.unnoq.com/) は、Zod の契約から型安全な API を定義できる TypeScript 向け RPC フレームワークです。

| リポジトリ         | Zod の主な役割                                                                                     |
| ------------------ | -------------------------------------------------------------------------------------------------- |
| dresscode-backend  | API の契約の大元。oRPC の契約を Zod で書き、実装を契約に合わせ、契約をパッケージにして公開する     |
| dresscode-ui       | 画面仕様の契約。AI が作った定義の検証にも同じ契約を使う                                            |
| dresscode-frontend | 2 つの契約を受け取る側。ほかにルートの検索パラメータ、フォーム、エラーメッセージの多言語化にも使う |

dresscode-frontend から見ると、契約は 2 方向から届きます。

```mermaid
flowchart TB
  BE["BE の契約"] -->|"パッケージ"| FE["FE"]
  UI["ui の契約"] -->|"パッケージ"| FE
  FE --> V["画面"]
```

## dresscode-frontend で契約のずれを止めている場所

2 方向から届く契約について、dresscode-frontend が受け取る経路ごとにずれを止める仕組みを並べると次のとおりです。

| 経路                                   | ずれを止める仕組み                                                                   |
| -------------------------------------- | ------------------------------------------------------------------------------------ |
| BE の実装と BE の契約                  | 型チェック（実装を契約に合わせて書くため）                                           |
| BE の契約と、FE が使うパッケージの契約 | 同じ契約から作るのでずれない。ただし FE が古いバージョンを使っていれば、その分ずれる |
| 実行時の BE のレスポンス               | なし（FE はレスポンスを検証していない）                                              |

BE の契約と ui の契約が FE で合流するのは、BE から受け取ったデータを ui の契約に合う形へ写す変換関数です。ここでは AI チャットの会話を写す関数を例にします。

この関数の入力と出力は型チェックを通っていました。ただ、FE の `ChatMessage` 型は BE 契約外の項目も持つ独自型のため、手書き入力に型を付けただけでは BE の Zod 制約（enum の値、省略可否、空配列）まで確かめられていませんでした。

## 変換関数のテストを両側の Zod で挟む

### Before

次のコードは改修前のテストです。変換関数（`buildChatSession`）へ渡す入力に型を付けた手書きオブジェクトを使っており、BE の Zod が許す値かどうかは検証していません（`session` は `buildChatSession` の戻り値です）。

```ts
const question: ChatMessage = {
  messageId: 'm-1',
  role: 'user',
  content: '有給の申請方法は？',
  timestamp: '2026-10-05T10:00:00.000Z',
};

// 出力が ui の契約に合うか
expect(chatSession.safeParse(session).success).toBe(true);
```

### After

改修後は、次のコードのように入力を BE の契約で `parse` してから使い、出力を ui の契約で検証する形にしました（パッケージ名と一部の型名は仮のものに置き換えています）。

```ts
import { SessionDetailSchema } from 'backend-contract';
import { chatSession } from 'ui-contract';

const beMessageSchema = SessionDetailSchema.shape.messages.element;

/** BE の契約に合わない発言なら、入力に使う前にテストを失敗させる */
const validMessage = (message: ChatMessage): ChatMessage => {
  beMessageSchema.parse(message);
  return message;
};

const question = validMessage({
  messageId: 'm-1',
  role: 'user',
  content: '有給の申請方法は？',
  timestamp: '2026-10-05T10:00:00.000Z',
});

// 失敗時に issue が出るよう error を見る
expect(chatSession.safeParse(session).error).toBeUndefined();
```

`validMessage` は `parse` で入力が BE の契約を満たすかだけを確かめ、戻り値には元の `message` をそのまま返します。FE の `ChatMessage` 型は BE 契約に含まれない項目も持っており、`parse` の戻り値を使うと契約外の項目が落ちて `ChatMessage` 型に合わなくなるためです。なお、BE 契約側で `z.strictObject()` のように未知キーを拒否するスキーマを使う場合は、契約外の項目を除いてから `parse` する必要があります。

出力の検証も、`.success` を `true` と比べる書き方から `.error` が `undefined` かを見る書き方へ変えました。こうするとテストが落ちたとき、どの項目が契約に合わないかの詳細がテスト結果に出ます。

### BE の契約が許す範囲の端を確かめる

ずれが出やすいのは、省略や空を許す項目です。次のテストは `answer(patch)`（内部で `validMessage` を通す回答用ヘルパー）で BE 契約の端の値を渡しています。変換後の出力は `expectValidSession`（`chatSession.safeParse(view).error` が `undefined` かを見るヘルパー）で検証します。

```ts
// BE の契約で省略できる項目と、空にできる項目
it.each<[string, Partial<ChatMessage>]>([
  ['出典が空配列', { citations: [] }],
  ['出典が本文だけ', { citations: [{ content: 'chunk-a' }] }],
  ['出典の metadata が空', { citations: [{ content: 'chunk-a', metadata: {} }] }],
  ['回答できなかった', { canAnswer: false }],
])('BE の契約に合う発言（%s）を ui の契約に合う会話にする', (_, patch) => {
  const view = buildChatSession([question, answer(patch)]);
  expectValidSession(view);
});
```

テストは既存のものと合わせて 21 件がすべて通り、手書きだった入力が今の BE の契約に合っていたことも確かめられました。

### 既存のプロジェクトへ段階的に入れる手順

同じ仕組みを既存のフロントエンドへ導入するときは、最初から全画面や実行時検証へ広げず、既存の変換関数テストに挟む形から始められます。なお、oRPC やパッケージ配信を使っていない環境でも、モノレポの共有パッケージや OpenAPI から生成した Zod スキーマなど BE 側の契約を参照できる構成なら同じ手順を採れます。

1. 既存の変換関数の単体テストで、手書きの入力オブジェクトを BE 契約の `parse` ヘルパー（`validMessage` 相当）に通す
2. 変換後の出力を UI 契約の `safeParse(output).error` が `undefined` かで検証する
3. 省略可能項目や空配列など、契約の端の値を `it.each` で足して既存テストと共存させる

この順序ならプロダクトコードや既存テストを壊さずに契約検証を入れられます。

## 何を検知して、何を許容したか

すべてのずれを自動で止めようとすると、実行時コストや画面停止のリスクが跳ね上がります。私たちのチームでは「テストで安価に止められるずれ」と「今は許容するずれ」を先に線引きし、このテストで検知する範囲をパッケージのバージョンを上げる PR の中に絞りました。

| ずれ                                              | 検知する手段                                    | 検知するタイミング                     |
| ------------------------------------------------- | ----------------------------------------------- | -------------------------------------- |
| BE の契約の項目名・型の変更                       | 型チェック、入力を BE の契約で parse するテスト | BE の契約のバージョンを上げる PR       |
| ui の契約の変更                                   | 型チェック、出力を ui の契約で検証するテスト    | ui の契約のバージョンを上げる PR       |
| 稼働中の BE が、FE の使うバージョンより先に変わる | なし                                            | 次に BE の契約のバージョンを上げたとき |
| 契約にない項目（出典のタイトルなど）の名前の変更  | なし（許容する）                                | なし                                   |

稼働中の BE が先に変わった場合は、FE がバージョンを上げるまで気付けません。これを実行時に検知するには、レスポンスを毎回検証する必要があります。

oRPC にはレスポンスを検証するプラグインがありますが、違反すると例外を投げて画面が止まります。記録だけにする場合も、`safeParse` でログへ送る処理とログを監視する仕組みまで要ります。今のところは導入や運用の手間に見合わないと判断して、実行時の検証は見送りました。

この判断と変換関数のテストの書き方はリポジトリのドキュメントに残しています。BE の API を呼ぶ作業で AI エージェントが読むスキルからも参照させ、バージョンを上げる作業の途中で気付けるようにしました。

## おわりに

私たちのチームでは dresscode-ui の本体を Zod の契約と考え、見た目だけでなく振る舞いまで契約で制限しています。契約が 2 つあるなら、ずれが起きるのは 2 つが合流する場所です。その場所を両側の Zod でテストに挟むと、ずれがあればバージョンを上げる PR でテストが落ちるようになりました。

一方で、全部を検知しようとはしていません。稼働中の BE が先に変わる場合と、契約にない項目の変更は、検知しないと決めて表に残しました。

ほかの画面で変換関数を書くときも、同じテストを置く予定です。

最後まで読んでいただき、ありがとうございました。
