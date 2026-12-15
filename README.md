# dsh-f5-retry

Press **F5** to retry the last failed generation in [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness),
the way oh-my-pi does it.

Stock DSH already retries a failed request on its own (`dsh-llm-retry`) and already gives the failure a button:
when a turn ends in error the composer's primary action becomes **Retry**. What it does not give it is a key.
This plugin adds one — `conversation.retry`, bound to F5 on every device profile, editable in
**Settings → Shortcuts** as *Retry the failed request*.

## How it retries, and why that way

Retrying is not a special Host call. The composer's Retry button runs
`InputHub.retry(sessionId, failureSeq)`, which checks that the last failed turn/end is still the displayed one and
then submits an **empty** prompt through the ordinary composer with `allowEmpty`. That flag is client-only: the
submit state machine drops `''` unless it is set, so the Host only ever sees "an empty prompt on a conversation
whose last request failed".

`SessionBinding.session.prompt(content, mode)` is the public client call behind that submit. The plugin therefore
calls `prompt([], 'queue')` — the same wire call, no private access to the InputBar's hub, no synthetic clicks.

## What it refuses to do

The Retry button is gated, and so is the key. The plugin mirrors the guards a shortcut can observe, so F5 never
races work that is already moving:

| Condition | Result |
|---|---|
| Last turn succeeded (no `conversationContinuation` seq) | consumed, nothing sent |
| Agent running, a subagent attached, a submission pending | consumed, nothing sent |
| A human message queued in `next-step` or `next-turn` | consumed, nothing sent |
| Conversation closed, released, or removed | consumed, nothing sent |
| No conversation under focus, and not exactly one mounted | passed through |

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

## Change the key

Settings → Shortcuts lists the command as *Retry the failed request*. Pick another binding there; the plugin
declares F5 as the default only, so an override survives restarts and updates.

## Layout

```text
index.js        host half: an empty loader row (the client bundle needs a mounted package)
client.js       the shortcut: resolve the conversation, gate, send the empty prompt
test/           unit tests over the shipped client.js, run in a VM with a fake module loader
install.sh      link + declare + patch
uninstall.sh    unpatch + undeclare + unlink
```

`package.json` carries the shell's contract: `exports["./client"]` plus `dsh.client.platform = "web"` and the two
client packages it injects (`dsh-client-shortcuts`, `dsh-client-locale`).

## Test

```sh
node --test test/*.test.cjs
```

The tests load `client.js` through `vm` with a stub `window.__ModuleLoader__` — the same entry the shell uses — and
cover the shortcut registration, the F5 defaults, every guard, and the wire call.

## License

MIT — see [LICENSE](LICENSE).
