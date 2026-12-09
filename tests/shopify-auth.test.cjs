const test = require('node:test')
const assert = require('node:assert/strict')
const { createLoader } = require('./helpers/load-typescript.cjs')

function harness(tokenResponses) {
  const calls = []
  let issued = 0
  const fetch = async (url, init = {}) => {
    const href = String(url)
    calls.push({ href, init })
    if (href.endsWith('/admin/oauth/access_token')) {
      const next = tokenResponses[Math.min(issued++, tokenResponses.length - 1)]
      return new Response(next.body, { status: next.status })
    }
    const token = new Headers(init.headers).get('x-shopify-access-token')
    return new Response('{}', { status: token === 'stale' ? 401 : 200 })
  }
  const auth = createLoader({ fetch })('lib/ecommerce/shopify-auth.ts')
  return { auth, calls, tokenCalls: () => calls.filter(c => c.href.endsWith('/admin/oauth/access_token')) }
}

const ok = token => ({ status: 200, body: JSON.stringify({ access_token: token, scope: 'read_orders', expires_in: 86399 }) })
const creds = { consumer_key: 'client-id', consumer_secret: 'client-secret' }

test('exchanges Client ID / Secret with the client credentials grant and caches the token', async () => {
  const { auth, tokenCalls } = harness([ok('tok-1')])
  assert.equal(await auth.shopifyAccessToken('loja.myshopify.com', creds), 'tok-1')
  assert.equal(await auth.shopifyAccessToken('loja.myshopify.com', creds), 'tok-1')
  assert.equal(tokenCalls().length, 1)
  const { href, init } = tokenCalls()[0]
  assert.equal(href, 'https://loja.myshopify.com/admin/oauth/access_token')
  assert.equal(init.method, 'POST')
  assert.equal(init.redirect, 'error')
  assert.equal(new Headers(init.headers).get('content-type'), 'application/x-www-form-urlencoded')
  assert.deepEqual(Object.fromEntries(init.body), { grant_type: 'client_credentials', client_id: 'client-id', client_secret: 'client-secret' })
})

test('a rejected token is renewed once and the request retried', async () => {
  const { auth, tokenCalls } = harness([ok('stale'), ok('fresh')])
  const res = await auth.shopifyFetch('loja.myshopify.com', creds, auth.shopifyApiUrl('loja.myshopify.com', 'shop.json'))
  assert.equal(res.status, 200)
  assert.equal(tokenCalls().length, 2)
})

test('legacy shpat_ stores keep using their saved token without any exchange', async () => {
  const { auth, tokenCalls } = harness([ok('unused')])
  assert.equal(await auth.shopifyAccessToken('loja.myshopify.com', { access_token: 'shpat_abc' }), 'shpat_abc')
  assert.equal(tokenCalls().length, 0)
  await assert.rejects(auth.shopifyAccessToken('loja.myshopify.com', {}), /Client ID e o Client Secret/)
})

test('the secret is only sent to a *.myshopify.com address', async () => {
  const { auth, calls } = harness([ok('tok')])
  await assert.rejects(auth.shopifyAccessToken('www.minhaloja.pt', creds), /myshopify\.com/)
  assert.equal(calls.length, 0)
})

test('Shopify token errors become actionable messages', async () => {
  const { auth } = harness([{ status: 400, body: '{"error":"shop_not_permitted","error_description":"Client credentials cannot be performed on this shop."}' }])
  await assert.rejects(auth.shopifyAccessToken('loja.myshopify.com', creds), /mesma organização/)
  assert.match(auth.shopifyTokenError(401, '{"error":"invalid_client"}'), /Client ID ou Client Secret inválidos/)
  assert.match(auth.shopifyTokenError(404, ''), /Loja não encontrada/)
})

test('legacy stores are never broken by leftover or wrong Client ID / Secret', async () => {
  const { auth, tokenCalls } = harness([{ status: 401, body: '{"error":"invalid_client"}' }])
  // WooCommerce keys left over from the old form are ignored.
  assert.equal(await auth.shopifyAccessToken('loja.myshopify.com', { access_token: 'shpat_abc', consumer_key: 'ck_1', consumer_secret: 'cs_1' }), 'shpat_abc')
  assert.equal(tokenCalls().length, 0)
  // A rejected Dev Dashboard app falls back to the saved shpat_ token.
  assert.equal(await auth.shopifyAccessToken('loja.myshopify.com', { access_token: 'shpat_abc', ...creds }), 'shpat_abc')
  assert.equal(tokenCalls().length, 1)
})
