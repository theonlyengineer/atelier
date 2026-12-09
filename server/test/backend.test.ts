import { test } from 'node:test'
import assert from 'node:assert/strict'
// @ts-ignore the extension is plain JS with no declarations
import { parseBackend, candidates, socketUrl, permissionFor } from '../../extension/src/backend.js'

test('empty and the loopback default both mean the default', () => {
  assert.deepEqual(parseBackend(''), { origin: '' })
  assert.deepEqual(parseBackend('  '), { origin: '' })
  assert.deepEqual(parseBackend('127.0.0.1'), { origin: '' })
  assert.deepEqual(parseBackend('http://127.0.0.1:7718'), { origin: '' })
})

test('a bare host gets the daemon port; an explicit scheme is taken as written', () => {
  assert.equal(parseBackend('192.168.0.100').origin, 'http://192.168.0.100:7717')
  assert.equal(parseBackend('192.168.0.100:9000').origin, 'http://192.168.0.100:9000')
  assert.equal(parseBackend('https://atelier.example.com').origin, 'https://atelier.example.com')
  assert.equal(parseBackend('https://atelier.example.com/some/path?x=1').origin, 'https://atelier.example.com')
})

test('things that are not addresses are refused', () => {
  assert.ok(parseBackend('ftp://host').error)
  assert.ok(parseBackend('http://').error)
  assert.ok(parseBackend('not an address').error)
})

test('candidates, socket url and permission follow the backend', () => {
  assert.equal(candidates('').length, 4)
  assert.equal(candidates('')[0], 'http://127.0.0.1:7717')
  assert.deepEqual(candidates('https://a.example'), ['https://a.example'])
  assert.equal(socketUrl('http://h:1'), 'ws://h:1/ws')
  assert.equal(socketUrl('https://h'), 'wss://h/ws')
  assert.equal(permissionFor(''), null)
  assert.equal(permissionFor('https://a.example'), 'https://a.example/*')
})
