// i18n/prepGuide.js — 試験準備の手順の案内の文（Spec-webui §3.3.6。D140）。
// 絵と同じ場面を短く言う。ボタンの名前は画面の語にそろえる。

export const PG_ARIA = '手順の案内'
export const PG_NAMES = { 1: '待機場所を登録', 2: '配電盤を登録', 3: '順番を決める', 4: '保存' }
export const PG_COUNT = (n) => `${n} 件`
export const PG_TEXTS = {
  1: '試験を始める場所に機体を置いて、緑の枠のボタンを押す',
  2: '盤の前まで動かして、盤に向け、緑の枠のボタンを押す',
  3: '緑の枠のボタンを押して、配電盤のピンを回る順に押す',
  4: '緑の枠のボタンを押すと、地図と登録した場所が残る',
}
export const PG_ORDER_PRESS = '配電盤のピンを、回る順に押す'
export const PG_ORDER_COMMIT = '全部押したら、緑の枠の「決める」を押す'
export const PG_ORDER_SKIP = '配電盤が 2 件より少ないので、決めなくてよい'
export const PG_WAIT = '機体が待機場所に戻るまで待つ'
export const PG_ENTRY_NAME = '地図作成を始める'
export const PG_ENTRY_TEXT = '緑の枠のボタンを押すと、手順 1 から始まる'
export const PG_ENTRY_RESUME_TEXT = '機体を待機場所に置いて、緑の枠のボタンを押す'
export const PG_FINISHED_NAME = '準備ができました'
export const PG_FINISHED_TEXT = '当日は「試験」から始める'
export const PG_ACTIONS = { all_registered: '全て登録した', order_ok: 'この順でよい', close: '閉じる' }
export const PG_NUMBER_ARIA = (n, done) => `手順 ${n} ${PG_NAMES[n]}${done ? '（済み）' : ''}`
export const PG_MINI = '手順'
export const PG_MINI_OF = (n) => `${n} / 4`
export const PG_MINI_ENTRY = '案内中'
