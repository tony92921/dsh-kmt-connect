/**
 * Unit tests for the tiny live model capability probes, the capability store,
 * and the way stored capabilities override runtime model descriptors.
 *
 * No network is used: a fake fetch records every request and returns canned
 * answers. The assertions pin the cost guards (max_tokens 1 for each effort,
 * a generous cap for the tiny image) as well as the verdict logic.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import ts from 'typescript'

const failures = []
const check = (ok, label) => {
  if (ok) console.log(`  ok   ${label}`)
  else { console.log(`  FAIL ${label}`); failures.push(label) }
}

const realRequire = createRequire(import.meta.url)
function load(file, stubs = {}) {
  const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const mod = {}
  const require = (spec) => spec in stubs ? stubs[spec] : realRequire(spec)
  new Function('require', 'exports', 'module', compiled)(require, mod, { exports: mod })
  return mod
}

const probe = load('src/host/model-probe.ts')
const storeMod = load('src/host/model-capability-store.ts')
const runtime = load('src/host/runtime-provider.ts', {
  '@earendil-works/pi-ai': { createProvider: (input) => input },
  '@earendil-works/pi-ai/api/openai-completions.lazy': { openAICompletionsApi: () => ({}) },
})

const jsonResponse = (status, body) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' },
})

// --- a model that accepts only low/high + none, and can see colours --------
const calls = []
const fakeFetch = async (url, init) => {
  const body = JSON.parse(init.body)
  calls.push({ url, body })
  const isImage = Array.isArray(body.messages?.[0]?.content)
  if (isImage) {
    return jsonResponse(200, { choices: [{ message: { content: 'Green, Red, Blue' } }], usage: { total_tokens: 30 } })
  }
  if (body.reasoning_effort === 'none' || body.reasoning_effort === 'low' || body.reasoning_effort === 'high') {
    return jsonResponse(200, { choices: [{ message: { content: '1' } }], usage: { total_tokens: 12 } })
  }
  return jsonResponse(400, { error: { message: 'unsupported reasoning_effort' } })
}
const result = await probe.probeModelCapabilities({ model: 'demo-vision', apiKey: 'k', fetchImpl: fakeFetch })
check(result.efforts.join(',') === 'low,high', `only accepted efforts are stored (${result.efforts})`)
check(result.disableThinking === true, 'a zero-reasoning none reply marks thinking as disableable')
check(result.image === true, 'a correct colour answer marks image as supported')
check(result.tokens === 66, `probe cost sums the usage of every accepted request (${result.tokens})`)
check(result.error === undefined, 'no error on a clean probe')
check(calls.length === 8, `one none + six effort + one image request (${calls.length})`)
const effortCalls = calls.filter((call) => !Array.isArray(call.body.messages[0].content))
const imageCalls = calls.filter((call) => Array.isArray(call.body.messages[0].content))
check(effortCalls.every((call) => call.body.max_tokens === 1 && call.body.stream === false), 'every effort probe asks for at most 1 token, non-streaming')
check(effortCalls.every((call) => call.body.messages[0].content === '1'), 'effort probes use the minimal text prompt')
check(imageCalls.length === 1 && imageCalls[0].body.max_tokens === 1024, 'image probe allows up to 1024 output tokens')
check(imageCalls[0].body.reasoning_effort === 'none', 'image probe uses none when the model accepts it, avoiding hidden reasoning')
check(imageCalls[0].body.messages[0].content[1].image_url.url.startsWith('data:image/png;base64,'), 'image probe sends a tiny inline PNG')

// --- a model that answers the colour question wrongly -> unsupported -------
const wrongFetch = async () => jsonResponse(200, { choices: [{ message: { content: 'red, green, blue' } }] })
const wrong = await probe.probeModelCapabilities({ model: 'wrong', apiKey: 'k', fetchImpl: wrongFetch })
check(wrong.image === false, 'wrong colour order is not accepted as image support')

// --- accepts reasoning_effort: "none" but still emits hidden reasoning -----
const ignoredNoneFetch = async (_url, init) => {
  const body = JSON.parse(init.body)
  if (Array.isArray(body.messages?.[0]?.content)) {
    return jsonResponse(200, { choices: [{ message: { content: 'green, red, blue' } }] })
  }
  if (body.reasoning_effort === 'none') {
    return jsonResponse(200, {
      choices: [{ message: { content: '1', reasoning_content: 'thinking anyway' } }],
      usage: { total_tokens: 20, completion_tokens_details: { reasoning_tokens: 8 } },
    })
  }
  return jsonResponse(400, { error: { message: 'unsupported' } })
}
const ignoredNone = await probe.probeModelCapabilities({ model: 'none-ignored', apiKey: 'k', fetchImpl: ignoredNoneFetch })
check(ignoredNone.disableThinking === false, 'accepting the none field without suppressing reasoning tokens does not claim Off works')

// --- a reasoning model that thinks before answering (hy4-flash shape) ------
// With a tiny max_tokens it emits only hidden reasoning_content and finishes
// with reason "length"; with a real budget it returns the visible answer.
const reasoningCalls = []
const reasoningFetch = async (_url, init) => {
  const body = JSON.parse(init.body)
  if (!Array.isArray(body.messages?.[0]?.content)) {
    return jsonResponse(400, { error: { message: 'unsupported reasoning_effort' } })
  }
  reasoningCalls.push(body)
  if (body.max_tokens < 512) {
    return jsonResponse(200, {
      choices: [{ finish_reason: 'length', message: { content: '', reasoning_content: 'top green, middle red, bottom blue' } }],
      usage: { total_tokens: 71, completion_tokens_details: { reasoning_tokens: 24 } },
    })
  }
  return jsonResponse(200, {
    choices: [{ finish_reason: 'stop', message: { content: 'green, red, blue', reasoning_content: 'thinking...' } }],
    usage: { total_tokens: 201, completion_tokens_details: { reasoning_tokens: 147 } },
  })
}
const reasoner = await probe.probeModelCapabilities({ model: 'hy4-flash', apiKey: 'k', fetchImpl: reasoningFetch })
check(reasoner.image === true, 'a reasoning model that thinks before answering is vision-capable when the budget allows')
check(reasoner.error === undefined, 'the reasoning-model probe is clean')
check(reasoningCalls.length === 1 && reasoningCalls[0].max_tokens === 1024, 'the reasoning-model image probe gets the larger budget on the first try')

// --- an exhausted reasoning budget is inconclusive, never image: false ------
const truncatedFetch = async (_url, init) => {
  const body = JSON.parse(init.body)
  if (Array.isArray(body.messages?.[0]?.content)) {
    return jsonResponse(200, {
      choices: [{ finish_reason: 'length', message: { content: '', reasoning_content: 'green, red, blue' } }],
      usage: { total_tokens: 71, completion_tokens_details: { reasoning_tokens: 24 } },
    })
  }
  return jsonResponse(400, { error: { message: 'no' } })
}
const truncated = await probe.probeModelCapabilities({ model: 'truncated-reasoner', apiKey: 'k', fetchImpl: truncatedFetch })
check(truncated.image === undefined, 'a truncated reasoning-only reply is inconclusive, not image:false')
check(typeof truncated.error === 'string' && truncated.error.includes('image probe inconclusive'), 'truncation is reported in the error')

// --- a transport error on one effort is surfaced, not treated as rejected ---
let callNo = 0
const flakyFetch = async (_url, init) => {
  const body = JSON.parse(init.body)
  if (Array.isArray(body.messages?.[0]?.content)) return jsonResponse(200, { choices: [{ message: { content: 'green red blue' } }] })
  callNo += 1
  if (body.reasoning_effort === 'high') throw new TypeError('network down')
  if (body.reasoning_effort === 'low') return jsonResponse(200, { choices: [{ message: { content: '1' } }] })
  return jsonResponse(400, { error: { message: 'no' } })
}
const flaky = await probe.probeModelCapabilities({ model: 'flaky', apiKey: 'k', fetchImpl: flakyFetch })
check(flaky.efforts?.join(',') === 'low', 'network failures do not remove accepted efforts')
check(typeof flaky.error === 'string' && flaky.error.includes('high'), 'transport failure is reported in error')

// --- qwen wire: one boolean probe, then image with thinking off -------------
const qwenCalls = []
const qwen = await probe.probeModelCapabilities({
  model: 'qwen-demo', apiKey: 'k', thinkingFormat: 'qwen',
  fetchImpl: async (_url, init) => {
    const body = JSON.parse(init.body)
    qwenCalls.push(body)
    if (Array.isArray(body.messages[0].content)) return jsonResponse(200, { choices: [{ message: { content: 'green red blue' } }] })
    return jsonResponse(200, { choices: [{ message: { content: '1' } }] })
  },
})
check(qwen.efforts?.join(',') === 'low,high', 'qwen probe keeps its two boolean-backed effort ids')
check(qwenCalls.length === 2 && qwenCalls[0].enable_thinking === true, 'qwen thinking probe sends enable_thinking: true')
check(qwenCalls[1].enable_thinking === false && qwenCalls[1].reasoning_effort === undefined, 'qwen image probe disables thinking via enable_thinking')

// --- persistent capability store -------------------------------------------
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kmt-model-info-'))
const tokenFile = path.join(dir, 'kmt-token.json')
const store = new storeMod.ModelCapabilityStore(tokenFile)
check(Object.keys(store.read()).length === 0, 'missing store file reads empty')
store.set(result)
store.set({ model: 'other', efforts: [], image: false, testedAt: '2026-01-01T00:00:00.000Z' })
const reread = new storeMod.ModelCapabilityStore(tokenFile).read()
check(reread['demo-vision']?.image === true && reread['demo-vision']?.efforts?.join(',') === 'low,high' && reread['demo-vision']?.tokens === 66, 'store round-trips a probe result including token cost')
check(reread.other?.efforts?.length === 0 && reread.other?.image === false, 'store preserves a negative verdict')

// --- runtime overrides ------------------------------------------------------
const capabilities = {
  'demo-vision': { model: 'demo-vision', efforts: ['low', 'high'], image: true },
}
const spec = runtime.modelSpecOf('demo-vision', capabilities)
check(spec.input.includes('image'), 'image capability overrides the static text-only default')
check(spec.thinkingLevelMap?.low === 'low' && spec.thinkingLevelMap?.high === 'high', 'accepted efforts are written into the map')
check(spec.thinkingLevelMap?.medium === null && spec.thinkingLevelMap?.max === null, 'unaccepted efforts are pinned to null')
check(spec.thinkingLevelMap?.off === undefined, 'off stays absent so DSH sends no reasoning_effort')
const hySpec = runtime.modelSpecOf('hy4-flash')
check(hySpec.input.includes('image') && hySpec.contextWindow === 1_000_000, 'hy4-flash defaults to vision and a 1M context window')
const snapSpec = runtime.modelSpecOf('deepseek-v4.1-flash-1017', {
  'deepseek-v4.1-flash': { model: 'deepseek-v4.1-flash', efforts: ['low'], image: false },
})
check(snapSpec.input.join(',') === 'text' && snapSpec.thinkingLevelMap?.low === 'low' && snapSpec.thinkingLevelMap?.high === null, 'a dated snapshot inherits its family capability override')

fs.rmSync(dir, { recursive: true, force: true })
console.log(failures.length === 0
  ? '\nverify:model-probe — all checks passed'
  : `\nverify:model-probe — ${failures.length} failing`)
process.exit(failures.length === 0 ? 0 : 1)
