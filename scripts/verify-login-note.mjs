/**
 * Regression test for the settings page's browser-login waiting note.
 *
 * The settings page renders its own status note AND embeds KmtAccountDetail.
 * When both rendered `state.recovering` during a login wait, the user saw the
 * same line twice. This renders the real KmtSettings component in the
 * recovering state and asserts the message appears exactly once, while the
 * composer popover (which has no separate note) still renders it once.
 *
 * Usage: node scripts/verify-login-note.mjs
 */

import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const failures = []
const check = (ok, label) => {
  if (ok) console.log(`  ok   ${label}`)
  else { console.log(`  FAIL ${label}`); failures.push(label) }
}

const transpile = (file) => ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText

function load(file, stubs = {}) {
  const mod = { exports: {} }
  const localRequire = (id) => id in stubs ? stubs[id] : require(id)
  new Function('require', 'exports', 'module', transpile(file))(localRequire, mod.exports, mod)
  return mod.exports
}

const entryView = load(path.join(root, 'src/shared/entry-view.ts'))
const zh = {
  'state.loading': '查询中…',
  'state.error': '获取失败',
  'state.signedOut': '已退出登录',
  'state.recovering': '已打开浏览器登录页，登录成功后余额会自动出现',
  'state.recoveringTimeout': '仍未检测到登录',
  'settings.title': '快米兔账户',
  'settings.description': '管理登录状态和工作台。',
  'settings.waiting': '等待浏览器登录',
  'settings.signedIn': '已登录',
  'settings.checking': '正在检查登录状态…',
  'settings.unknown': '暂时无法确认登录状态',
  'settings.check': '重新检查状态',
  'settings.login': '登录 / 重新检查',
  'settings.signedOut': '未登录',
  'entry.openConsole': '打开快米兔工作台',
  'logout': '退出登录',
  'detail.balance': '剩余',
  'detail.used': '已用',
  'detail.today': '今日已用',
  'detail.requests': '今日请求',
  'chart.loading': '正在读取…',
  'chart.error': '读取失败',
  'keys.title': 'API Keys',
}
const t = (key) => zh[key] ?? key

const recoveringView = {
  phase: 'error',
  note: 'state.recovering',
  sessionValid: false,
  awaitingSince: Date.now(),
}

const detail = load(path.join(root, 'src/client/components/KmtAccountDetail.tsx'), {
  '../../shared/entry-view': entryView,
  './KmtUsageChart': { KmtUsageChart: () => null },
})

const settings = load(path.join(root, 'src/client/components/KmtSettings.tsx'), {
  '../../shared/entry-view': entryView,
  '../useBalanceCard': {
    useBalanceCard: () => ({
      view: recoveringView,
      snapshot: undefined,
      busy: false,
      signingOut: false,
      fmt: (v) => v === undefined ? '—' : `¥${v.toFixed(2)}`,
      refresh: async () => true,
      refreshQuietly: async () => {},
      signOut: async () => {},
    }),
    onSessionRestored: () => () => {},
  },
  '../useDailyUsage': { useDailyUsage: () => ({ days: undefined, busy: false, error: undefined, refresh: async () => {} }) },
  '../useOpenConsole': { useOpenConsole: () => async () => {} },
  './KmtAccountDetail': detail,
  './KmtApiKeys': { KmtApiKeys: () => null },
})

const settingsHtml = renderToStaticMarkup(React.createElement(settings.KmtSettings, {
  t, remote: {}, view: 'page',
}))
const note = zh['state.recovering']
const count = (html, needle) => html.split(needle).length - 1
check(count(settingsHtml, note) === 1, `settings renders the browser-login note exactly once (got ${count(settingsHtml, note)})`)
check(settingsHtml.includes(zh['settings.waiting']), 'settings status badge still shows the waiting state')

const detailHtml = renderToStaticMarkup(React.createElement(detail.KmtAccountDetail, {
  view: recoveringView, snapshot: undefined, fmt: (v) => String(v), t,
}))
check(count(detailHtml, note) === 1, `composer popover still renders the waiting note once (got ${count(detailHtml, note)})`)

const signedOutHtml = renderToStaticMarkup(React.createElement(detail.KmtAccountDetail, {
  view: { ...recoveringView, note: 'state.signedOut' }, snapshot: undefined, fmt: (v) => String(v), t,
}))
check(signedOutHtml.includes(zh['state.signedOut']), 'popover shows the exact note key instead of a generic error')

console.log('')
if (failures.length > 0) {
  console.error(`${failures.length} check(s) failed:`)
  for (const failure of failures) console.error(` - ${failure}`)
  process.exit(1)
}
console.log('verify:login-note — all checks passed')
