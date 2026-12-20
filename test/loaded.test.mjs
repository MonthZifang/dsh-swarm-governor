/**
 * Is the code the browser runs the code on disk?
 *
 * The big problem when a fix "does not help" is that the browser may still be
 * running an old client bundle. This check reports what the running Host
 * actually composed and served:
 *
 *   node --test test/loaded.test.mjs
 *
 * It is read-only: no profile file is written. When the Host is reachable it
 * prints the composed entry revision for this package and fetches that bundle,
 * then tells you whether it carries the expected marker (`API = '/api/…'` for
 * 0.5.2 and later). Pass `SWARM_DSH_ORIGIN` + `SWARM_DSH_TOKEN` to check a Host
 * that needs authentication.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const PACKAGE = 'dsh-swarm-governor'
const MARKER = "/api/swarm-governor/"
const ORIGIN = process.env.SWARM_DSH_ORIGIN ?? 'http://127.0.0.1:3080'
const TOKEN = process.env.SWARM_DSH_TOKEN ?? ''

function headers() {
  return TOKEN ? { cookie: `dsh_token=${TOKEN}`, accept: '*/*' } : { accept: '*/*' }
}

test('the installed client on disk uses absolute API paths', () => {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  assert.equal(source.includes(MARKER), true, `client.js should contain ${MARKER}`)
  assert.equal(/fetch\('api\//.test(source), false, 'client.js must not fetch relative api/ paths')
})

test('report which client bundle the running Host serves', async () => {
  let boot
  try {
    const res = await fetch(`${ORIGIN}/`, { headers: headers() })
    if (!res.ok) {
      console.log(`[loaded] Host answered ${res.status} on / — set SWARM_DSH_TOKEN to inspect a secured Host`)
      return
    }
    const html = await res.text()
    const match = /__DSH_BOOT__\s*=\s*(\{[\s\S]*?\})<\/script>/.exec(html)
    if (!match) {
      console.log('[loaded] no __DSH_BOOT__ in the page (pre-boot or non-Web Host)')
      return
    }
    boot = JSON.parse(match[1])
  } catch (error) {
    console.log(`[loaded] Host not reachable at ${ORIGIN}: ${String(error)}`)
    return
  }
  const entry = (boot.entries ?? []).find((row) => row.id === PACKAGE)
  if (!entry) {
    console.log(`[loaded] ${PACKAGE} is not in the composed client graph (plugin inactive?)`)
    return
  }
  console.log(`[loaded] ${PACKAGE} entry rev=${entry.rev ?? '?'} url=${entry.url ?? '?'}`)
  const bundleUrl = entry.url ? new URL(String(entry.url), ORIGIN).href : undefined
  if (!bundleUrl) return
  const bundle = await fetch(bundleUrl, { headers: headers() })
  const body = bundle.ok ? await bundle.text() : ''
  console.log(`[loaded] bundle ${bundle.status} ${body.length} bytes; marker=${body.includes(MARKER)}`)
})
