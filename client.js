/**
 * dsh-f5-retry — F5 re-runs the last failed generation.
 *
 * The browser half of the plugin. DSH already exposes retry as a *button*: when
 * a turn fails, the composer's primary action becomes Retry and runs
 * `InputHub.retry(sessionId, failureSeq)`, which submits an **empty** prompt
 * with `allowEmpty` through the ordinary composer. That flag is client-only —
 * the submit state machine refuses `''` unless it is set — so the retry intent
 * the Host receives is simply "an empty prompt".
 *
 * `SessionBinding.session.prompt(content, mode)` is the public client wire call
 * behind that submit, so `prompt([], 'queue')` reproduces the Retry button
 * exactly, without reaching into the InputBar's private hub. This module adds
 * the key: a Shortcuts command (`conversation.retry`, F5) that resolves the
 * focused conversation, checks the same predicates the button gates on, and
 * sends the empty prompt.
 *
 * Loaded by the shell through `window.__ModuleLoader__`; the host half is
 * `index.js`, which exists so the loader row composes. `module.exports` is set
 * for the unit tests, which run this exact file in a VM.
 *
 * @module dsh-f5-retry/client
 */

;(function () {
  'use strict'

  /**
   * The package name. The shell looks the client module up under the package
   * that served `./client` and rejects a mismatched id.
   */
  const PACKAGE_ID = 'dsh-f5-retry'

  /** Locale namespace for the shortcut label and its refusal reasons. */
  const NS = 'plugin.f5Retry'

  /**
   * The attribute the conversation root carries on its session body
   * (`ConversationRoot`): one per mounted conversation, valued with the
   * Session id. The focused element inside it names the target.
   */
  const SESSION_ATTR = 'data-conversation-session'

  /**
   * Host projection holding the sequence of the last turn/end that failed, and
   * cleared when a later turn succeeds. `InputHub.retry` refuses to act unless
   * the caller passes exactly this value, so it is both the "is there something
   * to retry" test and the staleness token.
   */
  const CONTINUATION = 'conversationContinuation'

  /** Reasoning shown when F5 has nothing to act on. */
  const COPY = {
    en: {
      label: 'Retry the failed request',
      idle: 'Nothing to retry: the last turn did not fail.',
      busy: 'The agent is still working.',
      gone: 'That conversation is no longer open.',
    },
    zh: {
      label: '重试失败的请求',
      idle: '没有可重试的内容：上一轮没有失败。',
      busy: '智能体仍在工作。',
      gone: '该会话已不再打开。',
    },
  }

  /**
   * Physical `code` values, not generated `key` values: F5 has the same code on
   * every layout. Bound on every device profile — an omitted profile is unbound,
   * and the shortcut should not silently exist on only half the machines.
   */
  const DEFAULTS = Object.freeze({
    'desktop:macos': { code: 'F5', modifiers: [] },
    'desktop:windows': { code: 'F5', modifiers: [] },
    'desktop:linux': { code: 'F5', modifiers: [] },
    'web:macos': { code: 'F5', modifiers: [] },
    'web:windows': { code: 'F5', modifiers: [] },
    'web:linux': { code: 'F5', modifiers: [] },
  })

  /**
   * Read one projection snapshot without letting a composition that omits it
   * throw out of a shortcut resolver (the dispatcher runs these synchronously).
   * @param binding - client Session binding.
   * @param name - projection name.
   * @returns the snapshot, or `undefined`.
   */
  function projection(binding, name) {
    try {
      return binding.session.projections.faceOf(name).getSnapshot()
    } catch (_error) {
      return undefined
    }
  }

  /**
   * The element the shortcut resolves against: the event target, else whatever
   * holds focus when the input carried no DOM target.
   * @param target - the context target, or null.
   * @returns an element, or null.
   */
  function elementOf(target) {
    if (target !== null && target !== undefined && typeof target.closest === 'function') return target
    const active = typeof document === 'undefined' ? null : document.activeElement
    return active !== null && active !== undefined && typeof active.closest === 'function' ? active : null
  }

  /**
   * The Session id F5 would act on.
   *
   * Focus decides when it is inside a conversation. With focus elsewhere (the
   * settings page, a sidebar field) the answer is a mounted conversation only
   * when exactly one exists — several open tabs make the target ambiguous, and
   * retrying the wrong conversation is worse than a dead key.
   * @param target - the shortcut context target, or null.
   * @returns the Session id, or `undefined` when no single target exists.
   */
  function sessionIdFrom(target) {
    const element = elementOf(target)
    const root = element === null ? null : element.closest('[' + SESSION_ATTR + ']')
    if (root !== null) {
      const id = root.getAttribute(SESSION_ATTR)
      return id === null || id === '' ? undefined : id
    }
    if (typeof document === 'undefined') return undefined
    const mounted = document.querySelectorAll('[' + SESSION_ATTR + ']')
    if (mounted.length !== 1) return undefined
    const only = mounted[0].getAttribute(SESSION_ATTR)
    return only === null || only === '' ? undefined : only
  }

  /**
   * Decide whether this binding can retry, mirroring the guards of
   * `InputHub.retry` that a shortcut can observe. The composer-only guards
   * (draft text, attachments, claim phase) are absent by design: F5 is a
   * keyboard action on the conversation, and the Host refuses an empty prompt
   * on a busy agent on its own.
   * @param binding - client Session binding.
   * @returns `{ kind: 'ready', failureSeq }`, `'busy'`, `'gone'`, or `'idle'`.
   */
  function retryDecision(binding) {
    const failureSeq = projection(binding, CONTINUATION)
    if (failureSeq === undefined || failureSeq === null) return { kind: 'idle' }
    let snapshot
    try {
      snapshot = binding.session.getSnapshot()
    } catch (_error) {
      return { kind: 'gone' }
    }
    if (snapshot === undefined || snapshot === null) return { kind: 'gone' }
    if (snapshot.removed === true) return { kind: 'gone' }
    if (snapshot.openState !== undefined && snapshot.openState !== 'open') return { kind: 'gone' }
    if (snapshot.running === true) return { kind: 'busy' }
    if (snapshot.subagent !== undefined && snapshot.subagent !== null) return { kind: 'busy' }
    if (Array.isArray(snapshot.pendingSubmissions) && snapshot.pendingSubmissions.length > 0) {
      return { kind: 'busy' }
    }
    const inbox = projection(binding, 'inbox')
    if (inbox !== undefined && inbox !== null) {
      if (Array.isArray(inbox['next-turn']) && inbox['next-turn'].length > 0) return { kind: 'busy' }
      const queued = Array.isArray(inbox['next-step']) ? inbox['next-step'] : []
      const human = queued.some(
        message =>
          message !== null &&
          typeof message === 'object' &&
          message.source !== null &&
          typeof message.source === 'object' &&
          message.source.kind === 'user',
      )
      if (human) return { kind: 'busy' }
    }
    return { kind: 'ready', failureSeq }
  }

  /**
   * Resolve the shortcut for one dispatch.
   *
   * A conversation that is present but cannot retry still consumes F5: in the
   * Web client the default action for the key is a full page reload, which
   * must never be one keystroke away from a failed turn.
   * @param ctx - client root context.
   * @param target - the shortcut context target, or null.
   * @returns a shortcut resolution.
   */
  function resolveRetry(ctx, target) {
    const id = sessionIdFrom(target)
    if (id === undefined) return { status: 'pass' }
    const sessions = ctx.get('sessions')
    const binding = sessions === undefined || sessions === null ? undefined : sessions.binding(id)
    if (binding === undefined || binding === null) return { status: 'handled', run: noop }
    const decision = retryDecision(binding)
    if (decision.kind !== 'ready') return { status: 'handled', run: noop }
    return {
      status: 'handled',
      run: () => {
        const sent = binding.session.prompt([], 'queue')
        if (sent !== undefined && sent !== null && typeof sent.catch === 'function') {
          sent.catch(error => {
            console.warn(PACKAGE_ID + ': retry was refused — ' + String(error))
          })
        }
      },
    }
  }

  /** A resolved action that does nothing: F5 is consumed, no work is sent. */
  function noop() {}

  const api = { PACKAGE_ID, NS, SESSION_ATTR, DEFAULTS, COPY, sessionIdFrom, retryDecision, resolveRetry }

  if (typeof module !== 'undefined' && module !== null && typeof module === 'object') module.exports = api

  if (typeof window !== 'undefined' && window !== null && window.__ModuleLoader__) {
    window.__ModuleLoader__.load({
      id: PACKAGE_ID,
      factory() {
        return {
          inject: ['shortcuts', 'locale'],
          apply(ctx) {
            const t = ctx.locale.bind(NS)
            ctx.effect(() => ctx.locale.register(NS, COPY), PACKAGE_ID + ': dictionaries')
            ctx.effect(() => {
              const dispose = ctx.shortcuts.register({
                id: 'conversation.retry',
                label: () => t('label'),
                aliases: ['retry', 'retry request', 'retry turn', 'f5'],
                defaults: DEFAULTS,
                regions: ['page', 'editable'],
                modals: [],
                resolve: context => resolveRetry(ctx, context.target),
              })
              return dispose
            }, PACKAGE_ID + ': shortcut')
          },
        }
      },
    })
  }
})()
