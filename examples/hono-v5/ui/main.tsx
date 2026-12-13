/** @jsxImportSource hono/jsx/dom */
import { render } from 'hono/jsx/dom'
import { computed, signal } from 'hono/jsx/signal'

function Editor() {
  const title = signal('')
  const remaining = computed(() => 100 - title.value.trim().length)
  const hint = computed(() => remaining.value < 0
    ? Math.abs(remaining.value) + '文字超えています'
    : '残り' + remaining.value + '文字')
  const invalid = computed(() => remaining.value < 0 || remaining.value === 100)
  const preview = signal('')
  return (
    <>
      <h1>新しいメモ</h1>
      <p id="rule">前後の空白を除き、1〜100文字で入力してください。</p>
      <label>
        タイトル
        <input aria-describedby="rule" onInput={(event) => {
          if (event.currentTarget instanceof HTMLInputElement) {
            title.value = event.currentTarget.value
          }
        }} />
      </label>
      <p aria-live="polite">{hint}</p>
      <button disabled={invalid} onClick={() => { preview.value = title.value.trim() }}>
        プレビュー
      </button>
      <p>{preview}</p>
    </>
  )
}

render(<Editor />, document.getElementById('root')!)
