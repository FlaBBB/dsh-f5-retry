/**
 * Unit tests for the shipped client bundle.
 *
 * `client.js` is a classic browser script, so it is loaded here through a VM
 * context with a stub `window.__ModuleLoader__` — the same path the shell takes.
 * Nothing about the file is mocked: the registrations, the guards, and the wire
 * call are the ones that ship.
 */
'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'client.js'), 'utf8')

/**
 * Load the bundle in a fresh browser-like context.
 * @returns the exported API, the registered module, and the sandbox.
 */
function load() {
  const registered = []
  const sandbox = {
    window: { __ModuleLoader__: { load: module => registered.push(module) } },
    module: { exports: {} },
    document: undefined,
    console,
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  vm.runInContext(SOURCE, sandbox, { filename: 'client.js' })
  return { api: sandbox.module.exports, registered, sandbox }
}

/** A binding whose projections and snapshot the test controls. */
function binding({ failureSeq = 42, session = {}, inbox = null, calls = [] } = {}) {
  const faces = {
    conversationContinuation: { getSnapshot: () => failureSeq },
    inbox: { getSnapshot: () => inbox },
  }
  return {
    session: {
      projections: {
        faceOf: name => {
          if (name in faces) return faces[name]
          throw new Error('no projection ' + name)
        },
      },
      getSnapshot: () => ({
        running: false,
        removed: false,
        openState: 'open',
        subagent: null,
        pendingSubmissions: [],
        ...session,
      }),
      prompt: (content, mode) => {
        calls.push({ content, mode })
        return Promise.resolve({ ok: true })
      },
    },
  }
}

/** A fake element inside a conversation root carrying `id`. */
function element(id, { nested = true } = {}) {
  const root = { getAttribute: name => (name === 'data-conversation-session' ? id : null) }
  return {
    closest: selector =>
      selector === '[data-conversation-session]' ? (nested ? root : root) : null,
  }
}

/** A client context whose `sessions` service answers with one binding. */
function clientCtx(bindings) {
  return {
    get: name => (name === 'sessions' ? { binding: id => bindings[id] } : undefined),
  }
}

/** A React stand-in: elements are plain data, so components are testable. */
const FAKE_REACT = {
  createElement: (type, props, ...children) => ({ type, props, children }),
}

/** Boot the client module the way the shell does. */
function boot({ bindings = {} } = {}) {
  const { registered } = load()
  assert.equal(registered.length, 1, 'one module registration')
  const module = registered[0]
  assert.equal(module.id, 'dsh-f5-retry', 'module id matches the package name')
  const client = module.factory(name => {
    if (name === 'react') return FAKE_REACT
    throw new Error('unexpected require: ' + name)
  })
  assert.deepEqual([...client.inject], ['shortcuts', 'locale', 'slots'])
  const effects = []
  const shortcuts = []
  const slots = []
  const slotsInjected = []
  const locale = {
    bind: ns => key => ns + ':' + key,
    register: (ns, copy) => {
      assert.equal(ns, 'plugin.f5Retry')
      assert.ok(copy.en && copy.zh)
      return () => {}
    },
  }
  const ctx = {
    locale,
    shortcuts: { register: command => (shortcuts.push(command), () => {}) },
    slots: {
      inject: (name, run) => {
        slotsInjected.push(name)
        return run()
      },
      register: (spec, component) => {
        slots.push({ spec, component })
        return () => {}
      },
    },
    effect: (run, label) => {
      effects.push(label)
      return run()
    },
    get: name => (name === 'sessions' ? { binding: id => bindings[id] } : undefined),
  }
  client.apply(ctx)
  return { shortcuts, slots, slotsInjected, effects, ctx }
}

test('the inline Retry control joins the turn-tail slot', () => {
  const { slots, slotsInjected } = boot()
  assert.deepEqual(slotsInjected, ['conversation.chat.turnTail'])
  assert.equal(slots.length, 1, 'one turn-tail entry')
  const [{ spec, component }] = slots
  assert.equal(spec.name, 'conversation.chat.turnTail')
  assert.equal(spec.id, 'retry')
  assert.equal(typeof component, 'function')
})

test('the shortcut is F5 on every device profile', () => {
  const { shortcuts } = boot()
  assert.equal(shortcuts.length, 1)
  const [command] = shortcuts
  assert.equal(command.id, 'conversation.retry')
  assert.equal(typeof command.label(), 'string')
  assert.ok(command.label().length > 0)
  for (const profile of [
    'desktop:macos',
    'desktop:windows',
    'desktop:linux',
    'web:macos',
    'web:windows',
    'web:linux',
  ]) {
    // VM-realm objects: compare fields, not prototypes.
    assert.equal(command.defaults[profile].code, 'F5', profile)
    assert.equal(command.defaults[profile].modifiers.length, 0, profile)
  }
  assert.deepEqual([...command.regions], ['page', 'editable'])
  assert.deepEqual([...command.modals], [])
  assert.ok(command.aliases.includes('retry'))
})

test('the session comes from the focused conversation', () => {
  const { api } = load()
  assert.equal(api.sessionIdFrom(element('session-1')), 'session-1')
  assert.equal(api.sessionIdFrom(null), undefined)
})

test('a conversation with a failed turn is ready to retry', () => {
  const { api } = load()
  { const decision = api.retryDecision(binding()); assert.equal(decision.kind, 'ready'); assert.equal(decision.failureSeq, 42) }
})

test('a successful last turn leaves nothing to retry', () => {
  const { api } = load()
  // `null`, not `undefined`: the fixture's default would otherwise supply a seq.
  assert.equal(api.retryDecision(binding({ failureSeq: null })).kind, 'idle')
})

test('a running agent, a pending submission, or a queued steer is busy', () => {
  const { api } = load()
  assert.equal(api.retryDecision(binding({ session: { running: true } })).kind, 'busy')
  assert.equal(api.retryDecision(binding({ session: { pendingSubmissions: [{}] } })).kind, 'busy')
  assert.equal(api.retryDecision(binding({ session: { subagent: 'sa-1' } })).kind, 'busy')
  assert.equal(api.retryDecision(binding({ failureSeq: 7, inbox: { 'next-turn': [{}] } })).kind, 'busy')
  assert.equal(
    api.retryDecision(binding({ failureSeq: 7, inbox: { 'next-step': [{ source: { kind: 'user' } }] } })).kind,
    'busy',
  )
})

test('a closed or removed session is gone', () => {
  const { api } = load()
  assert.equal(api.retryDecision(binding({ session: { openState: 'released' } })).kind, 'gone')
  assert.equal(api.retryDecision(binding({ session: { removed: true } })).kind, 'gone')
})

test('a missing projection is idle, not a throw', () => {
  const { api } = load()
  const noProjections = { session: { projections: { faceOf: () => { throw new Error('absent') } }, getSnapshot: () => ({}) } }
  assert.equal(api.retryDecision(noProjections).kind, 'idle')
})

test('F5 sends the empty prompt that the Retry button sends', () => {
  const { api } = load()
  const calls = []
  const target = element('session-1')
  const resolution = api.resolveRetry(clientCtx({ 'session-1': binding({ calls }) }), target)
  assert.equal(resolution.status, 'handled')
  assert.deepEqual(calls, [], 'nothing is sent until the action runs')
  resolution.run()
  // The argued array comes from the VM realm, so compare its shape, not its prototype.
  assert.equal(calls.length, 1)
  assert.equal(calls[0].mode, 'queue')
  assert.equal(calls[0].content.length, 0)
})

test('F5 is consumed inside a conversation even when nothing can be retried', () => {
  const { api } = load()
  const calls = []
  const idle = binding({ failureSeq: null, calls })
  const resolution = api.resolveRetry(clientCtx({ 'session-1': idle }), element('session-1'))
  assert.equal(resolution.status, 'handled', 'a Web F5 must not reload the page')
  resolution.run()
  assert.deepEqual(calls, [])
})

test('F5 outside any conversation passes through', () => {
  const { api } = load()
  const resolution = api.resolveRetry(clientCtx({}), null)
  assert.equal(resolution.status, 'pass')
})

test('an unknown session is consumed without sending', () => {
  const { api } = load()
  const resolution = api.resolveRetry(clientCtx({}), element('gone'))
  assert.equal(resolution.status, 'handled')
  resolution.run()
})

// ---- inline button -------------------------------------------------------

/** Props the turn-tail slot hands its entries. */
function tailProps({ seq, sessionId = 'session-1', failureSeq, running = false }) {
  return {
    seq,
    sessionId,
    useProjection: name => (name === 'conversationContinuation' ? failureSeq : undefined),
    useSession: selector => selector({ running }),
  }
}

test('the failed turn gets an inline Retry button', () => {
  const { api } = load()
  const calls = []
  const component = api.createRetryAction({
    ctx: clientCtx({ 'session-1': binding({ calls }) }),
    React: FAKE_REACT,
    t: key => key,
  })
  const element = component(tailProps({ seq: 42, failureSeq: 42 }))
  assert.equal(element.type, 'button')
  assert.equal(element.children[0], 'button')
  assert.equal(element.props.title, 'buttonHint')
  element.props.onClick()
  assert.equal(calls.length, 1, 'one empty prompt')
  assert.equal(calls[0].mode, 'queue')
  assert.equal(calls[0].content.length, 0)
})

test('other turns stay unadorned', () => {
  const { api } = load()
  const component = api.createRetryAction({
    ctx: clientCtx({}),
    React: FAKE_REACT,
    t: key => key,
  })
  assert.equal(component(tailProps({ seq: 41, failureSeq: 42 })), null, 'different seq')
  assert.equal(component(tailProps({ seq: 42, failureSeq: null })), null, 'no failure')
  assert.equal(component(tailProps({ seq: 42, failureSeq: 42, running: true })), null, 'agent busy')
})

test('a click re-checks the guards before sending', () => {
  const { api } = load()
  const calls = []
  const busy = binding({ calls, session: { running: true } })
  const component = api.createRetryAction({
    ctx: clientCtx({ 'session-1': busy }),
    React: FAKE_REACT,
    t: key => key,
  })
  const element = component(tailProps({ seq: 42, failureSeq: 42 }))
  element.props.onClick()
  assert.equal(calls.length, 0, 'a race with a starting turn sends nothing')
})
