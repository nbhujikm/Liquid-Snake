const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { Script } = require('node:vm')

const swift = readFileSync(__dirname + '/../app/FeedSource.swift', 'utf8')
const source = swift.split('static let loginConfirmed = #"""')[1].split('"""#')[0]
const check = new Script(source)

test('only the YouTube return page can confirm the web login', () => {
    for (const url of [
        'https://accounts.google.com/v3/signin/identifier',
        'https://accounts.google.com/',
        'https://www.youtube.com/signin?next=%2F',
        'https://www.youtube.com.example.org/',
        'https://www.youtube.com:8443/',
        'http://www.youtube.com/'
    ]) {
        const window = { get ytcfg() { throw new Error('Unexpected page access') } }
        assert.equal(check.runInNewContext({ location: new URL(url), window }), false)
    }
})

test('a redirect alone is not confirmation, including when site configuration loads late', () => {
    for (const host of ['youtube.com', 'www.youtube.com', 'm.youtube.com']) {
        const page = { location: new URL('https://' + host + '/?app=m'), window: {} }
        assert.equal(check.runInNewContext(page), false)
        for (const state of [false, null, 'true', 1, true]) {
            page.window.ytcfg = { get(key) { assert.equal(key, 'LOGGED_IN'); return state } }
            assert.equal(check.runInNewContext(page), state === true)
        }
    }
})
