import { describe, expect, it } from 'vitest'
import { initialNotebook } from '../../data'
import type { Notebook, Mistake } from '../../types'
import { attachDirect, prepareDirectCommit, mergeDirectOperations, resolveDirectConflict, resolveDirectConflictVersion, parseOperation } from './model'
import { hashJson } from './codec'
const conn = { version: 1 as const, region: 'feishu-cn' as const, appId: 'cli_example123', libraryId: '11111111-1111-4111-8111-111111111111', appToken: 'bascnExample123', tables: { operations: 'tblOperations123', manifest: 'tblManifest123' } }
const item: Mistake = { id: 'local-q', status: 'ready', exam: '', subject: '', chapter: '', question: '题干', questionType: 'choice', answer: '', choice: { mode: 'single', options: [{ id: 'A', label: 'A', text: 'π/12' }], correctOptionIds: [] }, images: [], cause: '', note: '', tags: [], createdAt: '2026-01-01', updatedAt: '2026-01-01', schedule: { due: '2026-01-01', stability: 1, difficulty: 5, reps: 0, lapses: 0 } }
const local = () => attachDirect(structuredClone({ ...initialNotebook, items: [item] }), conn, 'device-a')
const edit = (n: Notebook, note: string) => prepareDirectCommit(n, { ...n, items: n.items.map(q => ({ ...q, note })) })
describe('immutable direct synchronization', () => {
  it('preserves sequential edits and defers missing parents until they arrive', () => {
    const a = local(), b = edit(a, '第二版'), c = edit(b, '第三版')
    const blank = attachDirect(structuredClone(initialNotebook), conn, 'device-b')
    const late = mergeDirectOperations(blank, [c.byoc!.outbox.at(-1)!])
    expect(late.items).toHaveLength(0)
    expect(late.byoc!.missingParents).toHaveLength(1)
    const final = mergeDirectOperations(late, b.byoc!.outbox)
    expect(final.items[0].note).toBe('第三版')
    expect(final.byoc!.missingParents).toHaveLength(0)
    expect(final.items[0].choice?.options[0].text).toBe('π/12')
    expect(mergeDirectOperations(final, c.byoc!.outbox).items).toEqual(final.items)
  })
  it('retains concurrent branches independent of arrival order and resolves explicitly', () => {
    const base = local(), remote = { ...structuredClone(base), byoc: { ...structuredClone(base.byoc!), deviceId: 'device-b' } }
    const a = edit(base, '本机'), b = edit(remote, '远端')
    const first = mergeDirectOperations(a, b.byoc!.outbox), second = mergeDirectOperations(b, a.byoc!.outbox)
    expect(first.byoc!.conflicts[0].heads).toEqual(second.byoc!.conflicts[0].heads)
    expect(first.items[0].note).toBe('本机')
    const resolved = resolveDirectConflict(first, first.byoc!.conflicts[0].key, 'both')
    expect(resolved.items.map(q => q.note).sort()).toEqual(['本机', '远端'])
    expect(resolved.byoc!.conflicts).toHaveLength(0)
  })
  it('rejects one logical operation ID reused with different content', () => {
    const n = local(), op = n.byoc!.outbox[0]
    expect(() => mergeDirectOperations(n, [{ ...op, sequence: 900 }])).toThrow()
  })
  it('publishes review and derived schedule together, preserves both offline facts', () => {
    const base = local(), before = item.schedule, after = { ...before, reps: 1, due: '2026-01-03' }
    const rate = (n: Notebook, id: string) => prepareDirectCommit(n, { ...n, items: [{ ...n.items[0], schedule: after }], reviews: [{ id, mistakeId: 'local-q', rating: 'good', answerText: '作答', reviewedAt: '2026-01-01T00:00:00Z', durationSeconds: 9, before, after }] })
    const a = rate(base, 'review-a'), b = rate({ ...structuredClone(base), byoc: { ...structuredClone(base.byoc!), deviceId: 'device-b' } }, 'review-b')
    expect(a.byoc!.outbox.at(-1)!.changes.map(c => c.kind).sort()).toEqual(['question', 'review'])
    const merged = mergeDirectOperations(a, b.byoc!.outbox)
    expect(merged.reviews).toHaveLength(2)
    expect(merged.byoc!.conflicts).toHaveLength(1)
  })
  it('rejects validly hashed but malformed business data before it enters the notebook', () => {
    const op=local().byoc!.outbox[0], {hash:_,...body}=structuredClone(op)
    body.changes.find(c=>c.kind==='question')!.payload.images='not-images'
    expect(()=>parseOperation({...body,hash:hashJson(body)})).toThrow()
  })
  it('can edit metadata before downloading an unchanged original image', () => {
    const source=attachDirect({...structuredClone(initialNotebook),items:[{...structuredClone(item),images:[{id:'img',name:'图',dataUrl:'data:image/png;base64,YWJj',rotation:0,annotations:[]}]}]},conn,'device-a')
    const remote=mergeDirectOperations(attachDirect(structuredClone(initialNotebook),conn,'device-b'),source.byoc.outbox)
    const edited=prepareDirectCommit(remote,{...remote,items:remote.items.map(q=>({...q,images:q.images.map(i=>({...i,rotation:90}))}))})
    expect(edited.byoc.outbox.at(-1)!.changes.find(c=>c.kind==='question')!.payload.images).toMatchObject([{rotation:90}])
  })
  it('keeps tombstones and restores without destroying the original operation', () => {
    const a=local(), trash=prepareDirectCommit(a,{...a,items:[]})
    expect(trash.items[0].status).toBe('trashed')
    const restored=prepareDirectCommit(trash,{...trash,items:[structuredClone(item)]})
    expect(restored.items[0].status).toBe('ready')
    expect(restored.byoc.operations[a.byoc.outbox[0].id]).toBeDefined()
  })
  it('does not overwrite a published review fact but permits undo as a tombstone', () => {
    const a=local(), rated=prepareDirectCommit(a,{...a,reviews:[{id:'review',mistakeId:'local-q',rating:'good',answerText:'原作答',reviewedAt:'2026-01-01',durationSeconds:1,before:item.schedule,after:item.schedule}]})
    expect(()=>prepareDirectCommit(rated,{...rated,reviews:rated.reviews.map(r=>({...r,answerText:'篡改'}))})).toThrow('DIRECT_REVIEW_IMMUTABLE')
    expect(prepareDirectCommit(rated,{...rated,reviews:[]}).reviews).toHaveLength(0)
  })
  it('retains every branch when more than two devices choose to keep all versions',()=>{
    const base=local(),a=edit(base,'甲'),b=edit({...structuredClone(base),byoc:{...structuredClone(base.byoc),deviceId:'device-b'}},'乙'),c=edit({...structuredClone(base),byoc:{...structuredClone(base.byoc),deviceId:'device-c'}},'丙')
    const merged=mergeDirectOperations(mergeDirectOperations(a,b.byoc.outbox),c.byoc.outbox),resolved=resolveDirectConflict(merged,merged.byoc.conflicts[0].key,'both')
    expect(resolved.items.map(q=>q.note).sort()).toEqual(['丙','乙','甲'])
  })
  it('keeps an unambiguous source hash on materialized cloud images',()=>{
    const n=attachDirect({...structuredClone(initialNotebook),items:[{...structuredClone(item),images:[{id:'i',name:'原图',dataUrl:'data:image/png;base64,YWJj',rotation:0,annotations:[]}]}]},conn,'device-a')
    const remote=mergeDirectOperations(attachDirect(structuredClone(initialNotebook),conn,'device-b'),n.byoc.outbox)
    expect(remote.items[0].images[0].cloudAssetHash).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })
  it('uses the exact displayed branch selected by its immutable head ID',()=>{
    const base=local(),a=edit(base,'本机'),b=edit({...structuredClone(base),byoc:{...structuredClone(base.byoc),deviceId:'device-b'}},'明确选择的远端版本')
    const merged=mergeDirectOperations(a,b.byoc.outbox),key=merged.byoc.conflicts[0].key,head=b.byoc.outbox.at(-1)!.id
    const resolved=resolveDirectConflictVersion(merged,key,head)
    expect(resolved.items[0].note).toBe('明确选择的远端版本');expect(resolved.byoc.conflicts).toHaveLength(0)
  })
})
