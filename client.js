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
      button: 'Retry',
      buttonHint: 'Send the failed request again',
      idle: 'Nothing to retry: the last turn did not fail.',
      busy: 'The agent is still working.',
      gone: 'That conversation is no longer open.',
    },
    zh: {
      label: '重试失败的请求',
      button: '重试',
      buttonHint: '重新发送失败的请求',
      idle: '没有可重试的内容：上一轮没有失败。',
      busy: '智能体仍在工作。',
      gone: '该会话已不再打开。',
    },
  }

  /**
   * The inline control's look: a compact ghost button that inherits the
   * conversation's typography and colour, so it reads as part of the failed
   * row rather than as a foreign widget.
   */
  const BUTTON_STYLE = Object.freeze({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    marginTop: '6px',
    padding: '2px 10px',
    font: 'inherit',
    fontSize: '0.85em',
    lineHeight: '1.6',
    color: 'inherit',
    background: 'transparent',
    border: '1px solid currentColor',
    borderRadius: '999px',
    opacity: '0.8',
    cursor: 'pointer',
  })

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

  /**
   * Is this the bare F5 gesture?
   *
   * Deliberately exact: a modified F5 (browser devtools, a composition's own
   * chord) belongs to whoever asked for the modifier, and an auto-repeat F5
   * must not queue a second retry.
   * @param event - keydown event.
   * @returns true for F5 with no modifier, not repeating.
   */
  function isRetryKey(event) {
    return (
      event.code === 'F5' &&
      event.ctrlKey !== true &&
      event.metaKey !== true &&
      event.altKey !== true &&
      event.shiftKey !== true &&
      event.repeat !== true
    )
  }

  /**
   * Send the empty prompt that retries, after re-checking the guards at click
   * time: the button is rendered from a projection snapshot, and the agent may
   * have started work between that render and the click.
   * @param ctx - client root context.
   * @param sessionId - the conversation the row belongs to.
   * @returns nothing.
   */
  function sendRetry(ctx, sessionId) {
    const sessions = ctx.get('sessions')
    const binding = sessions === undefined || sessions === null ? undefined : sessions.binding(sessionId)
    if (binding === undefined || binding === null) return
    if (retryDecision(binding).kind !== 'ready') return
    const sent = binding.session.prompt([], 'queue')
    if (sent !== undefined && sent !== null && typeof sent.catch === 'function') {
      sent.catch(error => {
        console.warn(PACKAGE_ID + ': retry was refused — ' + String(error))
      })
    }
  }

  /**
   * Build the inline Retry control for the `conversation.chat.turnTail` slot.
   *
   * The failure projection holds the `turn/end` seq of the last turn that
   * failed; the tail row is handed the same seq for its turn (a failed turn has
   * no finalized assistant, so the owner passes the turn/end seq through). The
   * button therefore renders on exactly the failed turn, and a stale projection
   * cannot decorate an older turn.
   * @param deps - `{ctx, React, t}` from the mounting plugin.
   * @returns a function component.
   */
  function createRetryAction(deps) {
    const { ctx, React, t } = deps
    return function RetryAction(props) {
      const failureSeq = props.useProjection(CONTINUATION)
      const running = props.useSession(snapshot => snapshot.running) === true
      if (failureSeq === undefined || failureSeq === null) return null
      if (props.seq !== failureSeq || running) return null
      // Session-scope entries are handed their Session; the DOM fallback keeps
      // the button working if a composition stops passing it, at the cost of a
      // query only on that path.
      const sessionId = props.sessionId === undefined || props.sessionId === null
        ? sessionIdFrom(null)
        : props.sessionId
      if (sessionId === undefined) return null
      return React.createElement(
        'button',
        {
          type: 'button',
          style: BUTTON_STYLE,
          title: t('buttonHint'),
          'aria-label': t('buttonHint'),
          onClick: () => sendRetry(ctx, sessionId),
        },
        t('button'),
      )
    }
  }

  const api = {
    PACKAGE_ID,
    NS,
    SESSION_ATTR,
    DEFAULTS,
    COPY,
    BUTTON_STYLE,
    sessionIdFrom,
    retryDecision,
    resolveRetry,
    createRetryAction,
    isRetryKey,
  }

  if (typeof module !== 'undefined' && module !== null && typeof module === 'object') module.exports = api

  if (typeof window !== 'undefined' && window !== null && window.__ModuleLoader__) {
    window.__ModuleLoader__.load({
      id: PACKAGE_ID,
      factory(require) {
        return {
          inject: ['shortcuts', 'locale', 'slots'],
          apply(ctx) {
            const React = require('react')
            const t = ctx.locale.bind(NS)
            ctx.effect(() => ctx.locale.register(NS, COPY), PACKAGE_ID + ': dictionaries')
            ctx.effect(
              () =>
                ctx.slots.inject('conversation.chat.turnTail', () =>
                  ctx.slots.register(
                    { name: 'conversation.chat.turnTail', id: 'retry', order: 50, locale: NS },
                    createRetryAction({ ctx, React, t }),
                  ),
                ),
              PACKAGE_ID + ': failed-turn button',
            )
            // F5 cannot be a configurable default: ShortcutRegistry.register
            // rejects any default without a non-shift modifier
            // ("Reserved shortcut default"), and bindings created by a plugin
            // are validated for every runtime and platform. Fixed commands are
            // catalog-only, so this row exists to show F5 in Settings and to
            // warn a user who tries to bind it elsewhere - the key itself is
            // matched by the listener below.
            ctx.effect(
              () =>
                ctx.shortcuts.registerFixed({
                  id: 'conversation.retry',
                  label: () => t('label'),
                  keys: ['F5'],
                  group: 'conversation',
                  bindings: [{ code: 'F5', modifiers: [] }],
                }),
              PACKAGE_ID + ': shortcut catalog',
            )
            // The dispatcher only routes configurable commands, so F5 gets its
            // own listener in the capture phase: preventing the default there
            // is what stops the Web client from reloading the page, and
            // consuming a handled gesture keeps it away from other listeners.
            ctx.effect(() => {
              const onKeyDown = event => {
                if (!isRetryKey(event)) return
                const resolution = resolveRetry(ctx, event.target)
                if (resolution.status !== 'handled') return
                event.preventDefault()
                event.stopPropagation()
                resolution.run()
              }
              document.addEventListener('keydown', onKeyDown, true)
              return () => document.removeEventListener('keydown', onKeyDown, true)
            }, PACKAGE_ID + ': F5 listener')
          },
        }
      },
    })
  }
})()
