import { expect, it } from 'vitest'
import { sha256, packImage } from './codec'
it('hashes known bytes without platform dependent ordering', () => {
  expect(sha256(new TextEncoder().encode('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  expect(sha256(new Uint8Array())).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
})
it('retains editable source metadata but removes raw bytes from the wire image', () => {
  const packed = packImage({ id: 'i', name: '图.png', dataUrl: 'data:image/png;base64,YWJj', rotation: 90, crop: { x: 1, y: 2, width: 3, height: 4 }, annotations: [{ id: 'a', tool: 'mask', color: '#000', width: 2, points: [1, 2, 3, 4], coordinateSpace: 'source' }], editorVersion: 2 })
  expect(packed.blobHash).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  expect(packed).not.toHaveProperty('dataUrl')
  expect(packed.crop).toEqual({ x: 1, y: 2, width: 3, height: 4 })
  expect(packed.annotations[0].tool).toBe('mask')
})
