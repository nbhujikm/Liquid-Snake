const { test } = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const { readFileSync } = require('node:fs')
const swift = readFileSync(__dirname + '/../app/FeedSource.swift', 'utf8')
const wrapper = swift.split('let source = """')[1].split('"""')[0]
const collect = new vm.Script(swift.split('static let collect = #"""')[1].split('"""#')[0])
function run(body) {
    const code = wrapper.replace('\\(body)', () => body)
    const value = vm.runInNewContext(code, {}, {timeout: 500})
    return JSON.parse(JSON.stringify(value))
}

test('a valid empty feed is distinct from expired access', () => {
    assert.deepEqual(run('return {loggedIn:true,ids:[]}'), {loggedIn:true,ids:[]})
    for (const body of ['', 'return null', 'return []', 'return {loggedIn:false,ids:["AAAAAAAAAAA"]}'])
        assert.deepEqual(run(body), {loggedIn:false,ids:[]})
})

test('script result keeps first occurrence, accepts legacy arrays and bounds input', () => {
    const ids = ['b-_00000000','AAAAAAAAAAA']
    for (const body of ['return ids', 'return {loggedIn:true,ids}'])
        assert.deepEqual(run('const ids=["b-_00000000","AAAAAAAAAAA","b-_00000000"];' + body),
            {loggedIn:true,ids})
    assert.equal(run('return Array(500).fill("AAAAAAAAAAA")').ids.length, 1)
    for (const body of ['["bad"]','[null]','[123]','{ids:[]}','{loggedIn:1,ids:[]}',
                        '{loggedIn:true,ids:null}','Array(501).fill("AAAAAAAAAAA")'])
        assert.equal(run('return '+body), null)
    assert.throws(() => run('throw Error("invalid script")'), /invalid script/)
})

test('collector excludes forms, hidden links, credentials and extra query values', () => {
    const links = []
    const body = { innerHTML:'', appendChild() {} }
    const output = {body, createElement: () => ({
        setAttribute(key, value) { if (key === 'href') links.push(value) }
    })}
    const link = (href, form=false, visible=true) => ({
        href, localName:'a', parentElement:body, getAttribute:()=>null, closest:()=>form,
        getClientRects:()=>visible ? [1] : []
    })
    const document = {
        body, implementation:{createHTMLDocument:()=>output}, querySelector:()=>false,
        querySelectorAll:()=>[link('/a?id=AAAAAAAAAAA&extra=strip#fragment'),
            link('/form',true), link('/hidden',false,false), link('https://user@example.org'),
            link('http://example.org'),link('/b')]
    }
    const context = {document, URL, location:{href:'https://example.org/'}}
    collect.runInNewContext(context)
    assert.deepEqual(links, ['https://example.org/a?id=AAAAAAAAAAA','https://example.org/b'])
    document.querySelector = () => true
    assert.equal(collect.runInNewContext(context), '')
    assert.equal(links.length, 2)
})

test('WebKit ownership and offline execution contract', () => {
    assert.match(swift, /func releaseWeb\(\)[^}]*web\?\.stopLoading\(\)[^}]*web = nil/)
    assert.match(swift, /func finish\([\s\S]*?timeout\?\.cancel\(\)[^}]*releaseWeb\(\)\s+completion\(/)
    assert.match(swift, /self\.releaseWeb\(\)\s+self\.offline = true/)
    assert.match(swift, /create\(\.nonPersistent\(\),rules:list\)/)
    assert.match(swift, /connect-src 'none'/)
    assert.match(swift, /if offline \{ execute\(view\); return \}/)
    assert.doesNotMatch(swift, /httpCookieStore|document\.cookie|localStorage/)
})
