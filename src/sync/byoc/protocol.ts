export type ConnectionInfo = { version: 1; region: 'feishu-cn'; appId: string; libraryId: string; appToken: string; tables: { operations: string; manifest: string } }
export const record = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
export const uuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v)
export const identifier = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_]{3,128}$/.test(v)
export function exact(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  if (!record(value) || Object.keys(value).some((key) => !keys.includes(key))) throw Error('DIRECT_INVALID_DATA')
}
export function parseConnectionInfo(value: unknown): ConnectionInfo {
  exact(value, ['version', 'region', 'appId', 'libraryId', 'appToken', 'tables'])
  exact(value.tables, ['operations', 'manifest'])
  if (value.version !== 1 || value.region !== 'feishu-cn' || !identifier(value.appId) || !String(value.appId).startsWith('cli_') || !uuid(value.libraryId) || !identifier(value.appToken) || !identifier(value.tables.operations) || !identifier(value.tables.manifest) || value.tables.operations === value.tables.manifest) throw Error('DIRECT_INVALID_CONNECTION')
  return JSON.parse(JSON.stringify(value)) as ConnectionInfo
}
export const connectionKey = (info: ConnectionInfo) => JSON.stringify([info.region, info.appId, info.appToken, info.libraryId])
const prefix = 'ctb-feishu:v1:'
export const encodeConnection = (info: ConnectionInfo) => prefix + JSON.stringify(parseConnectionInfo(info))
export function decodeConnection(text: string): ConnectionInfo {
  if (text.length > 8192) throw Error('DIRECT_INVALID_CONNECTION')
  return parseConnectionInfo(JSON.parse(text.startsWith(prefix) ? text.slice(prefix.length) : text))
}
export const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v))
export const canonical = (v: unknown): string => JSON.stringify(sort(v))
function sort(v: unknown): unknown {
  return Array.isArray(v) ? v.map(sort) : record(v) ? Object.fromEntries(Object.keys(v).sort().map((key) => [key, sort(v[key])])) : v
}
