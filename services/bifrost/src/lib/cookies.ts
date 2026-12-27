import type { Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'

// Every cookie is sent as `__Host-<name>`: Secure, path `/` and no Domain, so a
// sibling subdomain or a plain-HTTP page can't set or overwrite it.

export function getHostCookie(c: Context, name: string): string | undefined {
	return getCookie(c, name, 'host')
}

export function setHostCookie(c: Context, name: string, value: string, maxAge: number): void {
	setCookie(c, name, value, {
		prefix: 'host',
		httpOnly: true,
		secure: true,
		sameSite: 'Lax',
		path: '/',
		maxAge,
	})
}

export function deleteHostCookie(c: Context, name: string): void {
	deleteCookie(c, name, { prefix: 'host', secure: true, path: '/' })
}
