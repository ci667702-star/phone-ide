import 'fake-indexeddb/auto'

// 테스트마다 모든 저장소를 비운다. 이미 만들어진 DB만 열어야 앱의 upgrade가 건너뛰어지지 않는다
beforeEach(async () => {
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
