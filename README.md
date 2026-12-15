# dsh-f5-retry

Press **F5** to retry the last failed generation in [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness),
the way oh-my-pi does it.

Stock DSH already retries a failed request on its own (`dsh-llm-retry`) and already gives the failure a button —
but only in the composer, where the primary action turns into **Retry** while it stays empty. The failed turn in
the transcript itself is informational: a red status row with a title and the provider message, no action.

This plugin adds both halves:

- **a Retry button on the failed turn**, inside the transcript row, where the reader is already looking;
- **F5**, on every device profile, listed in **Settings → Shortcuts** as *Retry the failed request*.

## How it retries, and why that way

Retrying is not a special Host call. The composer's Retry button runs
`InputHub.retry(sessionId, failureSeq)`, which checks that the last failed turn/end is still the displayed one and
then submits an **empty** prompt through the ordinary composer with `allowEmpty`. That flag is client-only: the
submit state machine drops `''` unless it is set, so the Host only ever sees "an empty prompt on a conversation
whose last request failed".

`SessionBinding.session.prompt(content, mode)` is the public client call behind that submit. The plugin therefore
calls `prompt([], 'queue')` — the same wire call, no private access to the InputBar's hub, no synthetic clicks.

## Where the button lives

The transcript's failed turn is a `turn-error` node, and the plugin does not replace that renderer — it contributes
to the **turn tail**, the `conversation.chat.turnTail` list every completed or failed turn ends with. The entry
renders only when the failure projection's sequence equals the tail's own sequence:

```js
useProjection('conversationContinuation') === props.seq   // the turn that failed, and no other
```

That sequence is the `turn/end` event's seq on both sides: the projection stores it when a turn fails, and the tail
row is handed `turn/end`'s seq for its turn. A stale failure therefore cannot decorate an older turn, and a
successful turn shows nothing.

## What it refuses to do

The Retry button is gated, and so is the key. The plugin mirrors the guards a shortcut can observe, so F5 never
races work that is already moving:

| Condition | Result |
|---|---|
| Last turn succeeded (no `conversationContinuation` seq) | consumed, nothing sent |
| Agent running, a subagent attached, a submission pending | consumed, nothing sent |
| A human message queued in `next-step` or `next-turn` | consumed, nothing sent |
| Conversation closed, released, removed | consumed, nothing sent |
| No conversation under focus, and not exactly one mounted | passed through |

The button applies the same guards, at render time and again at click time — the agent may start a turn between the
two, and a retry racing a fresh turn is exactly the case that must send nothing.

F5 is consumed whenever a conversation is present, including when nothing can be retried. In the Web client the
browser default for F5 is a full page reload, which must never be one keystroke away from a failed turn.

## Install

```sh
git clone https://github.com/FlaBBB/dsh-f5-retry ~/dev/dsh-f5-retry
~/dev/dsh-f5-retry/install.sh --dry-run     # print the actions, change nothing
~/dev/dsh-f5-retry/install.sh               # link, declare, patch the "desktop" profile
```

`--profile <name>` targets another profile; `DSH_PROFILE` and `DSH_HOME` work too. The installer is idempotent and
does three things:

1. symlinks the checkout into the profile's module root as `dsh-f5-retry`;
2. declares `"dsh-f5-retry": "link:<checkout>"` in the profile's `package.json` — load-bearing, because the desktop
   application's patch preflight refuses an inserted row whose package is not a declared dependency;
3. appends one marker-guarded `insert` row to `cordis.patch.yml`, dropping a template's `[]` document first and
   validating the result as YAML.

Restart the profile afterwards. `./uninstall.sh` reverses all three.

## Why F5 is not rebindable

`ShortcutRegistry.register` refuses any default without a non-shift modifier — F5 alone fails validation with
`Reserved shortcut default`, and plugin defaults are validated for every runtime and platform, so no plugin can
offer it as a configurable default. `registerFixed` is catalog-only, so the plugin does two things instead:

1. registers F5 as a **fixed** entry, which is what makes it appear in Settings → Shortcuts and warns anyone who
   tries to bind F5 elsewhere;
2. matches the key with its own capture-phase `keydown` listener, calling `preventDefault()` when it handles the
   gesture — that is what stops the Web client from reloading the page.

The same rule makes bare function keys unusable for every shipped command: no DSH shortcut binds an F-key. F5 is
exact — `Ctrl+F5`, `Shift+F5`, and auto-repeat are left to whoever asked for them.

## Layout

```text
index.js        host half: an empty loader row (the client bundle needs a mounted package)
client.js       the failed-turn button and the F5 shortcut, sharing one guarded send
test/           unit tests over the shipped client.js, run in a VM with a fake module loader
install.sh      link + declare + patch
uninstall.sh    unpatch + undeclare + unlink
```

`package.json` carries the shell's contract: `exports["./client"]` plus `dsh.client.platform = "web"` and the three
client packages it injects (`dsh-client-shortcuts`, `dsh-client-locale`, `dsh-client-ui-slots`).

## Test

```sh
node --test test/*.test.cjs
```

The tests load `client.js` through `vm` with a stub `window.__ModuleLoader__` — the same entry the shell uses — and
cover the fixed catalog entry, the keydown listener (including that it suppresses the browser default), the
turn-tail button, every guard, and the wire call.

## License

MIT — see [LICENSE](LICENSE).
