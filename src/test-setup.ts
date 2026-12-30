import 'fake-indexeddb/auto'

// CodeMirror 기본 테마의 빈 값('--scroll-offset: ;')은 올바른 CSS지만 jsdom이 읽지 못한다
const textContent = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent')!
Object.defineProperty(HTMLStyleElement.prototype, 'textContent', {
  configurable: true,
  get: textContent.get,
  set(css: string) {
    textContent.set!.call(this, css.replaceAll('--scroll-offset: ;', ''))
  },
})

// jsdom에는 글자 위치를 묻는 API가 없다(줄 끝으로 이동할 때 쓴다)
Range.prototype.getClientRects = () => [] as unknown as DOMRectList

// 테스트마다 모든 저장소를 비운다. 이미 만들어진 DB만 열어야 앱의 upgrade가 건너뛰어지지 않는다
beforeEach(async () => {
  localStorage.clear()
  for (const { name } of await indexedDB.databases()) {
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open(name!)
      open.onerror = () => reject(open.error)
      open.onsuccess = () => {
        const db = open.result
        const stores = Array.from(db.objectStoreNames)
        const tx = db.transaction(stores, 'readwrite')
        for (const store of stores) tx.objectStore(store).clear()
        tx.oncomplete = () => {
          db.close()
          resolve()
        }
        tx.onabort = () => reject(tx.error)
      }
    })
  }
})
