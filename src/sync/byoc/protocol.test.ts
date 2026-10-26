import { describe, expect, it } from 'vitest'
import { connectionKey, parseConnectionInfo, encodeConnection, decodeConnection } from './protocol'

export const connection = { version: 1 as const, region: 'feishu-cn' as const, appId: 'cli_example123', libraryId: '11111111-1111-4111-8111-111111111111', appToken: 'bascnExample123', tables: { operations: 'tblOperations123', manifest: 'tblManifest123' } }
describe('BYOC connection boundary', () => {
  it('round trips only public location data, not an authorization grant', () => {
    expect(decodeConnection(encodeConnection(connection))).toEqual(connection)
    expect(connectionKey(connection)).not.toBe(connectionKey({ ...connection, appToken: 'bascnAnother' }))
  })
  it.each([{ secret: 'secret' }, { accessToken: 'token' }, { url: 'https://evil.example' }, { version: 2 }, { appId: '../escape' }, { tables: { operations: '', manifest: 'tblOk' } }])('rejects unsafe or unsupported connection %j', (patch) => {
    expect(() => parseConnectionInfo({ ...connection, ...patch })).toThrow()
  })
  it('rejects web links, oversized input and malformed JSON rather than navigating', () => {
    for (const value of ['https://example.com', '{', 'x'.repeat(8193)]) expect(() => decodeConnection(value)).toThrow()
  })
})
