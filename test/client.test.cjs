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
  const listeners = []
  const sandbox = {
    window: { __ModuleLoader__: { load: module => registered.push(module) } },
    module: { exports: {} },
    document: {
      activeElement: null,
      querySelectorAll: () => [],
      addEventListener: (type, handler) => listeners.push({ type, handler }),
      removeEventListener: () => {},
    },
    console,
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  vm.runInContext(SOURCE, sandbox, { filename: 'client.js' })
  return { api: sandbox.module.exports, registered, sandbox, listeners }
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
  const fixed = []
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
    shortcuts: {
      register: command => (shortcuts.push(command), () => {}),
      registerFixed: command => (fixed.push(command), () => {}),
    },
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
  return { shortcuts, fixed, slots, slotsInjected, effects, ctx }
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

test('F5 is a fixed catalog entry, not a configurable default', () => {
  const { fixed, shortcuts } = boot()
  assert.deepEqual(shortcuts, [], 'register() would throw: F5 needs a modifier')
  assert.equal(fixed.length, 1)
  const [command] = fixed
  assert.equal(command.id, 'conversation.retry')
  assert.deepEqual([...command.keys], ['F5'])
  assert.equal(typeof command.label(), 'string')
  assert.ok(command.label().length > 0)
  assert.equal(command.bindings.length, 1)
  assert.equal(command.bindings[0].code, 'F5')
  assert.equal(command.bindings[0].modifiers.length, 0)
})

test('the F5 listener consumes the key and retries', () => {
  const { registered, listeners, sandbox } = load()
  const calls = []
  const ctxSessions = { binding: id => (id === 'session-1' ? binding({ calls }) : undefined) }
  const module = registered[0]
  const client = module.factory(name => (name === 'react' ? FAKE_REACT : undefined))
  const effects = []
  client.apply({
    locale: { bind: () => key => key, register: () => () => {} },
    shortcuts: { register: () => () => {}, registerFixed: () => () => {} },
    slots: { inject: (name, run) => run(), register: () => () => {} },
    effect: (run, label) => {
      effects.push(label)
      return run()
    },
    get: name => (name === 'sessions' ? ctxSessions : undefined),
  })
  const keydown = listeners.find(listener => listener.type === 'keydown')
  assert.ok(keydown, 'a keydown listener is installed')
  assert.equal(keydown.handler.length, 1)

  // The conversation root the event bubbles from.
  sandbox.document.activeElement = null
  const element = { closest: () => ({ getAttribute: () => 'session-1' }) }
  let prevented = 0
  let stopped = 0
  keydown.handler({
    code: 'F5',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    target: element,
    preventDefault: () => (prevented += 1),
    stopPropagation: () => (stopped += 1),
  })
  assert.equal(prevented, 1, 'the browser default is suppressed')
  assert.equal(stopped, 1)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].mode, 'queue')
})

test('a modified or repeated F5 is left alone', () => {
  const { api } = load()
  const base = { code: 'F5', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false }
  assert.equal(api.isRetryKey(base), true)
  assert.equal(api.isRetryKey({ ...base, ctrlKey: true }), false)
  assert.equal(api.isRetryKey({ ...base, shiftKey: true }), false)
  assert.equal(api.isRetryKey({ ...base, repeat: true }), false)
  assert.equal(api.isRetryKey({ ...base, code: 'F4' }), false)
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
