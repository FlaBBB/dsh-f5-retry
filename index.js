/**
 * dsh-f5-retry — host half.
 *
 * The plugin's behaviour lives in the browser: DSH exposes retry as a client
 * action (an empty prompt through the ordinary composer), so there is nothing
 * for the Host to register. This entry exists because the loader composes
 * *packages*, and the shell serves and mounts a package's `./client` bundle
 * from the row that mounted it — without a host entry there is no row, and the
 * shortcut never reaches the page.
 *
 * It declares nothing and injects nothing on purpose: an unloadable row would
 * fail the profile's composition, and a client-only feature must never be able
 * to do that.
 *
 * @module dsh-f5-retry
 */

/** Loader row name; also the `name:` a profile patch may address. */
export const name = 'f5-retry'

/** Mount unconditionally: the host side has no service dependencies. */
export const inject = []

/**
 * No-op mount. The client bundle registers `conversation.retry` on F5.
 * @returns undefined
 */
export function apply() {}
